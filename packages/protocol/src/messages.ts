// VSA (Visual State Atlas) core messages — VSA-0001 draft. Types only; the
// runtime validators in validate.ts (documents) and wire.ts (the compact 0.6 wire)
// are the source of truth for the grammar.

/** Protocol version spoken by this package (semver, separate from runtime and manifest). */
export const PROTOCOL_VERSION = '0.9.0';

export type DataClass = 'public' | 'internal' | 'confidential' | 'restricted';
export type ZoneKind = 'text' | 'money' | 'input' | 'action' | 'status' | 'link' | 'collection' | 'number';
export type FieldType = 'text' | 'money' | 'rows';
/**
 * How an input zone is typed in: `secret` masks it (passwords); 0.7: `integer` (digits, bounded by
 * min/max), `date` (ISO 8601 yyyy-mm-dd, the native date input) and `select` (one key of the
 * options the server sends, at most `maxOptions`). The value always travels as text and the server
 * parses and re-validates it: the browser never decides.
 */
export type InputType = 'text' | 'money' | 'secret' | 'integer' | 'date' | 'select';
export type Autocomplete = 'off' | 'username' | 'current-password';
export type ZoneStatus = 'idle' | 'processing' | 'error' | 'success';

/** A versioned capability: `name` plus an exact version (provides) or a range (requires). */
export interface Capability {
  name: string;
  version: string;
}

export interface InputDecl {
  inputType: InputType;
  maxLength: number;
  required: boolean;
  autocomplete?: Autocomplete;
  placeholder?: string;
  /** integer (0.7): bounds, a hint for the input; the server re-validates. */
  min?: number;
  max?: number;
  /** select (0.7): the most options the server may send. */
  maxOptions?: number;
}

export interface ActionDecl {
  /** The declared event this action sends. Its fields are read from the input zones of the same name. */
  event: string;
  /** A `status` zone where the runtime shows this action's errors. */
  statusZone?: string;
  /** Label while the event is in flight. */
  busyLabel?: string;
  /**
   * Local transitions the runtime applies after a successful answer (0.4). Presentation only:
   * `clear` may name input zones (their typed value), `focus` an input or action zone. They
   * never change authoritative state.
   */
  onSuccess?: { clear?: string[]; focus?: string };
}

/**
 * A keyed list of items sharing one template (0.4). Items are action items (each sends the
 * collection's event with the item's key as the event parameter) or text items.
 */
export interface CollectionDecl {
  itemKind: 'action' | 'text' | 'row';
  maxItems: number;
  /** Action items only: the event (it must declare `param` on this collection). */
  action?: { event: string; statusZone?: string; busyLabel?: string };
  /** Row items only (0.7): a multi-cell item compiled to a template. */
  row?: RowDecl;
}

/**
 * A row (0.7): one item of a collection written from a compiled template with several slots,
 * addressed by index within the item: `texts` text slots, `inputs` input slots (their values are
 * the user's, sent with the row key), `numbers` number slots (finite, bounded), `enums`
 * enumerated attribute slots (a closed list of values each), and `actions` buttons, each sending
 * its own event with the row key as the parameter. `change`: the event a change in one of the
 * row's inputs sends (on change, i.e. when the field is left or a select changes; never per key).
 */
export interface RowDecl {
  texts: number;
  inputs: InputDecl[];
  numbers: NumberSlotDecl[];
  enums: EnumSlotDecl[];
  actions: { event: string; statusZone?: string; busyLabel?: string }[];
  change?: { event: string; statusZone?: string; busyLabel?: string };
}

/** Attributes a number slot may write (0.7): SVG geometry only. The browser's SVG engine scales. */
export type NumberAttr = 'x' | 'y' | 'width' | 'height' | 'x1' | 'x2' | 'y1' | 'y2' | 'cx' | 'cy' | 'r' | 'viewBox';
/** Attributes an enumerated slot may write (0.7). */
export type EnumAttr = 'class' | 'data-state';

/**
 * Where a number goes (0.7): the attribute `attr`, written as `pre` + the number + `post`, where
 * `pre` and `post` are fixed at build time (digits, spaces, dots and minus signs only), e.g.
 * viewBox = "0 0 1 " + max. The number is finite and within [min, max].
 */
export interface NumberSlotDecl {
  min: number;
  max: number;
  attr: NumberAttr;
  pre?: string;
  post?: string;
}

/** An enumerated attribute (0.7): `attr` takes one of `values` (e.g. a declared status class). */
export interface EnumSlotDecl {
  attr: EnumAttr;
  values: string[];
}

/** A number zone (0.7): one finite number, or (number-list) one per child of its element. */
export interface NumberDecl extends NumberSlotDecl {
  /** A number-list: exactly this many values, one per child element of the slot. */
  list?: number;
}

export interface ZoneDecl {
  zoneId: string;
  kind: ZoneKind;
  label?: string;
  /** Only for kind "input". */
  input?: InputDecl;
  /** Only for kind "action". */
  action?: ActionDecl;
  /** Only for kind "link": a same-origin path or an https: URL. */
  href?: string;
  /** Only for kind "collection". */
  collection?: CollectionDecl;
  /** Only for kind "number" (0.7). */
  number?: NumberDecl;
}

export interface EventFieldDecl {
  name: string;
  /** `rows` (0.7): the value is the rows of the collection zone `name`: [[key, ...input values]…]. */
  type: FieldType;
}

export interface EventDecl {
  event: string;
  fields: EventFieldDecl[];
  /** One typed, bounded parameter (0.4): the key of an item of a collection zone. */
  param?: { type: 'key'; collection: string };
  /**
   * 0.9 (Sprint 11, ADR-050): a READ (a search, a page, a recalculation): no effect, so no event id
   * and no idempotency. Its request is [vsa, viewId, event, stateVersion, inputs, param?].
   */
  read?: true;
}

/** Immutable, cacheable description of a view. Carries no user data. */
export interface StaticManifest {
  vsa: string;
  type: 'StaticManifest';
  manifestVersion: string;
  viewId: string;
  title: string;
  requires: Capability[];
  optional: Capability[];
  /** Reserved (VSA-0001 §5): which trust domain may serve the view's state. */
  trustDomain: string;
  /** Reserved (VSA-0001 §5): classification of the data the view shows. */
  dataClass: DataClass;
  zones: ZoneDecl[];
  events: EventDecl[];
  /** If `capability` is not provided, the runtime uses `use` instead (e.g. render.canvas → render.dom). */
  fallbacks?: { capability: string; use: string }[];
  /** Text the runtime itself shows (it has no copy of its own: the app owns every string). */
  messages?: { network?: string; unexpected?: string };
  /**
   * 0.6: compiled address table. When present, the wire addresses this view's zones by INDEX:
   * address `i` is the zone `addresses[i]` (the compiler writes the slot map's order). When
   * absent (views generated at run time), the wire addresses zones by PATH (their zoneId).
   */
  addresses?: string[];
  /**
   * 0.6: message templates, compiled from the server contract. A delta sends a message as its
   * index here plus its arguments ("Pago de {0} autorizado" + ["$250.00"]); the runtime composes
   * the text and paints it as text. Placeholders are {0}…{9}.
   */
  texts?: string[];
  /**
   * Capability extensions (VSA-0001 §5.1), keyed "<capability>@<major>", e.g.
   * "render.dom@1". Opaque to the core: only the implementer of that capability
   * reads it, through its own grammar (decision 6).
   */
  extensions?: Record<string, ExtensionObject>;
}

/** A capability extension's payload as the core sees it: JSON without null or floats. */
export type ExtensionValue = string | number | boolean | ExtensionValue[] | ExtensionObject;
export interface ExtensionObject {
  [key: string]: ExtensionValue;
}

/** One item of a collection zone (or one option of a select). `key` is unique within the list. */
export interface ItemState {
  key: string;
  /** One text, or (0.7, rows) the text of each text slot by index. */
  text?: string | string[];
  disabled?: boolean;
  /** Rows (0.7): the value of each input slot by index. */
  values?: string[];
  /** Rows (0.7): the value of each number slot by index. */
  numbers?: number[];
  /** Rows (0.7): the index of the value of each enumerated slot. */
  enums?: number[];
}

/** What a zone shows right now. Text is always painted as text (textContent / fillText). */
export interface ZoneState {
  /** Collection zones: the items, in order. Select inputs (0.7): the options, in order. */
  items?: ItemState[];
  /** Number zones (0.7): the number, or the list. */
  number?: number | number[];
  text?: string;
  value?: string;
  amountCents?: number;
  disabled?: boolean;
  status?: ZoneStatus;
  overlay?: string;
}

/** A message by reference (0.6): its index in manifest.texts, then its arguments. */
export type MessageRef = [index: number, ...args: string[]];
/** A text as the server sends it: plain, or a compiled message with arguments (0.6). */
export type TextValue = string | MessageRef;

/** Per-user, per-request state of a view. Never cacheable. */
export interface DynamicState {
  vsa: string;
  type: 'DynamicState';
  viewId: string;
  stateVersion: number;
  viewToken: string;
  zones: Record<string, ZoneState>;
}

/**
 * A change to one zone, as the runtime applies it (0.6: decoded from the compact wire, zone ids
 * resolved and messages composed; see wire.ts for what travels).
 */
export type DeltaOp =
  | { op: 'set'; zoneId: string; state: ZoneState }
  | { op: 'clear'; zoneId: string }
  /** Replaces properties of one existing item of a collection zone (0.4). */
  | { op: 'item'; zoneId: string; key: string; state: Omit<ItemState, 'key'> }
  /** 0.7: inserts a new item right after the item `after` ("" = first). */
  | { op: 'insert'; zoneId: string; key: string; state: Omit<ItemState, 'key'>; after: string }
  /** 0.7: removes one item. */
  | { op: 'remove'; zoneId: string; key: string }
  /** 0.7: moves one item right after the item `after` ("" = first). */
  | { op: 'move'; zoneId: string; key: string; after: string };

/**
 * The changes of one answer and the state version the view is at after them. 0.7: the version is
 * the server's, derived from the resources the view shows; the client adopts it and never
 * computes with it (no "from + 1": a write elsewhere may move it by more than one).
 */
export interface Delta {
  vsa: string;
  type: 'Delta';
  viewId: string;
  stateVersion: number;
  ops: DeltaOp[];
}

/** An input's value; 0.7: a `rows` field carries [key, ...input values] per row, in order. */
export type PayloadValue = string | number | boolean | string[][];

/**
 * An event as the gateway handles it once decoded (0.6: from the compact request, with the
 * event index and the field indices resolved against the view's manifest).
 */
export interface EventRequest {
  vsa: string;
  type: 'EventRequest';
  viewId: string;
  /**
   * Client-generated, unique per user intent; doubles as the idempotency key. 0.9: absent for a
   * read (its event declares `read: true`), which has no effect to deduplicate.
   */
  eventId?: string;
  event: string;
  /** The stateVersion the client was looking at. */
  stateVersion: number;
  viewToken: string;
  payload: Record<string, PayloadValue>;
  /** The event's parameter when it declares one (0.4): an item key. */
  param?: string;
}

/** An event's answer as the runtime handles it once decoded (0.6: from the compact response). */
export interface EventResponse {
  vsa: string;
  type: 'EventResponse';
  viewId: string;
  eventId: string;
  stateVersion: number;
  /** A new viewToken, only when the server re-issues it (0.4: near expiry); else keep yours. */
  viewToken?: string;
  delta: Delta;
  /** true when this is the stored answer to a duplicate eventId. */
  replayed: boolean;
  /** Load this view next (a viewId; the page maps it to a URL). */
  navigate?: string;
}

export type ErrorCode =
  | 'STATE_CONFLICT'
  | 'STALE_VIEW'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_INVALID'
  | 'INCOMPATIBLE'
  | 'VALIDATION'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'RATE_LIMITED'
  | 'PAYLOAD_TOO_LARGE'
  | 'INSUFFICIENT_FUNDS'
  | 'IDEMPOTENCY_MISMATCH'
  | 'NOT_FOUND'
  | 'INTERNAL'
  // 0.6.0 (ADR-075): an action, a view or every write contained by an operator. HTTP 403, recovery "retry".
  | 'CONTAINED';

/**
 * What the client must do next:
 * none      show the message, keep the state;
 * retry     send the same request again (same eventId) later;
 * refresh   GET the view's DynamicState again (new token and version);
 * full-sync drop everything for the view and load manifest + state again.
 */
export type Recovery = 'none' | 'retry' | 'refresh' | 'full-sync';

export interface ErrorResponse {
  vsa: string;
  type: 'ErrorResponse';
  code: ErrorCode;
  message: string;
  recovery: Recovery;
  viewId?: string;
  eventId?: string;
  stateVersion?: number;
  retryAfterMs?: number;
}

/** The JSON documents of VSA 0.6. The event wire is compact (wire.ts), not one of these. */
export type VsaMessage = StaticManifest | DynamicState;
export type MessageType = VsaMessage['type'];
