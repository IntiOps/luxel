// Sprint 12.3 (ADR-061 §2): the half of screen compilation that RUNS the screens' code. It evaluates
// the screens bundle, reads each declaration and runs each view, and gives back data only (JSON):
// no function and no object of the screens leaves this module. That is what lets the build run it
// in another process with no access to files, child processes, workers or the network
// (screen-confined.ts). The build never calls it in its own process.
//
// It imports nothing that reads the project: node:vm, the view expansion, the build-time traps.
import { compileFunction } from 'node:vm';
import type { EventPolicy, LoadPolicy, StateTree, ViewContract, ViewRouteConfig } from './config.js';
import { type Diagnostic, diagnostic, type Location } from './diagnostics.js';
import { guardBuildTime, ViewMisuse } from './guard.js';
import { type ComponentNode, expand, type IrNode, ITEM_FIELD, itemField, serverOnlyUse } from './ir.js';

const SCREEN = Symbol.for('luxel.screen');
const BIND = Symbol.for('luxel.bind');
const EVENT = Symbol.for('luxel.event');
const INPUT = Symbol.for('luxel.input');
const STAND_IN = Symbol.for('luxel.stand-in');
/** The one mark a stand-in token answers: its label. The view expansion reads it (ir.ts). */
const SERVER_ONLY = Symbol.for('luxel.server-only');

/** What the compiler reads of a screen declaration (the shape @luxel-framework/server/screen builds). */
export interface ScreenModule {
  state: StateTree;
  messages: Readonly<Record<string, string | { plural: Readonly<Record<string, string>> }>>;
  route: Readonly<Record<string, unknown>>;
  load: { policy: { roles?: readonly string[]; public?: true }; static: boolean; handler: unknown };
  /** P4 (ADR-068): the screen's lock scope, as written (the build checks it, LUXEL-E067). */
  lockScope?: unknown;
  subject?: 'none' | { kind: string; resolve: unknown };
  events: Readonly<Record<string, { policy: { roles?: readonly string[]; public?: true; effect?: 'write' | 'read' }; inputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>; param: { kind: string } | undefined; target?: EventPolicy['target']; handler: unknown }>>;
  view: () => unknown;
  /** Each event's name on the wire, by its key. */
  wire: Readonly<Record<string, string>>;
  id: string;
}

/** Server code was used while the build evaluated a screen. */
export class ServerOnlyUse extends Error {
  constructor(
    readonly what: string,
    readonly how: 'called' | 'constructed' | 'read as a value' | 'written',
  ) {
    super(`${what} was ${how} at build time`);
    // Read by name where importing this class would be a cycle (ir.ts, compile-view.ts).
    this.name = 'ServerOnlyUse';
  }
}

/**
 * An inert token standing for something a server-only module exports. Reading a property gives
 * another token (also through the wrapper objects a bundler puts around a module: the token is its
 * own prototype's stand-in), so named, default and namespace imports all resolve; any USE throws.
 * A token is truthy, like any object: `if (serverValue)` at build time takes the true branch
 * whatever the real value would be (documented in ADR-061; no value of the module is involved).
 */
function token(label: string): unknown {
  const fail = (how: ServerOnlyUse['how']) => () => {
    throw new ServerOnlyUse(label, how);
  };
  // A plain function as the target: callable and constructible, so both traps can explain.
  const target = function standIn() {};
  const self: unknown = new Proxy(target, {
    get: (_target, prop) => {
      if (prop === Symbol.toPrimitive || prop === 'toString' || prop === 'valueOf' || prop === 'toJSON') return fail('read as a value');
      if (prop === SERVER_ONLY) return label;
      // Not a module namespace, not a thenable, and none of the compiler's other marks.
      if (typeof prop === 'symbol' || prop === '__esModule' || prop === 'then') return undefined;
      return token(`${label}.${prop}`);
    },
    apply: fail('called'),
    construct: fail('constructed') as unknown as () => object,
    set: fail('written'),
    defineProperty: fail('written'),
    deleteProperty: fail('written'),
    // An object created from this one (a bundler's module wrapper) finds every name here.
    getPrototypeOf: () => self as object,
  });
  return self;
}

/* ------------------------------------------------------------------ */
/* The contract and the route a screen declares                        */
/* ------------------------------------------------------------------ */

/** The view contract of a screen: what `server/contract.ts` holds for a view file. */
function screenContract(screen: ScreenModule): ViewContract {
  const messages: Record<string, string> = {};
  for (const [key, form] of Object.entries(screen.messages)) {
    if (typeof form === 'string') messages[key] = form;
    else for (const [category, text] of Object.entries(form.plural)) messages[`${key}.${category}`] = text;
  }
  const events: Record<string, EventPolicy> = {};
  for (const [name, decl] of Object.entries(screen.events)) {
    // Object authorization: the kind of every id the event carries (its parameter, a select input).
    const refs: Record<string, string> = {};
    if (decl.param) refs['param'] = decl.param.kind;
    // An input cannot be named "param" (checkScreenEvents): that slot is the parameter's.
    for (const [input, spec] of Object.entries(decl.inputs)) if (input !== 'param' && typeof spec['ref'] === 'string') refs[input] = spec['ref'];
    events[screen.wire[name] ?? name] = {
      ...(decl.policy.public === true ? { public: true as const } : { roles: decl.policy.roles ?? [] }),
      ...(decl.policy.effect !== undefined ? { effect: decl.policy.effect } : {}),
      ...(decl.target !== undefined ? { target: decl.target } : {}),
      ...(Object.keys(refs).length > 0 ? { refs } : {}),
    };
  }
  const load: LoadPolicy = screen.load.policy.public === true ? { public: true } : { roles: screen.load.policy.roles ?? [] };
  // Only metadata crosses the process boundary. An invalid resolver leaves an invalid kind for E076.
  const subject = screen.subject === undefined || screen.subject === 'none' ? screen.subject
    : { kind: typeof screen.subject?.resolve === 'function' ? screen.subject.kind : '' };
  return { state: screen.state, load, events, messages, ...(subject === undefined ? {} : { subject }), ...(screen.lockScope !== undefined ? { lockScope: screen.lockScope as 'view' | 'user' } : {}) };
}

const idOf = (target: unknown): string | undefined => (typeof target === 'string' ? target : typeof target === 'object' && target !== null && (target as { [SCREEN]?: unknown })[SCREEN] === true ? (target as ScreenModule).id : undefined);

/** The route of a screen: what `views.<id>` holds in luxel.config.ts for a view file. */
function screenRoute(screen: ScreenModule): ViewRouteConfig {
  const r = screen.route as Record<string, unknown>;
  const isPublic = screen.load.policy.public === true;
  const loginView = idOf(r['loginView']);
  const whenAuthenticated = idOf(r['whenAuthenticated']);
  return {
    // Whatever was written: the route table refuses what is not a static path, with its diagnostic (LUXEL-E064).
    ...(r['path'] !== undefined ? { path: r['path'] as string } : {}),
    ...(isPublic ? { public: true } : {}),
    ...(screen.load.static ? { static: true } : {}),
    ...(loginView !== undefined ? { loginView } : {}),
    ...(whenAuthenticated !== undefined ? { whenAuthenticated } : {}),
    ...(typeof r['identity'] === 'string' ? { identity: r['identity'] } : {}),
    ...(r['accountLimit'] !== undefined ? { accountLimit: r['accountLimit'] as NonNullable<ViewRouteConfig['accountLimit']> } : {}),
    ...(r['normalize'] !== undefined ? { normalize: r['normalize'] as NonNullable<ViewRouteConfig['normalize']> } : {}),
    ...(Array.isArray(r['styles']) ? { styles: r['styles'] as string[] } : {}),
    ...(Array.isArray(r['variants']) ? { variants: r['variants'] as string[] } : {}),
    ...(typeof r['pollMs'] === 'number' ? { pollMs: r['pollMs'] } : {}),
    ...(typeof r['stream'] === 'boolean' ? { stream: r['stream'] } : {}),
    ...(typeof r['lang'] === 'string' ? { lang: r['lang'] } : {}),
  };
}

/* ------------------------------------------------------------------ */
/* Accessors → what the analyzer reads                                  */
/* ------------------------------------------------------------------ */

/** Props that name server state or an event: in a screen they are accessors, never strings. */
const STATE_PROPS: Readonly<Record<string, readonly string[]>> = { Chart: ['scale', 'columns'], Select: ['options'] };
const BIND_PROPS = ['bind'];
const EVENT_PROPS = ['event', 'changeEvent'];
const INPUT_PROPS = ['type', 'maxLength', 'required', 'min', 'max'];

const mark = (value: unknown, symbol: symbol): unknown => (typeof value === 'object' && value !== null ? (value as Record<symbol, unknown>)[symbol] : undefined);
type InputMark = { event: string; name: string; spec: Record<string, unknown> };

/**
 * Rewrites, in place, the accessors of a screen's view into the strings the analyzer reads, and
 * refuses strings where an accessor belongs (LUXEL-E061). What each event really sends is checked
 * after the analysis, against the analyzer's own result (checkScreenEvents).
 */
function lowerAccessors(nodes: IrNode[], diagnostics: Diagnostic[]): void {
  const refuse = (node: ComponentNode, message: string, suggestion: string) => diagnostics.push(diagnostic('LUXEL-E061', node.at, message, suggestion));
  /** An input accessor's name; anything else in its place is refused. */
  const inputName = (node: ComponentNode, prop: string, value: unknown, alsoActionId: boolean): unknown => {
    const ref = mark(value, INPUT) as InputMark | undefined;
    if (ref) return ref.name;
    if (alsoActionId && typeof value === 'string') return value;
    refuse(node, `${prop} on <${node.name}> must name inputs with their accessors.`, `Write ${prop === 'fields' ? 'fields={[events.<event>.inputs.<name>]}' : `onSuccess={{ ${prop}: ${prop === 'clear' ? '[events.<event>.inputs.<name>]' : 'events.<event>.inputs.<name>'} }}`}.`);
    return undefined;
  };
  const lower = (node: ComponentNode): void => {
    const props = node.props;
    for (const prop of [...BIND_PROPS, ...(STATE_PROPS[node.name] ?? [])]) {
      const value = props[prop];
      if (value === undefined) continue;
      const path = mark(value, BIND);
      if (typeof path === 'string') {
        props[prop] = path;
        // The collection's key is declared once, with the collection.
        const leaf = (value as { leaf?: { type?: unknown; key?: unknown; page?: unknown; maxItems?: unknown } }).leaf;
        if (node.name === 'Collection' && prop === 'bind' && props['itemKey'] === undefined && leaf?.type === 'collection' && typeof leaf.key === 'string') props['itemKey'] = leaf.key;
        // Sprint 12.3 (C14): so is the bound of a list declared exempt from the page size (`page: false,
        // maxItems`): the accessor carries it, and the view may leave `maxItems` out. With a path string
        // (the older form) nothing carries it, and the view writes it.
        if (node.name === 'Collection' && prop === 'bind' && props['maxItems'] === undefined && leaf?.type === 'collection' && leaf.page === false && typeof leaf.maxItems === 'number') props['maxItems'] = leaf.maxItems;
      } else if (typeof value === 'string') {
        refuse(node, `${prop}="${value}" on <${node.name}>: a screen names its state with an accessor, not a string.`, `Write ${prop}={state.${value}} (the view receives { state, events }).`);
      }
    }
    for (const prop of EVENT_PROPS) {
      const value = props[prop];
      if (value === undefined) continue;
      const name = mark(value, EVENT);
      if (typeof name === 'string') props[prop] = name;
      else if (typeof value === 'string') refuse(node, `${prop}="${value}" on <${node.name}>: a screen names its events with an accessor, not a string.`, `Write ${prop}={events.${value}}.`);
    }
    if (node.name === 'Field' || node.name === 'Select') {
      const ref = mark(props['for'], INPUT) as InputMark | undefined;
      if (ref && props['name'] !== undefined) {
        refuse(node, `<${node.name}> has both "for" and "name".`, 'Keep for={…}: the input is declared with its event, and its name comes from there.');
      } else if (ref) {
        delete props['for'];
        props['name'] = ref.name;
        for (const key of INPUT_PROPS) {
          if (props[key] !== undefined) refuse(node, `"${key}" on <${node.name} for=…>: the input's ${key} is declared with the event (inputs: { ${ref.name}: input({ ${key}: … }) }).`, `Remove ${key} here.`);
          else if (ref.spec[key] !== undefined) props[key] = ref.spec[key];
        }
      } else if (props['for'] !== undefined) {
        refuse(node, `"for" on <${node.name}> must be an input of one of the screen's events.`, 'Write for={events.<event>.inputs.<name>}.');
      } else if (typeof props['name'] === 'string') {
        refuse(node, `<${node.name} name="${props['name']}">: in a screen an input is declared with its event and referenced here.`, `Declare inputs: { ${props['name']}: input({…}) } in the event and write for={events.<event>.inputs.${props['name']}}.`);
      }
    }
    if (node.name === 'Action' && Array.isArray(props['fields'])) props['fields'] = (props['fields'] as unknown[]).map((v) => inputName(node, 'fields', v, false));
    const transitions = props['onSuccess'];
    if (typeof transitions === 'object' && transitions !== null && !Array.isArray(transitions)) {
      // Only the accessors change: unknown keys and wrong shapes stay for the analyzer to report.
      const t = { ...(transitions as Record<string, unknown>) };
      if (Array.isArray(t['clear'])) t['clear'] = (t['clear'] as unknown[]).map((v) => inputName(node, 'clear', v, false));
      if (t['focus'] !== undefined) t['focus'] = inputName(node, 'focus', t['focus'], true);
      props['onSuccess'] = t;
    }
  };
  const visit = (node: IrNode): void => {
    if (node.kind !== 'component') return;
    lower(node);
    for (const child of node.children) visit(child);
    for (const child of node.template ?? []) visit(child);
  };
  for (const node of nodes) visit(node);
}

/* ------------------------------------------------------------------ */
/* What leaves this module: data                                        */
/* ------------------------------------------------------------------ */

/** A value of a tree's props, as JSON. The marks say what a value was when it is not JSON's own. */
export type Encoded = null | string | number | boolean | Encoded[] | { [key: string]: Encoded };
const MARK = '$luxel';

/**
 * Props hold text, numbers, lists and plain objects, plus: item fields (placeholders of a collection
 * item), and whatever an author put there by mistake (a function, a symbol), which the analyzer
 * reports. Each of those crosses as a mark; nothing is called or read beyond own keys.
 */
/** Sets an own key, also one named "__proto__" (an assignment would set the prototype instead). */
const own = <T>(target: Record<string, T>, key: string, value: T): void => void Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });

export function encode(value: unknown, depth = 0): Encoded {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : { [MARK]: 'number', text: String(value) };
  if (value === undefined) return { [MARK]: 'undefined' };
  if (typeof value === 'function') {
    const standIn = (value as unknown as Record<symbol, unknown>)[SERVER_ONLY];
    return typeof standIn === 'string' ? { [MARK]: 'server-only', label: standIn } : { [MARK]: 'function' };
  }
  if (typeof value !== 'object' || depth > 32) return { [MARK]: 'opaque', tag: Object.prototype.toString.call(value) };
  const field = (value as Record<symbol, unknown>)[ITEM_FIELD];
  if (typeof field === 'string') return { [MARK]: 'item-field', name: field };
  if (Array.isArray(value)) return value.map((v) => encode(v, depth + 1));
  // Any other object crosses as what the analyzer can read of it: its own enumerable keys, and for
  // an object of a class also what its prototypes give (a getter, a shared value), kept apart so
  // that its own keys are still only its own.
  const out: { [key: string]: Encoded } = {};
  for (const [key, v] of Object.entries(value)) own(out, key, encode(v, depth + 1));
  // Starting at the object itself: an own key that is not enumerable can be read and is not listed either.
  const inherited: { [key: string]: Encoded } = {};
  for (let proto = value as object | null; proto !== null && proto !== Object.prototype; proto = Object.getPrototypeOf(proto) as object | null) {
    for (const key of Object.getOwnPropertyNames(proto)) {
      if (key === 'constructor' || Object.hasOwn(out, key) || Object.hasOwn(inherited, key)) continue;
      let read: unknown;
      try {
        read = (value as Record<string, unknown>)[key];
      } catch {
        continue;
      }
      // Methods stay behind: nothing of the screens is called on the other side.
      if (typeof read !== 'function') own(inherited, key, encode(read, depth + 1));
    }
  }
  // A key named like the mark, there too, is a key and not a mark.
  if (Object.keys(inherited).length > 0) return { [MARK]: 'object', value: out, inherited: Object.hasOwn(inherited, MARK) ? { [MARK]: 'object', value: inherited } : inherited };
  return Object.hasOwn(out, MARK) ? { [MARK]: 'object', value: out } : out;
}

/** A tree, with its props encoded. */
export type EncodedNode = { kind: 'text'; value: string; at: Location } | { kind: 'field'; field: string; at: Location } | { kind: 'component'; name: string; props: { [key: string]: Encoded }; children: EncodedNode[]; at: Location; template?: EncodedNode[] | null };

function encodeNode(node: IrNode): EncodedNode {
  if (node.kind !== 'component') return node;
  const props: { [key: string]: Encoded } = {};
  for (const [key, value] of Object.entries(node.props)) own(props, key, encode(value));
  return { kind: 'component', name: node.name, props, children: node.children.map(encodeNode), at: node.at, ...(node.template !== undefined ? { template: node.template === null ? null : node.template.map(encodeNode) } : {}) };
}

/** The value a mark stood for, as the analyzer expects to find it (inert: nothing of the screens' code is here). */
export function decode(value: Encoded): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(decode);
  const kind = Object.hasOwn(value, MARK) ? value[MARK] : undefined;
  if (kind === 'number') return Number(value['text']);
  if (kind === 'undefined') return undefined;
  if (kind === 'item-field') return itemField(String(value['name']));
  if (kind === 'function') return function placeholder() {};
  if (kind === 'server-only') return Object.defineProperty(function standIn() {}, SERVER_ONLY, { value: String(value['label']) });
  if (kind === 'opaque') return Object.freeze({ [Symbol.toStringTag]: String(value['tag']).slice('[object '.length, -1) });
  const source = kind === 'object' ? (value['value'] as { [key: string]: Encoded }) : value;
  const inherited = kind === 'object' && value['inherited'] !== undefined ? (decode(value['inherited']) as object) : Object.prototype;
  const out = Object.create(inherited) as Record<string, unknown>;
  for (const [key, v] of Object.entries(source)) own(out, key, decode(v));
  return out;
}

export function decodeNode(node: EncodedNode): IrNode {
  if (node.kind !== 'component') return { ...node };
  return { kind: 'component', name: node.name, props: decode(node.props) as Record<string, unknown>, children: node.children.map(decodeNode), at: node.at, ...(node.template !== undefined ? { template: node.template === null ? null : node.template.map(decodeNode) } : {}) };
}

/** One run of a screen's view. `misuse`: a build-time trap fired (the caller locates it in the source). */
export interface ViewRun {
  diagnostics: Diagnostic[];
  misuse?: { code: ViewMisuse['code']; api: string };
  /** Null: the run produced no tree (its diagnostics say why). */
  nodes: EncodedNode[] | null;
}

/** What the build knows of a screen: its declaration as data, its handlers' texts, its view's two runs. */
export interface EvaluatedScreen {
  id: string;
  contract: ViewContract;
  route: ViewRouteConfig;
  messages: ScreenModule['messages'];
  /** Per event key: the names of its inputs, whether it declares a parameter, its handler's own text. */
  events: Record<string, { inputs: string[]; param: boolean; text: string }>;
  wire: Record<string, string>;
  /** The load handler's own text ('' when it is not a function). */
  loadText: string;
  /** The view, run twice (the build compares the two: LUXEL-E026). */
  view: [ViewRun, ViewRun];
}

/** `contract`, `route` and `messages` of an answer are encoded like props (a non-finite number survives JSON): this gives them back. */
export function decodeScreen(screen: EvaluatedScreen): EvaluatedScreen {
  return { ...screen, contract: decode(screen.contract as unknown as Encoded) as ViewContract, route: decode(screen.route as unknown as Encoded) as ViewRouteConfig, messages: decode(screen.messages as unknown as Encoded) as ScreenModule['messages'] };
}

export type Evaluation = { ok: true; screens: EvaluatedScreen[] } | { ok: false; diagnostics: Diagnostic[] };

const textOf = (fn: unknown): string => (typeof fn === 'function' ? Function.prototype.toString.call(fn) : '');

function runView(screen: ScreenModule, at: Location): ViewRun {
  const diagnostics: Diagnostic[] = [];
  let nodes: IrNode[];
  // Network, browser APIs, process.env, time and randomness throw while the view and its helpers run.
  const restore = guardBuildTime();
  try {
    const entry: unknown = screen.view;
    let value: unknown;
    if (typeof entry === 'function') {
      try {
        value = (entry as (props: Record<string, never>) => unknown)({});
      } catch (error) {
        if (error instanceof ViewMisuse) return { diagnostics, misuse: { code: error.code, api: error.api }, nodes: null };
        const server = serverOnlyUse(error, at);
        if (server) diagnostics.push(server);
        else diagnostics.push(diagnostic('LUXEL-E019', at, `The view threw at build time: ${error instanceof Error ? error.message : String(error)}`, 'Views run once, at build time, with static data only. Fix the error in the view function.'));
        return { diagnostics, nodes: null };
      }
    } else {
      value = entry;
    }
    if (value instanceof Promise) {
      value.catch(() => {});
      diagnostics.push(diagnostic('LUXEL-E025', at, 'The view is async (its default export returned a Promise).', 'Views are synchronous: the server reads the data in defineLoad (server/events.ts), and the view shows it with bind="…".'));
      return { diagnostics, nodes: null };
    }
    try {
      nodes = expand(value, at, { diagnostics, fallback: at });
    } catch (error) {
      if (!(error instanceof ViewMisuse)) throw error;
      return { diagnostics, misuse: { code: error.code, api: error.api }, nodes: null };
    }
    // Still under the traps: reading a prop to send it can run a getter the screen defined.
    try {
      lowerAccessors(nodes, diagnostics);
      return { diagnostics, nodes: nodes.map(encodeNode) };
    } catch (error) {
      if (error instanceof ViewMisuse) return { diagnostics, misuse: { code: error.code, api: error.api }, nodes: null };
      const server = serverOnlyUse(error, at);
      diagnostics.push(server ?? diagnostic('LUXEL-E019', at, `A value of the view could not be read at build time: ${error instanceof Error ? error.message : String(error)}`, 'Props hold plain values: text, numbers, lists and plain objects.'));
      return { diagnostics, nodes: null };
    }
  } finally {
    restore();
  }
}

/**
 * Evaluates the screens bundle (CommonJS text, written by the build under the resolver rule) and
 * reads every screen of `items` from it. `at` of an item: where its diagnostics point by default.
 */
export async function evaluateScreens(code: string, items: readonly { id: string; file: string; at: Location }[]): Promise<Evaluation> {
  const at: Location = { file: items[0]?.file ?? 'luxel.config.ts', line: 1, column: 1 };
  const holder = globalThis as unknown as Record<symbol, unknown>;
  const module: { exports: Record<string, unknown> } = { exports: {} };
  // A require() left in the bundle has a computed address (also every computed import(), which the
  // bundler wrote as a promise of a require). Nothing is loaded: it gets a stand-in, and the attempt
  // is recorded, because the build cannot tell what it names.
  const computed: string[] = [];
  const refuseRequire = (specifier: unknown) => {
    const label = `a module loaded with a computed address${typeof specifier === 'string' ? ` (${JSON.stringify(specifier)})` : ''}`;
    computed.push(label);
    return token(label);
  };
  const nextTurn = setImmediate;
  const restore = guardBuildTime();
  holder[STAND_IN] = token;
  try {
    compileFunction(code, ['module', 'exports', 'require'], { filename: 'luxel-screens.cjs' })(module, module.exports, refuseRequire);
    // One turn of the event loop, still under the traps: a computed import() asks for its module in a promise.
    await new Promise<void>((done) => nextTurn(done));
    if (computed.length > 0) {
      return { ok: false, diagnostics: [diagnostic('LUXEL-E060', at, `A screen file (or a file it imports) loads ${computed[0]} while the screens are compiled.`, "At build time only imports with a literal address are followed. Write the address as a string literal, or move the statement into a handler (it runs on the server).")] };
    }
  } catch (failure) {
    if (failure instanceof ServerOnlyUse) {
      return {
        ok: false,
        diagnostics: [diagnostic('LUXEL-E060', at, `Server code ran while the screens were compiled: ${failure.message}.`, 'In a screen file, anything imported from a server module can be used only inside a handler (load, event). Move this statement into the handler, or into the server module itself.')],
      };
    }
    const message = failure instanceof Error ? failure.message : String(failure);
    return { ok: false, diagnostics: [diagnostic('LUXEL-E019', at, `A screen module threw while loading: ${message}`, 'A screen file is evaluated once, at build time, in Node: no browser APIs, no network, no environment, no time, no top-level side effects. Server work belongs inside the handlers.')] };
  } finally {
    restore();
    delete holder[STAND_IN];
  }
  const found: { screen: ScreenModule; item: { id: string; file: string; at: Location } }[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const [index, item] of items.entries()) {
    const screen = module.exports[`s${index}`] as (ScreenModule & { [SCREEN]?: unknown }) | undefined;
    if (typeof screen !== 'object' || screen === null || screen[SCREEN] !== true) {
      diagnostics.push(diagnostic('LUXEL-E018', { file: item.file, line: 1, column: 1 }, `${item.file} does not export a screen by default.`, "const s = screen({ state: {…}, messages: {…} }); export default s.define({ load: s.load(…), events: {…}, view: ({ state, events }) => <View …>…</View> });  (from '@luxel-framework/server/screen')"));
      continue;
    }
    // Every id first: a screen's route may name another screen.
    screen.id = item.id;
    found.push({ screen, item });
  }
  if (diagnostics.length) return { ok: false, diagnostics };
  const screens: EvaluatedScreen[] = [];
  for (const { screen, item } of found) {
    // Under the traps too: reading a declaration to send it can run a getter the screen defined.
    const restoreTraps = guardBuildTime();
    try {
      const events: EvaluatedScreen['events'] = {};
      for (const [event, decl] of Object.entries(screen.events)) events[event] = { inputs: Object.keys(decl.inputs), param: decl.param !== undefined, text: textOf(decl.handler) };
      screens.push({ id: item.id, contract: encode(screenContract(screen)) as unknown as ViewContract, route: encode(screenRoute(screen)) as unknown as ViewRouteConfig, messages: encode(screen.messages) as unknown as ScreenModule['messages'], events, wire: { ...screen.wire }, loadText: textOf(screen.load.handler), view: [runView(screen, item.at), runView(screen, item.at)] });
    } catch (failure) {
      const server = serverOnlyUse(failure, item.at);
      diagnostics.push(server ?? diagnostic('LUXEL-E019', item.at, `The screen's declaration could not be read: ${failure instanceof Error ? failure.message : String(failure)}`, 'Declare the screen with the helpers of @luxel-framework/server/screen, with plain values.'));
    } finally {
      restoreTraps();
    }
  }
  if (diagnostics.length) return { ok: false, diagnostics };
  // Through JSON here too, so that both ways of running this give the build the same thing.
  return JSON.parse(JSON.stringify({ ok: true, screens })) as Evaluation;
}
