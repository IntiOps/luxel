// An execution context: one mounted view with its lifecycle, presentation
// state, event namespace, gateway binding, tokens and granted capabilities.
// A context is logical isolation, not a security boundary (proposal §252, 10).
import {
  type ActionDecl,
  type DynamicState,
  PROTOCOL_VERSION,
  type StaticManifest,
  checkDynamicState,
  parseJson,
  type ZoneDecl,
  type ZoneState,
} from '@luxel-framework/protocol';
import type { ModuleLoader } from './types.js';
import { type Selection, selectRenderer } from './capabilities.js';
import {
  type ContextEventName,
  type ContextPhase,
  type Answer,
  type ContextSpec,
  type EffectiveZone,
  type Renderer,
  type RendererModule,
  type Transport,
  TransportError,
} from './types.js';
import { ViewState } from './view-state.js';

export interface ContextDeps {
  transport: Transport;
  renderers: readonly RendererModule[];
  navigate: (url: string) => void;
  randomId: () => string;
  /** Runtime modules on demand (decision 15). Default: none available. */
  load?: ModuleLoader | undefined;
}

const noModules: ModuleLoader = (name) => Promise.reject(new Error(`no module ${name}`));

const DEFAULT_NETWORK_MESSAGE = 'Network error.';
// Sprint 10 (ADR-046): empty on a static public page (no session, so no CSRF token); `\w` is
// [A-Za-z0-9_].
const CSRF = /^([\w-]{16,128})?$/;

/**
 * The resume block of a filled page (decision 14): `<script type="application/json"
 * id="luxel-resume…">` inside the context element, holding what no slot shows. Closed grammar:
 * anything else and the context does not resume.
 */
function readResume(host: HTMLElement): { v: number; t: string; c: string; z: Record<string, ZoneState> } | null {
  const block = host.querySelector?.(':scope > script[type="application/json"][id^="luxel-resume"]');
  if (!block) return null;
  // Sprint 7: no prototype keys at any depth, objects without a prototype.
  const parsed = parseJson(block.textContent ?? '');
  const data = (parsed.ok ? parsed.value : {}) as Record<string, unknown>;
  const keys = Object.keys(data);
  if (keys.some((k) => !['v', 't', 'c', 'z'].includes(k)) || typeof data['c'] !== 'string' || !CSRF.test(data['c'])) throw new Error('resume');
  return data as { v: number; t: string; c: string; z: Record<string, ZoneState> };
}
const DEFAULT_UNEXPECTED_MESSAGE = 'Unexpected error.';

/**
 * A read in flight (ADR-071): what aborts its request, the zone that sent it, the zones painted
 * when it starts and ends (the sender, then its status zone), and what it asks (its event, inputs
 * and item key).
 */
interface Read {
  stop: AbortController;
  from: string;
  status: string[];
  asks: string;
  /** ADR-072: set once its first answer was applied and more parts follow: how to ask it again. */
  late?: Parameters<Context['submit']>;
  /** ADR-072: the zones its first answer set; those still pending when it ends are emptied. */
  zones?: string[];
}

export class Context {
  phase: ContextPhase = 'created';
  manifest: StaticManifest | null = null;
  selection: Selection | null = null;
  failure: string | null = null;

  readonly #listeners = new Map<string, Set<(detail: unknown) => void>>();
  readonly #abort = new AbortController();
  readonly #view: ViewState;
  #renderer: Renderer | null = null;
  #csrfToken: string | null = null;
  #decls = new Map<string, ZoneDecl>();
  /** Presentation state: what the user typed, per input zone. */
  readonly #values = new Map<string, string>();
  /** Local status messages (network errors, gateway errors) shown until the next submit. */
  readonly #local = new Map<string, ZoneState>();
  /**
   * What is in flight (ADR-071): `false` nothing, `true` a write (the whole view waits, as before),
   * or a read. An answer is applied only while the event that asked for it is still the one here.
   */
  #busy: boolean | Read = false;
  #pending: { eventId: string; fingerprint: string; stateVersion?: number } | null = null;
  /**
   * Intents of a person who acted before the view was mounted, (Sprint 7) changed a row while an
   * event was in flight, or (0.5.0, ADR-071 amendment) sent a read from another zone than the read
   * in flight. Sent one by one, in order, each with the values of the moment it is sent.
   */
  #queue: Parameters<Context['submit']>[] = [];

  readonly #deps: ContextDeps;

  constructor(
    readonly spec: ContextSpec,
    deps: ContextDeps,
  ) {
    this.#deps = deps;
    this.#view = new ViewState(spec.viewId);
  }

  /* ── event namespace ─────────────────────────────────────────────── */

  /** Each context owns its listeners: contexts never hear each other (H-MULTICONTEXT). */
  on(name: ContextEventName, listener: (detail: unknown) => void): () => void {
    const set = this.#listeners.get(name) ?? new Set();
    set.add(listener);
    this.#listeners.set(name, set);
    return () => set.delete(listener);
  }

  #emit(name: ContextEventName, detail?: unknown): void {
    for (const listener of this.#listeners.get(name) ?? []) listener(detail);
  }

  #setPhase(phase: ContextPhase): void {
    this.phase = phase;
    this.#emit('phase', phase);
  }

  /* ── lifecycle ───────────────────────────────────────────────────── */

  async mount(): Promise<void> {
    if (this.phase !== 'created') throw new Error(`already ${this.phase}`);
    this.#setPhase('loading');
    try {
      const { host, manifestUrl, manifestIntegrity, viewId } = this.spec;
      const signal = this.#abort.signal;
      const block = readResume(host);
      const actions = {
        input: (zoneId: string, value: string) => this.input(zoneId, value),
        submit: (...args: Parameters<Context['submit']>) => void this.submit(...args),
      };
      // Slot projection listens on the painted page before its manifest arrives.
      const module = block ? this.#deps.renderers.find((r) => r.capability.name === this.spec.renderer && r.available()) : undefined;
      const early = module?.create();
      early?.listen?.(host, actions);
      const [manifest, initial] = await Promise.all([
        this.#deps.transport.fetchManifest(manifestUrl, manifestIntegrity, signal),
        block ?? this.#deps.transport.fetchState(viewId, signal),
      ]);
      this.#attach(manifest, module, early);
      if ('state' in initial) {
        this.#view.replace(initial.state);
        this.#csrfToken = initial.csrfToken;
        await this.#renderer?.mount(host, this.#renderView(), actions);
      } else {
        // The renderer reads the slots back and the block brings what no slot shows.
        // Together they are the DynamicState, validated as one.
        const renderer = this.#renderer as Renderer;
        if (!renderer.resume) throw new Error('resume');
        const zones = await renderer.resume(host, this.#renderView(), actions);
        for (const [zoneId, rest] of Object.entries(initial.z ?? {})) {
          zones[zoneId] ??= {};
          const zone = zones[zoneId];
          const { items, ...other } = rest;
          Object.assign(zone, other);
          // Item properties no slot shows, merged by key.
          for (const extra of items ?? []) Object.assign(zone.items?.find((i) => i.key === extra.key) ?? {}, extra);
        }
        // A slot that shows nothing (an idle status) gives an empty zone: VSA has no empty states.
        for (const zoneId of Object.keys(zones)) if (Object.keys(zones[zoneId] as object).length === 0) delete zones[zoneId];
        const state = checkDynamicState({ vsa: PROTOCOL_VERSION, type: 'DynamicState', viewId, stateVersion: initial.v, viewToken: initial.t, zones });
        if (!state.ok) throw new Error(`resume ${state.errors[0]?.path}`);
        this.#view.replace(state.value as DynamicState);
        this.#csrfToken = initial.c;
      }
      if ((this.phase as ContextPhase) !== 'loading') return; // unmounted meanwhile
      // Different controls can name the same event. Its fields all read from this view's current
      // inputs, so coalesce matching event/parameter pairs before any answer can change them.
      this.#queue = [...new Map(this.#queue.map((args) => [this.#intentKey(args), args])).values()];
      this.#setPhase('mounted');
      this.#next();
    } catch (error) {
      if ((this.phase as ContextPhase) === 'unmounted') return;
      this.failure = error instanceof Error ? error.message : String(error);
      this.#setPhase('failed');
      this.#emit('error', this.failure);
      // Failure is shown as text (never markup); the copy is the app's, from its manifest.
      this.spec.host.textContent = this.manifest?.messages?.unexpected ?? DEFAULT_UNEXPECTED_MESSAGE;
    }
  }

  #attach(manifest: StaticManifest, module?: RendererModule, early?: Renderer): void {
    if (manifest.viewId !== this.spec.viewId) throw new Error('manifest');
    const chosen = selectRenderer(manifest, this.spec.renderer, this.#deps.renderers);
    if (!chosen.ok) {
      early?.unmount();
      throw new Error(chosen.reason);
    }
    this.manifest = manifest;
    this.selection = chosen.selection;
    this.#decls = new Map(manifest.zones.map((z) => [z.zoneId, z]));
    // The renderer that already listens on the page is kept when it is the one negotiated.
    if (early && chosen.selection.renderer !== module) early.unmount();
    this.#renderer = early && chosen.selection.renderer === module ? early : chosen.selection.renderer.create();
  }

  unmount(): void {
    if (this.phase === 'unmounted') return;
    this.#abort.abort();
    // A read in flight has its own controller (a write, `true`, has none). Nothing in flight is
    // applied after this.
    (this.#busy as Read).stop?.abort();
    this.#busy = false;
    this.#renderer?.unmount();
    this.#renderer = null;
    // Tokens live in the context that received them and die with it.
    this.#view.viewToken = '';
    this.#csrfToken = null;
    this.#pending = null;
    this.#setPhase('unmounted');
    this.#listeners.clear();
  }

  /* ── what renderers see ──────────────────────────────────────────── */

  #renderView() {
    const manifest = this.manifest as StaticManifest;
    return {
      manifest,
      zoneIds: manifest.zones.map((z) => z.zoneId),
      profile: this.spec.profile,
      zone: (zoneId: string) => this.zone(zoneId),
      load: this.#deps.load ?? noModules,
    };
  }

  zone(zoneId: string): EffectiveZone {
    const decl = this.#decls.get(zoneId);
    if (!decl) throw new Error(`unknown zone ${zoneId}`);
    const state: ZoneState = { ...this.#view.zones.get(zoneId), ...this.#local.get(zoneId) };
    // A write in flight: every action, input and collection waits. A read in flight (ADR-071):
    // only the zone that sent it is busy (an action, or a collection: decision 11), and nothing is
    // disabled. A write (`true`) and nothing in flight (`false`) have no sender.
    const inFlight = this.#busy;
    const waits = inFlight === true && (decl.kind === 'action' || decl.kind === 'input' || decl.kind === 'collection');
    const busy = waits || zoneId === (inFlight as Read).from;
    const label =
      decl.kind === 'action' && busy ? (decl.action?.busyLabel ?? decl.label ?? '') : (state.text ?? decl.label ?? '');
    return {
      decl,
      state,
      value: this.#values.get(zoneId) ?? state.value ?? '',
      busy,
      disabled: waits || state.disabled === true,
      label,
    };
  }

  /** Presentation state only: typing never re-renders the input (no value reset per key). */
  input(zoneId: string, value: string): void {
    if (this.#decls.get(zoneId)?.kind === 'input') this.#values.set(zoneId, value);
  }

  get stateVersion(): number {
    return this.#view.stateVersion;
  }

  /* ── events ──────────────────────────────────────────────────────── */

  #setBusy(busy: boolean | Read, extra: string[]): void {
    // ADR-072: a pending zone belongs to the read in flight. When what is in flight changes (the
    // read ended, failed, or was superseded by a newer read or a write), no part of it can still
    // be applied: a zone ITS FIRST ANSWER left pending (`Read.zones`, and no other zone: a state the
    // server gives as "processing" without parts is kept, as in 0.2.3) is emptied (and painted,
    // no longer busy) before anything else is applied. A `set` merges, so a newer answer for that
    // zone must not inherit "pending".
    const zones = this.#view.zones;
    if (busy !== this.#busy) for (const zoneId of (this.#busy as Read).zones ?? []) if (zones.get(zoneId)?.status === 'processing' && zones.delete(zoneId)) extra = [...extra, zoneId];
    this.#busy = busy;
    this.#renderer?.update([...this.#decls.values()]
      .flatMap((zone) => zone.kind === 'action' || zone.kind === 'input' ? [zone.zoneId] : [])
      .concat(extra));
  }

  #eventError(statusZones: string[], text: string, eventId: string, outcome: string): void {
    // The sender comes first (see `submit`); the message goes in the status zone, if there is one.
    const [, statusZone] = statusZones;
    if (statusZone) this.#local.set(statusZone, { status: 'error', text });
    this.#setBusy(false, statusZones);
    this.#emit('event:settled', { eventId, outcome });
  }

  #actionFor(zoneId: string, act?: string) {
    const decl = this.#decls.get(zoneId);
    // The validated manifest declares at most one of a zone action or a collection.
    const collection = decl?.collection;
    const row = collection?.row;
    return row ? (act === 'c' ? row.change : act === undefined ? undefined : row.actions[act as unknown as number]) : decl?.action ?? collection?.action;
  }

  #intentKey(args: Parameters<Context['submit']>): string {
    const [zone, key, act] = args;
    const event = this.#actionFor(zone, act)?.event;
    // Before the manifest arrives, only the control and its arguments are known.
    return JSON.stringify(event ? [event, key] : args);
  }

  /** Sends the next queued intent, if any (after mounting, and after each answer). */
  #next(): void {
    const next = this.#queue.shift();
    if (next) void this.submit(...next);
  }

  /**
   * `key`: the item of a collection whose action was activated (0.4). `act` (0.7, rows): which of
   * the row's actions (its index), or "c" for the row's change event. `poll`: set when the press is
   * the poll module's and not a person's (ADR-071).
   */
  async submit(actionZoneId: string, key?: string, act?: string, poll?: string): Promise<void> {
    // While busy only row changes wait here (a read of another zone waits further down, once its
    // event is known). Their values are read when they are sent. Before the view is mounted every
    // press waits; `mount` coalesces them once the manifest says which presses are the same intent.
    if (this.phase === 'loading' || (this.#busy && act === 'c')) {
      this.#queue.push([actionZoneId, key, act]);
      return;
    }
    const manifest = this.manifest;
    if (this.phase !== 'mounted' || !manifest) return;
    // An action zone sends its own event; an item of a collection sends the collection's event
    // with the item's key as the parameter (0.4), a row one of its actions or its change event
    // (0.7). The key must be one the server sent us.
    const action = this.#actionFor(actionZoneId, act);
    if (!action) return;
    const { event, statusZone } = action;
    const eventDecl = manifest.events.find((e) => e.event === event);
    if (!eventDecl) return;
    if (eventDecl.param) {
      const item = this.#view.zones.get(actionZoneId)?.items?.find((i) => i.key === key);
      if (!key || !item || item.disabled) return;
    } else if (key !== undefined) {
      return;
    }

    const payload: Record<string, string | string[][]> = {};
    // 0.7: a rows field is read from the row collection's inputs, as the person left them.
    for (const field of eventDecl.fields) payload[field.name] = field.type === 'rows' ? (this.#renderer?.rows?.(field.name) ?? []) : (this.#values.get(field.name) ?? this.#view.zones.get(field.name)?.value ?? '');
    const fingerprint = JSON.stringify([event, payload, key]);
    const inFlight = this.#busy;
    // ADR-071. Dropped, as before: any press while a write is in flight, a poll's press while
    // anything is, and a read that asks what the read in flight already asks.
    if (inFlight === true || (inFlight && (poll || inFlight.asks === fingerprint))) return;
    // ADR-071 amendment (0.5.0): a read of another zone is another line of intent. It does not abort
    // the read in flight and it is not dropped: it waits in the queue (one waiting read per zone, the
    // latest press; a row's change event of that zone keeps its place) and is sent when what is in
    // flight has settled, with the values and the version of that moment.
    if (inFlight && eventDecl.read && inFlight.from !== actionZoneId) {
      this.#queue = [...this.#queue.filter((other) => other[0] !== actionZoneId || other[2] === 'c'), [actionZoneId, key, act]];
      return;
    }
    // What is left in flight is a read, and this event supersedes it: its request is aborted and
    // its status zone shows the server's state again. Its answer, if it still comes, is not applied.
    const superseded = inFlight ? inFlight.status : [];
    if (inFlight) {
      inFlight.stop.abort();
      // ADR-072: a write that supersedes a read whose first answer was applied asks that read
      // again once the write has settled (its late zones are emptied meanwhile, see `#setBusy`).
      if (inFlight.late && !eventDecl.read) this.#queue.push(inFlight.late);
    }
    for (const zoneId of superseded) this.#local.delete(zoneId);
    // The zones painted when this event starts and when it ends, however it ends: the zone that
    // sent it, then its status zone. The sender may be a collection, which is not among the zones
    // every event paints (`#setBusy`); it is how a collection shows that its read is pending and
    // then that it is not (ADR-071 decision 11). A read keeps this list, so the event that
    // supersedes it paints them too.
    const statusZones = [actionZoneId, ...(statusZone ? [statusZone] : [])];
    // Only writes own a retry ID. Reads have a local correlation ID for the context's listeners.
    // biome-ignore lint/suspicious/noImplicitAnyLet: inferred from #pending; a type annotation changes the minified core (measured).
    let pending;
    let mine: true | Read = true;
    if (eventDecl.read) mine = { stop: new AbortController(), from: actionZoneId, status: statusZones, asks: fingerprint };
    else {
      const previous = this.#pending;
      pending = previous?.fingerprint === fingerprint ? previous : { eventId: this.#deps.randomId(), fingerprint };
      this.#pending = pending;
    }
    const eventId = pending?.eventId ?? this.#deps.randomId();

    // F6: while the event is in flight its status zone shows nothing of an earlier event.
    // A local "processing" state hides the last server-side message (no renderer paints a
    // message for it) until this event's own answer arrives.
    if (statusZone) this.#local.set(statusZone, { status: 'processing' });
    this.#setBusy(mine, [...statusZones, ...superseded]);
    this.#emit('event:sent', { eventId, event });

    let response: Answer;
    // ADR-072: the next part of an answer that arrives in parts. The read stays the one in flight
    // until its last part, so every rule of ADR-071 applies to each part as it does to an answer.
    let more: Answer['more'];
    for (;;) {
      try {
        if (more) response = await more();
        else {
          // Sprint 10 (ADR-046): a static public page has no session and no CSRF token; before each
          // event it asks the gateway for a fresh, single-use form token (GET the view's state).
          this.#csrfToken || (await this.resync());
          // The adapter hashes the write's version. Use the current token with the original version.
          let stateVersion = this.#view.stateVersion;
          if (pending) stateVersion = pending.stateVersion ??= stateVersion;
          response = await this.#deps.transport.sendEvent(
            manifest,
            { event, eventId, stateVersion, viewToken: this.#view.viewToken, payload, ...(key ? { param: key } : {}) },
            this.#csrfToken,
            mine === true ? this.#abort.signal : mine.stop.signal,
          );
        }
      } catch (error) {
        // No longer the event in flight: nothing of it is shown. A read was superseded (ADR-071), or
        // the view was unmounted, which settles nothing, for a read or a write (as before ADR-071).
        if (this.#busy !== mine) {
          if ((this.phase as ContextPhase) !== 'unmounted') this.#emit('event:settled', { eventId, outcome: 'superseded' });
          return;
        }
        const network = error instanceof TransportError && error.kind === 'network';
        // Without a decoded answer, the server may already have committed the write.
        const text = network
          ? (manifest.messages?.network ?? DEFAULT_NETWORK_MESSAGE)
          : (manifest.messages?.unexpected ?? DEFAULT_UNEXPECTED_MESSAGE);
        this.#eventError(statusZones, text, eventId, network ? 'network-error' : 'protocol-error');
        return this.#next();
      }
      if (this.#busy !== mine) {
        if ((this.phase as ContextPhase) !== 'unmounted') this.#emit('event:settled', { eventId, outcome: 'superseded' });
        return;
      }

      // A retryable refusal asks for the same write request later.
      if (pending && (response.type !== 'ErrorResponse' || response.recovery !== 'retry')) this.#pending = null;
      if (response.type === 'ErrorResponse') {
        this.#eventError(statusZones, response.message, eventId, response.code);
        if (response.recovery === 'refresh') await this.resync();
        if (response.recovery === 'full-sync') this.fullSync();
        return this.#next();
      }

      // The answer is here: the server's state of the status zone is authoritative again.
      // (0.6: HTTP pairs the answer with its request; the eventId no longer travels back.)
      if (statusZone) this.#local.delete(statusZone);
      const result = this.#view.apply(response.delta, this.#decls);
      // 0.4: the token is re-issued only near its expiry; otherwise the current one stays valid.
      if (response.viewToken) this.#view.viewToken = response.viewToken;
      // Local transitions declared in the manifest (0.4): presentation only, never server state.
      // Collection items have no onSuccess (their action shape does not declare it). Once per
      // event: a later part does not clear what the person typed since the first.
      const onSuccess = more ? undefined : (action as ActionDecl).onSuccess;
      more = response.more;
      if (result.kind === 'applied') {
        for (const zoneId of result.zoneIds) {
          const value = this.#view.zones.get(zoneId)?.value;
          // The server may set an input's value (e.g. clear it after success); that wins.
          if (value !== undefined && this.#decls.get(zoneId)?.kind === 'input') this.#values.set(zoneId, value);
        }
        const cleared: string[] = [];
        for (const zoneId of onSuccess?.clear ?? []) {
          if (this.#decls.get(zoneId)?.kind !== 'input') continue;
          this.#values.set(zoneId, '');
          cleared.push(zoneId);
        }
        this.#setBusy(more ? mine : false, [...result.zoneIds, ...cleared, ...statusZones]);
        if (onSuccess?.focus) this.#renderer?.focus?.(onSuccess.focus);
        if (more) {
          // The zones of this read's first answer: the only ones emptied if it ends leaving them pending.
          (mine as Read).zones ??= result.zoneIds;
          (mine as Read).late = [actionZoneId, key, act];
          continue;
        }
      } else {
        // A part that does not fit the state held: its response is closed (no later part is read).
        (mine as Read).stop?.abort();
        this.#setBusy(false, statusZones);
        await this.resync();
      }
      this.#emit('event:settled', { eventId, outcome: result.kind, replayed: response.replayed });
      if (response.navigate && this.spec.route) this.#deps.navigate(this.spec.route.replace('{view}', response.navigate));
      return this.#next();
    }
  }

  /** GET the state again (new version, new token) and re-render what changed. */
  async resync(): Promise<void> {
    try {
      const { state, csrfToken } = await this.#deps.transport.fetchState(this.spec.viewId, this.#abort.signal);
      if (this.phase === 'unmounted') return;
      const changed = this.#view.replace(state);
      if (csrfToken) this.#csrfToken = csrfToken;
      this.#renderer?.update(changed);
      this.#emit('state', this.#view.stateVersion);
    } catch {
      // Stay on the current state; the next event will fail with a clear error.
    }
  }

  /**
   * INCOMPATIBLE: the view's build changed. Its manifest URL and integrity are in the page, so the
   * page is loaded again (Sprint 6: also for contexts not resumed; re-fetching the same immutable
   * manifest URL could only return the old manifest).
   */
  fullSync(): void {
    this.#deps.navigate(window.location.href);
  }
}
