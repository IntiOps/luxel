// The server half of screen files (ADR-061, DRAFT): turns each screen declaration into the load and
// event definitions the host already runs (defineLoad / defineEvent). Nothing changes in how an event
// is authorized, scoped, made idempotent or versioned: a screen's handler is called by the same
// adapter, after the same checks, with a context that speaks the screen's API (ctx.update, typed
// messages, accessors) and is translated here to state paths.
//
// The generated server entry (.luxel/events.mjs) calls screenDefinitions({ <id>: <screen>, … }) and
// exports the result; luxel-host picks the definitions up like any others.
import { type Changes, defineEvent, defineLoad, defineSubject, type Definition, type EventDefinition, type EventOptions, eventRef, type Rejection, type RequestIdentity, type Snapshot, type ViewSpec, viewRef, withRequestIdentity } from './index.js';
import { isPromise } from 'node:util/types';
import { BIND, isScreen, type Message, type MessagesDecl, SCREEN, type ScreenDeclaration, type StateLeaf, type StateTree } from './screen.js';

type AnyContext = {
  session: { id: string; userId: string | null; roles?: readonly string[]; displayName?: string; identity?: RequestIdentity };
  tx: unknown;
  lang: string;
  message: (key: string, ...args: string[]) => unknown;
  plural: (key: string, count: number, ...args: string[]) => unknown;
};
type AnyChanges = Changes<ViewSpec>;

const isLeaf = (node: StateLeaf | StateTree): node is StateLeaf => typeof (node as StateLeaf).type === 'string';
const isMessage = (value: unknown): value is Message<unknown> => typeof value === 'object' && value !== null && typeof (value as { message?: unknown }).message === 'string' && Array.isArray((value as { args?: unknown }).args);

/** `ctx.message.<key>(…)`: plain objects naming the key, the arguments and (plurals) the count. */
function messageFns(messages: MessagesDecl): Record<string, (...args: unknown[]) => Message<unknown>> {
  const fns: Record<string, (...args: unknown[]) => Message<unknown>> = {};
  for (const [key, form] of Object.entries(messages)) {
    fns[key] = typeof form === 'string' ? (...args) => ({ message: key, args: args.map(String) }) : (count, ...args) => ({ message: key, args: args.map(String), count: Number(count) });
  }
  return Object.freeze(fns);
}

/** A screen message as the view adapter takes it: the plural variant is chosen by the adapter's own `plural`. */
const wire = (ctx: AnyContext, value: unknown): unknown => (isMessage(value) ? (value.count !== undefined ? ctx.plural(value.message, value.count, ...value.args) : ctx.message(value.message, ...value.args)) : value);

/** A value of a leaf, with every message in it (a text, an option label, an item field) made a wire message. */
function wireValue(ctx: AnyContext, value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => (typeof item === 'object' && item !== null && !isMessage(item) ? Object.fromEntries(Object.entries(item as Record<string, unknown>).map(([k, v]) => [k, wire(ctx, v)])) : wire(ctx, item)));
  return wire(ctx, value);
}

/**
 * ADR-072: a value still pending (a native promise; nothing of it is read to decide). The adapter receives a
 * promise of the wire value, so a late value has the conversion of a settled one. The copy is marked handled:
 * where the adapter refuses it (a write, a load) its failure must not become an unhandled rejection.
 */
const then = Promise.prototype.then;
function pendingValue(ctx: AnyContext, value: Promise<unknown>): Promise<unknown> {
  const wired = then.call(value, (settled) => wireValue(ctx, settled)) as Promise<unknown>;
  then.call(wired, undefined, () => undefined);
  return wired;
}

function pendingFn(ctx: AnyContext, source: () => unknown): () => unknown {
  return () => {
    const returned = Reflect.apply(source, undefined, []);
    return isPromise(returned) ? pendingValue(ctx, returned) : wireValue(ctx, returned);
  };
}

/**
 * Every native promise in a values tree is consumed before anything is validated (review finding 5): whatever is
 * refused afterwards (an unknown key, a group given as pending, a write, a load), a value that fails later is never
 * an unhandled rejection, which would end the host process.
 */
function consumePending(values: unknown, depth: number): void {
  if (typeof values !== 'object' || values === null || depth > 32) return;
  if (isPromise(values)) return void then.call(values, undefined, () => undefined);
  for (const key of Object.keys(values)) {
    const descriptor = Object.getOwnPropertyDescriptor(values, key);
    if (descriptor && 'value' in descriptor) consumePending(descriptor.value, depth + 1);
  }
}

/** The values tree of a screen, flattened to the state paths the view adapter knows. Unknown keys are refused. */
function flatten(ctx: AnyContext, tree: StateTree, values: unknown, prefix: string, out: [string, unknown][]): void {
  if (!prefix) consumePending(values, 0);
  if (typeof values !== 'object' || values === null || Array.isArray(values)) throw new TypeError(`a screen's values must be an object shaped like its state (at "${prefix || '(root)'}")`);
  for (const [key, value] of Object.entries(values as Record<string, unknown>)) {
    if (value === undefined) continue;
    const path = prefix ? `${prefix}.${key}` : key;
    const node = Object.hasOwn(tree, key) ? tree[key] : undefined;
    if (node === undefined) throw new TypeError(`"${path}" is not in the screen's state`);
    // ADR-073: a pending value given as a function stays a function for the view adapter, which decides whether
    // this pass calls it; when it does, what it returns has the conversion of a settled value.
    if (isLeaf(node)) out.push([path, typeof value === 'function' ? pendingFn(ctx, value as () => unknown) : isPromise(value) ? pendingValue(ctx, value) : wireValue(ctx, value)]);
    else if (isPromise(value) || typeof value === 'function') throw new TypeError(`"${path}" is a group of the screen's state: a pending value is given for one value, not for a group`);
    else flatten(ctx, node, value, path, out);
  }
}

/** The leaf at a path of a state tree, if any. */
function leafAt(tree: StateTree, path: string): StateLeaf | undefined {
  let node: StateLeaf | StateTree | undefined = tree;
  for (const segment of path.split('.')) {
    if (node === undefined || isLeaf(node)) return undefined;
    node = Object.hasOwn(node, segment) ? node[segment] : undefined;
  }
  return node !== undefined && isLeaf(node) ? node : undefined;
}

/**
 * The path of a collection accessor, only if it is THIS screen's: its leaf must be the very object
 * this screen declared at that path. Another screen's accessor (even with the same path) is refused.
 */
const collectionPath = (screen: ScreenDeclaration, bind: unknown): string => {
  const path = typeof bind === 'object' && bind !== null ? (bind as Record<symbol, unknown>)[BIND] : undefined;
  const leaf = typeof path === 'string' ? leafAt(screen.state, path) : undefined;
  if (typeof path !== 'string' || leaf === undefined || leaf !== (bind as { leaf?: unknown }).leaf || leaf.type !== 'collection') throw new TypeError('expected a collection accessor of this screen (ctx.state.<collection>)');
  return path;
};
const itemFields = (ctx: AnyContext, fields: unknown): Record<string, unknown> => Object.fromEntries(Object.entries((fields ?? {}) as Record<string, unknown>).map(([k, v]) => [k, wire(ctx, v)]));
const targetId = (to: unknown): string => {
  const id = typeof to === 'string' ? to : isScreen(to) ? to.id : '';
  if (!id) throw new TypeError('navigate() takes a screen (import it) or a view id');
  return id;
};

const RESULT = Symbol('luxel.screen-result');
const KIND = Symbol('luxel.screen-result-kind');
type Wrapped = { [RESULT]: AnyChanges | Rejection | Snapshot<ViewSpec>; [KIND]: 'load' | 'event' };

/** The screen's Changes API over the view adapter's: every call returns a new wrapper. */
function wrapChanges(ctx: AnyContext, screen: ScreenDeclaration, inner: AnyChanges): Record<string | symbol, unknown> {
  const next = (changes: AnyChanges) => wrapChanges(ctx, screen, changes);
  // The adapter's path-typed methods, called with paths computed here from the screen's own state.
  const raw = inner as unknown as {
    set(path: string, value: unknown): AnyChanges;
    item(path: string, key: string, fields: Record<string, unknown>): AnyChanges;
    insert(path: string, key: string, fields: Record<string, unknown>, after: string): AnyChanges;
    remove(path: string, key: string): AnyChanges;
    move(path: string, key: string, after: string): AnyChanges;
    success(message: string, ...args: string[]): AnyChanges;
  };
  return {
    [RESULT]: inner,
    [KIND]: 'event',
    update: (values: unknown) => {
      const flat: [string, unknown][] = [];
      flatten(ctx, screen.state, values, '', flat);
      let changes = inner;
      for (const [path, value] of flat) changes = (changes as unknown as typeof raw).set(path, value);
      return next(changes);
    },
    item: (of: unknown, key: string, fields: unknown) => next(raw.item(collectionPath(screen, of), key, itemFields(ctx, fields))),
    insert: (of: unknown, key: string, fields: unknown, after: string) => next(raw.insert(collectionPath(screen, of), key, itemFields(ctx, fields), after)),
    remove: (of: unknown, key: string) => next(raw.remove(collectionPath(screen, of), key)),
    move: (of: unknown, key: string, after: string) => next(raw.move(collectionPath(screen, of), key, after)),
    success: (message: unknown) => {
      if (!isMessage(message)) throw new TypeError('success() takes a message of the screen: ctx.message.<key>(…)');
      const picked = wire(ctx, message) as { message: string; args: string[] };
      return next(raw.success(picked.message, ...picked.args));
    },
    navigate: (to: unknown) => next(inner.navigate(targetId(to))),
    signIn: (principal: Parameters<AnyChanges['signIn']>[0]) => next(inner.signIn(principal)),
    signOut: () => next(inner.signOut()),
    version: (version: number) => next(inner.version(version)),
  };
}

const unwrap = (result: unknown, kind: 'load' | 'event', what: string): AnyChanges | Rejection | Snapshot<ViewSpec> => {
  const wrapped = typeof result === 'object' && result !== null ? (result as Partial<Wrapped>) : {};
  if (wrapped[RESULT] === undefined || wrapped[KIND] !== kind) throw new TypeError(`${what} must return what its own context gives: ${kind === 'load' ? 'ctx.snapshot(version, values)' : 'ctx.update(…), another change of ctx, or ctx.reject(…)'}`);
  return wrapped[RESULT];
};

/**
 * The parts of the adapter's context a screen handler reads THROUGH the adapter's own object, so
 * that what the adapter refuses stays refused: a static load's `session` and a read's `eventId`
 * throw there, and they throw here.
 */
function passThrough(target: Record<string | symbol, unknown>, inner: object, names: readonly string[]): void {
  for (const name of names) Object.defineProperty(target, name, { enumerable: name !== 'eventId', get: () => (inner as Record<string, unknown>)[name] });
}

function accessorsOf(tree: StateTree, prefix: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, node] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    out[key] = isLeaf(node) ? Object.freeze({ [BIND]: path, leaf: node }) : accessorsOf(node, path);
  }
  return Object.freeze(out);
}

type ScreenHandler = (input: unknown, context: unknown) => Promise<unknown>;
const screenHandlers = new WeakMap<EventDefinition['handler'], ScreenHandler>();

/** The original handler captured by a framework screen wrapper, for the host's surface proof. */
export function screenEventHandler(wrapper: EventDefinition['handler']): ScreenHandler | undefined {
  return screenHandlers.get(wrapper);
}

/** The definitions of one screen. `id` is the view id (the file's name). */
function definitionsOf(id: string, screen: ScreenDeclaration): Definition[] {
  screen.id = id;
  const messages = messageFns(screen.messages);
  const state = accessorsOf(screen.state, '');
  const definitions: Definition[] = [];
  if (screen.subject && screen.subject !== 'none') {
    definitions.push(defineSubject(viewRef<ViewSpec>(id), screen.subject.kind, screen.subject.resolve));
  }

  const load = screen.load.handler as ((ctx: unknown) => Promise<unknown>) | undefined;
  if (typeof load === 'function') {
    definitions.push(
      defineLoad(viewRef<ViewSpec>(id), async (inner) => {
        const ctx = inner as unknown as AnyContext & { snapshot(version: number, values: Record<string, unknown>, fill?: Record<string, unknown>): Snapshot<ViewSpec> };
        const context: Record<string | symbol, unknown> = {
          message: messages,
          state,
          snapshot: (version: number, values: unknown, fill?: unknown): Wrapped => {
            const flat: [string, unknown][] = [];
            flatten(ctx, screen.state, values, '', flat);
            const filled: [string, unknown][] = [];
            if (fill !== undefined) flatten(ctx, screen.state, fill, '', filled);
            return { [RESULT]: fill === undefined ? ctx.snapshot(version, Object.fromEntries(flat)) : ctx.snapshot(version, Object.fromEntries(flat), Object.fromEntries(filled)), [KIND]: 'load' };
          },
        };
        passThrough(context, ctx, ['tx', 'lang', 'signal']);
        // A static load's context throws when its session is read: read through, so it still does.
        if (screen.load.static) passThrough(context, ctx, ['session']);
        else Object.defineProperty(context, 'session', { enumerable: true, get: () => withRequestIdentity({ id: ctx.session.id, userId: ctx.session.userId, roles: ctx.session.roles ?? [], ...(ctx.session.displayName ? { displayName: ctx.session.displayName } : {}) }, ctx.session.identity) });
        return unwrap(await load(context), 'load', `The load of screen "${id}"`) as Snapshot<ViewSpec>;
      }),
    );
  }

  for (const [name, decl] of Object.entries(screen.events)) {
    const handler = decl.handler as ScreenHandler;
    if (typeof handler !== 'function') throw new TypeError(`Event "${name}" of screen "${id}" has no handler`);
    const definition = defineEvent(
      eventRef<ViewSpec, string>(id, screen.wire[name] ?? name),
      async (input, inner) => {
        const ctx = inner as unknown as AnyContext & AnyChanges & { seen: number; throttled?: boolean; param?: string; eventId?: string; reject(code: string, message: unknown): Rejection };
        const context: Record<string | symbol, unknown> = {
          ...wrapChanges(ctx, screen, ctx),
          message: messages,
          state,
          reject: (code: string, message: unknown): Wrapped => ({ [RESULT]: ctx.reject(code, wire(ctx, message)), [KIND]: 'event' }),
        };
        // `eventId` included: a read's context throws when it is read (ADR-050).
        passThrough(context, ctx, ['tx', 'lang', 'seen', 'throttled', 'eventId', ...('signal' in ctx ? ['signal'] : []), ...(decl.param ? ['param', 'target'] : [])]);
        // The session a screen handler sees always has its roles (none: an empty list).
        Object.defineProperty(context, 'session', { enumerable: true, get: () => withRequestIdentity({ id: ctx.session.id, userId: ctx.session.userId, roles: ctx.session.roles ?? [], ...(ctx.session.displayName ? { displayName: ctx.session.displayName } : {}) }, ctx.session.identity) });
        return unwrap(await handler(input, context), 'event', `Event "${name}" of screen "${id}"`) as AnyChanges | Rejection;
      },
      (decl.options ?? {}) as EventOptions<unknown>,
    );
    screenHandlers.set(definition.handler, handler);
    definitions.push(definition);
  }
  return definitions;
}

/** Every definition of the app's screens: `{ <view id>: <the screen file's default export> }`. */
export function screenDefinitions(screens: Readonly<Record<string, unknown>>): Definition[] {
  const entries = Object.entries(screens);
  // Ids first: a handler may navigate to a screen registered after its own.
  for (const [id, screen] of entries) {
    if (typeof screen !== 'object' || screen === null || (screen as { [SCREEN]?: unknown })[SCREEN] !== true) throw new TypeError(`src/screens/${id}.screen.tsx does not export a screen by default`);
    (screen as ScreenDeclaration).id = id;
  }
  return entries.flatMap(([id, screen]) => definitionsOf(id, screen as ScreenDeclaration));
}
