// The VSA event wire (VSA-0001 §5.3; 0.6 ADR-016, 0.7 Sprint 7). One semantics of operations, two forms of
// addressing:
//   - compiled views (the manifest has `addresses`) address a zone by its INDEX (the slot index);
//   - views generated at run time (no `addresses`) address a zone by its PATH (its zoneId).
// Messages travel as compiled templates: a text is either a plain string or [index, ...args],
// where `index` points into manifest.texts. Bind paths and server names never travel.
//
// Request (client → POST /_luxel/event), a JSON array (0.8, Sprint 9, ADR-042):
//   [vsa, viewId, event, eventId, stateVersion, inputs, param?]     a write
//   [vsa, viewId, event, stateVersion, inputs, param?]              0.9: a read (Sprint 11, ADR-050)
//     A read is an event whose manifest declaration has `read: true`: it has no effect, so it has
//     no event id (no idempotency). A read that carries one is refused, like a write without one.
//     The page's stable context travels in request headers, where HTTP/2's HPACK indexes it after
//     the first request: `Avt: <viewToken>` (0.8.1, Sprint 10; 0.8.0 named it `X-Luxel-View`) and
//     `X-CSRF-Token: <csrf>`. The body carries only what changes per event. (0.7 had the view token
//     at [5]; a 0.7 request is INCOMPATIBLE.)
//     event   index into manifest.events
//     inputs  the event's field values, in the order of manifest.events[event].fields; 0.7: a
//             `rows` field is [[key, ...input values]…], bounded by its collection and row
//     param   the item key, only for an event that declares one
// Success (gateway → client), a JSON array:
//   [stateVersion, ops, extras?]      extras: { t?: new viewToken, n?: navigate, r?: 1 (replayed) }
//     stateVersion  0.7: the version the view is at, derived by the server from the resources it
//                   shows; the client adopts it (it never computes with it)
//     op: [address, state]              set
//         [address]                     clear
//         [address, key, itemState]     item (update one item of a collection)
//         [address, key, 0]             remove one item (0.7)
//         [address, key, itemState, p]  insert an item after the item p ("" = first) (0.7)
//         [address, key, 0, p]          move an item after the item p (0.7)
//     state: { t?: text, d?: disabled, s?: 'i'|'p'|'e'|'s', v?: value, a?: amountCents,
//              o?: overlay, n?: number | number[] (0.7), l?: [item…] (the whole list of a
//              collection, or the options of a select) }
//     item:  { k, t?: text | text[] (rows), d?, v?: string[], n?: number[], e?: number[] }
// Failure (gateway → client), a JSON object:
//   { e: code, m: message (text or [index, ...args]), r: recovery, v?: stateVersion, w?: retryAfterMs }
//
// Decoding resolves addresses to zone ids and composes messages, then validates the result with
// the same closed grammar as the internal forms (validate.ts): nothing undecoded reaches the core.
import { EVENT_ID, ID, ITEM_KEY, LIMITS, MAX_OPS, MAX_TEXT_INDEX, plainTextProblem, SEMVER, TOKEN } from './grammar.js';
import type { DeltaOp, ErrorCode, ErrorResponse, EventRequest, EventResponse, MessageRef, Recovery, StaticManifest, TextValue, ZoneState, ZoneStatus } from './messages.js';
import { PROTOCOL_VERSION } from './messages.js';
import { isInt, itemProblem, zoneStateProblem } from './lean.js';
import { isRecord, type Result, type ValidationError } from './schema.js';
import { ERROR_CODES } from './codes.js';


/**
 * 0.8.1 (Sprint 10, ADR-046): the request header that carries the view token. Short (RFC 6648: no
 * "X-" prefix) and not a CORS-safelisted name, so a cross-origin request with it needs a preflight
 * the gateway never grants. 0.8.0 called it `X-Luxel-View`; the gateway refuses that name.
 */
export const VIEW_TOKEN_HEADER = 'Avt';
/** The 0.8.0 name, refused by a 0.8.1 gateway (INCOMPATIBLE → the page loads again). */
export const LEGACY_VIEW_TOKEN_HEADER = 'X-Luxel-View';
export type WireAddress = number | string;
export interface WireItem {
  k: string;
  t?: TextValue | TextValue[];
  d?: boolean;
  v?: string[];
  n?: number[];
  e?: number[];
}
export interface WireState {
  t?: TextValue;
  d?: boolean;
  s?: 'i' | 'p' | 'e' | 's';
  v?: string;
  a?: number;
  o?: string;
  n?: number | number[];
  l?: WireItem[];
}
type WireItemState = Omit<WireItem, 'k'>;
export type WireOp =
  | [WireAddress, WireState]
  | [WireAddress]
  | [WireAddress, string, WireItemState | 0]
  | [WireAddress, string, WireItemState | 0, string];
type WireInputs = (string | string[][])[];
export type WireRequest = [string, string, number, string, number, string, WireInputs] | [string, string, number, string, number, string, WireInputs, string];
export type WireSuccess = [number, WireOp[]] | [number, WireOp[], { t?: string; n?: string; r?: 1 }];
export interface WireError {
  e: ErrorCode;
  m: TextValue;
  r: Recovery;
  v?: number;
  w?: number;
}

const STATUS: Record<string, ZoneStatus> = { i: 'idle', p: 'processing', e: 'error', s: 'success' };
const STATUS_CODE: Record<ZoneStatus, 'i' | 'p' | 'e' | 's'> = { idle: 'i', processing: 'p', error: 'e', success: 's' };

const bad = <T>(path: string, message: string): Result<T> => ({ ok: false, errors: [{ path, message }] });

/* ------------------------------------------------------------------ */
/* Messages                                                            */
/* ------------------------------------------------------------------ */

/**
 * Composes a message: the template's {n} replaced by args[n]. The result is plain text. Every
 * argument must be used and every placeholder must have its argument (Sprint 7: checked without
 * counting, so the browser does no arithmetic here either).
 */
export function composeMessage(templates: readonly string[] | undefined, ref: unknown, path = '$'): Result<string> {
  if (!Array.isArray(ref) || ref.length < 1 || !isInt(ref[0], 0, MAX_TEXT_INDEX)) return bad(path, globalThis.__LUXEL_TERSE__ ? '' : 'message');
  const form = templates?.[ref[0]];
  if (form === undefined) return bad(path, globalThis.__LUXEL_TERSE__ ? '' : `no message ${ref[0]}`);
  const args = ref.slice(1);
  for (const [i, arg] of args.entries()) {
    if (typeof arg !== 'string') return bad(`${path}[${i}]`, globalThis.__LUXEL_TERSE__ ? '' : 'string');
    // Sprint 11 (SEC-FUZZ-DIFF): placeholders are {0}..{9}; an 11th argument has none ("{10}" is text).
    const problem = plainTextProblem(arg, 512) ?? (i < 10 && form.includes(`{${i}}`) ? null : globalThis.__LUXEL_TERSE__ ? '!' : 'argument not in the message');
    if (problem) return bad(`${path}[${i}]`, problem);
  }
  let missing = false;
  // biome-ignore lint/complexity/noCommaOperator: the smallest form; this code ships in the core module (byte budget).
  // biome-ignore lint/suspicious/noAssignInExpressions: same reason: it marks a missing argument while replacing.
  const text = form.replace(/\{(\d)\}/g, (_m, n: string) => args[n as unknown as number] ?? ((missing = true), ''));
  // Pieces that are plain text alone could still form markup together ("<" + "b>"): checked again.
  const problem = missing ? (globalThis.__LUXEL_TERSE__ ? '!' : 'missing argument') : plainTextProblem(text);
  return problem ? bad(path, globalThis.__LUXEL_TERSE__ ? '' : `composed message ${problem}`) : { ok: true, value: text };
}

function decodeText(templates: readonly string[] | undefined, value: unknown, path: string): Result<string> {
  if (typeof value === 'string') return { ok: true, value };
  return composeMessage(templates, value, path);
}

/* ------------------------------------------------------------------ */
/* Request                                                             */
/* ------------------------------------------------------------------ */

/** The part of a request that is read before the view is known (to find its manifest). */
export interface RequestHead {
  vsa: string;
  viewId: string;
  body: unknown[];
}

/**
 * First step on the gateway: the version and the view. A JSON object (the 0.5 and earlier
 * EventRequest) is reported as `legacy` so the gateway can answer INCOMPATIBLE in the format the
 * old client reads.
 */
export function readRequestHead(value: unknown): Result<RequestHead> | { ok: false; legacy: true; vsa: string | null; errors: ValidationError[] } {
  if (isRecord(value)) {
    const vsa = typeof value['vsa'] === 'string' && SEMVER.test(value['vsa']) ? value['vsa'] : null;
    return { ok: false, legacy: true, vsa, errors: [{ path: '$', message: 'not a 0.6 request (an object)' }] };
  }
  // 5..8: a read is 5–6 elements (0.9); a 0.7 request (one element more) still reaches the version
  // check and gets INCOMPATIBLE.
  if (!Array.isArray(value) || value.length < 5 || value.length > 8) return bad('$', 'a request is [vsa, viewId, event, eventId?, stateVersion, inputs, param?]');
  const [vsa, viewId] = value;
  if (typeof vsa !== 'string' || !SEMVER.test(vsa)) return bad('$[0]', 'must be a version x.y.z');
  if (typeof viewId !== 'string' || !ID.test(viewId)) return bad('$[1]', 'must be a view id');
  return { ok: true, value: { vsa, viewId, body: value } };
}

/**
 * Second step on the gateway: the event against the view's manifest (index, fields, param). 0.8:
 * the view token comes from the `Avt` request header (`viewToken`, 0.8.1), never from the body or
 * the URL.
 */
export function decodeEventRequest(head: RequestHead, manifest: Pick<StaticManifest, 'viewId' | 'events' | 'zones'>, viewToken: unknown): Result<EventRequest> {
  if (manifest.viewId !== head.viewId) return bad('$[1]', 'manifest of another view');
  const event = head.body[2];
  if (!isInt(event, 0, LIMITS.maxEvents - 1)) return bad('$[2]', 'must be an event index');
  const decl = manifest.events[event];
  if (!decl) return bad('$[2]', 'no such event in this view');
  // 0.9 (ADR-050): the manifest says which shape the body has. A read has no event id: every
  // later element moves one place left, and the error paths below name the real positions.
  const read = decl.read === true;
  const at = (i: number) => `$[${read ? i - 1 : i}]`;
  const body = read ? [head.body[0], head.body[1], head.body[2], undefined, ...head.body.slice(3)] : head.body;
  const [, , , eventId, stateVersion, inputs, param] = body;
  if (head.body.length > (read ? 6 : 7) || head.body.length < (read ? 5 : 6)) return bad('$', read ? 'a request is [vsa, viewId, event, stateVersion, inputs, param?] for a read' : 'a request is [vsa, viewId, event, eventId, stateVersion, inputs, param?] for a write');
  if (!read && (typeof eventId !== 'string' || !EVENT_ID.test(eventId))) return bad('$[3]', 'must be an event id ([A-Za-z0-9_-]{16,64})');
  if (!isInt(stateVersion)) return bad(at(4), 'must be a state version');
  if (typeof viewToken !== 'string' || !TOKEN.test(viewToken)) return bad(VIEW_TOKEN_HEADER, 'must be a token');
  if (!Array.isArray(inputs) || inputs.length !== decl.fields.length) return bad(at(5), `must hold the event's ${decl.fields.length} input(s)`);
  const payload: Record<string, string | string[][]> = {};
  for (const [i, field] of decl.fields.entries()) {
    const value = inputs[i];
    const zone = manifest.zones.find((z) => z.zoneId === field.name);
    if (field.type === 'rows') {
      const rows = decodeRows(value, zone, `${at(5)}[${i}]`);
      if (!rows.ok) return rows;
      payload[field.name] = rows.value;
      continue;
    }
    if (typeof value !== 'string') return bad(`${at(5)}[${i}]`, 'an input is a string');
    const max = Math.min(LIMITS.maxInputLength, zone?.input?.maxLength ?? LIMITS.maxInputLength);
    const problem = plainTextProblem(value, max);
    if (problem) return bad(`${at(5)}[${i}]`, problem);
    payload[field.name] = value;
  }
  if (decl.param) {
    if (typeof param !== 'string' || !ITEM_KEY.test(param)) return bad(at(6), 'must be an item key');
  } else if (body.length === 7) {
    return bad(at(6), 'this event takes no parameter');
  }
  return {
    ok: true,
    value: {
      vsa: head.vsa,
      type: 'EventRequest',
      viewId: head.viewId,
      ...(read ? {} : { eventId: eventId as string }),
      event: decl.event,
      stateVersion,
      viewToken,
      payload,
      ...(decl.param ? { param: param as string } : {}),
    },
  };
}

/**
 * 0.7: the rows of a `rows` field, against the row template of its collection zone: at most
 * maxItems rows, each [key, ...one value per input slot], keys unique and well-formed, every value
 * bounded plain text. Depth is fixed (an array of arrays of strings): nothing deeper is accepted.
 */
function decodeRows(value: unknown, zone: Pick<StaticManifest['zones'][number], 'collection'> | undefined, path: string): Result<string[][]> {
  const row = zone?.collection?.row;
  if (!row || !Array.isArray(value) || value.length > (zone?.collection?.maxItems ?? 0)) return bad(path, 'rows of a row collection, at most maxItems');
  const keys = new Set<string>();
  for (const [r, cells] of value.entries()) {
    if (!Array.isArray(cells) || cells.length !== row.inputs.length + 1) return bad(`${path}[${r}]`, `a row is [key, ...${row.inputs.length} value(s)]`);
    const [key, ...values] = cells as unknown[];
    if (typeof key !== 'string' || !ITEM_KEY.test(key) || keys.has(key)) return bad(`${path}[${r}][0]`, 'a unique item key');
    keys.add(key);
    for (const [c, cell] of values.entries()) {
      const problem = typeof cell === 'string' ? plainTextProblem(cell, row.inputs[c]?.maxLength ?? LIMITS.maxInputLength) : 'string';
      if (problem) return bad(`${path}[${r}][${c + 1}]`, problem);
    }
  }
  return { ok: true, value: value as string[][] };
}

/**
 * Client side: the compact request BODY for one event (index and field order from the manifest).
 * 0.8: the view token is not in it; the transport sends it in the `Avt` header (0.8.1).
 */
export function encodeEventRequest(
  manifest: Pick<StaticManifest, 'viewId' | 'events'>,
  request: { event: string; eventId?: string; stateVersion: number; payload: Record<string, string | string[][]>; param?: string },
): string {
  const index = manifest.events.findIndex((e) => e.event === request.event);
  const decl = manifest.events[index];
  if (!decl) throw new Error(`no event ${request.event}`);
  const inputs = decl.fields.map((f) => request.payload[f.name] ?? '');
  // 0.9 (ADR-050): a read carries no event id.
  const body: unknown[] = [PROTOCOL_VERSION, manifest.viewId, index, ...(decl.read ? [] : [request.eventId]), request.stateVersion, inputs];
  if (decl.param && request.param !== undefined) body.push(request.param);
  return JSON.stringify(body);
}

/* ------------------------------------------------------------------ */
/* Responses                                                           */
/* ------------------------------------------------------------------ */

/** What the gateway encodes: zone-level ops whose texts may be compiled messages. */
export type SourceItemState = { text?: TextValue | TextValue[]; disabled?: boolean; values?: string[]; numbers?: number[]; enums?: number[] };
export type SourceItem = SourceItemState & { key: string };
export type SourceState = Omit<ZoneState, 'text' | 'items'> & { text?: TextValue; items?: SourceItem[] };
export type SourceOp =
  | { op: 'set'; zoneId: string; state: SourceState }
  | { op: 'clear'; zoneId: string }
  | { op: 'item'; zoneId: string; key: string; state: SourceItemState }
  | { op: 'insert'; zoneId: string; key: string; state: SourceItemState; after: string }
  | { op: 'remove'; zoneId: string; key: string }
  | { op: 'move'; zoneId: string; key: string; after: string };

function encodeItem(item: SourceItemState): WireItemState {
  const out: WireItemState = {};
  if (item.text !== undefined) out.t = item.text;
  if (item.disabled !== undefined) out.d = item.disabled;
  if (item.values !== undefined) out.v = item.values;
  if (item.numbers !== undefined) out.n = item.numbers;
  if (item.enums !== undefined) out.e = item.enums;
  return out;
}

function encodeState(state: SourceState): WireState {
  const out: WireState = {};
  if (state.text !== undefined) out.t = state.text;
  if (state.disabled !== undefined) out.d = state.disabled;
  if (state.status !== undefined) out.s = STATUS_CODE[state.status];
  if (state.value !== undefined) out.v = state.value;
  if (state.amountCents !== undefined) out.a = state.amountCents;
  if (state.overlay !== undefined) out.o = state.overlay;
  if (state.number !== undefined) out.n = state.number;
  if (state.items !== undefined) out.l = state.items.map(({ key, ...rest }) => ({ k: key, ...encodeItem(rest) }));
  return out;
}

/**
 * Gateway side: the compact success answer. `addresses` (the manifest's) switches to index
 * addressing; without it zones are addressed by path.
 */
export function encodeEventResponse(
  response: { stateVersion: number; ops: readonly SourceOp[]; viewToken?: string; navigate?: string; replayed?: boolean },
  addresses?: readonly string[],
): string {
  const index = addresses ? new Map(addresses.map((z, i) => [z, i])) : null;
  const address = (zoneId: string): WireAddress => {
    if (!index) return zoneId;
    const i = index.get(zoneId);
    if (i === undefined) throw new Error(`zone ${zoneId} has no address in this view`);
    return i;
  };
  const ops: WireOp[] = response.ops.map((op) => {
    const a = address(op.zoneId);
    switch (op.op) {
      case 'clear':
        return [a];
      case 'item':
        return [a, op.key, encodeItem(op.state)];
      case 'remove':
        return [a, op.key, 0];
      case 'insert':
        return [a, op.key, encodeItem(op.state), op.after];
      case 'move':
        return [a, op.key, 0, op.after];
      default:
        return [a, encodeState(op.state)];
    }
  });
  const extras: { t?: string; n?: string; r?: 1 } = {};
  if (response.viewToken) extras.t = response.viewToken;
  if (response.navigate) extras.n = response.navigate;
  if (response.replayed) extras.r = 1;
  return JSON.stringify(Object.keys(extras).length ? [response.stateVersion, ops, extras] : [response.stateVersion, ops]);
}

/** Gateway side: the compact failure answer (0.7: the message may be a compiled message ref). */
export function encodeErrorResponse(error: { code: ErrorCode; message: TextValue; recovery: Recovery; stateVersion?: number; retryAfterMs?: number }): string {
  return JSON.stringify({
    e: error.code,
    m: error.message,
    r: error.recovery,
    ...(error.stateVersion === undefined ? {} : { v: error.stateVersion }),
    ...(error.retryAfterMs === undefined ? {} : { w: error.retryAfterMs }),
  });
}

/** What the client needs from its manifest to decode an answer. */
export interface WireView {
  viewId: string;
  addresses?: readonly string[];
  texts?: readonly string[];
  zones: ReadonlySet<string>;
}

// Decoding throws a ValidationError internally (fewer branches, a smaller runtime module) and
// returns a Result at the public boundary.
/**
 * Sprint 11 (ADR-037, ADR-050): the runtime's build defines `globalThis.__LUXEL_TERSE__` as true, so
 * the reasons of a refused answer fold to "" in the shipped core (it reports only "answer (HTTP n)").
 * Every refusal still happens: only `reject`'s text is affected, never a check. Everywhere else
 * (the gateway, the fixtures, the tests) the reasons stay.
 *
 * ADR-071: the same flag folds two more groups of reasons the shipped core carries and never reads:
 * those of a composed message and of `parseJson` to "", and those the lean checks (lean.ts) return,
 * which are read as "is there a problem?", to the mark "!" (never to "", which would read as no
 * problem). `plainTextProblem` keeps its reasons.
 */
declare global {
  var __LUXEL_TERSE__: boolean | undefined;
}

const reject = (path: string, message: string): never => {
  throw { path, message } satisfies ValidationError;
};
const KEYS: Record<string, keyof ZoneState> = { t: 'text', d: 'disabled', s: 'status', v: 'value', a: 'amountCents', o: 'overlay', n: 'number', l: 'items' };
const ITEM_KEYS: Record<string, string> = { k: 'key', t: 'text', d: 'disabled', v: 'values', n: 'numbers', e: 'enums' };

function decodeTextOrThrow(view: WireView, value: unknown, path: string): string {
  const text = decodeText(view.texts, value, path);
  return text.ok ? text.value : reject((text.errors[0] as ValidationError).path, (text.errors[0] as ValidationError).message);
}

/** Compact item → ItemState (keys renamed, texts composed); itemProblem / zoneStateProblem check it. */
function decodeItem(view: WireView, value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) reject(path, globalThis.__LUXEL_TERSE__ ? '' : 'object');
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const at = `${path}.${k}`;
    out[Object.hasOwn(ITEM_KEYS, k) ? (ITEM_KEYS[k] as string) : reject(at, globalThis.__LUXEL_TERSE__ ? '' : 'unknown field')] =
      // A row's texts are one text per text slot (0.7); a list of plain items has one.
      k === 't' ? (Array.isArray(v) && typeof v[0] !== 'number' ? v.map((x, i) => decodeTextOrThrow(view, x, `${at}[${i}]`)) : decodeTextOrThrow(view, v, at)) : v;
  }
  return out;
}

/** Compact state → ZoneState (keys renamed, messages composed); zoneStateProblem then checks it. */
function decodeState(view: WireView, value: unknown, path: string): ZoneState {
  if (!isRecord(value)) reject(path, globalThis.__LUXEL_TERSE__ ? '' : 'object');
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const at = `${path}.${k}`;
    const key = Object.hasOwn(KEYS, k) ? (KEYS[k] as string) : reject(at, globalThis.__LUXEL_TERSE__ ? '' : 'unknown field');
    out[key] =
      k === 't'
        ? decodeTextOrThrow(view, v, at)
        : k === 's'
          ? typeof v === 'string' && Object.hasOwn(STATUS, v)
            ? STATUS[v]
            : reject(at, globalThis.__LUXEL_TERSE__ ? '' : 'status')
          : k === 'l'
            ? (Array.isArray(v) ? v : reject(at, globalThis.__LUXEL_TERSE__ ? '' : 'list')).map((item: unknown, i: number) => decodeItem(view, item, `${at}[${i}]`))
            : v;
  }
  return out as ZoneState;
}

function decodeAddress(view: WireView, value: unknown, path: string): string {
  // An index the table has: its entry exists (no bound computed in the browser).
  if (view.addresses) return isInt(value) && view.addresses[value] !== undefined ? (view.addresses[value] as string) : reject(path, globalThis.__LUXEL_TERSE__ ? '' : 'by index');
  return typeof value === 'string' && ID.test(value) && view.zones.has(value) ? value : reject(path, globalThis.__LUXEL_TERSE__ ? '' : 'by path');
}

/** The answer to an event, decoded: a success (zone-level ops) or an error. */
export type DecodedAnswer = { kind: 'success'; response: EventResponse } | { kind: 'error'; error: ErrorResponse };

/**
 * An error answer. Sprint 7: in the browser the code is checked by its form, not against the list,
 * and the code/recovery pairing is not re-checked: the gateway enforces both before it sends
 * (gateway.ts `error`, and validateErrorResponse on its own answers), and the runtime only shows
 * the message and follows the recovery, which stays one of four. This keeps the core module within
 * its byte budget.
 */
function decodeError(view: WireView, value: Record<string, unknown>): ErrorResponse {
  for (const key of Object.keys(value)) if (!['e', 'm', 'r', 'v', 'w'].includes(key)) reject(`$.${key}`, globalThis.__LUXEL_TERSE__ ? '' : 'unknown field');
  const { e: code, m: raw, r: recovery, v: version, w: retry } = value;
  if (typeof code !== 'string' || !/^[A-Z_]{1,32}$/.test(code)) reject('$.e', globalThis.__LUXEL_TERSE__ ? '' : 'code');
  // 0.7: a message is plain text or a compiled message of the view ([index, ...args]).
  const message = decodeTextOrThrow(view, raw, '$.m');
  const problem = plainTextProblem(message, 512);
  if (problem) reject('$.m', problem);
  if (!['none', 'retry', 'refresh', 'full-sync'].includes(recovery as string)) reject('$.r', globalThis.__LUXEL_TERSE__ ? '' : 'recovery');
  if (version !== undefined && !isInt(version)) reject('$.v', globalThis.__LUXEL_TERSE__ ? '' : 'state version');
  if (retry !== undefined && !isInt(retry, 0, 3_600_000)) reject('$.w', globalThis.__LUXEL_TERSE__ ? '' : 'retry delay');
  return {
    vsa: PROTOCOL_VERSION,
    type: 'ErrorResponse',
    code: code as ErrorCode,
    message,
    recovery: recovery as Recovery,
    ...(version !== undefined ? { stateVersion: version as number } : {}),
    ...(retry !== undefined ? { retryAfterMs: retry as number } : {}),
  };
}

const problemOrThrow = (problem: string | null): void => {
  if (problem) {
    const [at, ...rest] = problem.split(' ');
    reject(at as string, rest.join(' '));
  }
};

function decodeSuccess(view: WireView, value: unknown, eventId: string): EventResponse {
  if (!Array.isArray(value) || value.length < 2 || value.length > 3) reject('$', globalThis.__LUXEL_TERSE__ ? '' : 'answer is');
  const [stateVersion, rawOps, extras] = value as unknown[];
  if (!isInt(stateVersion)) reject('$[0]', globalThis.__LUXEL_TERSE__ ? '' : 'state version');
  // 0.7.1 (Sprint 8): an empty list is "nothing changed" (a poll); the version is still checked.
  if (!Array.isArray(rawOps) || rawOps.length > MAX_OPS) reject('$[1]', globalThis.__LUXEL_TERSE__ ? '' : 'ops');
  // One op per zone (or per item), item ops never mixed with a set or clear of the same
  // collection; every state closed and valid (the internal grammar of a delta, validate.ts).
  const seen = new Set<string>();
  const itemZones = new Set<string>();
  const ops: DeltaOp[] = (rawOps as unknown[]).map((op, i) => {
    const at = `$[1][${i}]`;
    if (!Array.isArray(op) || op.length < 1 || op.length > 4) reject(at, globalThis.__LUXEL_TERSE__ ? '' : 'op');
    const raw = op as unknown[];
    const [address, key, state, after] = raw;
    const zoneId = decodeAddress(view, address, `${at}[0]`);
    let decoded: DeltaOp;
    if (raw.length === 1) decoded = { op: 'clear', zoneId };
    else if (raw.length === 2) {
      const zone = decodeState(view, key, `${at}[1]`);
      problemOrThrow(zoneStateProblem(zone, `${at}[1]`));
      decoded = { op: 'set', zoneId, state: zone };
    } else {
      if (typeof key !== 'string' || !ITEM_KEY.test(key)) reject(`${at}[1]`, globalThis.__LUXEL_TERSE__ ? '' : 'item key');
      // 0.7: 0 instead of a state removes (3 elements) or moves (4 elements) the item.
      const item = state === 0 ? null : decodeItem(view, state, `${at}[2]`);
      // Sprint 11 (SEC-FUZZ-DIFF): the op names its item; a state with a key of its own would rename
      // the item in the browser (and could duplicate a key). `k` is never part of an op's state.
      if (item?.['key'] !== undefined) reject(`${at}[2].k`, globalThis.__LUXEL_TERSE__ ? '' : 'unknown field');
      if (item) problemOrThrow(itemProblem({ key, ...item }, `${at}[2]`));
      if (raw.length === 4 && (typeof after !== 'string' || (after !== '' && !ITEM_KEY.test(after)))) reject(`${at}[3]`, globalThis.__LUXEL_TERSE__ ? '' : 'position');
      const k = key as string;
      decoded =
        raw.length === 3
          ? item
            ? { op: 'item', zoneId, key: k, state: item }
            : { op: 'remove', zoneId, key: k }
          : item
            ? { op: 'insert', zoneId, key: k, state: item, after: after as string }
            : { op: 'move', zoneId, key: k, after: after as string };
      itemZones.add(zoneId);
    }
    const id = raw.length > 2 ? `${zoneId}#${key}` : zoneId;
    if (seen.has(id)) reject('$[1]', globalThis.__LUXEL_TERSE__ ? '' : 'more than one op');
    seen.add(id);
    return decoded;
  });
  if (ops.some((op) => (op.op === 'set' || op.op === 'clear') && itemZones.has(op.zoneId))) reject('$[1]', globalThis.__LUXEL_TERSE__ ? '' : 'item ops mixed');
  let viewToken: string | undefined;
  let navigate: string | undefined;
  let replayed = false;
  if (extras !== undefined) {
    if (!isRecord(extras)) reject('$[2]', globalThis.__LUXEL_TERSE__ ? '' : 'extra');
    for (const [key, v] of Object.entries(extras as Record<string, unknown>)) {
      if (key === 't' && typeof v === 'string' && TOKEN.test(v)) viewToken = v;
      else if (key === 'n' && typeof v === 'string' && ID.test(v)) navigate = v;
      else if (key === 'r' && v === 1) replayed = true;
      else reject(`$[2].${key}`, globalThis.__LUXEL_TERSE__ ? '' : 'extra');
    }
  }
  return {
    vsa: PROTOCOL_VERSION,
    type: 'EventResponse',
    viewId: view.viewId,
    eventId,
    stateVersion: stateVersion as number,
    delta: { vsa: PROTOCOL_VERSION, type: 'Delta', viewId: view.viewId, stateVersion: stateVersion as number, ops },
    replayed,
    ...(viewToken ? { viewToken } : {}),
    ...(navigate ? { navigate } : {}),
  };
}

/** Client side: decodes and validates an answer of the gateway against the view it was sent for. */
export function decodeEventAnswer(view: WireView, value: unknown, eventId: string): Result<DecodedAnswer> {
  try {
    return { ok: true, value: isRecord(value) ? { kind: 'error', error: decodeError(view, value) } : { kind: 'success', response: decodeSuccess(view, value, eventId) } };
  } catch (error) {
    if (error instanceof Error) throw error;
    return { ok: false, errors: [error as ValidationError] };
  }
}

/** For the gateway's own check before sending: an error code/recovery pair is legal. */
export const isErrorCode = (code: string): code is ErrorCode => (ERROR_CODES as readonly string[]).includes(code);

export type { MessageRef };
