// @luxel-framework/server/screen — the authoring API of a screen file (ADR-061, DRAFT; Sprint 12.3, D1–D3).
//
//   const contacts = screen({ state: { rows: collection({...}), summary: text() }, messages: { added: 'Contact {0} added.' } });
//   export default contacts.define({ load: contacts.load(allow(['user']), async (ctx) => …),
//     events: { add: contacts.event({ policy: allow(['user']), inputs: { name: input({ maxLength: 60 }) } }, async ({ name }, ctx) => …) },
//     view: ({ state, events }) => <View …><Text bind={state.summary} /></View> });
//
// One declaration, written once: every other use is a typed accessor (`state.rows`, `events.add`,
// `events.add.inputs.name`) or a property of a typed object (`ctx.update({ rows })`), so a wrong
// field, value, event, input or message is a TypeScript error with no generated file in between.
//
// This module has NO runtime dependency and no side effect: the compiler loads it at build time
// (to read the declaration and run the view function) and the host loads it on the server (to
// register the handlers). It never calls a handler. Nothing of it reaches the browser.

import type { SubjectResolver, WriteTarget } from './index.js';

/* ------------------------------------------------------------------ */
/* State leaves (the same shapes as @luxel-framework/compiler/config)            */
/* ------------------------------------------------------------------ */

export interface TextState {
  readonly type: 'text';
}
/** An amount in integer cents; luxel-host formats it. */
export interface MoneyState {
  readonly type: 'money';
}
/** A date, ISO 8601 (yyyy-mm-dd); luxel-host formats it. */
export interface DateState {
  readonly type: 'date';
}
/** A number shown as text; luxel-host formats it. */
export interface QuantityState {
  readonly type: 'quantity';
}
/** A raw finite number for a number slot, within [min, max]. */
export interface NumberState {
  readonly type: 'number';
  readonly min: number;
  readonly max: number;
}
/** Exactly `length` raw numbers for a number-list slot. */
export interface NumbersState {
  readonly type: 'numbers';
  readonly min: number;
  readonly max: number;
  readonly length: number;
}
/** One of a closed list of states. */
export interface StatusState<V extends readonly string[] = readonly string[]> {
  readonly type: 'status';
  readonly values: V;
}
/** The value of an input inside a row. */
export interface ValueState {
  readonly type: 'value';
}
/** The options of a select, at most `max`. */
export interface OptionsState {
  readonly type: 'options';
  readonly max: number;
}
export type ItemFieldState = TextState | MoneyState | DateState | QuantityState | NumberState | StatusState | ValueState;
export interface CollectionState<K extends string = string, F extends Readonly<Record<string, ItemFieldState>> = Readonly<Record<string, ItemFieldState>>> {
  readonly type: 'collection';
  readonly key: K;
  readonly fields: F;
  /** Sprint 12.3 (C14): `false` exempts the list from `policies.pageSize`; declared together with `maxItems`. */
  readonly page?: false;
  /** With `page: false`: the most items the list ever holds (1 to 512). */
  readonly maxItems?: number;
}
/** What `collection({ …, page: false, maxItems })` returns: the view may then leave `maxItems` out. */
export type ExemptCollectionState<K extends string = string, F extends Readonly<Record<string, ItemFieldState>> = Readonly<Record<string, ItemFieldState>>> = CollectionState<K, F> & { readonly page: false; readonly maxItems: number };
export type StateLeaf = TextState | MoneyState | DateState | QuantityState | NumberState | NumbersState | OptionsState | CollectionState;
export interface StateTree {
  readonly [segment: string]: StateLeaf | StateTree;
}

export const text = (): TextState => ({ type: 'text' });
export const money = (): MoneyState => ({ type: 'money' });
export const date = (): DateState => ({ type: 'date' });
export const quantity = (): QuantityState => ({ type: 'quantity' });
export const number = (spec: { min: number; max: number }): NumberState => ({ type: 'number', min: spec.min, max: spec.max });
export const numbers = (spec: { min: number; max: number; length: number }): NumbersState => ({ type: 'numbers', ...spec });
export const status = <const V extends readonly string[]>(values: V): StatusState<V> => ({ type: 'status', values });
export const value = (): ValueState => ({ type: 'value' });
export const options = (spec: { max: number }): OptionsState => ({ type: 'options', max: spec.max });
/**
 * A keyed list. `collection({ key, fields, page: false, maxItems: 12 })` declares a short, fixed list
 * that `policies.pageSize` does not apply to (Sprint 12.3, C14): `maxItems` bounds it, here and at run
 * time, and `policies.maxCollectionItems` still applies. `page: false` and `maxItems` go together: one
 * without the other is a type error here and LUXEL-E029 in `luxel build`.
 */
export function collection<const K extends string, const F extends Readonly<Record<string, ItemFieldState>>>(spec: { key: K; fields: F; page: false; maxItems: number }): ExemptCollectionState<K, F>;
export function collection<const K extends string, const F extends Readonly<Record<string, ItemFieldState>>>(spec: { key: K; fields: F; page?: never; maxItems?: never }): CollectionState<K, F>;
export function collection(spec: { key: string; fields: Readonly<Record<string, ItemFieldState>>; page?: false; maxItems?: number }): CollectionState {
  return {
    type: 'collection',
    key: spec.key,
    fields: spec.fields,
    // Copied as written, also when wrong (a screen is not always type-checked): the build reports it.
    ...(spec.page !== undefined ? { page: spec.page } : {}),
    ...(spec.maxItems !== undefined ? { maxItems: spec.maxItems } : {}),
  };
}

/* ------------------------------------------------------------------ */
/* Policies (deny by default: there is no helper for "no policy")      */
/* ------------------------------------------------------------------ */

/** The session must hold one of `roles`. */
export interface RolePolicy {
  readonly roles: readonly string[];
  readonly effect?: 'write' | 'read';
}
/** Anyone may send it (a sign-in form) or load it (a public page). */
export interface PublicPolicy {
  readonly public: true;
  readonly effect?: 'write' | 'read';
}
export type Policy = RolePolicy | PublicPolicy;

export function allow(roles: readonly string[]): RolePolicy & { readonly effect?: undefined };
export function allow<const E extends 'write' | 'read'>(roles: readonly string[], rest: { effect: E }): RolePolicy & { readonly effect: E };
export function allow(roles: readonly string[], rest?: { effect: 'write' | 'read' }): RolePolicy {
  return rest ? { roles, effect: rest.effect } : { roles };
}
export function anyone(): PublicPolicy & { readonly effect?: undefined };
export function anyone<const E extends 'write' | 'read'>(rest: { effect: E }): PublicPolicy & { readonly effect: E };
export function anyone(rest?: { effect: 'write' | 'read' }): PublicPolicy {
  return rest ? { public: true, effect: rest.effect } : { public: true };
}

/* ------------------------------------------------------------------ */
/* Inputs and parameters                                               */
/* ------------------------------------------------------------------ */

/** One input of an event: its kind and bounds, declared on the server side and enforced by the gateway. */
export interface InputSpec {
  readonly type?: 'text' | 'decimal' | 'password' | 'integer' | 'date';
  readonly maxLength?: number;
  readonly required?: boolean;
  readonly min?: number;
  readonly max?: number;
  /**
   * A select's input carries the key of the chosen option: the kind of resource that key names
   * (the app's scope function checks it before the handler), or 'local' when it names none.
   */
  readonly ref?: string;
}
export const input = (spec: InputSpec = {}): InputSpec => spec;
/** The input of a `<Select>`: the key of the chosen option, of resource kind `kind` ('local': no resource). */
export const choice = (kind: string, spec: { required?: boolean } = {}): InputSpec => ({ ...spec, ref: kind });
export type InputsDecl = Readonly<Record<string, InputSpec>>;

/**
 * The id an event of a collection item carries. `ref('<kind>')`: it names a resource, and the app's
 * scope function for that kind checks it against the session before the handler runs. `local()`: it
 * names no resource (a page key, the key of a row being filled).
 */
export interface ParamSpec {
  readonly kind: string;
}
export const ref = (kind: string): ParamSpec => ({ kind });
export const local = (): ParamSpec => ({ kind: 'local' });

/* ------------------------------------------------------------------ */
/* Messages                                                            */
/* ------------------------------------------------------------------ */

/** A plural message: one template per category the language uses; `other` is required. */
export interface PluralDecl<T extends { readonly other: string } = { readonly other: string }> {
  readonly plural: T;
}
export const plural = <const T extends { readonly other: string; readonly zero?: string; readonly one?: string; readonly two?: string; readonly few?: string; readonly many?: string }>(forms: T): PluralDecl<T> => ({ plural: forms });
export type MessagesDecl = Readonly<Record<string, string | PluralDecl>>;

/** One `string` per placeholder of a template: `{0}`…`{9}`, counted to the highest index used. */
export type Args<S extends string> = S extends `${string}{9}${string}`
  ? [string, string, string, string, string, string, string, string, string, string]
  : S extends `${string}{8}${string}`
    ? [string, string, string, string, string, string, string, string, string]
    : S extends `${string}{7}${string}`
      ? [string, string, string, string, string, string, string, string]
      : S extends `${string}{6}${string}`
        ? [string, string, string, string, string, string, string]
        : S extends `${string}{5}${string}`
          ? [string, string, string, string, string, string]
          : S extends `${string}{4}${string}`
            ? [string, string, string, string, string]
            : S extends `${string}{3}${string}`
              ? [string, string, string, string]
              : S extends `${string}{2}${string}`
                ? [string, string, string]
                : S extends `${string}{1}${string}`
                  ? [string, string]
                  : S extends `${string}{0}${string}`
                    ? [string]
                    : [];

declare const OWNER: unique symbol;

/** A message of one screen, as a handler passes it around: its key and arguments, never a phrase. */
export interface Message<M> {
  readonly message: string;
  readonly args: readonly string[];
  /** Plural messages: the count the page's language picks the variant with. */
  readonly count?: number;
  readonly [OWNER]?: (m: M) => M;
}

/** `ctx.message.<key>(…args)`; a plural takes the count first. */
export type MessageFns<M extends MessagesDecl> = {
  readonly [K in keyof M]: M[K] extends PluralDecl<infer T> ? (count: number, ...args: Args<T['other']>) => Message<M> : M[K] extends string ? (...args: Args<M[K]>) => Message<M> : never;
};

/* ------------------------------------------------------------------ */
/* Values a handler writes                                             */
/* ------------------------------------------------------------------ */

type Shown<M> = string | Message<M>;
type FieldValue<F, M> = F extends MoneyState | NumberState | QuantityState ? number : F extends DateState | ValueState ? string : F extends StatusState<infer V> ? V[number] : Shown<M>;
/** One item of a collection: its key, any of its declared fields, and whether its inputs and actions are disabled. */
export type Item<C, M> = C extends CollectionState<infer K, infer F> ? { readonly [k in K]: string } & { readonly [f in keyof F]?: FieldValue<F[f], M> } & { readonly disabled?: boolean } : never;
type LeafValue<L, M> = L extends MoneyState | NumberState | QuantityState
  ? number
  : L extends TextState
    ? Shown<M>
    : L extends DateState
      ? string
      : L extends NumbersState
        ? readonly number[]
        : L extends OptionsState
          ? ReadonlyArray<{ readonly key: string; readonly label: Shown<M> }>
          : L extends CollectionState
            ? ReadonlyArray<Item<L, M>>
            : never;
/** The state of a screen as values: the same tree as its declaration, every part optional. */
export type Values<S, M> = { readonly [K in keyof S]?: S[K] extends { readonly type: string } ? LeafValue<S[K], M> : Values<S[K], M> };
/**
 * The values an event may change. In a read, a value may be given while it is still pending, as a promise
 * (ADR-072): the answer does not wait for it, and the page paints it when it arrives. Text, money and
 * collection values only. Only a read's context accepts it: in a write `update` takes settled values, so a
 * promise there is a type error (and fails the event at run time).
 */
export type Updates<S, M> = { readonly [K in keyof S]?: S[K] extends { readonly type: string } ? LeafValue<S[K], M> | Promise<LeafValue<S[K], M>> | Pending<LeafValue<S[K], M>> : Updates<S[K], M> };
/**
 * 0.4.0 (ADR-073): a pending value as a function with no parameters that returns the value or a promise of it. A
 * load takes it (the page is sent without calling it; the value arrives in one automatic read that follows the
 * page) and so does a read's `update`. Text, money and collection values only; never in a static screen.
 */
export type Pending<T> = () => T | Promise<T>;

/* ------------------------------------------------------------------ */
/* Accessors (what the view and the handlers use instead of strings)   */
/* ------------------------------------------------------------------ */

/** Marks a state accessor; the value is the state path. Registered symbols: recognized across bundles. */
export const BIND: unique symbol = Symbol.for('luxel.bind') as never;
/** Marks an event accessor; the value is the event name. */
export const EVENT: unique symbol = Symbol.for('luxel.event') as never;
/** Marks an input accessor; the value is { event, name, spec }. */
export const INPUT: unique symbol = Symbol.for('luxel.input') as never;
/** Marks a screen declaration. */
export const SCREEN: unique symbol = Symbol.for('luxel.screen') as never;

/** A state leaf seen from the view: place it in `bind=`, `scale=`, `columns=`, `options=`. */
export interface Bind<L, Root = unknown> {
  readonly [BIND]: string;
  readonly leaf: L;
  /** Types only: the state this accessor belongs to, so another screen's accessor is not accepted. */
  readonly [OWNER]?: (root: Root) => Root;
}
export type Accessors<S, Root = S> = { readonly [K in keyof S]: S[K] extends { readonly type: string } ? Bind<S[K], Root> : Accessors<S[K], Root> };

export interface InputAccessor {
  readonly [INPUT]: { readonly event: string; readonly name: string; readonly spec: InputSpec };
  /** "<event>.<input>": what the UI's types require of an input reference. */
  readonly input: string;
}
export interface EventAccessor<I extends InputsDecl = InputsDecl> {
  readonly [EVENT]: string;
  readonly inputs: { readonly [K in keyof I]: InputAccessor };
}

function accessors(tree: StateTree, prefix: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, node] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    out[key] = typeof (node as StateLeaf).type === 'string' ? Object.freeze({ [BIND]: path, leaf: node }) : accessors(node as StateTree, path);
  }
  return Object.freeze(out);
}

/* ------------------------------------------------------------------ */
/* Handler contexts                                                    */
/* ------------------------------------------------------------------ */

export interface SignInPrincipal {
  userId: string;
  roles?: readonly string[];
  displayName?: string;
}

/** The session a handler sees. Under a role policy the gateway has already refused anonymous sessions. */
export interface ScreenSession<P> {
  /** An opaque identifier derived from the session in every identity mode. */
  readonly id: string;
  readonly userId: P extends RolePolicy ? string : string | null;
  readonly roles: readonly string[];
  /** The name the sign-in gave (`ctx.signIn({ displayName })`), if any. Text to show, not an identity. */
  readonly displayName?: string;
  /** Sprint 13.5 (ADR-065): the request's verified gateway token (see `Session.identity` of @luxel-framework/server). */
  readonly identity?: { readonly subject: string; readonly email?: string; readonly token: string; readonly claims: Readonly<Record<string, unknown>> };
}

export type RejectCode = 'VALIDATION' | 'INSUFFICIENT_FUNDS' | 'FORBIDDEN' | 'NOT_FOUND';

declare const RESULT: unique symbol;
/**
 * What a handler returns: only its context makes one (`ctx.update(…)`, `ctx.reject(…)`,
 * `ctx.snapshot(…)`). It carries its kind and its screen's state and messages types, so an event
 * cannot return a snapshot, a load cannot return changes, and another screen's result is not
 * assignable when the two screens' declarations differ. Two screens with the very same state and
 * messages types are not told apart by the type system (ADR-061, limits).
 */
export interface Result<Kind extends 'load' | 'event', S, M> {
  readonly [RESULT]: { kind: Kind; screen: (s: S, m: M) => [S, M] };
}
/**
 * The whole state of a screen as settled values: every declared part is required (a load shows all of it) and
 * none is a function. It is what `types.complete` names, so a value of this type goes to `snapshot` and to
 * any `update`, a write's included (0.4.1: as in 0.3.1).
 */
export type Complete<S, M> = [keyof S] extends [never] ? Readonly<Record<string, never>> : { readonly [K in keyof S]: S[K] extends { readonly type: string } ? LeafValue<S[K], M> : Complete<S[K], M> };
/**
 * What `snapshot` takes: the whole state of `Complete`, where a part may instead be given as a pending function
 * (ADR-073). Exported since 0.5.0, for the values of a load in parts built outside the handler.
 * Every `Complete` is a `CompleteOrPending`; a `CompleteOrPending` does not go to a write's `update`. The lower-level API has the same
 * name for the same thing (`CompleteOrPending<V>` of `@luxel-framework/server`).
 */
export type CompleteOrPending<S, M> = [keyof S] extends [never] ? Readonly<Record<string, never>> : { readonly [K in keyof S]: S[K] extends { readonly type: string } ? LeafValue<S[K], M> | Pending<LeafValue<S[K], M>> : CompleteOrPending<S[K], M> };

/** Changes to what the page shows. Each call returns a new value; the last one is returned from the handler. */
export interface Changes<S, M, U = Values<S, M>> extends Result<'event', S, M> {
  /** New values for any part of the state (the same tree as the declaration). */
  update(values: U): Changes<S, M, U>;
  /** One item of a collection: only the fields given change. */
  item<C extends CollectionState>(of: Bind<C, S>, key: string, fields: Omit<Item<C, M>, C['key']>): Changes<S, M, U>;
  insert<C extends CollectionState>(of: Bind<C, S>, key: string, fields: Omit<Item<C, M>, C['key']>, after: string): Changes<S, M, U>;
  remove<C extends CollectionState>(of: Bind<C, S>, key: string): Changes<S, M, U>;
  move<C extends CollectionState>(of: Bind<C, S>, key: string, after: string): Changes<S, M, U>;
  /** The success message shown in the action's status zone. */
  success(message: Message<M>): Changes<S, M, U>;
  /** Go to another screen (import it and pass it) or to a view id of the app. */
  navigate(to: ScreenDeclaration | string): Changes<S, M, U>;
  signIn(principal: SignInPrincipal): Changes<S, M, U>;
  signOut(): Changes<S, M, U>;
  /** The version of what was read or written (docs/guide/server.md). */
  version(version: number): Changes<S, M, U>;
}

interface ContextBase<S extends StateTree, M extends MessagesDecl, P> {
  readonly session: ScreenSession<P>;
  /** The store's transaction (a write) or connection (a read or a load). */
  readonly tx: unknown;
  /** The page's language. */
  readonly lang: string;
  readonly message: MessageFns<M>;
  /** This screen's state accessors, for `ctx.item(ctx.state.rows, …)`. */
  readonly state: Accessors<S>;
}

/** A load's context. Return `ctx.snapshot(version, values)`: the state and the version it was read with. */
export interface LoadContext<S extends StateTree, M extends MessagesDecl, P> extends ContextBase<S, M, P> {
  /** `values`: the whole state. `fill`: data only the page shows and nothing updates (the options every row select lists). */
  snapshot(version: number, values: CompleteOrPending<S, M>, fill?: Values<S, M>): Result<'load', S, M>;
  /** 0.4.0 (ADR-073): aborts when nobody waits for a pending value of this load any more; pass it to its source. */
  readonly signal: AbortSignal;
}
/** A static screen's load: it runs once, at start-up, for everyone. There is no session. */
export type StaticLoadContext<S extends StateTree, M extends MessagesDecl> = Omit<LoadContext<S, M, PublicPolicy>, 'session'>;

interface EventContextBase<S extends StateTree, M extends MessagesDecl, P, U = Values<S, M>> extends ContextBase<S, M, P>, Changes<S, M, U> {
  /** The version the person saw. */
  readonly seen: number;
  /** True when the account this sign-in names has spent its login limit (accountLimit: "handler"). */
  readonly throttled?: boolean;
  /** A refusal, with a message of this screen or a fixed text. */
  reject(code: RejectCode, message: string | Message<M>): Result<'event', S, M>;
}
/** The context of an event handler: `param` exists only when the event declares one; `eventId` only in a write, `signal` only in a read. */
export type EventContext<S extends StateTree, M extends MessagesDecl, P, HasParam, Effect> = EventContextBase<S, M, P, Effect extends 'read' ? Updates<S, M> : Values<S, M>> &
  (HasParam extends ParamSpec ? { readonly param: string; readonly target: string } : unknown) &
  (Effect extends 'read' ? { /** Aborts when nobody waits for this read's answer any more (ADR-072). */ readonly signal: AbortSignal } : { readonly eventId: string });

/** What a handler receives for the declared inputs: one string each. */
export type InputValues<I> = { readonly [K in keyof I]: string };

/* ------------------------------------------------------------------ */
/* Declarations                                                        */
/* ------------------------------------------------------------------ */

/** The current version of what an event changes, read under lock in its transaction (docs/guide/server.md). */
export type Locked = number | { version: number; max: number };
export interface EventOptions<I> {
  authorize?: (ctx: { session: { readonly id: string; readonly userId: string | null; readonly roles?: readonly string[] }; param: string | undefined }) => boolean | Promise<boolean>;
  lock?: (ctx: { session: { readonly id: string; readonly userId: string | null }; tx: unknown; param: string | undefined; input: InputValues<I>; seen: number }) => Promise<Locked>;
  compare?: 'equal' | 'not-newer';
}

export interface EventSpec<P extends Policy, I extends InputsDecl, R extends ParamSpec | undefined> {
  /** Who may send it. Required: an event without a policy does not compile and is denied. */
  readonly policy: P;
  readonly inputs?: I;
  readonly param?: R;
  readonly target?: WriteTarget;
}

/** An event as declared: its policy, inputs and parameter, with its handler kept opaque (never called at build). */
export interface EventDecl<I extends InputsDecl = InputsDecl> {
  readonly policy: Policy;
  readonly inputs: I;
  readonly param: ParamSpec | undefined;
  readonly target?: WriteTarget;
  readonly handler: unknown;
  readonly options: unknown;
}
export interface LoadDecl {
  readonly policy: Policy;
  readonly static: boolean;
  readonly handler: unknown;
}

/** How the host serves the screen (what `views.<id>` holds in luxel.config.ts for a view file). */
export interface RouteSpec {
  /**
   * The screen's address, a static path fixed at build: "/", "/pricing", "/docs/getting-started".
   * Without it the screen keeps its id address, /<variant>/<file name>. No parameter segment yet.
   */
  readonly path?: string;
  /** Private screens: where an anonymous user is sent (a screen, or a view id). */
  readonly loginView?: ScreenDeclaration | string;
  /** Public screens: where a signed-in user is sent instead. */
  readonly whenAuthenticated?: ScreenDeclaration | string;
  /** Static screens: the input that names the account, for the per-account sign-in limit. */
  readonly identity?: string;
  readonly accountLimit?: 'refuse' | 'delay' | 'handler';
  readonly normalize?: Readonly<Record<string, 'NFC' | 'NFKC' | 'none'>>;
  readonly styles?: readonly string[];
  readonly variants?: readonly string[];
  readonly pollMs?: number;
  readonly stream?: boolean;
  readonly lang?: string;
}

export interface ViewHelpers<S, E extends Readonly<Record<string, EventDecl>>> {
  readonly state: Accessors<S>;
  readonly events: { readonly [K in keyof E]: EventAccessor<E[K]['inputs']> };
}

/** A screen as the compiler and the host read it. The id is the file's name, set when it is registered. */
type ScreenSubject = 'none' | { readonly kind: string; readonly resolve: SubjectResolver };

export interface ScreenDeclaration {
  readonly subject?: ScreenSubject;
  readonly [SCREEN]: true;
  readonly state: StateTree;
  readonly messages: MessagesDecl;
  readonly route: RouteSpec;
  readonly load: LoadDecl;
  /** P4 (ADR-068): what the screen's stateVersion represents (`'user'`: the user's own state; `'view'`: shared). Required with a write event (LUXEL-E067). */
  readonly lockScope?: 'view' | 'user';
  readonly events: Readonly<Record<string, EventDecl>>;
  /** Runs at build time only, with the accessors; returns the view's elements. */
  readonly view: () => unknown;
  /** Each event's name on the wire, from its key: `signOut` is "sign.out" (the protocol's names are lowercase segments). */
  readonly wire: Readonly<Record<string, string>>;
  /** The view id (the file name without `.screen.tsx`); empty until the compiler or the host sets it. */
  id: string;
}

export interface ScreenBuilder<S extends StateTree, M extends MessagesDecl> {
  /** The state accessors, for helpers outside a handler. */
  readonly state: Accessors<S>;
  /** Types only (`typeof contacts.types.values`): never read at run time. */
  readonly types: { readonly values: Values<S, M>; readonly complete: Complete<S, M>; readonly message: Message<M>; readonly messages: MessageFns<M> };
  /** The load: who may open the screen, and how its state is read. */
  load<P extends Policy>(policy: P, handler: (ctx: LoadContext<S, M, P>) => Promise<Result<'load', S, M>>): LoadDecl;
  /** The load of a static public screen: it runs once, without a session, and everyone gets the same page. */
  staticLoad(handler?: (ctx: StaticLoadContext<S, M>) => Promise<Result<'load', S, M>>): LoadDecl;
  /** An event: its policy, inputs and parameter, and its handler. */
  event<P extends Policy, const I extends InputsDecl = Record<never, never>, R extends ParamSpec | undefined = undefined>(
    spec: EventSpec<P, I, R>,
    handler: (input: InputValues<I>, ctx: EventContext<S, M, P, R, P['effect']>) => Promise<Result<'event', S, M>>,
    options?: EventOptions<I>,
  ): EventDecl<I>;
  /** The screen: its route, load, events and view. `export default` it from `<id>.screen.tsx`. */
  define<const E extends Readonly<Record<string, EventDecl>>>(parts: { route?: RouteSpec; load: LoadDecl; subject?: ScreenSubject; lockScope?: 'view' | 'user'; events?: E; view: (helpers: ViewHelpers<S, E>) => unknown }): ScreenDeclaration;
}

/** Declares a screen's schema: its state and its messages. Data only; handlers and the view come with `define`. */
export function screen<const S extends StateTree, const M extends MessagesDecl = Record<never, never>>(schema: { state: S; messages?: M }): ScreenBuilder<S, M> {
  const state = accessors(schema.state, '') as Accessors<S>;
  const messages = (schema.messages ?? {}) as MessagesDecl;
  return {
    state,
    types: undefined as never,
    load: (policy, handler) => Object.freeze({ policy, static: false, handler }),
    staticLoad: (handler) => Object.freeze({ policy: { public: true as const }, static: true, handler }),
    event: (spec, handler, options) => Object.freeze({ policy: spec.policy, inputs: (spec.inputs ?? {}) as never, param: spec.param, ...(spec.target !== undefined ? { target: spec.target } : {}), handler, options }),
    define: (parts) => {
      const events = (parts.events ?? {}) as Readonly<Record<string, EventDecl>>;
      const eventAccessors: Record<string, unknown> = {};
      const wire: Record<string, string> = {};
      for (const [name, decl] of Object.entries(events)) {
        const inputs: Record<string, InputAccessor> = {};
        const sent = name.replace(/[A-Z]/g, (letter) => `.${letter.toLowerCase()}`);
        wire[name] = sent;
        for (const [field, spec] of Object.entries(decl.inputs)) inputs[field] = Object.freeze({ [INPUT]: Object.freeze({ event: sent, name: field, spec }), input: `${name}.${field}` });
        eventAccessors[name] = Object.freeze({ [EVENT]: sent, inputs: Object.freeze(inputs) });
      }
      const helpers = Object.freeze({ state, events: Object.freeze(eventAccessors) });
      return {
        [SCREEN]: true,
        state: schema.state,
        messages,
        route: parts.route ?? {},
        load: parts.load,
        ...(parts.subject !== undefined ? { subject: parts.subject } : {}),
        ...(parts.lockScope !== undefined ? { lockScope: parts.lockScope } : {}),
        events,
        view: () => parts.view(helpers as never),
        wire: Object.freeze(wire),
        id: '',
      };
    },
  };
}

export function isScreen(value: unknown): value is ScreenDeclaration {
  return typeof value === 'object' && value !== null && (value as { [SCREEN]?: unknown })[SCREEN] === true;
}
export function isBind(value: unknown): value is Bind<StateLeaf> {
  return typeof value === 'object' && value !== null && typeof (value as { [BIND]?: unknown })[BIND] === 'string';
}
export function isEventAccessor(value: unknown): value is EventAccessor {
  return typeof value === 'object' && value !== null && typeof (value as { [EVENT]?: unknown })[EVENT] === 'string';
}
export function isInputAccessor(value: unknown): value is InputAccessor {
  return typeof value === 'object' && value !== null && typeof (value as { [INPUT]?: unknown })[INPUT] === 'object';
}
