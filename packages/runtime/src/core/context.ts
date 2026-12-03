// An execution context: one mounted view with its lifecycle, presentation
// state, event namespace, gateway binding, tokens and granted capabilities.
// A context is logical isolation, not a security boundary (proposal §252, 10).
import {
  type ActionDecl,
  type DynamicState,
  type ErrorResponse,
  type EventResponse,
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
  load?: ModuleLoader;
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
  #busy = false;
  #pending: { eventId: string; fingerprint: string } | null = null;
  /**
   * Intents of a person who acted before the view was mounted, or (Sprint 7) changed a row while an
   * event was in flight. Sent one by one, in order, each with the values of the moment it is sent.
   */
  readonly #queue: Parameters<Context['submit']>[] = [];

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

  /** Read through a method: unmount() can change the phase while an await is pending. */
  #current(): ContextPhase {
    return this.phase;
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
      const signal = this.#abort.signal;
      const block = readResume(this.spec.host);
      if (block) {
        // Slot projection: no state request, no render. The renderer reads the slots back and the
        // block brings what no slot shows; together they are the DynamicState, validated as one.
        // It listens before the manifest arrives: early intents are queued, then replayed.
        const actions = {
          input: (zoneId: string, value: string) => this.input(zoneId, value),
          submit: (...args: Parameters<Context['submit']>) => void this.submit(...args),
        };
        const module = this.#deps.renderers.find((r) => r.capability.name === this.spec.renderer && r.available());
        const early = module?.create();
        early?.listen?.(this.spec.host, actions);
        const manifest = await this.#deps.transport.fetchManifest(this.spec.manifestUrl, this.spec.manifestIntegrity, signal);
        if (manifest.viewId !== this.spec.viewId) throw new Error('manifest');
        await this.#attach(manifest, module, early);
        const renderer = this.#renderer as Renderer;
        if (!renderer.resume) throw new Error('resume');
        const zones = await renderer.resume(this.spec.host, this.#renderView(), actions);
        for (const [zoneId, rest] of Object.entries(block.z ?? {})) {
          zones[zoneId] ??= {};
          const zone = zones[zoneId];
          const { items, ...other } = rest;
          Object.assign(zone, other);
          // Item properties no slot shows, merged by key.
          for (const extra of items ?? []) Object.assign(zone.items?.find((i) => i.key === extra.key) ?? {}, extra);
        }
        // A slot that shows nothing (an idle status) gives an empty zone: VSA has no empty states.
        for (const zoneId of Object.keys(zones)) if (Object.keys(zones[zoneId] as object).length === 0) delete zones[zoneId];
        const state = checkDynamicState({ vsa: PROTOCOL_VERSION, type: 'DynamicState', viewId: this.spec.viewId, stateVersion: block.v, viewToken: block.t, zones });
        if (!state.ok) throw new Error(`resume ${state.errors[0]?.path}`);
        this.#view.replace(state.value as DynamicState);
        this.#csrfToken = block.c;
        if (this.#current() !== 'loading') return;
        this.#setPhase('mounted');
        this.#next();
        return;
      }
      const [manifest, { state, csrfToken }] = await Promise.all([
        this.#deps.transport.fetchManifest(this.spec.manifestUrl, this.spec.manifestIntegrity, signal),
        this.#deps.transport.fetchState(this.spec.viewId, signal),
      ]);
      if (manifest.viewId !== this.spec.viewId) throw new Error('manifest');
      await this.#attach(manifest);
      this.#view.replace(state);
      this.#csrfToken = csrfToken;
      await this.#renderer?.mount(this.spec.host, this.#renderView(), {
        input: (zoneId, value) => this.input(zoneId, value),
        submit: (...args) => void this.submit(...args),
      });
      if (this.#current() !== 'loading') return; // unmounted meanwhile
      this.#setPhase('mounted');
    } catch (error) {
      if (this.#current() === 'unmounted') return;
      this.failure = error instanceof Error ? error.message : String(error);
      this.#setPhase('failed');
      this.#emit('error', this.failure);
      // Failure is shown as text (never markup); the copy is the app's, from its manifest.
      this.spec.host.textContent = this.manifest?.messages?.unexpected ?? DEFAULT_UNEXPECTED_MESSAGE;
    }
  }

  async #attach(manifest: StaticManifest, module?: RendererModule, early?: Renderer): Promise<void> {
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
    const busy = this.#busy && (decl.kind === 'action' || decl.kind === 'input' || decl.kind === 'collection');
    const label =
      decl.kind === 'action' && this.#busy ? (decl.action?.busyLabel ?? decl.label ?? '') : (state.text ?? decl.label ?? '');
    return {
      decl,
      state,
      value: this.#values.get(zoneId) ?? state.value ?? '',
      busy,
      disabled: busy || state.disabled === true,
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

  #interactiveZones(): string[] {
    return [...this.#decls.values()].filter((z) => z.kind === 'action' || z.kind === 'input').map((z) => z.zoneId);
  }

  #setBusy(busy: boolean, extra: string[] = []): void {
    this.#busy = busy;
    this.#renderer?.update([...this.#interactiveZones(), ...extra]);
  }

  #showMessage(statusZone: string | undefined, status: 'error' | 'success', text: string): string[] {
    if (!statusZone) return [];
    this.#local.set(statusZone, { status, text });
    return [statusZone];
  }

  /** Sends the next queued intent, if any (after mounting, and after each answer). */
  #next(): void {
    const next = this.#queue.shift();
    if (next) void this.submit(...next);
  }

  /**
   * `key`: the item of a collection whose action was activated (0.4). `act` (0.7, rows): which of
   * the row's actions (its index), or "c" for the row's change event.
   */
  async submit(actionZoneId: string, key?: string, act?: string): Promise<void> {
    // Before mounting, every intent waits. While an event is in flight only a row's change waits
    // (its values are read when it is sent); any other action is dropped, so a double click never
    // sends a second event.
    if (this.phase === 'loading' || (this.#busy && act === 'c')) return void this.#queue.push([actionZoneId, key, act]);
    if (this.#busy) return;
    const decl = this.#decls.get(actionZoneId);
    const manifest = this.manifest;
    if (this.phase !== 'mounted' || !manifest || !decl) return;
    // An action zone sends its own event; an item of a collection sends the collection's event
    // with the item's key as the parameter (0.4), a row one of its actions or its change event
    // (0.7). The key must be one the server sent us.
    const row = decl.collection?.row;
    const action = decl.kind === 'action' ? decl.action : row ? (act === 'c' ? row.change : act === undefined ? undefined : row.actions[act as unknown as number]) : decl.collection?.action;
    if (!action) return;
    const eventDecl = manifest.events.find((e) => e.event === action.event);
    if (!eventDecl) return;
    if (eventDecl.param) {
      const items = this.#view.zones.get(actionZoneId)?.items ?? [];
      const item = items.find((i) => i.key === key);
      if (!key || !item || item.disabled) return;
    } else if (key !== undefined) {
      return;
    }

    const payload: Record<string, string | string[][]> = {};
    // 0.7: a rows field is read from the row collection's inputs, as the person left them.
    for (const field of eventDecl.fields) payload[field.name] = field.type === 'rows' ? (this.#renderer?.rows?.(field.name) ?? []) : (this.#values.get(field.name) ?? this.#view.zones.get(field.name)?.value ?? '');
    const fingerprint = JSON.stringify([action.event, payload, key ?? null]);
    // One eventId per user intent: kept after a network failure (the retry is
    // idempotent), replaced when the payload changes or an answer arrives.
    if (!this.#pending || this.#pending.fingerprint !== fingerprint) this.#pending = { eventId: this.#deps.randomId(), fingerprint };
    const { eventId } = this.#pending;

    // F6: while the event is in flight its status zone shows nothing of an earlier event.
    // A local "processing" state hides the last server-side message (no renderer paints a
    // message for it) until this event's own answer arrives.
    if (action.statusZone) this.#local.set(action.statusZone, { status: 'processing' });
    this.#setBusy(true, action.statusZone ? [action.statusZone] : []);
    this.#emit('event:sent', { eventId, event: action.event });

    let response: EventResponse | ErrorResponse;
    try {
      // Sprint 10 (ADR-046): a static public page has no session and no CSRF token; before each
      // event it asks the gateway for a fresh, single-use form token (GET the view's state).
      this.#csrfToken || (await this.resync());
      response = await this.#deps.transport.sendEvent(
        manifest,
        { event: action.event, eventId, stateVersion: this.#view.stateVersion, viewToken: this.#view.viewToken, payload, ...(eventDecl.param && key ? { param: key } : {}) },
        this.#csrfToken,
        this.#abort.signal,
      );
    } catch (error) {
      if (this.#current() === 'unmounted') return;
      const network = error instanceof TransportError && error.kind === 'network';
      if (!network) this.#pending = null;
      const text = network
        ? (manifest.messages?.network ?? DEFAULT_NETWORK_MESSAGE)
        : (manifest.messages?.unexpected ?? DEFAULT_UNEXPECTED_MESSAGE);
      this.#setBusy(false, this.#showMessage(action.statusZone, 'error', text));
      this.#emit('event:settled', { eventId, outcome: network ? 'network-error' : 'protocol-error' });
      return this.#next();
    }
    if (this.#current() === 'unmounted') return;

    if (response.type === 'ErrorResponse') {
      // RATE_LIMITED asks for the same request later: keep the eventId.
      if (response.recovery !== 'retry') this.#pending = null;
      const changed = this.#showMessage(action.statusZone, 'error', response.message);
      this.#setBusy(false, changed);
      this.#emit('event:settled', { eventId, outcome: response.code });
      if (response.recovery === 'refresh') await this.resync();
      if (response.recovery === 'full-sync') this.fullSync();
      return this.#next();
    }

    this.#pending = null;
    // The answer is here: the server's state of the status zone is authoritative again.
    // (0.6: HTTP pairs the answer with its request; the eventId no longer travels back.)
    if (action.statusZone) this.#local.delete(action.statusZone);
    const known = new Set(this.#decls.keys());
    const result = this.#view.apply(response.delta, known);
    // 0.4: the token is re-issued only near its expiry; otherwise the current one stays valid.
    if (response.viewToken) this.#view.viewToken = response.viewToken;
    if (result.kind === 'applied') {
      for (const zoneId of result.zoneIds) {
        const value = this.#view.zones.get(zoneId)?.value;
        // The server may set an input's value (e.g. clear it after success); that wins.
        if (value !== undefined && this.#decls.get(zoneId)?.kind === 'input') this.#values.set(zoneId, value);
      }
      // Local transitions declared in the manifest (0.4): presentation only, never server state.
      const cleared: string[] = [];
      // Collection items have no onSuccess (their action shape does not declare it).
      const onSuccess = (action as ActionDecl).onSuccess;
      for (const zoneId of onSuccess?.clear ?? []) {
        if (this.#decls.get(zoneId)?.kind !== 'input') continue;
        this.#values.set(zoneId, '');
        cleared.push(zoneId);
      }
      this.#setBusy(false, [...result.zoneIds, ...cleared, ...(action.statusZone ? [action.statusZone] : [])]);
      if (onSuccess?.focus) this.#renderer?.focus?.(onSuccess.focus);
    } else {
      this.#setBusy(false, action.statusZone ? [action.statusZone] : []);
      await this.resync();
    }
    this.#emit('event:settled', { eventId, outcome: result.kind, replayed: response.replayed });
    if (response.navigate && this.spec.route) this.#deps.navigate(this.spec.route.replace('{view}', response.navigate));
    this.#next();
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
