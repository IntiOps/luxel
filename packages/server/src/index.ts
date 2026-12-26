// @luxel-framework/server — the server side of a Luxel app (Sprint 6, ADR-018; Sprint 7, ADR-024/025).
//
//   defineEvent(events.transferSubmit, async (input, ctx) => ctx.set('account.balance', cents).success('paymentAuthorized', …), { lock })
//   defineLoad(views.secureTransfer, async (ctx) => ctx.snapshot(row.version, { 'account.balance': row.balanceCents }))
//
// A handler works with the server contract's names: STATE PATHS ('account.balance'), message keys
// and input field names. It never writes a zone id or an index. The compiler generates the types
// of every view (.luxel/server.ts), so an unknown path, a value of the wrong type, an unknown
// event, input or message, or a wrong number of message arguments is a TypeScript error.
//
// Built in, not optional, for every event (createViewAdapters):
//   - authorization, deny by default (Sprint 7): the event's policy from the contract (roles or
//     public) must allow the session; an event without one is refused. Every id the event carries
//     (its param, a select, a select column of a rows input) is re-checked against the session by
//     the app's scope function for its kind, inside the same transaction, before the handler runs;
//   - inputs re-validated by kind (integer, date, select key, required, rows bounds);
//   - writes: one transaction per event through the app's EventStore: the idempotency key (the
//     event id) is claimed in it, the resources the event changes are locked and their version
//     compared with the one the person saw (`lock`), the handler runs, the answer is stored, or
//     nothing happens; a duplicate event id gets the stored answer (replayed), never a second effect;
//   - reads (`effect: 'read'`: a search, a page, a recalculation): no claim, nothing stored;
//   - the changes a handler returns are translated to zone changes by the view's bindings, values
//     formatted by the host (money, dates, quantities) in the view's language (and the gateway
//     translates zones to slot indices on the wire).
//
// State versions (Sprint 7, ADR-024): a view's version is derived from the RESOURCES it shows (a
// version column per row; a shared sequence for shared resources), never a counter per view and
// user. A load reads the state and its version in one statement (`ctx.snapshot`), so the two always
// belong together; an event's `lock` reads the current version of what it changes, under lock.
import { createHash } from 'node:crypto';
import { isPromise } from 'node:util/types';
import { type ErrorCode, ITEM_KEY, LOAD_EVENT, PENDING_KINDS, plainTextProblem, type SourceItem, type SourceItemState, type SourceOp, type SourceState, type StaticManifest, type TextValue, type ZoneState } from '@luxel-framework/protocol';
import { ownEventValue, snapshotEventArray, snapshotEventData } from './event-data.js';
import { inputTextProblem } from './input-text.js';
import { replaceServedText, screenServedMessage } from './served-text.js';

export { ownEventValue, snapshotEventArray, snapshotEventData } from './event-data.js';
export { inputTextProblem } from './input-text.js';
export { screenServedMessage } from './served-text.js';

/** Sprint 11 (red team observation): an anonymous session's scope names a hash, never the session id. */
const anonymousScope = (sessionId: string): string => `anonymous:${createHash('sha256').update(`luxel-scope:${sessionId}`).digest('base64url').slice(0, 22)}`;

/** The stable identifier handlers see in every identity mode. An empty id still means no session. */
export function opaqueSessionId(id: string): string {
  return id === '' ? '' : createHash('sha256').update('luxel.session-id.v1\0').update(id).digest('base64url');
}

/* ------------------------------------------------------------------ */
/* Contract types (the compiler generates a ViewSpec per view)         */
/* ------------------------------------------------------------------ */

export interface MoneyLeaf {
  readonly type: 'money';
}
export interface TextLeaf {
  readonly type: 'text';
}
/** Sprint 7: an ISO 8601 date (yyyy-mm-dd), formatted by the host. */
export interface DateLeaf {
  readonly type: 'date';
}
/** Sprint 7: a number shown as text, formatted by the host. */
export interface QuantityLeaf {
  readonly type: 'quantity';
}
/** Sprint 7: a raw finite number for a number slot. */
export interface NumberLeaf {
  readonly type: 'number';
}
/** Sprint 7: a list of raw finite numbers for a number-list slot. */
export interface NumbersLeaf {
  readonly type: 'numbers';
}
/** Sprint 7: the options of a select. */
export interface OptionsLeaf {
  readonly type: 'options';
}
/** An item field's type: a text kind, a number, a row input's value, or the states of a status. */
export type FieldType = 'text' | 'money' | 'date' | 'quantity' | 'number' | 'value' | readonly string[];
export interface CollectionLeaf<K extends string = string, F extends Record<string, FieldType> = Record<string, FieldType>> {
  readonly type: 'collection';
  readonly key: K;
  readonly fields: F;
}
export type Leaf = MoneyLeaf | TextLeaf | DateLeaf | QuantityLeaf | NumberLeaf | NumbersLeaf | OptionsLeaf | CollectionLeaf;

export interface EventSpec {
  readonly inputs: Readonly<Record<string, unknown>>;
  /** true when the event carries an item key (an action of a collection item). */
  readonly param: boolean;
  /** Sprint 11 (ADR-050): a read (the contract's `effect: 'read'`): its handler gets a ReadContext. */
  readonly read?: true;
}

export interface ViewSpec {
  readonly state: Readonly<Record<string, Leaf>>;
  /** Message key → its arguments (one string per placeholder). */
  readonly messages: Readonly<Record<string, string[]>>;
  readonly events: Readonly<Record<string, EventSpec>>;
}

declare const SPEC: unique symbol;

/** A compiled message of view V: its key and arguments (sent as [index, ...args] on the wire). */
export interface MessageRef<V extends ViewSpec = ViewSpec> {
  readonly [SPEC]?: V;
  readonly message: keyof V['messages'] & string;
  readonly args: readonly string[];
}

type MessageKey<V extends ViewSpec> = keyof V['messages'] & string;
/**
 * Sprint 12.3 (D7): the plural messages of a view: every `<key>` whose `<key>.other` variant is
 * declared. A view typed without its message names (plain `string` keys) accepts any key.
 */
type PluralKey<V extends ViewSpec> = string extends MessageKey<V> ? string : MessageKey<V> extends infer K ? (K extends `${infer P}.other` ? P : never) : never;
type Text<V extends ViewSpec> = string | MessageRef<V>;
type StatePath<V extends ViewSpec> = keyof V['state'] & string;

/** What an item field takes. */
export type FieldValue<V extends ViewSpec, T> = T extends 'money' | 'number' | 'quantity' ? number : T extends 'date' | 'value' ? string : T extends readonly (infer S)[] ? S : Text<V>;
type ItemValue<V extends ViewSpec, F> = { readonly [f in keyof F]?: FieldValue<V, F[f]> };

/** What a path takes. */
export type ValueOf<V extends ViewSpec, L> = L extends MoneyLeaf | NumberLeaf | QuantityLeaf
  ? number
  : L extends TextLeaf
    ? Text<V>
    : L extends DateLeaf
      ? string
      : L extends NumbersLeaf
        ? readonly number[]
        : L extends OptionsLeaf
          ? ReadonlyArray<{ readonly key: string; readonly label: Text<V> }>
          : L extends CollectionLeaf<infer K, infer F>
            ? ReadonlyArray<{ readonly [k in K]: string } & ItemValue<V, F>>
            : never;

type CollectionPath<V extends ViewSpec> = { [P in StatePath<V>]: V['state'][P] extends CollectionLeaf ? P : never }[StatePath<V>];
type ItemFields<V extends ViewSpec, P extends StatePath<V>> = V['state'][P] extends CollectionLeaf<string, infer F> ? ItemValue<V, F> : never;

/** An event of view V, as the generated `events` object exposes it. */
export interface EventRef<V extends ViewSpec, E extends keyof V['events'] & string> {
  readonly view: string;
  readonly event: E;
  readonly [SPEC]?: V;
}
/** A view, as the generated `views` object exposes it. */
export interface ViewRef<V extends ViewSpec> {
  readonly view: string;
  readonly [SPEC]?: V;
}

export const eventRef = <V extends ViewSpec, E extends keyof V['events'] & string>(view: string, event: E): EventRef<V, E> => Object.freeze({ view, event });
export const viewRef = <V extends ViewSpec>(view: string): ViewRef<V> => Object.freeze({ view });

/* ------------------------------------------------------------------ */
/* Changes and handlers                                                */
/* ------------------------------------------------------------------ */

/** What a handler returns, recorded by path (serializable: stored for replays). */
export type Change =
  | { kind: 'set'; path: string; value: unknown }
  | { kind: 'item'; path: string; key: string; fields: Record<string, unknown> }
  | { kind: 'insert'; path: string; key: string; fields: Record<string, unknown>; after: string }
  | { kind: 'remove'; path: string; key: string }
  | { kind: 'move'; path: string; key: string; after: string }
  /** Sprint 12.3 (C14): the keys a collection holds after a `sync` (the handler gave the whole list). */
  | { kind: 'size'; path: string; keys: readonly string[] }
  | { kind: 'success'; message: string; args: string[] }
  | { kind: 'navigate'; view: string }
  | { kind: 'version'; version: number }
  | { kind: 'signIn'; principal: SignInPrincipal }
  | { kind: 'signOut' };

/** Sprint 10: who signs in (the session store keeps it; the page never sees it). */
export interface SignInPrincipal {
  userId: string;
  roles?: readonly string[];
  /** Shown by the app (e.g. "Valeria Quispe"); never a secret. */
  displayName?: string;
}

function snapshotPrincipal(source: unknown): SignInPrincipal {
  const userId = ownEventValue(source, 'userId');
  const roles = ownEventValue(source, 'roles');
  const displayName = ownEventValue(source, 'displayName');
  if (typeof userId !== 'string' || !userId || (displayName !== undefined && typeof displayName !== 'string')) {
    throw new Error('invalid event output: invalid sign-in principal');
  }
  const roleList = roles === undefined ? undefined : snapshotEventArray(roles, 4096, eventString);
  return Object.defineProperties({ userId }, {
    roles: { value: roleList, enumerable: roleList !== undefined },
    displayName: { value: displayName, enumerable: displayName !== undefined },
    toJSON: { value: undefined },
  });
}

function eventString(value: unknown): string {
  if (typeof value !== 'string') throw new Error('invalid event output: expected a string');
  return value;
}

function eventVersion(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('invalid event output: invalid state version');
  return value;
}

/** ADR-072: a value a read handler gave while it was still pending (a native promise), by state path. */
export interface LateValue {
  path: string;
  value: Promise<unknown>;
}
const LATE = { __proto__: null, kind: 'late' } as unknown as Change;
/**
 * ADR-073: a pending value given as a function (a load, a read). Recognised by `typeof` alone: nothing of it is
 * read. It is called ONCE, here, and only by a pass that sends its value; what it returns is a native promise of
 * the value, or the value. Its throw and its rejection become one handled rejection: whatever is refused later
 * (a limit, a kind, a client that left), it is never an unhandled rejection.
 */
type PendingFn = () => unknown;
function callPending(source: PendingFn): Promise<unknown> {
  let value: Promise<unknown>;
  try {
    const returned = Reflect.apply(source, undefined, []);
    // A native promise is taken as it is (no `then` of the author's value is called). Anything else is data:
    // copied as data, so an object with a `then` of its own is never treated as a promise.
    value = isPromise(returned) ? returned : Promise.resolve(snapshotEventData(returned));
  } catch (error) {
    value = Promise.reject(error);
  }
  promiseThen.call(value, undefined, () => undefined);
  return value;
}
/** The intrinsic `then`: a property named `then` on a handler's promise is never read. */
const promiseThen = Promise.prototype.then as <T, R>(this: Promise<T>, onFulfilled?: ((value: T) => R) | null, onRejected?: ((reason: unknown) => R) | null) => Promise<R>;

/**
 * The handler's change list, read ONCE: own data properties only, no accessor invoked. ADR-072: with `late` (a read
 * only), a `set` whose value is a native promise is taken out of the list in this same pass and collected there;
 * `isPromise` tests an internal slot, so nothing of the value is read and no `then` is called. Without `late` (a
 * write, a stored result) such a value is refused like any other value that is not data.
 */
function snapshotChanges(source: unknown, refuseSignIn: () => void, late?: LateValue[]): Change[] {
  const list = snapshotEventArray(source, 16_384, (entry): Change => {
    const own = (key: string) => ownEventValue(entry, key);
    const kind = own('kind');
    if (kind === 'set') {
      // The value is read once, here. A native promise is consumed at once (its failure never becomes an unhandled
      // rejection, whatever is refused below), with the intrinsic `then`: no `then` of the handler's value runs.
      const given = own('value');
      // ADR-073 decision 2: the same shape a load accepts. In a read the function is called here, once; a write
      // never calls it (it is refused below, as a promise is).
      const pendingFn = typeof given === 'function';
      const value = pendingFn && late ? callPending(given as PendingFn) : given;
      if (pendingFn && !late) throw new Error('invalid event output: a pending value is allowed only in a read event');
      if (!isPromise(value)) return { __proto__: null, kind, path: eventString(own('path')), value: snapshotEventData(value) } as Change;
      if (!pendingFn) promiseThen.call(value, undefined, () => undefined);
      if (!late) throw new Error('invalid event output: a pending value is allowed only in a read event');
      late.push({ path: eventString(own('path')), value });
      return LATE;
    }
    const path = () => eventString(own('path'));
    const key = () => eventString(own('key'));
    const fields = () => {
      const value = snapshotEventData(own('fields'));
      if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('invalid event output: expected item fields');
      return value as Record<string, unknown>;
    };
    switch (kind) {
      case 'item': return { __proto__: null, kind, path: path(), key: key(), fields: fields() } as Change;
      case 'insert': return { __proto__: null, kind, path: path(), key: key(), fields: fields(), after: eventString(own('after')) } as Change;
      case 'remove': return { __proto__: null, kind, path: path(), key: key() } as Change;
      case 'move': return { __proto__: null, kind, path: path(), key: key(), after: eventString(own('after')) } as Change;
      case 'size': return { __proto__: null, kind, path: path(), keys: snapshotEventArray(own('keys'), 16_384, eventString) } as Change;
      case 'success': return { __proto__: null, kind, message: eventString(own('message')), args: snapshotEventArray(own('args'), 4096, eventString) } as Change;
      case 'navigate': return { __proto__: null, kind, view: eventString(own('view')) } as Change;
      case 'version': return { __proto__: null, kind, version: eventVersion(own('version')) } as Change;
      case 'signIn':
        refuseSignIn();
        return { __proto__: null, kind, principal: snapshotPrincipal(own('principal')) } as Change;
      case 'signOut': return { __proto__: null, kind } as Change;
      default: throw new Error('invalid event output: unrecognized change kind');
    }
  });
  if (!late?.length) return list;
  const settled = list.filter((change) => change !== LATE);
  Object.defineProperty(settled, 'toJSON', { value: undefined });
  return settled;
}

function snapshotRefusal(source: unknown, stored = false): Extract<StoredResult, { ok: false }> {
  const code = ownEventValue(source, 'code');
  const version = ownEventValue(source, 'version');
  if (code === 'STATE_CONFLICT') return { __proto__: null, ok: false, code, version: eventVersion(version) } as StoredResult & { ok: false };
  if (stored && code === 'STALE_VIEW') return { __proto__: null, ok: false, code } as StoredResult & { ok: false };
  if (code !== 'VALIDATION' && code !== 'INSUFFICIENT_FUNDS' && code !== 'FORBIDDEN' && code !== 'NOT_FOUND') {
    throw new Error('invalid event output: unrecognized refusal code');
  }
  const message = ownEventValue(source, 'message');
  const text = typeof message === 'string' ? message : snapshotEventArray(message, 4096, (value) => value) as unknown[];
  if (Array.isArray(text) && (!text.length || typeof text[0] !== 'number' || !Number.isSafeInteger(text[0]) || text[0] < 0 || text.slice(1).some((value) => typeof value !== 'string'))) {
    throw new Error('invalid event output: invalid refusal message');
  }
  return { __proto__: null, ok: false, code, message: text as TextValue, version: version === undefined ? undefined : eventVersion(version) } as StoredResult & { ok: false };
}

const CHANGES = Symbol('luxel.changes');
const REJECTION = Symbol('luxel.rejection');
const SNAPSHOT = Symbol('luxel.snapshot');

export interface Changes<V extends ViewSpec> {
  /**
   * The new value of a state path; every zone bound to it changes.
   * 0.3.0 (ADR-072), in a READ only: the value may be a promise of it. The answer is sent without waiting; the zones
   * bound to the path are shown as pending and get the value when it settles, in the same response. The promise runs
   * outside the handler's transaction (use `ctx.signal` to stop its work when nobody waits). A write refuses it.
   * 0.4.0 (ADR-073): the pending value may also be a function that returns the value or a promise of it, the
   * shape a load takes; it is called once, when the answer is built.
   */
  set<P extends StatePath<V>>(path: P, value: ValueOf<V, V['state'][P]> | Promise<ValueOf<V, V['state'][P]>> | Pending<ValueOf<V, V['state'][P]>>): Changes<V>;
  /** One item of a collection, by key (only the fields given). */
  item<P extends CollectionPath<V>>(path: P, key: string, fields: ItemFields<V, P>): Changes<V>;
  /** Sprint 7: a new item, right after the item `after` ("" = first). */
  insert<P extends CollectionPath<V>>(path: P, key: string, fields: ItemFields<V, P>, after: string): Changes<V>;
  /** Sprint 7: removes one item. */
  remove<P extends CollectionPath<V>>(path: P, key: string): Changes<V>;
  /** Sprint 7: moves one item right after the item `after` ("" = first). */
  move<P extends CollectionPath<V>>(path: P, key: string, after: string): Changes<V>;
  /**
   * Sprint 9 (versioned collections, tombstones; ADR-043): brings a collection the page showed at
   * version `seen` (its keys in order, `before`) to what it is now (`now`: each item with its key,
   * the version of its row and its fields). A key gone is removed (a deletion or an annulment); a
   * key kept whose version is above `seen` is replaced whole (a correction by key); a new key is
   * inserted where it goes; a kept key whose place changed is moved. Exact for every older version:
   * the server computes `before` at `seen`; the browser computes nothing.
   */
  sync<P extends CollectionPath<V>>(path: P, before: readonly string[], now: readonly VersionedItem<ItemFields<V, P>>[], seen: number): Changes<V>;
  /** The message the action's status zone shows. Without one, the status zone is cleared. */
  success<K extends MessageKey<V>>(message: K, ...args: V['messages'][K]): Changes<V>;
  /** Ask the page to load another view next. */
  navigate(view: string): Changes<V>;
  /**
   * Sprint 10: sign this user in after the answer. The framework opens a NEW session (new id, new
   * CSRF token), drops the one the request carried (no session fixation) and sets the HttpOnly
   * cookie; the handler never sees or writes a cookie. Typical: `ctx.signIn({ userId, roles })
   * .navigate('home')` in the login event, after checking the credentials on the server.
   */
  signIn(principal: SignInPrincipal): Changes<V>;
  /**
   * Sprint 10: end this session after the answer (every node, with a shared store) and clear its
   * cookie. Typical: `ctx.signOut().navigate('login')`.
   */
  signOut(): Changes<V>;
  /**
   * Sprint 7: the view's version after this answer, when the handler read it with the state it
   * returns (e.g. the highest row version of a new page). Otherwise: the locked version after a
   * write, or the version the person sent for a read.
   */
  version(version: number): Changes<V>;
  readonly [CHANGES]: Change[];
}

/** An item of a versioned collection: its key, the version of the row behind it, its fields. */
export interface VersionedItem<F> {
  key: string;
  version: number;
  fields: F;
}

export type KeyedOp<F> =
  | { op: 'remove'; key: string }
  | { op: 'item'; key: string; fields: F }
  | { op: 'insert'; key: string; fields: F; after: string }
  | { op: 'move'; key: string; after: string };

/**
 * The operations that turn the list `before` (keys, in order, as the page showed them at `seen`)
 * into `now` (Sprint 9, ADR-043). Applied in order by the browser's collection module, they give
 * exactly `now`: removals first, then each item of `now` in order is placed after its predecessor
 * (inserted if new, moved if it was elsewhere, replaced if its version is above `seen`).
 */
export function keyedDelta<F>(before: readonly string[], now: readonly VersionedItem<F>[], seen: number): KeyedOp<F>[] {
  const keys = new Set<string>();
  for (const item of now) {
    if (keys.has(item.key)) throw new Error(`keyedDelta: duplicate key ${item.key}`);
    keys.add(item.key);
  }
  const ops: KeyedOp<F>[] = [];
  const order: string[] = [];
  for (const key of before) {
    if (keys.has(key)) order.push(key);
    else ops.push({ op: 'remove', key });
  }
  const had = new Set(order);
  // `order` is what the page holds after the removals; walk `now` and fix each position in turn.
  let at = 0;
  now.forEach((item, i) => {
    const after = i === 0 ? '' : (now[i - 1] as VersionedItem<F>).key;
    if (!had.has(item.key)) {
      ops.push({ op: 'insert', key: item.key, fields: item.fields, after });
      order.splice(at, 0, item.key);
    } else {
      if (order[at] !== item.key) {
        ops.push({ op: 'move', key: item.key, after });
        order.splice(order.indexOf(item.key), 1);
        order.splice(at, 0, item.key);
      }
      if (item.version > seen) ops.push({ op: 'item', key: item.key, fields: item.fields });
    }
    at += 1;
  });
  return ops;
}

/** Business refusals a handler may return; the protocol's other codes are the framework's. */
export type RejectCode = 'VALIDATION' | 'INSUFFICIENT_FUNDS' | 'FORBIDDEN' | 'NOT_FOUND';
export interface Rejection {
  readonly [REJECTION]: { code: RejectCode; message: TextValue };
}

/** A load's answer (Sprint 7): the state and the version it was read with, from one statement. */
export interface Snapshot<V extends ViewSpec> {
  readonly [SNAPSHOT]: { version: number; values: CompleteOrPending<V>; fill?: FillValues<V> };
}

export interface Session {
  /** An opaque identifier derived from the session in every identity mode. */
  readonly id: string;
  readonly userId: string | null;
  /** Sprint 7: the roles the session holds (the policies of the contract's events name them). */
  readonly roles?: readonly string[];
  /** Sprint 12.3 (D7): the name the sign-in gave (`ctx.signIn({ displayName })`), if any. Text to show, not an identity. */
  readonly displayName?: string;
  /**
   * Sprint 13.5 (ADR-065, luxel-host under `identity.mode: "gateway-jwt"`): the verified gateway token of the request
   * being served: `subject`, `email` (when the token has one), the raw `token` (to call the app's own backends with
   * it) and every verified claim. Absent without a valid token. Never put the token in a state value, a page, a URL
   * or a log.
   */
  readonly identity?: RequestIdentity;
}

/** Sprint 13.5 (ADR-065): the verified token of the request (structural copy of @luxel-framework/gateway's type). */
export interface RequestIdentity {
  readonly subject: string;
  readonly email?: string;
  readonly token: string;
  readonly claims: Readonly<Record<string, unknown>>;
}

/** S1m (ADR-065 §18): the separate guard against storing or replaying a JWT-shaped result. */
const JWT_SHAPE = /eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/;

/**
 * Whether a text holds the requesting user's whole gateway JWT or its signature.
 * Both packages select the signature locally to keep screening private to their respective implementations.
 */
function holdsCredential(text: string, token: string): boolean {
  const [, , signature] = token.split('.');
  if (token.length >= 16 && text.includes(token)) return true;
  return signature !== undefined && signature.length >= 16 && text.includes(signature);
}

/** A screen refused the result. A replay or a write without a rollback guarantee may have saved app data. */
class ResponseRefused extends Error {
  constructor(readonly mayHaveWritten: boolean, message = 'the event response was refused') {
    super(message);
    this.name = 'ResponseRefused';
  }
}

class InvalidOutputKey extends Error {
  readonly invalidEventOutput = true;

  constructor(readonly code: 'LUXEL-E070' | 'LUXEL-E071', message: string) {
    super(message);
  }
}

export function isResponseRefused(failure: unknown): boolean {
  // `instanceof` reads the prototype chain, which throws for a revoked Proxy thrown by app code; a throw here would
  // leave the request unanswered, so anything that cannot be inspected is not a refusal (the generic path answers it).
  try {
    return failure instanceof ResponseRefused;
  } catch {
    return false;
  }
}

/** Sprint 13.5 (ADR-065): a session copy for a handler, with the request's identity when it has one (not enumerable). */
export function withRequestIdentity<S extends object>(copy: S, identity: RequestIdentity | undefined): S {
  if (identity !== undefined) Object.defineProperty(copy, 'identity', { value: identity, enumerable: false });
  return copy;
}

interface ContextBase<V extends ViewSpec, Tx> {
  readonly session: Session;
  /** The store's transaction (a write) or connection (a read or a load). */
  readonly tx: Tx;
  /** The page's language (Sprint 7), for anything language-dependent the handler chooses. */
  readonly lang: string;
  /** A message of this view, to use as a text value. */
  message<K extends MessageKey<V>>(message: K, ...args: V['messages'][K]): MessageRef<V>;
  /**
   * Sprint 7: a plural message: the variant `<key>.<category>` that the page's language selects for
   * `count` (Intl.PluralRules: zero, one, two, few, many, other), falling back to `<key>.other`.
   * The server chooses; the browser only fills the template.
   */
  plural(key: PluralKey<V>, count: number, ...args: string[]): MessageRef<V>;
}

/** Inputs as a handler gets them: strings, and (Sprint 7) rows as keyed objects. */
export type Inputs = Readonly<Record<string, string | ReadonlyArray<Readonly<Record<string, string>>>>>;

export interface EventContext<V extends ViewSpec, E extends keyof V['events'] & string, Tx = unknown> extends ContextBase<V, Tx>, Changes<V> {
  readonly eventId: string;
  /** The version the person saw (what `lock` is compared with). */
  readonly seen: number;
  /**
   * Sprint 11 (ADR-049): true when the account this sign-in names has spent its login limit and the
   * static view's accountLimit is "handler": ask for a second factor or a CAPTCHA before signing in.
   */
  readonly throttled?: boolean;
  /** The item key, for an event of a collection item. */
  readonly param: V['events'][E]['param'] extends true ? string : undefined;
  /** The scoped parameter. For a 'subject' write it also matches the locked selection. */
  readonly target: V['events'][E]['param'] extends true ? string : undefined;
  /** A refusal; the message may be a message of the view (keys and arguments, never a phrase: i18n). */
  reject(code: RejectCode, message: string | MessageRef<V>): Rejection;
}

/**
 * Sprint 11 (ADR-050): the context of a READ (`effect: 'read'`: a search, a page, a recalculation).
 * No event id: a read has no effect to deduplicate. `tx` is the store's read-only connection (an
 * EventStore that can, runs it in a READ ONLY transaction: a write fails and changes nothing).
 * It can change what the page shows (`set`, `insert`…), never stored data. `luxel build` refuses a
 * read handler that writes (LUXEL-E055).
 */
export type ReadContext<V extends ViewSpec, E extends keyof V['events'] & string, Tx = unknown> = Omit<EventContext<V, E, Tx>, 'eventId'> & {
  /**
   * 0.3.0 (ADR-072): aborts when this read's answer is no longer wanted: the client left (a newer read, a write,
   * the page closed, its timeout), a part was refused, or a limit passed. Pass it to a slow source of a pending value.
   */
  readonly signal: AbortSignal;
};

/** The handler's context: a ReadContext for a read, an EventContext for a write. */
export type HandlerContext<V extends ViewSpec, E extends keyof V['events'] & string, Tx = unknown> = V['events'][E] extends { read: true } ? ReadContext<V, E, Tx> : EventContext<V, E, Tx>;

/**
 * Sprint 11 (SEC-STATIC-REVIEW, ADR-049): the context of a STATIC view's load. It runs once, at
 * start-up, and what it returns is shown to everyone: there is no session (no user, roles or
 * scopes). Reading `ctx.session` throws; `luxel build` refuses a static load that reads it (LUXEL-E056).
 */
export type StaticLoadContext<V extends ViewSpec, Tx = unknown> = Omit<LoadContext<V, Tx>, 'session'>;

export interface LoadContext<V extends ViewSpec, Tx = unknown> extends ContextBase<V, Tx> {
  /** The state and the version read with it, in the same statement (Sprint 7). */
  snapshot(version: number, values: CompleteOrPending<V>, fill?: FillValues<V>): Snapshot<V>;
  /**
   * 0.4.0 (ADR-073): the signal a read has. It aborts when the answer a pending value of this load was called for
   * is no longer wanted. Pass it to the slow source of a pending value; a load without one never needs it.
   */
  readonly signal: AbortSignal;
}
/**
 * The values of a load, settled: each path with its value, none a function. A value read back from an object
 * of this type is the value itself (0.5.0: as in 0.3.1; `0.4.0` and `0.4.1` also admitted a pending function
 * here, which is what `CompleteOrPending` names).
 */
export type LoadValues<V extends ViewSpec> = { readonly [P in StatePath<V>]?: ValueOf<V, V['state'][P]> };
/**
 * What a load gives (to `ctx.snapshot`, or as its plain result): the values of `LoadValues`, where a value may
 * instead be given as a pending function (ADR-073). Every `LoadValues` is a `CompleteOrPending`. The screen API has the same
 * name for the same thing (`CompleteOrPending<S, M>` of `@luxel-framework/server/screen`).
 */
export type CompleteOrPending<V extends ViewSpec> = { readonly [P in StatePath<V>]?: ValueOf<V, V['state'][P]> | Pending<ValueOf<V, V['state'][P]>> };
/**
 * 0.4.0 (ADR-073): a pending value, as a function with no parameters that returns the value or a promise of it.
 * In a load the page is sent without calling it: the zones bound to the path are painted empty and get the value
 * in one automatic read that follows the page (text, money and collection values only; never in a static view).
 * The function runs outside the load's transaction: it uses its own connection, and `ctx.signal` to stop.
 */
export type Pending<T> = () => T | Promise<T>;
/** Data only the page shows and nothing updates (Sprint 7): the options every row select lists. */
export type FillValues<V extends ViewSpec> = { readonly [P in StatePath<V>]?: V['state'][P] extends OptionsLeaf ? ValueOf<V, V['state'][P]> : never };

/** The current version of what an event changes, read under lock in the event's transaction. */
export type LockFn = (ctx: { session: Session; tx: unknown; param: string | undefined; input: Inputs; seen: number }) => Promise<Locked>;
/**
 * What a lock reads: the current version, or (for "not-newer") the current version and `max`, the
 * highest version ever issued (e.g. the shared sequence's last value): a version above it was never
 * seen by anyone and is a conflict.
 */
export type Locked = number | { version: number; max: number };

export interface EventDefinition {
  readonly kind: 'event';
  readonly view: string;
  readonly event: string;
  readonly handler: (input: Inputs, ctx: EventContext<ViewSpec, string, unknown>) => Promise<Changes<ViewSpec> | Rejection>;
  /** Extra checks beyond the contract's policy (it can only refuse more, never allow more). */
  readonly authorize?: (ctx: { session: Session; param: string | undefined }) => boolean | Promise<boolean>;
  readonly lock?: LockFn;
  readonly compare?: 'equal' | 'not-newer';
}
export interface LoadDefinition {
  readonly kind: 'load';
  readonly view: string;
  readonly load: (ctx: LoadContext<ViewSpec, unknown>) => Promise<CompleteOrPending<ViewSpec> | Snapshot<ViewSpec>>;
}
export type WriteTarget = 'subject' | 'select' | 'own';
export type SubjectResolver<Tx = unknown> = (ctx: { readonly session: Session; readonly tx: Tx }) => string | null | Promise<string | null>;
export interface SubjectDefinition {
  readonly kind: 'subject';
  readonly view: string;
  readonly resource: string;
  readonly resolve: SubjectResolver;
}
export type Definition = EventDefinition | LoadDefinition | SubjectDefinition;

/** Server-only resolver for a .view.tsx contract's declared subject kind. */
export function defineSubject<V extends ViewSpec, Tx = unknown>(view: ViewRef<V>, resource: string, resolve: SubjectResolver<Tx>): SubjectDefinition {
  return { kind: 'subject', view: view.view, resource, resolve: resolve as SubjectResolver };
}

export interface EventOptions<Tx> {
  authorize?: (ctx: { session: Session; param: string | undefined }) => boolean | Promise<boolean>;
  /**
   * Sprint 7: the version of the resources this event changes, read under lock in its transaction
   * (e.g. `SELECT version … FOR UPDATE`). When it is above the version the person saw, the event
   * is refused with STATE_CONFLICT and nothing changes. P4 (ADR-068): it runs inside the view's lock scope; without
   * it, the write is compared with the view's own version (its load, in the event's transaction).
   */
  lock?: (ctx: { session: Session; tx: Tx; param: string | undefined; input: Inputs; seen: number }) => Promise<Locked>;
  /**
   * How the locked version is compared with the one the person saw. "equal" (default): the view
   * shows exactly this resource, so any other version is a conflict. "not-newer": the view's version
   * is the highest of several resources (a page of rows), so the locked row may be older than it; it
   * must not be newer. With "not-newer" the lock also returns `max`, the highest version ever issued,
   * and a claimed version above it is refused.
   */
  compare?: 'equal' | 'not-newer';
}

export function defineEvent<V extends ViewSpec, E extends keyof V['events'] & string, Tx = unknown>(
  ref: EventRef<V, E>,
  handler: (input: V['events'][E]['inputs'], ctx: HandlerContext<V, E, Tx>) => Promise<Changes<V> | Rejection>,
  options: EventOptions<Tx> = {},
): EventDefinition {
  return Object.freeze({
    kind: 'event',
    view: ref.view,
    event: ref.event,
    handler: handler as unknown as EventDefinition['handler'],
    ...(options.authorize ? { authorize: options.authorize } : {}),
    ...(options.lock ? { lock: options.lock as unknown as LockFn } : {}),
    ...(options.compare ? { compare: options.compare } : {}),
  });
}

export function defineLoad<V extends ViewSpec, Tx = unknown>(ref: ViewRef<V>, load: (ctx: V extends { static: true } ? StaticLoadContext<V, Tx> : LoadContext<V, Tx>) => Promise<CompleteOrPending<V> | Snapshot<V>>): LoadDefinition {
  return Object.freeze({ kind: 'load', view: ref.view, load: load as unknown as LoadDefinition['load'] });
}

/**
 * Sprint 12.3 (C14): a collection with more items than its zone declares (the manifest's `maxItems`).
 * The request is refused whole (a server error, never a shortened list: which rows to drop is a
 * decision about data); luxel-host logs the message, which names the collection, the count, the bound
 * and the fix. `path` is the state path, where the adapter knows it.
 */
export class CollectionBoundError extends Error {
  readonly code = 'LUXEL-E029';
  constructor(
    readonly viewId: string,
    readonly zoneId: string,
    readonly count: number,
    readonly maxItems: number,
    readonly path?: string,
  ) {
    super(
      `LUXEL-E029 (collection-without-limit): view ${viewId}: ${path === undefined ? '' : `"${path}": `}collection "${zoneId}" has ${count} items; it allows at most ${maxItems} (maxItems). ` +
        `Return at most ${maxItems} items and paginate on the server, or raise the bound where it is declared: maxItems on <Collection>, or collection({ …, page: false, maxItems }) for a short, fixed list.`,
    );
    this.name = 'CollectionBoundError';
  }
}

/** The declared bound of each collection zone of a view. */
const boundsOf = (manifest: StaticManifest) => new Map(manifest.zones.flatMap((z) => (z.collection ? [[z.zoneId, z.collection.maxItems] as const] : [])));

/**
 * THE rule (one place, every adapter): a state never leaves the server with a collection over its
 * declared bound. The gateway calls it on every state it is about to send or fill a page with,
 * whoever wrote the adapter (defineLoad, a screen, or a hand-written one in `bindings.views`).
 */
export function stateWithinBounds(manifest: StaticManifest, zones: Readonly<Record<string, { items?: readonly unknown[] } | undefined>>): void {
  for (const [zoneId, max] of boundsOf(manifest)) {
    const count = zones[zoneId]?.items?.length ?? 0;
    if (count > max) throw new CollectionBoundError(manifest.viewId, zoneId, count, max);
  }
}

/** One step of an answer, as far as a collection's size goes. */
export type BoundStep =
  | { zoneId: string; kind: 'whole'; keys: readonly string[] }
  | { zoneId: string; kind: 'insert' | 'remove'; key: string };

/** What an answer does to a collection it did not give whole: the keys it leaves inserted and removed. */
export type PendingKeys = Map<string, { inserted: Set<string>; removed: Set<string> }>;

/**
 * The same rule for an event's answer, step by step. Per collection, the keys the list holds as far
 * as the server knows: all of them when the list is KNOWN, and then every insert and remove applies
 * to that known list and the count is exact. A list is known when the answer gives it whole (`set`,
 * `sync`), or when the event carried it (`held`: the rows of a row collection with inputs, sent by the
 * browser as the event's rows input and already limited to maxItems by the decoder). For a list that
 * is not known, only the inserted keys are counted (the least the page's list holds), and the function
 * returns what the answer inserts into and removes from it: the caller settles those against the
 * view's state after the event (`answerMatchesState`).
 */
export function stepsWithinBounds(
  manifest: StaticManifest,
  steps: Iterable<BoundStep>,
  options: { held?: ReadonlyMap<string, readonly string[]>; pathOf?: (zoneId: string) => string | undefined } = {},
): PendingKeys {
  const bounds = boundsOf(manifest);
  const keysOf = new Map<string, Set<string>>();
  const known = new Set<string>();
  const pending: PendingKeys = new Map();
  for (const [zoneId, keys] of options.held ?? []) {
    keysOf.set(zoneId, new Set(keys));
    known.add(zoneId);
  }
  for (const step of steps) {
    const max = bounds.get(step.zoneId);
    if (max === undefined) continue;
    let keys = keysOf.get(step.zoneId) ?? new Set<string>();
    if (step.kind === 'whole') {
      keys = new Set(step.keys);
      known.add(step.zoneId);
      pending.delete(step.zoneId);
    } else {
      if (step.kind === 'insert') keys.add(step.key);
      else keys.delete(step.key);
      if (!known.has(step.zoneId)) {
        const p = pending.get(step.zoneId) ?? { inserted: new Set<string>(), removed: new Set<string>() };
        (step.kind === 'insert' ? p.removed : p.inserted).delete(step.key);
        (step.kind === 'insert' ? p.inserted : p.removed).add(step.key);
        pending.set(step.zoneId, p);
      }
    }
    keysOf.set(step.zoneId, keys);
    const count = step.kind === 'whole' ? step.keys.length : keys.size;
    if (count > max) throw new CollectionBoundError(manifest.viewId, step.zoneId, count, max, options.pathOf?.(step.zoneId));
  }
  // Only an insert needs the state: a list the answer only removes from does not grow.
  for (const [zoneId, p] of pending) if (p.inserted.size === 0) pending.delete(zoneId);
  return pending;
}

/**
 * The rows an event carried, per collection zone: a `rows` input is named after its collection (the
 * compiler's rule), so the compiled manifest alone says which collection an event holds whole.
 */
export function rowsHeld(manifest: StaticManifest, event: string, payload: Readonly<Record<string, unknown>>): Map<string, string[]> {
  const held = new Map<string, string[]>();
  for (const field of manifest.events.find((e) => e.event === event)?.fields ?? []) {
    const rows = payload[field.name];
    if (field.type === 'rows' && Array.isArray(rows)) held.set(field.name, rows.map((row) => String((row as unknown[])[0])));
  }
  return held;
}

/**
 * Sprint 12.3 (C14): an answer whose item operations disagree with the view's state after the event.
 * The message names the collection and how many keys disagree, never a key or its data.
 */
export class CollectionAnswerError extends Error {
  readonly code = 'LUXEL-E029';
  constructor(
    readonly viewId: string,
    readonly zoneId: string,
    readonly missing: number,
    readonly kept: number,
  ) {
    super(
      `LUXEL-E029 (collection-without-limit): view ${viewId}: the answer does not match collection "${zoneId}" as the view's load gives it after the event: ` +
        `${missing} item(s) it inserts are not in the list, ${kept} item(s) it removes are still in it. ` +
        'Store what the answer inserts and delete what it removes before answering (the load must read them through the same transaction), or give the list whole with ctx.sync or ctx.set.',
    );
    this.name = 'CollectionAnswerError';
  }
}

/**
 * Settles what `stepsWithinBounds` left pending against the state the view's load gives AFTER the
 * event: every key the answer inserts is in the list, every key it removes is not (otherwise the
 * answer is not the state's: refused), and the list is within its bound. What the browser holds after
 * applying the answer is then the list the server just counted, as far as the browser's list was the
 * server's before the event (see ADR-061 section 8 for what state-version control guarantees of that).
 */
export function answerMatchesState(manifest: StaticManifest, pending: PendingKeys, zones: Readonly<Record<string, { items?: readonly { key: string }[] } | undefined>>): void {
  for (const [zoneId, { inserted, removed }] of pending) {
    const now = new Set((zones[zoneId]?.items ?? []).map((item) => item.key));
    const missing = [...inserted].filter((key) => !now.has(key)).length;
    const kept = [...removed].filter((key) => now.has(key)).length;
    if (missing || kept) throw new CollectionAnswerError(manifest.viewId, zoneId, missing, kept);
  }
  stateWithinBounds(manifest, zones);
}

/**
 * The adapters this module built: they count a collection after an insert themselves, inside the
 * event's transaction. The set is private to the module: an adapter written by hand cannot claim it
 * (a property on the object means nothing), so the gateway always counts for those.
 */
const BUILT = new WeakSet<object>();
const CHECKED_TARGETS = new WeakMap<object, { scopeView: string; events: ReadonlySet<string> }>();

/** Verifies that the factory built this adapter to enforce the base contract's checked writes. */
export function checksSubjectWrites(adapter: object, scopeView: string, events: readonly string[]): boolean {
  const checked = CHECKED_TARGETS.get(adapter);
  return checked?.scopeView === scopeView && events.every((event) => checked.events.has(event));
}
/** Whether `adapter` was built by `createAdapterFactory` (and so counts inserts inside its transaction). */
export const countsInsertsItself = (adapter: object): boolean => BUILT.has(adapter);

/** The steps of an answer's ops (what the gateway is about to encode), for `stepsWithinBounds`. */
export function* stepsOfOps(ops: readonly SourceOp[]): Iterable<BoundStep> {
  for (const op of ops) {
    if (op.op === 'set' && op.state.items) yield { zoneId: op.zoneId, kind: 'whole', keys: op.state.items.map((item) => item.key) };
    else if (op.op === 'insert' || op.op === 'remove') yield { zoneId: op.zoneId, kind: op.op, key: op.key };
  }
}

function changes<V extends ViewSpec>(list: Change[]): Changes<V> {
  const self: Changes<V> = {
    set: (path, value) => changes<V>([...list, { kind: 'set', path, value }]),
    item: (path, key, fields) => changes<V>([...list, { kind: 'item', path, key, fields: fields as Record<string, unknown> }]),
    insert: (path, key, fields, after) => changes<V>([...list, { kind: 'insert', path, key, fields: fields as Record<string, unknown>, after }]),
    remove: (path, key) => changes<V>([...list, { kind: 'remove', path, key }]),
    move: (path, key, after) => changes<V>([...list, { kind: 'move', path, key, after }]),
    sync: (path, before, now, seen) =>
      changes<V>([
        ...list,
        ...keyedDelta(before, now, seen).map((o): Change =>
          o.op === 'remove'
            ? { kind: 'remove', path, key: o.key }
            : o.op === 'move'
              ? { kind: 'move', path, key: o.key, after: o.after }
              : o.op === 'insert'
                ? { kind: 'insert', path, key: o.key, fields: o.fields as Record<string, unknown>, after: o.after }
                : { kind: 'item', path, key: o.key, fields: o.fields as Record<string, unknown> },
        ),
        { kind: 'size', path, keys: now.map((item) => item.key) },
      ]),
    success: (message, ...args) => changes<V>([...list, { kind: 'success', message, args: args as string[] }]),
    navigate: (view) => changes<V>([...list, { kind: 'navigate', view }]),
    signIn: (principal) => changes<V>([...list, { kind: 'signIn', principal: snapshotPrincipal(principal) }]),
    signOut: () => changes<V>([...list, { kind: 'signOut' }]),
    version: (version) => changes<V>([...list, { kind: 'version', version }]),
    [CHANGES]: list,
  };
  return self;
}

/* ------------------------------------------------------------------ */
/* The store                                                           */
/* ------------------------------------------------------------------ */

export interface Scope {
  viewId: string;
  userId: string;
}

/** What is stored for a replay (JSON): the changes and the version, a refusal, or a conflict. */
export type StoredResult =
  | { ok: true; changes: Change[]; version: number }
  | { ok: false; code: RejectCode; message: TextValue; version?: number }
  | { ok: false; code: 'STATE_CONFLICT'; version: number }
  | { ok: false; code: 'STALE_VIEW' };

export type WriteOutcome = { kind: 'done'; result: StoredResult; replayed: boolean } | { kind: 'mismatch' };

/**
 * The app's persistence of events (Sprint 7 contract):
 *   read   runs `work` on a connection, without a transaction: a load reads its state and version
 *          in ONE statement (ctx.snapshot), so they come from one snapshot. `{ snapshot: true }`
 *          asks for a REPEATABLE READ transaction instead, for a load that cannot be one statement;
 *   write  in ONE transaction: claims (user, eventId) with `requestHash` (a claimed key returns its
 *          stored result, or `mismatch` for another request); runs `work` (which locks, compares
 *          versions, and runs the handler); stores the result with the key; commits. If `work`
 *          throws, rolls back its changes and the claim and propagates the error. Claimed keys may
 *          expire (the store decides when; a replay after that runs again).
 */
export interface EventStore<Tx = unknown> {
  /**
   * Sprint 11 (ADR-050): `readOnly: true` for a read event's handler. A store that can SHOULD run
   * `work` in a READ ONLY transaction (PostgreSQL: START TRANSACTION READ ONLY), so a write
   * attempted through `tx` fails and changes nothing.
   */
  read<T>(scope: Scope, work: (tx: Tx) => Promise<T>, options?: { snapshot?: boolean; readOnly?: boolean }): Promise<T>;
  /**
   * S1q (ADR-067): `options.beforeCommit`, when given, is called by a store that declares `callsBeforeCommit` with the
   * write's own transaction, immediately before COMMIT and after every write of its own (the stored result included),
   * with nothing awaited between it and the COMMIT. If it throws, the store rolls back and the error goes on. A
   * store that does not declare it may ignore it (behaviour unchanged).
   */
  write(scope: Scope & { eventId: string; requestHash: string }, work: (tx: Tx) => Promise<StoredResult>, options?: { beforeCommit?: (tx: Tx) => Promise<void> }): Promise<WriteOutcome>;
  /** S1q (ADR-067): the store calls `write`'s `options.beforeCommit` as its last statement before COMMIT. */
  readonly callsBeforeCommit?: boolean;
  /**
   * Declares that every node using this store sees the same event claims, locks and applied versions.
   * In production, luxel-host requires `true` when `LUXEL_NODES` is above 1.
   */
  readonly shared?: boolean;
  /** P4 (ADR-068): `write` rolls back application changes and the event ID claim if `work` throws. Required for mixed views. */
  readonly rollsBackOnThrow?: boolean;
  /** P4 (ADR-068): the lock scopes this store can hold (LUXEL-S047 for a view that declares another). */
  readonly lockScopes?: readonly LockScopeKind[];
  /**
   * P4: holds a lock on `scope` until the write's transaction `tx` ends (PostgreSQL: `pg_advisory_xact_lock`), called
   * before the write's version is compared. After it, `tx` must read what was committed before (READ COMMITTED).
   */
  lockScope?(tx: Tx, scope: LockScopeKey): Promise<void>;
  /** P4 (decisions 18, 20, 26): runs `work` on `tx` and leaves nothing of what it does (a READ ONLY SAVEPOINT, rolled back to). */
  discardEffects?<T>(tx: Tx, work: (tx: Tx) => Promise<T>): Promise<T>;
  /**
   * P4 (decision 19): the version the last write of `scope` was applied at (undefined: none); with `version`,
   * records it in the write's transaction `tx`. Required, like `discardEffects`, with `lockScope`.
   */
  appliedVersion?(tx: Tx, scope: LockScopeKey, version?: number): Promise<number | undefined>;
}

/**
 * P4 (ADR-068): what a view's stateVersion represents, declared (`lockScope`) by every view with a write event:
 * `'view'` (state its users share) or `'user'` (the signed-in user's, or the anonymous session's). No default.
 */
export type LockScopeKind = 'view' | 'user';
export const LOCK_SCOPES: readonly LockScopeKind[] = Object.freeze(['view', 'user']);
/** The scope a write is locked on: the key the store's `lockScope` locks. */
export type LockScopeKey = { kind: 'view'; viewId: string } | { kind: 'user'; viewId: string; userId: string };
const isLockScope = (value: unknown): value is LockScopeKind => value === 'view' || value === 'user';

/** P4 (ADR-068, fail closed): the event store lacks a capability required by a view's writes. */
export class EventStoreCapabilityError extends Error {
  readonly code = 'LUXEL-S047';
  constructor(
    where: string,
    kind: string,
    readonly capability = 'lockScope',
  ) {
    const detail = capability === 'rollsBackOnThrow'
      ? 'mixes writes with and without lock and needs an event store that declares rollsBackOnThrow: true'
      : `declares lockScope "${kind}", and the event store cannot hold it ` +
        `(missing: ${capability}; it needs lockScope(tx, scope), lockScopes listing "${kind}", discardEffects(tx, work) and appliedVersion(tx, scope, version?))`;
    super(`LUXEL-S047 (event-store-no-lock-scope): ${where} ${detail}: docs/guide/server.md, "The EventStore contract"; ADR-068.`);
  }
}

/** P4 (decisions 19, 23, fail closed): in a view with writes with and without `lock`, a write found the version not raised. */
export class VersionNotAdvancedError extends Error {
  readonly code = 'LUXEL-S049';
  constructor(viewId: string, version: number, baseline: number) {
    super(
      `LUXEL-S049 (version-not-advanced): view "${viewId}" loaded version ${version}, which must advance above ${baseline}. ` +
        'The view has writes with and without a lock, so its version is the one its load gives. ' +
        'Raise that version in every write (ctx.snapshot), or give every write a lock, or none. ADR-068.',
    );
  }
}

/** P4 (ADR-068, fail closed): a view has a write event and declares no valid `lockScope` (the build refuses it first, LUXEL-E067). */
export class LockScopeError extends Error {
  readonly code = 'LUXEL-S048';
  constructor(viewId: string, event: string) {
    super(
      `LUXEL-S048 (write-without-lock-scope): view "${viewId}" has the write event "${event}" and declares no lockScope: ` +
        `every write is compared under the lock scope its view declares, and there is no default. Declare lockScope: 'user' (the user's ` +
        "own state) or 'view' (state its users share) in the view's contract (s.define({ lockScope }) in a screen) and rebuild. ADR-068.",
    );
  }
}

/** Sprint 13.5 (S1 review round 2): thrown inside an event's transaction when its session closed (rolls it back). */
/** ADR-073 decision 7: what stands for the definition and the contract entry of "the load again" (it has neither). */
const LOAD_AGAIN: EventDefinition = Object.freeze({ kind: 'event', view: '', event: LOAD_EVENT, handler: () => Promise.reject(new Error('the load again has no handler')) });
const LOAD_AGAIN_SPEC: ServerViewContract['events'][string] = Object.freeze({ fields: [], policy: Object.freeze({ effect: 'read' }) as PolicyContract });
/** ADR-073 decision 1: a load gave a pending value where none is allowed. The load fails closed. */
class PendingRefused extends Error {}
class SessionClosed extends Error {
  constructor() {
    super('the session closed before the handler ran');
  }
}

/**
 * An in-memory EventStore for unit tests (decision 12). `snapshot` captures the app's mutable state
 * and returns a function that restores it before a failed write releases the queue. Without it the
 * store cannot declare rollback for a view with writes with and without `lock`.
 */
export function createMemoryEventStore({ snapshot }: { snapshot?: () => () => void } = {}): EventStore<null> & { claims: Map<string, { hash: string; result: StoredResult }> } {
  const claims = new Map<string, { hash: string; result: StoredResult }>();
  const applied = new Map<string, number>();
  /** The versions a running write recorded are kept, like its claim, only if its work ends: how to take them back. */
  let undo: (() => void)[] | undefined;
  const withUndo = async <T>(work: () => Promise<T>, discard = false): Promise<T> => {
    const restore = snapshot?.();
    if (snapshot && typeof restore !== 'function') throw new TypeError('createMemoryEventStore: snapshot must return a restore function');
    const changes = undo;
    const start = changes?.length ?? 0;
    let keep = false;
    try {
      const result = await work();
      keep = !discard;
      return result;
    } finally {
      if (!keep) {
        for (const back of changes?.splice(start).reverse() ?? []) back();
        if (restore) await restore();
      }
    }
  };
  const whole = async <T>(work: () => Promise<T>): Promise<T> => {
    undo = [];
    try {
      return await withUndo(work);
    } finally {
      undo = undefined;
    }
  };
  let queue = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  const write: EventStore<null>['write'] = (scope, work, options) =>
    serial(async () => {
      const id = `${scope.viewId}|${scope.userId}|${scope.eventId}`;
      const known = claims.get(id);
      if (known) return known.hash === scope.requestHash ? { kind: 'done', result: known.result, replayed: true } : { kind: 'mismatch' };
      return whole(async () => {
        const result = await work(null);
        // Keep a separate data record, as a persistent store does when it writes the result.
        const kept = structuredClone(result);
        // S1q (ADR-067): the last statement before the "commit" (the claim being kept).
        if (options?.beforeCommit) await options.beforeCommit(null);
        claims.set(id, { hash: scope.requestHash, result: kept });
        return { kind: 'done', result, replayed: false };
      });
    });
  return {
    claims,
    callsBeforeCommit: true,
    shared: false,
    rollsBackOnThrow: typeof snapshot === 'function',
    // P4 (ADR-068): one queue runs every read and write alone, holding both scopes.
    lockScopes: LOCK_SCOPES,
    lockScope: async () => {},
    discardEffects: (tx, work) => withUndo(() => work(tx), true),
    appliedVersion: async (_tx, scope, version) => {
      const key = JSON.stringify([scope.kind, scope.viewId, scope.kind === 'user' ? scope.userId : null]);
      if (version === undefined) return applied.get(key);
      const before = applied.get(key);
      undo?.push(() => (before === undefined ? applied.delete(key) : applied.set(key, before)));
      applied.set(key, version);
      return undefined;
    },
    read: (_scope, work) => serial(() => work(null)),
    write,
  };
}

/* ------------------------------------------------------------------ */
/* Formatting (the host formats; the browser never does)               */
/* ------------------------------------------------------------------ */

export interface Formatters {
  money(cents: number): string;
  date(iso: string): string;
  quantity(value: number): string;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Formatters for a language and currency (Intl, on the server). Money stays integer cents. */
export function intlFormatters(lang: string, currency: string): Formatters {
  const money = new Intl.NumberFormat(lang, { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const date = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' });
  const quantity = new Intl.NumberFormat(lang, { maximumFractionDigits: 2 });
  return {
    // Integer cents → an exact decimal string first (no float arithmetic on the amount).
    money: (cents) => money.format(`${cents < 0 ? '-' : ''}${String(Math.abs(cents)).padStart(3, '0').replace(/(\d\d)$/, '.$1')}` as unknown as number),
    date: (iso) => {
      const m = ISO_DATE.exec(iso);
      if (!m) throw new Error(`not an ISO date: ${iso}`);
      return date.format(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    },
    quantity: (value) => quantity.format(value),
  };
}

/* ------------------------------------------------------------------ */
/* From definitions to the gateway's view adapters                     */
/* ------------------------------------------------------------------ */

export interface ServerRowContract {
  texts: { field: string; format?: 'money' | 'date' | 'quantity' }[];
  values: string[];
  numbers: { field: string; min: number; max: number }[];
  enums: { field: string; values: string[] }[];
  options?: string;
}
export interface ServerColumnContract {
  name: string;
  input: string;
  maxLength: number;
  required: boolean;
  min?: number;
  max?: number;
}
export interface ServerFieldContract extends Partial<ServerColumnContract> {
  name: string;
  type?: 'text' | 'rows';
  columns?: ServerColumnContract[];
}
/** An event's authorization policy, as the compiler copies it from the contract (Sprint 7). */
export interface PolicyContract {
  roles?: readonly string[];
  public?: true;
  effect?: 'write' | 'read';
  refs?: Readonly<Record<string, string>>;
  target?: WriteTarget;
}

/** The server-only contract the compiler writes (.luxel/events.json), per view. */
export interface ServerViewContract {
  zones: Record<
    string,
    {
      kind: string;
      bind?: string;
      itemKey?: string;
      itemText?: string;
      format?: 'money' | 'date' | 'quantity';
      options?: string;
      min?: number;
      max?: number;
      length?: number;
      row?: ServerRowContract;
      /** Sprint 12.3 (C14): a collection the contract exempts from `policies.pageSize`, and the bound it declares. */
      page?: false;
      maxItems?: number;
    }
  >;
  events: Record<string, { fields: ServerFieldContract[]; param?: { collection: string }; policy?: PolicyContract | null }>;
  messages?: Record<string, number>;
  subject?: 'none' | { kind: string };
  /** Sprint 12 (SEC-S12): who may load the view. A contract without it (built by hand) keeps the Sprint 11 rule. */
  load?: PolicyContract | null;
  /** P4 (ADR-068): the lock scope of the view's writes; required when the view has a write event. */
  lockScope?: LockScopeKind;
}

const validResourceKind = (kind: unknown): kind is string => typeof kind === 'string' && kind !== 'local' && /^[a-z][a-z0-9-]{0,31}$/.test(kind);
const staleView = () => ({ ok: false, code: 'STALE_VIEW', message: 'This page is out of date. Reload the page.', recovery: 'none' } as const);
class SubjectMoved extends Error {}

type AdapterSession = { id: string; userId: string | null; csrfToken: string; roles?: readonly string[]; displayName?: string; identity?: RequestIdentity };
/** ADR-072: one late part of a read's answer: the zones it will fill, and their `set` ops once its value settles. */
export interface LatePart {
  zones: string[];
  ops: Promise<SourceOp[]>;
}
type AdapterEventResult =
  | { ok: true; stateVersion: number; ops: SourceOp[]; replayed: boolean; navigate?: string; signIn?: SignInPrincipal; endSession?: true; late?: LatePart[] }
  | { ok: false; code: ErrorCode; message: TextValue; recovery: 'none' | 'refresh'; stateVersion?: number };

/** ADR-073: how a caller wants the pending values of a load (see `ServerViewAdapter.load`). */
export interface LoadOptions {
  hold?: boolean;
  max?: number;
  withinMs?: number;
  signal?: AbortSignal;
}
/** The pass a load runs in (ADR-073 decision 4): which of its pending values are called, and how. */
type LoadPass =
  | { mode: 'whole'; max?: number | undefined; withinMs?: number | undefined; signal?: AbortSignal | undefined; only?: ReadonlySet<string> }
  | { mode: 'hold'; max?: number | undefined }
  | { mode: 'version' }
  | { mode: 'parts'; signal?: AbortSignal | undefined };
const WHOLE: LoadPass = { mode: 'whole' };

/** The gateway's ViewAdapter shape (kept structural: @luxel-framework/server does not depend on the gateway). */
export interface ServerViewAdapter {
  viewId: string;
  public?: boolean;
  /**
   * ADR-073: `options.hold` asks for the state of a DOCUMENT: a pending value of the load is not called, its zones
   * come empty and are listed in `pending` (one list of zones per pending value). Without it every pending value is
   * called and awaited (within `withinMs` when given), so a caller that says nothing never gets an empty zone.
   * `max`: the most pending values a load may give.
   */
  load(session: AdapterSession, options?: LoadOptions): Promise<{ stateVersion: number; zones: Record<string, ZoneState>; fill?: Record<string, { options: { key: string; text: string }[] }>; pending?: string[][] }>;
  /** Sprint 12 (SEC-S12): whether this session may load the view (its load policy), asked before any load. */
  mayLoad?(session: AdapterSession): boolean;
  handleEvent(
    session: AdapterSession,
    event: {
      event: string;
      eventId?: string;
      stateVersion: number;
      payload: Record<string, string | number | boolean | string[][]>;
      param?: string;
      throttled?: true;
      sessionLive?: (tx?: unknown, options?: { readOnly?: boolean }) => Promise<boolean>;
      screen?: (result: AdapterEventResult) => boolean;
      noSignIn?: true;
      /** ADR-072: aborts when the answer of this read is no longer wanted. */
      signal?: AbortSignal;
      /** ADR-073: the most time, in milliseconds, a pending value of the load may take when this event's answer needs it. */
      withinMs?: number;
    },
  ): Promise<AdapterEventResult>;
}

/**
 * Object authorization (Sprint 7): for each resource kind the contract's `refs` name, the ids the
 * session may use. Called with every id an event carries, inside its transaction (or connection, for
 * a read); any id not returned refuses the event (VALIDATION with the generic message: the same
 * answer for an id that does not exist and one of another scope).
 */
export type ScopeFn<Tx = unknown> = (tx: Tx, session: Session, ids: readonly string[]) => Promise<Iterable<string>>;

export interface AdapterOptions<Tx> {
  /** .luxel/events.json `views`. */
  contract: Record<string, ServerViewContract>;
  definitions: readonly Definition[];
  store: EventStore<Tx>;
  /** The view's manifest (message templates, status zones of each event). */
  manifest: (viewId: string) => StaticManifest | undefined;
  /** Formats money (integer cents) as the text a money zone shows (the app's own rule). */
  formatMoney: (cents: number) => string;
  /** Sprint 7: the host's formatters per language (dates, quantities; money for views with a language). */
  formatters?: (lang: string) => Formatters;
  /**
   * Sprint 7: the language a view declares (its page's `lang`), or undefined. A view with a declared
   * language gets its money formatted by `formatters` too; others keep `formatMoney`.
   */
  lang?: (viewId: string) => string | undefined;
  /** The app's language, for views that declare none (default "en"). */
  defaultLang?: string;
  /** Sprint 7: the scope function of each resource kind the contract's refs name. */
  scopes?: Readonly<Record<string, ScopeFn<Tx>>>;
  /** Views that accept anonymous sessions. */
  isPublic?: (viewId: string) => boolean;
  /** Sprint 11 (ADR-049): static views: their load gets no session (reading ctx.session throws). */
  isStatic?: (viewId: string) => boolean;
  /** Called when a served text is replaced. The callback receives no application data. */
  onTextReplaced?: () => void;
  /**
   * Messages the framework itself answers with (the app owns every string). Sprint 7: generic, they
   * say what to do, never which rule refused (no business rule is revealed).
   */
  texts?: { unsupported?: string; conflict?: string; mismatch?: string; forbidden?: string; invalid?: string };
}

const DEFAULT_TEXTS = {
  unsupported: 'Evento no soportado por la vista.',
  conflict: 'La vista cambió. Vuelve a cargar el estado.',
  mismatch: 'El eventId ya se usó con otra solicitud.',
  forbidden: 'Acción no permitida.',
  invalid: 'Revisa los datos ingresados.',
};
/** Sprint 10: the framework's own refusals in English, for views whose language is not Spanish. */
const DEFAULT_TEXTS_EN = {
  unsupported: 'This view does not handle that event.',
  conflict: 'The view changed. Reload its state.',
  mismatch: 'This event id was already used for another request.',
  forbidden: 'Action not allowed.',
  invalid: 'Check the data you entered.',
};

const isMessage = (value: unknown): value is { message: string; args: string[] } =>
  typeof value === 'object' && value !== null && typeof (value as { message?: unknown }).message === 'string' && Array.isArray((value as { args?: unknown }).args);
const isSnapshot = (value: unknown): value is Snapshot<ViewSpec> => typeof value === 'object' && value !== null && SNAPSHOT in value;
const INTEGER = /^-?\d{1,15}$/;
const validDate = (value: string) => {
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
};

/** A value of one input, re-validated by its kind (Sprint 7). The browser never decides. */
function inputProblem(spec: Partial<ServerColumnContract>, value: string): boolean {
  if (value === '') return spec.required === true;
  if (inputTextProblem(value, spec.maxLength)) return true;
  switch (spec.input) {
    case 'integer': {
      if (!INTEGER.test(value)) return true;
      const n = Number(value);
      return (spec.min !== undefined && n < spec.min) || (spec.max !== undefined && n > spec.max);
    }
    case 'date':
      return !validDate(value);
    case 'select':
      return !ITEM_KEY.test(value);
    default:
      return false;
  }
}

export function createViewAdapters<Tx>(options: AdapterOptions<Tx>): ServerViewAdapter[] {
  return createAdapterFactory(options).adapters;
}

/**
 * The adapters of the defined views, and `surface()`: the adapter of a dynamic surface (ADR-017)
 * bound to a contract view. A surface runs that view's handlers and store scope with its own zone
 * bindings and manifest, so the framework's guarantees are the same for a compiled view and for a UI
 * an agent generated. Sprint 7: `alias()`: a compiled view bound to another contract view (the same
 * view in another language).
 */
export function createAdapterFactory<Tx>(options: AdapterOptions<Tx>): {
  adapters: ServerViewAdapter[];
  surface(spec: { viewId: string; contractView: string; zones: ServerViewContract['zones']; manifest: StaticManifest }): ServerViewAdapter;
} {
  // Sprint 10: the defaults follow the view's language (Spanish, else English); options.texts and
  // the contract's `luxel.*` messages still win.
  const textsFor = (lang: string) => ({ ...(/^es\b/i.test(lang) ? DEFAULT_TEXTS : DEFAULT_TEXTS_EN), ...options.texts });
  type Defined = { events: Map<string, EventDefinition>; load?: LoadDefinition };
  const byView = new Map<string, Defined>();
  const subjects = new Map<string, SubjectDefinition>();
  for (const definition of options.definitions) {
    const view: Defined = byView.get(definition.view) ?? { events: new Map() };
    if (!Object.hasOwn(options.contract, definition.view)) throw new Error(`defineEvent/defineLoad: view "${definition.view}" is not in the compiled contract`);
    if (definition.kind === 'subject') {
      if (subjects.has(definition.view)) throw new Error(`view "${definition.view}": duplicate subject resolver`);
      subjects.set(definition.view, definition);
      continue;
    }
    if (definition.kind === 'load') {
      if (view.load) throw new Error(`defineLoad: view "${definition.view}" has two loads`);
      view.load = definition;
    } else {
      if (!Object.hasOwn(options.contract[definition.view]?.events ?? {}, definition.event)) throw new Error(`defineEvent: "${definition.event}" is not an event of view "${definition.view}" in the compiled contract`);
      if (view.events.has(definition.event)) throw new Error(`defineEvent: "${definition.event}" of "${definition.view}" is defined twice`);
      view.events.set(definition.event, definition);
    }
    byView.set(definition.view, view);
  }
  // Sprint 12.1: a view with no events that shows no server state (text and links only, such as a page of
  // the documentation site) needs no handler at all; it gets an adapter with an empty load, like a
  // stateless sign-in form without defineLoad (Sprint 10). Its load policy still applies (mayLoad).
  for (const [viewId, view] of Object.entries(options.contract)) {
    if (byView.has(viewId) || Object.keys(view.events ?? {}).length > 0) continue;
    if (Object.values(view.zones ?? {}).every((zone) => !zone.bind && !zone.options)) byView.set(viewId, { events: new Map() });
  }
  /** P4 (ADR-068, fail closed): what the store lacks to hold `kind` (undefined: nothing). */
  const storeLacks = (kind: LockScopeKind): string | undefined => {
    const store = options.store;
    if (typeof store.lockScope !== 'function' || !Array.isArray(store.lockScopes) || !store.lockScopes.includes(kind)) return 'lockScope';
    return (['discardEffects', 'appliedVersion'] as const).find((member) => typeof store[member] !== 'function');
  };
  for (const [viewId, view] of Object.entries(options.contract)) {
    const isStatic = options.isStatic?.(viewId) === true;
    const subject = view.subject;
    const resolver = subjects.get(viewId);
    if (subject !== undefined && subject !== 'none') {
      if (isStatic || !subject || !validResourceKind(subject.kind) || resolver?.resource !== subject.kind || typeof resolver.resolve !== 'function') {
        throw new Error(`LUXEL-E076: view "${viewId}" has no valid callable resolver for its declared subject kind`);
      }
    }
    for (const [event, spec] of Object.entries(view.events)) {
      const policy = spec.policy;
      if (!policy) continue;
      const target = policy.target;
      if (policy.effect !== 'read' && subject === undefined) {
        throw new Error(`LUXEL-E076: view "${viewId}" must declare its subject`);
      }
      if (policy.effect === 'read' ? target !== undefined :
        (subject !== undefined && target === undefined) ||
        (target !== undefined && target !== 'own' && (
          !spec.param || isStatic || !validResourceKind(policy.refs?.['param']) ||
          (target !== 'select' && (target !== 'subject' || subject === 'none' || subject?.kind !== policy.refs?.['param']))
        ))) throw new Error(`LUXEL-E075: view "${viewId}", event "${event}" has an invalid write target`);
    }
    if (Object.values(view.events).some((spec) => spec.policy?.target === 'subject') &&
        (options.store.callsBeforeCommit !== true || options.store.rollsBackOnThrow !== true)) {
      throw new Error(`view "${viewId}": subject writes require an event store with beforeCommit and rollback on throw`);
    }
    const write = Object.keys(view.events).find((event) => view.events[event]?.policy?.effect !== 'read');
    if (write === undefined) continue;
    if (!isLockScope(view.lockScope)) throw new LockScopeError(viewId, write);
    const kind = options.isStatic?.(viewId) === true ? 'view' : view.lockScope;
    const lacks = storeLacks(kind);
    if (lacks) throw new EventStoreCapabilityError(`view "${viewId}"`, kind, lacks);
  }
  // Sprint 7: every kind the contract's refs name has a scope function (deny by default: a host
  // that cannot check an id does not start).
  for (const [viewId, view] of Object.entries(options.contract)) {
    for (const [event, spec] of Object.entries(view.events)) {
      for (const kind of Object.values(spec.policy?.refs ?? {})) {
        if (kind !== 'local' && !options.scopes?.[kind]) throw new Error(`view "${viewId}", event "${event}": no scope function for resource kind "${kind}" (bindings.scopes.${kind})`);
      }
    }
  }

  const build = (viewId: string, scopeView: string, contract: ServerViewContract, defined: Defined, manifestOf: () => StaticManifest | undefined): ServerViewAdapter => {
    // Sprint 10: a view that shows no server state (a login form) needs no defineLoad.
    const stateless = Object.values(contract.zones ?? {}).every((zone) => !zone.bind && !zone.options);
    if (!defined.load && !stateless) throw new Error(`view "${scopeView}" has events but no defineLoad (it shows server state: write defineLoad(views.<view>, …))`);
    const load: LoadDefinition = defined.load ?? { kind: 'load', view: scopeView, load: async () => ({}) };
    const declared = options.lang?.(viewId);
    const lang = declared ?? options.defaultLang ?? 'en';
    const texts = textsFor(lang);
    const formats: Formatters = options.formatters ? options.formatters(lang) : { money: options.formatMoney, date: (d) => d, quantity: (q) => String(q) };
    const formatMoney = declared && options.formatters ? formats.money : options.formatMoney;
    const plurals = new Intl.PluralRules(lang);
    const manifest = () => {
      const m = manifestOf();
      if (!m) throw new Error(`no manifest for view ${viewId}`);
      return m;
    };
    const messageIndex = (key: string): number => {
      const index = contract.messages?.[key];
      if (index === undefined) throw new Error(`view ${viewId}: no message "${key}" in the compiled contract`);
      return index;
    };
    const textValue = (value: unknown): TextValue => {
      if (typeof value === 'string') return value;
      if (isMessage(value)) return [messageIndex(value.message), ...value.args];
      throw new Error(`view ${viewId}: a text value must be a string or a message`);
    };
    const replaceText = () => replaceServedText(options.onTextReplaced);
    const servedText = (value: string, maxLength?: number): string => plainTextProblem(value, maxLength) ? replaceText() : value;
    const servedMessage = (value: Exclude<TextValue, string>) => screenServedMessage(manifestOf()?.texts, value, options.onTextReplaced);
    const servedTextValue = (value: TextValue, maxLength?: number): TextValue =>
      typeof value === 'string' ? servedText(value, maxLength) : servedMessage(value).wire;
    /** A text value as the wire carries it: plain, or [index, ...args]. */
    const wireText = (value: unknown): TextValue => servedTextValue(textValue(value));
    /** A text value composed (pages and DynamicState carry plain text). */
    const plainText = (value: unknown): string => {
      const ref = textValue(value);
      if (typeof ref === 'string') return servedText(ref);
      const { composed } = servedMessage(ref);
      if (!composed.ok) throw new Error(`view ${viewId}: invalid message: ${composed.errors[0]?.message}`);
      return composed.value;
    };
    const formatted = (format: 'money' | 'date' | 'quantity' | undefined, value: unknown, text: (v: unknown) => TextValue, where: string): TextValue => {
      if (format === 'money' || format === 'quantity') {
        if (typeof value !== 'number' || !Number.isFinite(value) || (format === 'money' && !Number.isSafeInteger(value))) throw new Error(`view ${viewId}: "${where}" is ${format}: a ${format === 'money' ? 'safe integer (cents)' : 'finite number'}`);
        return format === 'money' ? formatMoney(value) : formats.quantity(value);
      }
      if (format === 'date') {
        if (typeof value !== 'string' || !validDate(value)) throw new Error(`view ${viewId}: "${where}" is a date: ISO 8601 yyyy-mm-dd`);
        return formats.date(value);
      }
      return text(value);
    };
    const bounded = (value: unknown, min: number, max: number, where: string): number => {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new Error(`view ${viewId}: "${where}" must be a finite number in [${min}, ${max}]`);
      return value;
    };
    const zonesOf = (path: string) => Object.entries(contract.zones).filter(([, z]) => z.bind === path || z.options === path);
    /**
     * Sprint 12.3 (C14): the bound of a collection (`stepsWithinBounds`) on the changes of an event,
     * BEFORE its transaction ends: a refusal undoes the write, as an error in the handler does. The
     * gateway applies the same rule to every adapter's answer, but after the adapter returned (its
     * transaction is over); and only here is the list a `sync` gives known (in the answer's ops a sync
     * is removes and inserts). A load's state is checked by the gateway alone (`stateWithinBounds`).
     */
    const changesWithinBound = (list: readonly Change[], held: ReadonlyMap<string, readonly string[]>): PendingKeys => {
      const pathOf = new Map<string, string>();
      const steps: BoundStep[] = [];
      for (const change of list) {
        if (change.kind !== 'set' && change.kind !== 'size' && change.kind !== 'insert' && change.kind !== 'remove') continue;
        for (const [zoneId, zone] of zonesOf(change.path)) {
          if (zone.kind !== 'collection') continue;
          pathOf.set(zoneId, change.path);
          if (change.kind === 'size') steps.push({ zoneId, kind: 'whole', keys: change.keys });
          else if (change.kind === 'set') steps.push({ zoneId, kind: 'whole', keys: Array.isArray(change.value) ? change.value.map((item: Record<string, unknown>, i) => String(item?.[zone.itemKey as string] ?? `#${i}`)) : [] });
          else steps.push({ zoneId, kind: change.kind, key: change.key });
        }
      }
      return stepsWithinBounds(manifest(), steps, { held, pathOf: (zoneId) => pathOf.get(zoneId) });
    };
    type ZoneSpec = ServerViewContract['zones'][string];
    /** One item, or the fields given of it, as the item's slots take them. */
    const itemState = (zoneId: string, zone: ZoneSpec, fields: Record<string, unknown>, text: (v: unknown) => TextValue, where: string, full: boolean): SourceItemState => {
      // Sprint 8: an item may say its actions are unavailable (`disabled: true`, e.g. a pager's
      // "previous" on the first page). The server decides; the page only writes the attribute.
      const disabled = fields['disabled'];
      if (disabled !== undefined && typeof disabled !== 'boolean') throw new Error(`view ${viewId}: "${where}.disabled" must be a boolean`);
      const off = disabled === undefined ? {} : { disabled };
      if (!zone.row) {
        const shown = fields[zone.itemText as string];
        return shown === undefined ? off : { text: formatted(zone.format, shown, text, where), ...off };
      }
      const row = zone.row;
      const out: SourceItemState = { ...off };
      const pick = <T>(list: T[], f: (spec: T, index: number) => [string, unknown]): unknown[] | undefined => {
        if (list.length === 0) return undefined;
        const values = list.map(f);
        if (!full && values.every(([field]) => fields[field] === undefined)) return undefined;
        return values.map(([field, value]) => {
          if (value === undefined) throw new Error(`view ${viewId}: "${where}" needs every ${field === '' ? 'slot' : `field (${field})`} of a row when it changes one of a kind`);
          return value;
        });
      };
      const t = pick(row.texts, (s) => [s.field, fields[s.field] === undefined ? undefined : formatted(s.format, fields[s.field], text, `${where}.${s.field}`)]);
      if (t) out.text = t as TextValue[];
      const columns = manifestOf()?.zones.find((spec) => spec.zoneId === zoneId)?.collection?.row?.inputs;
      const v = pick(row.values, (name, index) => {
        if (fields[name] === undefined) return [name, undefined];
        const value = String(fields[name]);
        return [name, inputTextProblem(value, columns?.[index]?.maxLength) ? replaceText() : value];
      });
      if (v) out.values = v as string[];
      const n = pick(row.numbers, (s) => [s.field, fields[s.field] === undefined ? undefined : bounded(fields[s.field], s.min, s.max, `${where}.${s.field}`)]);
      if (n) out.numbers = n as number[];
      const e = pick(row.enums, (s) => {
        const value = fields[s.field];
        if (value === undefined) return [s.field, undefined];
        const index = s.values.indexOf(value as string);
        if (index < 0) throw new Error(`view ${viewId}: "${where}.${s.field}" must be one of ${s.values.join(', ')}`);
        return [s.field, index];
      });
      if (e) out.enums = e as number[];
      return out;
    };
    /** State paths → zone states (text composed, or as the wire carries it). */
    const stateFor = (path: string, value: unknown, text: (v: unknown) => TextValue): [string, SourceState][] =>
      // A path no zone of this view shows changes nothing here (a surface may show a subset).
      zonesOf(path).map(([zoneId, zone]) => {
        if (zone.kind === 'money') return [zoneId, { text: formatted('money', value, text, path) }];
        if (zone.kind === 'number') {
          if (zone.length !== undefined) {
            if (!Array.isArray(value) || value.length !== zone.length) throw new Error(`view ${viewId}: "${path}" is a list of exactly ${zone.length} numbers`);
            return [zoneId, { number: value.map((n, i) => bounded(n, zone.min as number, zone.max as number, `${path}[${i}]`)) }];
          }
          return [zoneId, { number: bounded(value, zone.min as number, zone.max as number, path) }];
        }
        if (zone.kind === 'input') {
          // A select's options (Sprint 7): key + label, bounded by the manifest's maxOptions.
          const max = manifest().zones.find((z) => z.zoneId === zoneId)?.input?.maxOptions ?? 0;
          if (!Array.isArray(value) || value.length > max) throw new Error(`view ${viewId}: "${path}" is a list of at most ${max} options`);
          return [zoneId, { items: value.map((o: { key: unknown; label: unknown }) => ({ key: optionKey(o.key, path), text: text(o.label) })) }];
        }
        if (zone.kind === 'collection') {
          if (!Array.isArray(value)) throw new Error(`view ${viewId}: "${path}" is a collection: a list`);
          return [
            zoneId,
            {
              items: value.map((item: Record<string, unknown>) => {
                const key = item[zone.itemKey as string];
                if (typeof key !== 'string' || !ITEM_KEY.test(key)) throw new InvalidOutputKey('LUXEL-E071', `view ${viewId}: an item of "${path}" has an invalid key "${zone.itemKey}"`);
                return { key, ...itemState(zoneId, zone, item, text, path, true) } as SourceItem;
              }),
            },
          ];
        }
        return [zoneId, { text: formatted(zone.format, value, text, path) }];
      });
    const optionKey = (key: unknown, where: string): string => {
      if (typeof key !== 'string' || !ITEM_KEY.test(key)) throw new InvalidOutputKey('LUXEL-E070', `view ${viewId}: an option of "${where}" has an invalid key`);
      return key;
    };
    /**
     * ADR-072: the late parts of a read's answer. Each pending value becomes, when it settles, the `set` ops of the
     * zones bound to its path, built with the SAME conversion as a settled value (formats, bounds, output keys). A
     * path may be pending once, and not also changed by the settled part; its zones show a text, an amount or a
     * collection. A rejection is always handled here, so a part that fails after nobody waits never ends the process.
     */
    const partsOf = (values: LateValue[], settled: Change[]): LatePart[] => {
      // Every one of them was consumed when it was read (snapshotChanges): a refusal below leaves no unhandled rejection.
      const seen = new Set<string>(settled.flatMap((change) => ('path' in change ? [change.path] : [])));
      return values.flatMap(({ path, value }) => {
        if (seen.has(path)) throw new Error(`invalid event output: "${path}" is pending and also changed in the same answer`);
        seen.add(path);
        const zones = zonesOf(path);
        for (const [, zone] of zones) {
          if (zone.kind !== 'text' && zone.kind !== 'money' && zone.kind !== 'collection') throw new Error(`invalid event output: "${path}" cannot be pending (ADR-072: a text, an amount or a collection)`);
        }
        if (!zones.length) return [];
        const ops = promiseThen.call(value, (data: unknown) => stateFor(path, snapshotEventData(data), wireText).map(([zoneId, state]): SourceOp => ({ op: 'set', zoneId, state }))) as Promise<SourceOp[]>;
        promiseThen.call(ops, undefined, () => undefined);
        return [{ zones: zones.map(([zoneId]) => zoneId), ops }];
      });
    };
    /** Status zones of the actions that send `event` (manifest). */
    const statusZones = (event: string): string[] => {
      const zones = new Set<string>();
      // ADR-073: the reserved event's status zone has no slot, so no address on the wire; only the page writes it.
      if (event === LOAD_EVENT) return [];
      for (const z of manifest().zones) {
        if (z.action?.event === event && z.action.statusZone) zones.add(z.action.statusZone);
        if (z.collection?.action?.event === event && z.collection.action.statusZone) zones.add(z.collection.action.statusZone);
        for (const a of [...(z.collection?.row?.actions ?? []), ...(z.collection?.row?.change ? [z.collection.row.change] : [])]) if (a.event === event && a.statusZone) zones.add(a.statusZone);
      }
      return [...zones];
    };
    const toOps = (event: string, list: Change[]): { ops: SourceOp[]; navigate: string | undefined; signIn: SignInPrincipal | undefined; signOut: true | undefined } => {
      const ops = new Map<string, SourceOp>();
      let success = false;
      let navigate: string | undefined;
      let signIn: SignInPrincipal | undefined;
      let signOut = false;
      const collectionZones = (path: string) =>
        zonesOf(path).map(([zoneId, zone]) => {
          if (zone.kind !== 'collection') throw new Error(`view ${viewId}: "${path}" is not a collection`);
          return [zoneId, zone] as const;
        });
      for (const change of list) {
        switch (change.kind) {
          case 'set':
            for (const [zoneId, state] of stateFor(change.path, change.value, wireText)) ops.set(zoneId, { op: 'set', zoneId, state });
            break;
          case 'item':
          case 'insert':
            for (const [zoneId, zone] of collectionZones(change.path)) {
              const state = itemState(zoneId, zone, change.fields, wireText, change.path, change.kind === 'insert');
              if (change.kind === 'item' && Object.keys(state).length === 0) continue;
              ops.set(`${zoneId}#${change.key}`, change.kind === 'item' ? { op: 'item', zoneId, key: change.key, state } : { op: 'insert', zoneId, key: change.key, state, after: change.after });
            }
            break;
          case 'remove':
            for (const [zoneId] of collectionZones(change.path)) ops.set(`${zoneId}#${change.key}`, { op: 'remove', zoneId, key: change.key });
            break;
          case 'move':
            for (const [zoneId] of collectionZones(change.path)) ops.set(`${zoneId}#${change.key}`, { op: 'move', zoneId, key: change.key, after: change.after });
            break;
          case 'success': {
            success = true;
            const message = messageIndex(change.message);
            const zones = statusZones(event);
            if (zones.length === 0) break;
            const { wire: text } = servedMessage([message, ...change.args]);
            for (const zoneId of zones) ops.set(zoneId, { op: 'set', zoneId, state: { status: 'success', text } });
            break;
          }
          case 'signIn':
            signIn = change.principal;
            break;
          case 'signOut':
            signOut = true;
            break;
          case 'navigate':
            navigate = change.view;
            break;
          default:
            break;
        }
      }
      // Each answer replaces what the action's status zone showed: no message, no stale message.
      if (!success) for (const zoneId of statusZones(event)) if (!ops.has(zoneId)) ops.set(zoneId, { op: 'clear', zoneId });
      return { ops: [...ops.values()], navigate, signIn, signOut: signOut ? true : undefined };
    };
    const messageFn = (message: string, ...args: string[]) => ({ message, args });
    /**
     * A framework message (Sprint 7, i18n): a key of the view's messages when its contract declares
     * `luxel.<name>` (the client fills it in the page's language), else the configured text.
     */
    const framework = (name: keyof typeof texts): TextValue => (contract.messages && Object.hasOwn(contract.messages, `luxel.${name}`) ? [messageIndex(`luxel.${name}`)] : texts[name]);
    const pluralFn = (key: string, count: number, ...args: string[]) => {
      const variant = `${key}.${plurals.select(count)}`;
      return { message: contract.messages && Object.hasOwn(contract.messages, variant) ? variant : `${key}.other`, args };
    };
    const sessionWithRoles = (session: AdapterSession) => ({ id: opaqueSessionId(session.id), userId: session.userId, ...(session.roles ? { roles: session.roles } : {}) });
    const contextBase = (session: AdapterSession, tx: unknown) => ({ session: withRequestIdentity({ ...sessionWithRoles(session), ...(session.displayName ? { displayName: session.displayName } : {}) }, session.identity), tx, lang, message: messageFn, plural: pluralFn });
    const allowedBy = (policy: PolicyContract | null | undefined, session: AdapterSession): boolean => {
      // Deny by default (Sprint 7): no policy, no roles, or none of the session's.
      if (!policy) return false;
      if (policy.public === true) return true;
      return Boolean(session.userId) && (policy.roles ?? []).some((r) => session.roles?.includes(r));
    };

    /** Sprint 12 (SEC-S12): the view's load policy (deny by default); without one, the Sprint 11 rule. */
    const mayLoad = (session: AdapterSession): boolean => (contract.load !== undefined ? allowedBy(contract.load, session) : Boolean(session.userId) || options.isPublic?.(scopeView) === true);

    /** P4 (ADR-068): the lock scope of a session's writes (undefined: none declared); a static view's is the view. */
    const lockKey = (session: AdapterSession): LockScopeKey | undefined => {
      const kind = isLockScope(contract.lockScope) && options.isStatic?.(scopeView) === true ? 'view' : contract.lockScope;
      return kind === 'view' ? { kind, viewId: scopeView } : kind === 'user' ? { kind, viewId: scopeView, userId: session.userId ?? anonymousScope(session.id) } : undefined;
    };
    // Decisions 19, 23, 24. `moved`: no write has a `lock`, and the framework moves the version. `mixed`: some have
    // one; the version is the app's and EVERY write is compared with the view's load and uses its version up.
    // Neither for a static view: its version is its load's (its signed page carries it).
    const writes = [...defined.events].filter(([name]) => contract.events[name] && contract.events[name]?.policy?.effect !== 'read');
    const locks = writes.filter(([, definition]) => definition.lock).length;
    const bare = options.isStatic?.(scopeView) !== true && writes.length > locks;
    const [moved, mixed] = [bare && locks === 0, bare && locks > 0];
    const requireWriteRollback = () => {
      if (mixed && options.store.rollsBackOnThrow !== true) {
        throw new EventStoreCapabilityError(`view "${scopeView}"`, String(contract.lockScope), 'rollsBackOnThrow');
      }
    };
    requireWriteRollback();

    /**
     * The view's state as its load gives it inside the transaction `tx` (the mapping to zones included).
     * ADR-073: `pass` says what happens to a pending value (a function): called and awaited (`whole`, the default;
     * with `only`, just those of the zones named), not called and its zones empty (`hold`: a document), not called
     * and absent (`version`: only the version is used), or called and handed back still pending (`parts`).
     */
    const loadIn = async (session: AdapterSession, tx: unknown, pass: LoadPass = WHOLE, text: (v: unknown) => TextValue = plainText): Promise<{ stateVersion: number; zones: Record<string, ZoneState>; fill?: Record<string, { options: { key: string; text: string }[] }>; pending?: string[][]; late?: LatePart[] }> => {
        const isStatic = options.isStatic?.(scopeView) === true;
        // Decision 22: read BEFORE the load's data, so never newer than them (old data under a new version would
        // pass the next write; new data under an old one is only a conflict).
        const key = moved ? lockKey(session) : undefined;
        const last = key ? await (options.store as Required<EventStore<Tx>>).appliedVersion(tx as Tx, key) : undefined;
          // ADR-073 decision 3: the signal of the answer this pass serves. A pass that calls nothing never aborts it.
          const stop = new AbortController();
          const wanted = 'signal' in pass && pass.signal ? AbortSignal.any([pass.signal, stop.signal]) : stop.signal;
          const ctx: Record<string, unknown> = {
            ...contextBase(session, tx),
            signal: wanted,
            snapshot: (version: number, values: CompleteOrPending<ViewSpec>, fill?: FillValues<ViewSpec>) => ({ [SNAPSHOT]: { version, values, ...(fill ? { fill } : {}) } }),
          };
          // Sprint 11 (ADR-049): a static view's load has no session at all, not even an anonymous one.
          if (isStatic)
            Object.defineProperty(ctx, 'session', {
              get() {
                throw new Error(`view ${viewId} is static: its load runs once, for everyone, and has no session`);
              },
            });
          const returned = await load.load(ctx as unknown as LoadContext<ViewSpec, unknown>);
        // A load without a snapshot shows no versioned resource (e.g. a new, empty form): version 0.
        const { version: loaded, values, fill } = isSnapshot(returned) ? returned[SNAPSHOT] : { version: 0, values: returned, fill: undefined };
        // Raise the load above the last applied version. A scope that already recorded the maximum can still load.
        const version = last === undefined || loaded > last ? loaded : last + (last === Number.MAX_SAFE_INTEGER ? 0 : 1);
        if (!Number.isSafeInteger(version) || version < 0) throw new Error(`view ${viewId}: a version is a non-negative safe integer`);
        const zones: Record<string, ZoneState> = {};
        const pending: string[][] = [];
        const late: LatePart[] = [];
        const waiting: Promise<void>[] = [];
        const given = Object.entries(values as Record<string, unknown>).filter(([, v]) => v !== undefined);
        // ADR-073 decision 1: a pending value. Every one is checked before any is called: refused in a static view
        // (its page is built once and may be stored by any cache), for a zone that has no empty state, over the limit.
        const max = 'max' in pass ? pass.max : undefined;
        let functions = 0;
        for (const [path, v] of given) {
          if (typeof v !== 'function') continue;
          if (isStatic) throw new PendingRefused(`view ${viewId} is static: its load cannot give "${path}" as a pending value (ADR-073)`);
          if (zonesOf(path).some(([, zone]) => !PENDING_KINDS.includes(zone.kind ?? 'text'))) throw new PendingRefused(`view ${viewId}: "${path}" cannot be pending (ADR-073: a text, an amount or a collection)`);
          functions += 1;
          if (max !== undefined && functions > max) throw new PendingRefused(`view ${viewId}: its load gives more than ${max} pending values (ADR-073)`);
        }
        // Every settled value is mapped before any function is called: a settled value that is refused fails the
        // load with nothing started, so no work runs for an answer that will not be sent.
        for (const [path, v] of given) {
          if (typeof v === 'function') continue;
          for (const [zoneId, state] of stateFor(path, v, text)) zones[zoneId] = state as ZoneState;
        }
        for (const [path, v] of given) {
          if (typeof v !== 'function') continue;
          const bound = zonesOf(path);
          pending.push(bound.map(([zoneId]) => zoneId));
          if (!bound.length || pass.mode === 'version') continue;
          if (pass.mode === 'hold') {
            for (const [zoneId, zone] of bound) zones[zoneId] = zone.kind === 'collection' ? { items: [] } : { text: '' };
            continue;
          }
          if (pass.mode === 'whole' && pass.only && !bound.some(([zoneId]) => pass.only?.has(zoneId))) continue;
          const value = callPending(v as PendingFn);
          if (pass.mode === 'parts') {
            const ops = promiseThen.call(value, (data: unknown) => stateFor(path, data, text).map(([zoneId, state]): SourceOp => ({ op: 'set', zoneId, state }))) as Promise<SourceOp[]>;
            promiseThen.call(ops, undefined, () => undefined);
            late.push({ zones: bound.map(([zoneId]) => zoneId), ops });
          } else {
            const mapped = promiseThen.call(value, (data: unknown) => {
              for (const [zoneId, state] of stateFor(path, data, text)) zones[zoneId] = state as ZoneState;
            }) as Promise<void>;
            // Never without a handler: whatever happens between here and the wait below (or to the wait itself, which
            // a time limit may win), a value that fails later is a failed load, never an unhandled rejection.
            promiseThen.call(mapped, undefined, () => undefined);
            waiting.push(mapped);
          }
        }
        if (waiting.length) {
          // Decision 6: a whole answer waits for every pending value together, within the caller's limit. One that
          // fails or is late fails the load, and the others are told to stop.
          const withinMs = pass.mode === 'whole' ? pass.withinMs : undefined;
          let timer: ReturnType<typeof setTimeout> | undefined;
          const all = Promise.all(waiting);
          try {
            await (withinMs === undefined
              ? all
              : Promise.race([all, new Promise<never>((_, reject) => {
                  timer = setTimeout(() => reject(new Error(`view ${viewId}: a pending value of its load did not settle in ${withinMs} ms`)), withinMs);
                })]));
          } catch (error) {
            stop.abort();
            throw error;
          } finally {
            clearTimeout(timer);
          }
        }
        // Fill data: the options every row select of a collection lists (fixed for the page).
        const filled: Record<string, { options: { key: string; text: string }[] }> = {};
        for (const [zoneId, zone] of Object.entries(contract.zones)) {
          const path = zone.row?.options;
          const list = path ? (fill as Record<string, unknown> | undefined)?.[path] : undefined;
          if (!path) continue;
          if (!Array.isArray(list)) throw new Error(`view ${viewId}: the load must give ctx.snapshot(…, …, { "${path}": options }) for the selects of "${zoneId}"`);
          filled[zoneId] = { options: list.map((o: { key: unknown; label: unknown }) => ({ key: optionKey(o.key, path), text: plainText(o.label) })) };
        }
        return { stateVersion: version, zones, ...(Object.keys(filled).length ? { fill: filled } : {}), ...(pass.mode === 'hold' && pending.length ? { pending } : {}), ...(late.length ? { late } : {}) };
    };

    const resolveSubject = subjects.get(scopeView)?.resolve;
    const subjectWrites = Object.keys(contract.events).filter((event) => contract.events[event]?.policy?.target === 'subject');
    const checkedWrites = new Set(subjectWrites);
    const adapter: ServerViewAdapter = {
      viewId,
      ...(options.isPublic?.(scopeView) ? { public: true } : {}),
      mayLoad,

      async load(session, given) {
        // ADR-073: the caller's options, read once as own data properties (a hand-built call gives none: whole).
        const option = (name: string) => (given === undefined ? undefined : ownEventValue(given, name));
        const hold = option('hold') === true;
        const number = (name: string) => {
          const value = option(name);
          return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
        };
        const signal = option('signal');
        const pass: LoadPass = hold ? { mode: 'hold', max: number('max') } : { mode: 'whole', max: number('max'), withinMs: number('withinMs'), ...(signal instanceof AbortSignal ? { signal } : {}) };
        if (contract.load !== undefined) {
          if (!mayLoad(session)) throw new Error(`view ${viewId}: this session may not load it (its load policy)`);
        } else if (!session.userId && !options.isPublic?.(scopeView)) throw new Error(`view ${viewId} needs a signed-in session`);
        const scope = { viewId: scopeView, userId: session.userId ?? anonymousScope(session.id) };
        return options.store.read(scope, (tx) => loadIn(session, tx, pass));
      },

      async handleEvent(session, event) {
        const noSignIn = ownEventValue(event, 'noSignIn') === true;
        const screen = ownEventValue(event, 'screen') as typeof event.screen;
        const refuseSignIn = () => {
          if (noSignIn) throw new Error(`defineEvent ${viewId}/${event.event}: ctx.signIn is not available for this event`);
        };
        // ADR-073 decision 7: the reserved read "the load again". No contract declares it and no author handles it:
        // its handler is the view's load, and it is allowed exactly when the load is (`mayLoad`, never the event
        // policy, which denies by default). It carries nothing and names no object. A static view has none.
        const again = event.event === LOAD_EVENT;
        const definition = again ? LOAD_AGAIN : defined.events.get(event.event);
        const spec = again ? LOAD_AGAIN_SPEC : contract.events[event.event];
        if (!definition || !spec) return { ok: false, code: 'VALIDATION', message: framework('unsupported'), recovery: 'none' };
        if (again) {
          if (options.isStatic?.(scopeView) === true || 'eventId' in event) return { ok: false, code: 'VALIDATION', message: framework('unsupported'), recovery: 'none' };
          if (!mayLoad(session)) return { ok: false, code: session.userId ? 'FORBIDDEN' : 'UNAUTHENTICATED', message: framework('forbidden'), recovery: 'none' };
        } else {
          if (!session.userId && !options.isPublic?.(scopeView) && spec.policy?.public !== true) return { ok: false, code: 'UNAUTHENTICATED', message: framework('forbidden'), recovery: 'none' };
          if (!allowedBy(spec.policy, session)) return { ok: false, code: 'FORBIDDEN', message: framework('forbidden'), recovery: 'none' };
        }
        const param = event.param;
        const names = spec.fields.map((f) => f.name);
        // The gateway decoded the inputs by field index; check them against the contract again.
        if (Object.keys(event.payload).length !== names.length) return { ok: false, code: 'VALIDATION', message: framework('unsupported'), recovery: 'none' };
        if ((spec.param !== undefined) !== (param !== undefined)) return { ok: false, code: 'VALIDATION', message: framework('unsupported'), recovery: 'none' };
        if (param !== undefined && (typeof param !== 'string' || !ITEM_KEY.test(param))) return { ok: false, code: 'VALIDATION', message: framework('invalid'), recovery: 'none' };
        // Inputs by kind; rows as keyed objects (Sprint 7). Any problem: one generic answer.
        const input: Record<string, string | Record<string, string>[]> = {};
        for (const field of spec.fields) {
          const value = event.payload[field.name];
          if (field.type === 'rows') {
            if (!Array.isArray(value)) return { ok: false, code: 'VALIDATION', message: framework('invalid'), recovery: 'none' };
            const columns = field.columns ?? [];
            const rows: Record<string, string>[] = [];
            const keys = new Set<string>();
            for (const cells of value as unknown[]) {
              // Sprint 11 (found by mutation testing): the adapter checks a row's shape itself, as the
              // gateway's decoder does (exactly one key and one cell per column, a unique item key); a
              // short row reached the handler with undefined cells and skipped their scope check.
              if (!Array.isArray(cells) || cells.length !== columns.length + 1 || typeof cells[0] !== 'string' || !ITEM_KEY.test(cells[0]) || keys.has(cells[0])) return { ok: false, code: 'VALIDATION', message: framework('invalid'), recovery: 'none' };
              keys.add(cells[0]);
              const row: Record<string, string> = { key: cells[0] };
              for (const [c, column] of columns.entries()) {
                const cell: unknown = cells[c + 1];
                if (typeof cell !== 'string' || inputProblem(column, cell)) return { ok: false, code: 'VALIDATION', message: framework('invalid'), recovery: 'none' };
                row[column.name] = cell;
              }
              rows.push(row);
            }
            input[field.name] = rows;
          } else {
            if (typeof value !== 'string' || inputProblem(field, value)) return { ok: false, code: 'VALIDATION', message: framework('invalid'), recovery: 'none' };
            input[field.name] = value;
          }
        }
        if (definition.authorize && !(await definition.authorize({ session: sessionWithRoles(session), param }))) {
          return { ok: false, code: 'FORBIDDEN', message: framework('forbidden'), recovery: 'none' };
        }
        /** Object authorization: every id the event carries, against the session's scope. */
        const scoped = async (tx: unknown): Promise<boolean> => {
          const byKind = new Map<string, Set<string>>();
          const add = (kind: string | undefined, id: string | undefined) => {
            if (!kind || kind === 'local' || id === undefined || id === '') return;
            const set = byKind.get(kind) ?? new Set();
            set.add(id);
            byKind.set(kind, set);
          };
          const refs = spec.policy?.refs ?? {};
          add(refs['param'], param);
          for (const field of spec.fields) {
            if (field.type === 'rows') for (const row of input[field.name] as Record<string, string>[]) for (const column of field.columns ?? []) add(refs[`${field.name}.${column.name}`], row[column.name]);
            else add(refs[field.name], input[field.name] as string);
          }
          for (const [kind, ids] of byKind) {
            const fn = options.scopes?.[kind] as ScopeFn<unknown>;
            const allowed = new Set(await fn(tx, sessionWithRoles(session), [...ids]));
            for (const id of ids) if (!allowed.has(id)) return false;
          }
          return true;
        };
        // An id outside the session's scope is answered exactly like an id that does not exist: a
        // generic VALIDATION, which says nothing of other scopes (a missing role is FORBIDDEN).
        const outOfScope: StoredResult = { ok: false, code: 'VALIDATION', message: framework('invalid') };
        // S1 review round 7: with gateway identity the session is asked as the transaction's last step for EVERY
        // outcome (a refusal such as STATE_CONFLICT is stored under the event id too), besides right before the
        // handler. Closed: rolled back, nothing stored, UNAUTHENTICATED.
        // S1q (ADR-067): a write to a store that calls `beforeCommit` has its last session check there, after the
        // store's own writes and immediately before COMMIT; a read (nothing commits) and any other store keep it as
        // the last step of the work. S1q (finding 5): a read's handle may be READ ONLY, so its check takes no lock.
        const sessionLive = event.sessionLive;
        // S1r (ADR-065 §23, ADR-067): with gateway identity (an event that carries a session check) the store must call
        // the last check before COMMIT; one that does not declare it is refused before anything runs.
        if (sessionLive && spec.policy?.effect !== 'read' && options.store.callsBeforeCommit !== true) {
          throw new Error('event store: gateway identity needs an event store that declares callsBeforeCommit (ADR-067)');
        }
        const matchesSubject = checkedWrites.has(event.event) && resolveSubject
          ? async (tx: unknown) => {
              const selected = await resolveSubject({ tx, session: sessionWithRoles(session) });
              if (selected !== null && (typeof selected !== 'string' || !ITEM_KEY.test(selected))) {
                throw new Error(`view "${scopeView}": subject resolver must return a record key or null`);
              }
              return selected !== null && selected === param;
            }
          : undefined;
        let handlerRan = false;
        let commitChecked = false;
        /** ADR-072: the late parts of this read's answer (none for a write, a refusal or a replay). */
        let lateParts: LatePart[] = [];
        /** ADR-073: the settled state of "the load again", as the ops of its first line. */
        let loadOps: SourceOp[] | undefined;
        // ADR-072 (review finding 6): each run of a read's handler has its own signal. It aborts when the answer is no
        // longer wanted (the caller's signal: the gateway aborts it when the response ended, a failed one too) and when the
        // store runs the handler again (a retried transaction): the pending values of an abandoned run are told to stop.
        // A call without a caller's signal (a hand-built call, a test) gets a signal that only a retry aborts.
        let attempt: AbortController | undefined;
        const attemptSignal = (): AbortSignal => {
          attempt?.abort();
          attempt = new AbortController();
          return event.signal ? AbortSignal.any([event.signal, attempt.signal]) : attempt.signal;
        };
        const commitCheck =
          (matchesSubject || sessionLive) && options.store.callsBeforeCommit
            ? async (tx: unknown) => {
                if (handlerRan && matchesSubject && !(await matchesSubject(tx))) throw new SubjectMoved();
                if (sessionLive && !(await sessionLive(tx))) throw new SessionClosed();
                commitChecked = true;
              }
            : undefined;
        const liveIn = (tx: unknown, write: boolean) => (sessionLive ? sessionLive(tx, write ? {} : { readOnly: true }) : Promise.resolve(true));
        const run = async (tx: unknown, write: boolean): Promise<StoredResult> => {
          const outcome = await runIn(tx, write);
          // S1p (ADR-065 §21): the event's transaction is given, so a session store on the same database checks the
          // session inside it with the row locked (no close or revocation can commit before this transaction ends).
          if (!(write && commitCheck) && !(await liveIn(tx, write))) throw new SessionClosed();
          return outcome;
        };
        // A load run for a write's version: the store undoes whatever it writes (decisions 18, 20).
        const store = options.store as Required<EventStore<Tx>>;
        // ADR-073 decision 4: only the version is used, so no pending value of the load is called.
        const versionLoad = (tx: unknown, pass: LoadPass = { mode: 'version' }) => store.discardEffects(tx as Tx, (t) => loadIn(session, t, pass));
        const runIn = async (tx: unknown, write: boolean): Promise<StoredResult> => {
          if (!(await scoped(tx))) return outOfScope;
          // P4 (ADR-068; VSA M-RW-2): EVERY write is compared with the current version under the lock scope its view
          // declares, here, before the handler. No scope, or a store that cannot hold it, rolls the write back.
          const key = write ? lockKey(session) : undefined;
          if (write && !key) throw new LockScopeError(scopeView, event.event);
          if (key) {
            const lacks = storeLacks(key.kind);
            if (lacks) throw new EventStoreCapabilityError(`view "${scopeView}"`, key.kind, lacks);
            await store.lockScope(tx as Tx, key);
          }
          if (matchesSubject && !(await matchesSubject(tx))) return { __proto__: null, ok: false, code: 'STALE_VIEW' } as StoredResult;
          let checkedVersion: number | undefined;
          const lockCtx = { session: { id: opaqueSessionId(session.id), userId: session.userId }, tx, param, input, seen: event.stateVersion };
          if (write && definition.lock) {
            const locked = await definition.lock(lockCtx);
            const current = typeof locked === 'number' ? locked : locked.version;
            const max = typeof locked === 'number' ? current : locked.max;
            const conflict = definition.compare === 'not-newer' ? current > event.stateVersion || event.stateVersion > max : current !== event.stateVersion;
            if (conflict) return { ok: false, code: 'STATE_CONFLICT', version: current };
          }
          if (key && (mixed || !definition.lock)) {
            // The view's own version, its load run here under the scope lock: a write carries exactly the version the
            // person saw. No exemption: a static view, or a session its load policy excludes, is loaded too.
            const current = (await versionLoad(tx)).stateVersion;
            if (event.stateVersion !== current) return { ok: false, code: 'STATE_CONFLICT', version: current };
            // A moved view needs a safe successor for every applied write, including the answer's fallback version.
            if (moved && current === Number.MAX_SAFE_INTEGER) return { ok: false, code: 'VALIDATION', message: framework('invalid') };
            // Decisions 19, 23: never write at a version the scope already used. `loadIn` keeps a moved view above
            // the applied version; a mixed view uses the app's version.
            const last = mixed ? await store.appliedVersion(tx as Tx, key) : undefined;
            if (last !== undefined && current <= last) throw new VersionNotAdvancedError(scopeView, current, last);
            checkedVersion = current;
          }
          const ctx = {
            ...changes<ViewSpec>([]),
            ...contextBase(session, tx),
            // Sprint 11 (ADR-050): a read's context has no event id. ADR-072: it has the signal of its answer.
            ...(write ? { eventId: event.eventId } : { signal: attemptSignal() }),
            ...(event.throttled ? { throttled: true } : {}),
            seen: event.stateVersion,
            param,
            target: param,
            // Preserve the original for the stored-result credential check before replacing text in the answer.
            reject: (code: RejectCode, message: string | { message: string; args: string[] }): Rejection => ({ [REJECTION]: { code, message: textValue(message) } }),
          };
          // Sprint 12 (LUXEL-E055 at run time): reading a read's event id fails loudly instead of giving undefined.
          const handlerCtx = write ? ctx : withoutEventId(ctx, `${viewId}/${event.event}`);
          // Sprint 13.5 (S1 review round 2): with gateway identity, the session is asked last, here, inside
          // the transaction and right before the handler. Closed: the transaction rolls back (nothing is
          // stored under the event id) and the event is UNAUTHENTICATED.
          if (!(await liveIn(tx, write))) throw new SessionClosed();
          handlerRan = true;
          if (again) {
            // The load, in the pass that hands its pending values back still pending (decision 4). Its settled
            // zones are the first line: one `set` per zone the load gives, a `clear` for a zone that may be pending
            // and that the load no longer gives. A zone of another kind the load leaves out keeps what the page shows.
            const state = await loadIn(session, tx, { mode: 'parts', signal: (ctx as { signal?: AbortSignal }).signal }, wireText);
            lateParts = state.late ?? [];
            const late = new Set(lateParts.flatMap((part) => part.zones));
            loadOps = [
              ...Object.entries(state.zones).map(([zoneId, zone]): SourceOp => ({ op: 'set', zoneId, state: zone as SourceState })),
              ...Object.entries(contract.zones).flatMap(([zoneId, zone]): SourceOp[] => (zone.bind !== undefined && PENDING_KINDS.includes(zone.kind ?? 'text') && !Object.hasOwn(state.zones, zoneId) && !late.has(zoneId) ? [{ op: 'clear', zoneId }] : [])),
            ];
            return { __proto__: null, ok: true, changes: [], version: eventVersion(state.stateVersion) } as StoredResult;
          }
          const output = await definition.handler(input, handlerCtx as unknown as EventContext<ViewSpec, string, unknown>);
          const returned = typeof output === 'object' && output !== null ? output : {};
          const refusal = ownEventValue(returned, REJECTION);
          if (refusal !== undefined) return snapshotRefusal(refusal);
          const ownChanges = ownEventValue(returned, CHANGES);
          if (ownChanges === undefined) throw new Error(`defineEvent ${viewId}/${event.event}: the handler must return ctx changes or ctx.reject()`);
          // ADR-072: the pending values of a read leave the list in the same single pass that reads it.
          const pendingValues: LateValue[] = [];
          const list = snapshotChanges(ownChanges, refuseSignIn, write ? undefined : pendingValues);
          lateParts = partsOf(pendingValues, list);
          // Decision 19: in moved views, recording the used version makes loadIn return at least the next one.
          if (key && moved && checkedVersion !== undefined) await store.appliedVersion(tx as Tx, key, checkedVersion);
          // Sprint 12.3 (C14): the bound on what the answer leaves. A list the answer gives whole, or
          // that this event carried as its rows input (form rows the browser holds), is counted exactly
          // from the request and the answer. For an insert into any other list, the server does not hold
          // the page's list: it runs the view's own load NOW, in this same transaction (it sees what
          // the handler wrote), and the answer must match that state (the inserted keys in it, the
          // removed ones not) and the state its bound. Refused before anything is committed. A mixed write also
          // uses this load to check its version, so it runs without load effects.
          const pending = changesWithinBound(list, rowsHeld(manifest(), event.event, event.payload));
          // ADR-073 decision 4: this pass calls a pending value of the load only for a collection being counted.
          // Amendment 2 (F2): bounded by the caller's limit (`withinMs`, the gateway's LUXEL_PARTS_TOTAL_MS); past it the
          // write fails and rolls back, and the load's `ctx.signal` aborts.
          const within = ownEventValue(event, 'withinMs');
          const counted: LoadPass = { mode: 'whole', only: new Set(pending.keys()), ...(typeof within === 'number' && Number.isSafeInteger(within) && within > 0 ? { withinMs: within } : {}) };
          const after = pending.size ? await (write && mixed ? versionLoad(tx, counted) : loadIn(session, tx, counted)) : undefined;
          if (after) answerMatchesState(manifest(), pending, after.zones);
          // Decisions 21, 23, 25: the answer carries the version the next write will check. If a mixed write
          // did not advance the version, throw inside the store's write callback so it rolls back the handler's
          // changes and the event ID claim.
          let reloaded: number | undefined;
          if (key && checkedVersion !== undefined) {
            if (mixed) {
              reloaded = after?.stateVersion ?? (await versionLoad(tx)).stateVersion;
              if (reloaded <= checkedVersion) throw new VersionNotAdvancedError(scopeView, reloaded, checkedVersion);
              await store.appliedVersion(tx as Tx, key, checkedVersion);
            } else {
              reloaded = after?.stateVersion ?? (await versionLoad(tx).then((state) => state.stateVersion, () => checkedVersion + (moved ? 1 : 0)));
            }
          }
          // Else the handler's, else the locked resources' after a write, else the one the person saw.
          const chosen = list.findLast((c) => c.kind === 'version') as { version: number } | undefined;
          const relocked = !chosen && checkedVersion === undefined && write && definition.lock ? await definition.lock(lockCtx) : undefined;
          const version = reloaded ?? chosen?.version ?? (relocked === undefined ? event.stateVersion : typeof relocked === 'number' ? relocked : relocked.version);
          return { __proto__: null, ok: true, changes: list, version: eventVersion(version) } as StoredResult;
        };
        const scope = { viewId: scopeView, userId: session.userId ?? anonymousScope(session.id) };
        const eventResult = (result: StoredResult, replayed: boolean): AdapterEventResult => {
          if (!result.ok) {
            if (result.code === 'STALE_VIEW') return staleView();
            if (result.code === 'STATE_CONFLICT') return { ok: false, code: 'STATE_CONFLICT', message: framework('conflict'), recovery: 'refresh', stateVersion: result.version };
            return { ok: false, code: result.code, message: servedTextValue(result.message, 512), recovery: 'none', ...(result.version !== undefined ? { stateVersion: result.version } : {}) };
          }
          const { ops, navigate, signIn, signOut } = again && loadOps ? { ops: [...loadOps], navigate: undefined, signIn: undefined, signOut: undefined } : toOps(event.event, result.changes);
          if (ops.length === 0) ops.push(...statusZones(event.event).map((zoneId) => ({ op: 'clear' as const, zoneId })));
          if (signIn !== undefined) {
            refuseSignIn();
            if (signOut === true) throw new Error('invalid event output: conflicting session actions');
          }
          // Sprint 10: a replayed answer never signs in again (the session was opened the first time).
          if (lateParts.length && (signIn !== undefined || signOut)) throw new Error('invalid event output: an answer with a pending value cannot sign in or out');
          return { ok: true, stateVersion: result.version, ops, replayed, ...(navigate ? { navigate } : {}), ...(signIn && !replayed ? { signIn } : {}), ...(signOut ? { endSession: true as const } : {}), ...(lateParts.length ? { late: lateParts } : {}) };
        };
        // Check the stored result as well as the wire answer, inside the transaction.
        const requestToken = session.identity?.token;
        const cookieId = session.id.length >= 16 ? session.id : undefined;
        const storedResultHoldsCredential = (value: StoredResult, replayed: boolean): boolean => {
          if (requestToken === undefined && cookieId === undefined) return false;
          const text = JSON.stringify(value);
          return (cookieId !== undefined && text.includes(cookieId)) ||
            (requestToken !== undefined && (JWT_SHAPE.test(text) || (!replayed && holdsCredential(text, requestToken))));
        };
        let screened: { value: StoredResult; answer: AdapterEventResult } | undefined;
        const checked = async (tx: Parameters<typeof run>[0], write: boolean) => {
          const value = await run(tx, write);
          const answer = eventResult(value, false);
          const mayHaveWritten = write && options.store.rollsBackOnThrow !== true;
          // ADR-073: the load's settled state is not in the stored result (a read stores nothing): it is examined too.
          if (storedResultHoldsCredential(again ? ({ value, ops: loadOps } as unknown as StoredResult) : value, false)) throw new ResponseRefused(mayHaveWritten, 'the event result held a credential');
          if (screen) {
            let refused: boolean;
            try {
              refused = screen(answer);
            } catch (failure) {
              if (mayHaveWritten) throw new ResponseRefused(true);
              throw failure;
            }
            if (refused) throw new ResponseRefused(mayHaveWritten);
          }
          screened = { value, answer };
          return value;
        };
        let result: StoredResult;
        let replayed = false;
        try {
          if (spec.policy?.effect === 'read') {
            // ADR-073: "the load again" runs the load as a page does: on the store's read, not on a READ ONLY one.
            result = await options.store.read(scope, (tx) => checked(tx, false), again ? undefined : { readOnly: true });
          } else if (!event.eventId) {
            // The decoder never lets a write through without an id; a hand-built call could.
            return { ok: false, code: 'VALIDATION', message: framework('invalid'), recovery: 'none' };
          } else if (!Number.isSafeInteger(event.stateVersion) || event.stateVersion < 0) {
            // P4 (ADR-068): a write without a valid version is refused before anything is claimed or run (as on the wire).
            return { ok: false, code: 'VALIDATION', message: framework('invalid'), recovery: 'none' };
          } else {
            requireWriteRollback();
            const requestHash = createHash('sha256').update(JSON.stringify([event.event, names.map((n) => event.payload[n]), param ?? null, event.stateVersion])).digest('base64url');
            const outcome = await options.store.write({ ...scope, eventId: event.eventId, requestHash }, (tx) => checked(tx, true), commitCheck ? { beforeCommit: commitCheck } : undefined);
            // S1q (ADR-067): a store that declares the hook and committed without calling it broke its contract; nothing
            // of this answer leaves (500). It cannot undo that commit.
            if (commitCheck && outcome.kind === 'done' && !outcome.replayed && !commitChecked) throw new Error('event store: declares callsBeforeCommit but committed without calling beforeCommit');
            if (outcome.kind === 'mismatch') return { ok: false, code: 'IDEMPOTENCY_MISMATCH', message: framework('mismatch'), recovery: 'none' };
            result = outcome.result;
            replayed = outcome.replayed;
            // S1 review round 8: a replay runs nothing in the transaction, so the session is asked here, before the
            // stored answer is given back.
            if (replayed && event.sessionLive && !(await event.sessionLive())) throw new SessionClosed();
            // Old claims can come from a different route or writer. Apply today's event policy before using them.
            if (replayed || screened?.value !== result) {
              const ok = ownEventValue(result, 'ok');
              if (ok === true) {
                result = {
                  __proto__: null,
                  ok: true,
                  changes: snapshotChanges(ownEventValue(result, 'changes'), refuseSignIn),
                  version: eventVersion(ownEventValue(result, 'version')),
                } as StoredResult;
              } else if (ok === false) result = snapshotRefusal(result, true);
              else throw new Error('invalid event output: invalid stored result');
              if (storedResultHoldsCredential(result, replayed)) throw new ResponseRefused(true, 'a stored event result held a credential: it is not given back');
            }
          }
          return !replayed && screened?.value === result ? screened.answer : eventResult(result, replayed);
        } catch (error) {
          if (error instanceof SubjectMoved) return staleView();
          if (error instanceof SessionClosed) return { ok: false, code: 'UNAUTHENTICATED', message: framework('forbidden'), recovery: 'none' };
          if (error instanceof InvalidOutputKey && spec.policy?.effect !== 'read' && (replayed || options.store.rollsBackOnThrow !== true)) {
            throw Object.assign(new ResponseRefused(true), { code: error.code });
          }
          throw error;
        }
      },
    };
    if (checkedWrites.size) {
      CHECKED_TARGETS.set(adapter, { scopeView, events: checkedWrites });
      Object.freeze(adapter);
    }
    BUILT.add(adapter);
    return adapter;
  };

  const adapters: ServerViewAdapter[] = [];
  for (const [viewId, defined] of byView) adapters.push(build(viewId, viewId, options.contract[viewId] as ServerViewContract, defined, () => options.manifest(viewId)));
  return {
    adapters,
    surface: ({ viewId, contractView, zones, manifest }) => {
      const defined = byView.get(contractView);
      if (!defined) throw new Error(`surface ${viewId}: view "${contractView}" has no defineEvent/defineLoad`);
      const base = options.contract[contractView] as ServerViewContract;
      return build(viewId, contractView, { ...base, zones }, defined, () => manifest);
    },
  };
}

/**
 * Sprint 12 (LUXEL-E055 at run time, ADR-050): a read has no event id. The build refuses a read handler
 * whose own text reads it; code it calls (a helper, hand-written bindings) is caught here instead:
 * reading `eventId` throws a clear error, while `'eventId' in x` stays false and spreads never see it.
 */
export function withoutEventId<T extends object>(target: T, label: string): T {
  return new Proxy(target, {
    get(t, key, receiver) {
      if (key === 'eventId')
        throw new Error(`LUXEL-E055: ${label} is a read, and a read has no event id (VSA 0.9, ADR-050). If another service needs an id, make one (crypto.randomUUID()); check \`'eventId' in event\` first. Writes keep theirs.`);
      return Reflect.get(t, key, receiver);
    },
  });
}

/* Sprint 12.3 (ADR-061): the server half of screen files. */
export { screenDefinitions, screenEventHandler } from './screen-adapter.js';
