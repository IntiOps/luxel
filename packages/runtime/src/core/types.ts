// Contracts between the runtime core, its transport and its renderers. The
// core knows renderers only through `Renderer` and never reads a renderer's
// data (decision 6): layouts travel as capability extensions
// (manifest.extensions["render.dom@1"], …) that only the renderer validates and reads.
import type {
  Capability,
  DynamicState,
  ErrorResponse,
  EventResponse,
  StaticManifest,
  ZoneDecl,
  ZoneState,
} from '@luxel-framework/protocol';

/** What a context declares when it is mounted (from the boot page, or by API). */
export interface ContextSpec {
  /** Unique within the runtime; namespaces the context's events. */
  id: string;
  /** Element the context renders into. */
  host: HTMLElement;
  viewId: string;
  manifestUrl: string;
  /** SRI of the manifest (`sha256-…`), from the page the host wrote. */
  manifestIntegrity: string;
  /** Gateway base path, e.g. "/_luxel". Configuration of this context, never a global. */
  gateway: string;
  /** Renderer capability wanted, e.g. "render.dom" or "render.canvas". */
  renderer: string;
  /** Renderer profile, e.g. "accessible" or "pure". */
  profile?: string;
  /** Maps a viewId to a URL for `navigate` (e.g. "/dom/{view}"). */
  route?: string;
  /** Transport timeout per request, in ms (default 15 000). */
  timeoutMs?: number;
}

export class TransportError extends Error {
  constructor(
    readonly kind: 'network' | 'protocol' | 'http',
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/** An event as the context sends it; the transport encodes it on the 0.6 wire with the manifest. */
export interface OutgoingEvent {
  event: string;
  eventId: string;
  stateVersion: number;
  viewToken: string;
  /** 0.7: a `rows` field carries [key, ...input values] per row. */
  payload: Record<string, string | string[][]>;
  param?: string;
}

/**
 * An answer (ADR-072, VSA 0.9.1). When the response arrives in parts, every answer but the last
 * has `more`: it gives the next one, validated like the first, and rejects when the body ends
 * early, times out or cannot be read.
 */
export type Answer = (EventResponse | ErrorResponse) & { more?: () => Promise<Answer> };

/** HTTP to the gateway. Every message it returns has been validated by @luxel-framework/protocol. */
export interface Transport {
  /** The manifest, fetched with its Subresource Integrity (the host validated those exact bytes). */
  fetchManifest(url: string, integrity: string, signal: AbortSignal): Promise<StaticManifest>;
  fetchState(viewId: string, signal: AbortSignal): Promise<{ state: DynamicState; csrfToken: string | null }>;
  /** 0.6: compact request by event and field index; the answer is decoded against `manifest`. */
  sendEvent(manifest: StaticManifest, event: OutgoingEvent, csrfToken: string | null, signal: AbortSignal): Promise<Answer>;
}

/**
 * Runtime modules loaded on demand (decision 15): the boot maps a name to the universal module
 * the page's import map declares ("luxel:<name>"). Only names from this closed list exist.
 */
export type ModuleName = 'canvas' | 'bridge' | 'dynamic' | 'collection' | 'forms' | 'numeric';
export type ModuleLoader = (name: ModuleName) => Promise<Record<string, unknown>>;

export type TransportFactory = (gateway: string, options: { timeoutMs?: number }) => Transport;

/** A zone as the renderer must show it now: server state merged with local presentation state. */
export interface EffectiveZone {
  decl: ZoneDecl;
  state: ZoneState;
  /** Input zones: the current local value (what the user typed). */
  value: string;
  /**
   * An event is in flight. A write: every action, input and collection is busy and disabled. A read
   * (ADR-071): only the zone that sent it is busy (an action, or a collection: decision 11), and
   * nothing is disabled. So `busy && !disabled` on a collection means "its own read is pending".
   */
  busy: boolean;
  disabled: boolean;
  /** Visible text: state.text, else the declared label (busy label while busy). */
  label: string;
}

/** What a renderer may ask of its context. Renderers never talk to the gateway. */
export interface RendererActions {
  input(zoneId: string, value: string): void;
  /**
   * `key`: the item of a collection zone whose action was activated (0.4). `act` (0.7, rows): the
   * index of the row's action, or "c" for the row's change event. `poll`: set when the press is the
   * poll module's and not a person's; such a press never supersedes a read in flight (ADR-071).
   */
  submit(actionZoneId: string, key?: string, act?: string, poll?: string): void;
}

export interface RenderView {
  manifest: StaticManifest;
  zone(zoneId: string): EffectiveZone;
  zoneIds: readonly string[];
  profile: string | undefined;
  /** Loads a runtime module on demand (the DOM renderer needs "dynamic" on a page not filled). */
  load: ModuleLoader;
}

export interface Renderer {
  mount(host: HTMLElement, view: RenderView, actions: RendererActions): void | Promise<void>;
  /**
   * Slot projection (decision 14): the page is already painted. Attach to it without creating or
   * re-rendering anything, and return the zone state its slots show. Optional.
   */
  resume?(host: HTMLElement, view: RenderView, actions: RendererActions): Promise<Record<string, ZoneState>>;
  /**
   * Slot projection: listen on the painted page right away, before the manifest arrives, so a
   * person who acts before the view is mounted is not lost (the context queues the intent).
   */
  listen?(host: HTMLElement, actions: RendererActions): void;
  /** Local transition `onSuccess.focus` (0.4): move the focus to this zone. Optional. */
  focus?(zoneId: string): void;
  /** Zones whose effective state changed. */
  update(zoneIds: readonly string[]): void;
  /** 0.7: the rows of a row collection as the person left its inputs: [key, ...values] per row. */
  rows?(zoneId: string): string[][];
  unmount(): void;
}

export interface RendererModule {
  /** The capability this renderer provides, e.g. { name: "render.canvas", version: "1.0.0" }. */
  capability: Capability;
  /** Extra capabilities it brings (e.g. "a11y.semantic-bridge"). */
  provides?: Capability[];
  /** False when the environment cannot run it (e.g. no 2D canvas). */
  available(): boolean;
  /** False when the manifest lacks what this renderer needs, or its extension fails the renderer's grammar. */
  supports?(manifest: StaticManifest): boolean;
  create(): Renderer;
}

export type ContextPhase = 'created' | 'loading' | 'mounted' | 'failed' | 'unmounted';

export type ContextEventName = 'phase' | 'state' | 'event:sent' | 'event:settled' | 'error';
