// Sprint 12.3 (C5 review; ADR-061, "C5: the route table", point 11): the modules a build evaluates
// (luxel.config.ts, the server contract, each view file) run under the build-time traps, from their
// first line: what they declare is compiled into public outputs, so it cannot depend on the
// environment, the clock, randomness or the network. And the traps are gone when the load returns.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { types } from 'node:util';
import { loadModule } from '../src/load.js';

// Inside the package, so that "@luxel-framework/ui" resolves for the view files.
const TMP = join(import.meta.dirname, '..', '..', '.tmp-build-time-traps');
mkdirSync(TMP, { recursive: true });
after(() => rmSync(TMP, { recursive: true, force: true }));

const VARIABLE = 'LUXEL_TEST_BUILD_TIME_TRAP';
process.env[VARIABLE] = 'value-from-the-environment';
after(() => {
  delete process.env[VARIABLE];
});

async function load(files: Record<string, string>, entry: string, options: { jsx: boolean; data?: boolean }) {
  const root = mkdtempSync(join(TMP, 'p-'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, '..'), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  const realNow = Date.now;
  const loaded = await loadModule(root, join(root, entry), options);
  // Whatever happened, the process has its globals back.
  assert.equal(process.env[VARIABLE], 'value-from-the-environment');
  assert.equal(Date.now, realNow);
  assert.equal(typeof Date.now(), 'number');
  assert.equal(typeof Math.random(), 'number');
  assert.equal(typeof new Date().toISOString(), 'string');
  return loaded;
}
const refusal = (loaded: Awaited<ReturnType<typeof load>>) => {
  assert.equal(loaded.ok, false);
  if (loaded.ok) throw new Error('unreachable');
  assert.equal(loaded.diagnostics.length, 1);
  const d = loaded.diagnostics[0];
  if (!d) throw new Error('unreachable');
  return `${d.code} ${d.file}:${d.line}`;
};

test('control: a module of literals loads, with Node\'s own modules, and gives its default export', async () => {
  const loaded = await load({ 'luxel.config.ts': "import { posix } from 'node:path';\nexport default { home: posix.join('/', 'pricing'), views: { a: { path: '/a' } } };\n" }, 'luxel.config.ts', { jsx: false, data: true });
  assert.equal(loaded.ok, true);
  if (loaded.ok) assert.deepEqual(loaded.module['default'], { home: '/pricing', views: { a: { path: '/a' } } });
});

test('the environment: read directly, through a helper file, by enumeration or by `in`, it is LUXEL-E054 at the read', async () => {
  const config = (expression: string) => `export default {\n  views: {\n    a: { path: ${expression} },\n  },\n};\n`;
  assert.equal(refusal(await load({ 'luxel.config.ts': config(`\`/\${process.env.${VARIABLE}}\``) }, 'luxel.config.ts', { jsx: false, data: true })), 'LUXEL-E054 luxel.config.ts:3');
  assert.equal(refusal(await load({ 'luxel.config.ts': config(`\`/\${process.env['${VARIABLE}']}\``) }, 'luxel.config.ts', { jsx: false, data: true })), 'LUXEL-E054 luxel.config.ts:3');
  assert.equal(refusal(await load({ 'luxel.config.ts': config(`'/' + Object.keys(process.env).length`) }, 'luxel.config.ts', { jsx: false, data: true })), 'LUXEL-E054 luxel.config.ts:3');
  assert.equal(refusal(await load({ 'luxel.config.ts': config(`'${VARIABLE}' in process.env ? '/a' : '/b'`) }, 'luxel.config.ts', { jsx: false, data: true })), 'LUXEL-E054 luxel.config.ts:3');
  const helper = { 'luxel.config.ts': `import { secretPath } from './src/names.js';\n${config('secretPath()')}`, 'src/names.ts': `// a helper\nexport const secretPath = () => '/' + process.env.${VARIABLE};\n` };
  assert.equal(refusal(await load(helper, 'luxel.config.ts', { jsx: false, data: true })), 'LUXEL-E054 src/names.ts:2');
  const viaNode = { 'luxel.config.ts': `import { env } from 'node:process';\n${config(`'/' + env.${VARIABLE}`)}` };
  assert.match(refusal(await load(viaNode, 'luxel.config.ts', { jsx: false, data: true })), /^LUXEL-E054 /);
});

test('a getter that would read the environment later is read here, under the traps', async () => {
  const lazy = `export default {\n  views: { a: { get path() { return '/' + process.env.${VARIABLE}; } } },\n};\n`;
  assert.equal(refusal(await load({ 'luxel.config.ts': lazy }, 'luxel.config.ts', { jsx: false, data: true })), 'LUXEL-E054 luxel.config.ts:2');
  // And a getter of literals is read once: what the build keeps is plain data.
  const counted = "let n = 0;\nexport default { views: { a: { get path() { n += 1; return n === 1 ? '/first' : '/later'; } } } };\n";
  const loaded = await load({ 'luxel.config.ts': counted }, 'luxel.config.ts', { jsx: false, data: true });
  assert.equal(loaded.ok, true);
  if (!loaded.ok) return;
  const views = (loaded.module['default'] as { views: { a: { path: string } } }).views;
  assert.equal(views.a.path, '/first');
  assert.equal(views.a.path, '/first');
  assert.equal(Object.getOwnPropertyDescriptor(views.a, 'path')?.get, undefined);
});

test('the clock, randomness and the network: LUXEL-E026 and LUXEL-E052', async () => {
  const config = (expression: string) => `export default {\n  titleSuffix: String(${expression}),\n};\n`;
  for (const [expression, code] of [
    ['Date.now()', 'LUXEL-E026'],
    ['new Date().getFullYear()', 'LUXEL-E026'],
    ['Math.random()', 'LUXEL-E026'],
    ["typeof fetch('http://127.0.0.1:9/')", 'LUXEL-E052'],
  ] as const) {
    assert.equal(refusal(await load({ 'luxel.config.ts': config(expression) }, 'luxel.config.ts', { jsx: false, data: true })), `${code} luxel.config.ts:2`, expression);
  }
  // A date with arguments is a literal like any other.
  const fixed = await load({ 'luxel.config.ts': config("new Date('2026-12-03T00:00:00Z').getUTCFullYear()") }, 'luxel.config.ts', { jsx: false, data: true });
  assert.equal(fixed.ok && (fixed.module['default'] as { titleSuffix: string }).titleSuffix, '2026');
});

test('a view file: the environment read at the top of the module is LUXEL-E054, as inside the view function', async () => {
  const top = `import { Text, View } from '@luxel-framework/ui';\nconst API = String(process.env.${VARIABLE} ?? '');\nexport default function Cart() {\n  return (<View title="Cart" dataClass="internal"><Text id="api">{API}</Text></View>);\n}\n`;
  assert.equal(refusal(await load({ 'src/views/cart.view.tsx': top }, 'src/views/cart.view.tsx', { jsx: true })), 'LUXEL-E054 src/views/cart.view.tsx:2');
  const control = "import { Text, View } from '@luxel-framework/ui';\nconst API = 'literal';\nexport default function Cart() {\n  return (<View title=\"Cart\" dataClass=\"internal\"><Text id=\"api\">{API}</Text></View>);\n}\n";
  const loaded = await load({ 'src/views/cart.view.tsx': control }, 'src/views/cart.view.tsx', { jsx: true });
  assert.equal(loaded.ok, true);
  if (loaded.ok) assert.equal(typeof loaded.module['default'], 'function');
});

test('a module that awaits at its top level does not load: it is evaluated synchronously (the bundler says so, as for screens)', async () => {
  const awaited = "const value = await Promise.resolve('/a');\nexport default { views: { a: { path: value } } };\n";
  assert.match(refusal(await load({ 'luxel.config.ts': awaited }, 'luxel.config.ts', { jsx: false, data: true })), /^LUXEL-E000 luxel\.config\.ts:1$/);
});

test('a module that throws is still a diagnostic, and the traps are lifted', async () => {
  assert.match(refusal(await load({ 'luxel.config.ts': "throw new Error('boom');\n" }, 'luxel.config.ts', { jsx: false, data: true })), /^LUXEL-E024 luxel\.config\.ts:1$/);
});

/* ── the snapshot leaves nothing live (second review of C5) ── */
const DATA = { jsx: false, data: true } as const;
const message = (loaded: Awaited<ReturnType<typeof load>>) => {
  assert.equal(loaded.ok, false);
  if (loaded.ok) throw new Error('unreachable');
  const d = loaded.diagnostics[0];
  return `${d?.code} ${d?.message}`;
};
/** No accessor, no Proxy, no function and no object of a class anywhere in `value`. */
function assertPlain(value: unknown, at = 'default'): void {
  if (value === null || ['string', 'number', 'boolean', 'undefined'].includes(typeof value)) return;
  assert.equal(typeof value, 'object', at);
  assert.equal(types.isProxy(value), false, at);
  const proto = Object.getPrototypeOf(value) as unknown;
  assert.ok(proto === Object.prototype || proto === Array.prototype, at);
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    assert.equal(descriptor.get, undefined, `${at}.${key}`);
    assert.equal(descriptor.set, undefined, `${at}.${key}`);
    if (!(Array.isArray(value) && key === 'length')) assertPlain(descriptor.value, `${at}.${key}`);
  }
  assert.deepEqual(Object.getOwnPropertySymbols(value), [], at);
}

test('an object of a class is refused by the name of its property: its getter never runs after the traps', async () => {
  const instance = `class Route {\n  get path() { return '/' + process.env.${VARIABLE}; }\n}\nexport default { views: { about: new Route() } };\n`;
  assert.match(message(await load({ 'luxel.config.ts': instance }, 'luxel.config.ts', DATA)), /^LUXEL-E024 "views\.about" in luxel\.config\.ts is an object of the class Route\./);
  const ownGetterOnInstance = `class Route {\n  constructor() { Object.defineProperty(this, 'path', { enumerable: true, get: () => '/' + process.env.${VARIABLE} }); }\n}\nexport default { views: { about: new Route() } };\n`;
  assert.match(message(await load({ 'luxel.config.ts': ownGetterOnInstance }, 'luxel.config.ts', DATA)), /^LUXEL-E024 "views\.about" .* an object of the class Route\./);
  const prototypeGetter = `const lazy = { get path() { return '/' + process.env.${VARIABLE}; } };\nexport default { views: { about: Object.create(lazy) } };\n`;
  assert.match(message(await load({ 'luxel.config.ts': prototypeGetter }, 'luxel.config.ts', DATA)), /^LUXEL-E024 "views\.about" .* an object with a prototype of its own\./);
  const nested = `class Lazy {\n  toString() { return String(process.env.${VARIABLE}); }\n}\nexport default { views: { about: { variants: ['dom', [new Lazy()]] } } };\n`;
  assert.match(message(await load({ 'luxel.config.ts': nested }, 'luxel.config.ts', DATA)), /^LUXEL-E024 "views\.about\.variants\[1\]\[0\]" .* an object of the class Lazy\./);
  for (const [expression, what] of [
    ["new Date('2026-12-03')", /an object of the class Date/],
    ["new Map([['path', '/a']])", /an object of the class Map/],
    ["Symbol('x')", /a symbol/],
    ['10n', /a bigint/],
  ] as const) {
    assert.match(message(await load({ 'luxel.config.ts': `export default { views: { about: { path: ${expression} } } };\n` }, 'luxel.config.ts', DATA)), what, expression);
  }
});

test('a list is a plain Array: an object of a class that extends Array is refused like any other class instance', async () => {
  const subclass = `class Paths extends Array {\n  get 0() { return '/' + process.env.${VARIABLE}; }\n}\nexport default { views: { about: { variants: new Paths() } } };\n`;
  assert.match(message(await load({ 'luxel.config.ts': subclass }, 'luxel.config.ts', DATA)), /^LUXEL-E024 "views\.about\.variants" in luxel\.config\.ts is an object of the class Paths\./);
  const reprototyped = "const list = ['dom'];\nObject.setPrototypeOf(list, { get length() { return 1; } });\nexport default { views: { about: { variants: list } } };\n";
  assert.match(message(await load({ 'luxel.config.ts': reprototyped }, 'luxel.config.ts', DATA)), /^LUXEL-E024 "views\.about\.variants" /);
  // Control: a plain list, and a Proxy of one, are copied.
  const loaded = await load({ 'luxel.config.ts': "export default { a: ['dom'], b: new Proxy(['dom', 'visual'], {}) };\n" }, 'luxel.config.ts', DATA);
  assert.equal(loaded.ok, true);
  if (loaded.ok) {
    assertPlain(loaded.module['default']);
    assert.deepEqual(loaded.module['default'], { a: ['dom'], b: ['dom', 'visual'] });
  }
});

test('a list holds its items and nothing else: one with a field of its own (a toJSON, a named property, a symbol) is refused by name (ADR-065 §24, class C)', async () => {
  // The copy keeps the items only, so the field would be dropped without a word: an `audience` whose own toJSON
  // answers something else was accepted as the list it shows.
  const withToJson = "export default { identity: { audience: Object.assign(['account'], { toJSON() { return ['kept-out-of-the-message']; } }) } };\n";
  const refused = message(await load({ 'luxel.config.ts': withToJson }, 'luxel.config.ts', DATA));
  assert.match(refused, /^LUXEL-E024 "identity\.audience" in luxel\.config\.ts is a list with a field of its own\./);
  assert.ok(!refused.includes('kept-out-of-the-message'), 'the message names the field, never what it would answer');
  const named = "export default { views: { about: { variants: Object.assign(['dom'], { note: 'x' }) } } };\n";
  assert.match(message(await load({ 'luxel.config.ts': named }, 'luxel.config.ts', DATA)), /^LUXEL-E024 "views\.about\.variants" in luxel\.config\.ts is a list with a field of its own\./);
  const symbol = "const list = ['dom'];\nlist[Symbol.for('extra')] = 'x';\nexport default { views: { about: { variants: list } } };\n";
  assert.match(message(await load({ 'luxel.config.ts': symbol }, 'luxel.config.ts', DATA)), /^LUXEL-E024 "views\.about\.variants" .* a list with a field of its own\./);
  // Control: a plain list (also one inside a list) is copied as before.
  const loaded = await load({ 'luxel.config.ts': "export default { a: ['dom', 'visual'], b: [['x'], []] };\n" }, 'luxel.config.ts', DATA);
  assert.equal(loaded.ok, true);
  if (loaded.ok) assert.deepEqual(loaded.module['default'], { a: ['dom', 'visual'], b: [['x'], []] });
});

test('a function is refused wherever it is: nothing of the configuration is called later', async () => {
  const later = `export default { views: { about: { path: () => '/' + process.env.${VARIABLE} } } };\n`;
  assert.match(message(await load({ 'luxel.config.ts': later }, 'luxel.config.ts', DATA)), /^LUXEL-E024 "views\.about\.path" in luxel\.config\.ts is a function\./);
  const coerced = `export default { titleSuffix: { toString() { return String(process.env.${VARIABLE}); } } };\n`;
  assert.match(message(await load({ 'luxel.config.ts': coerced }, 'luxel.config.ts', DATA)), /^LUXEL-E024 "titleSuffix\.toString" .* a function\./);
  assert.match(message(await load({ 'luxel.config.ts': 'export default () => ({});\n' }, 'luxel.config.ts', DATA)), /^LUXEL-E024 Its default export in luxel\.config\.ts is a function\./);
});

test('a Proxy is read through once, under the traps, and is not kept', async () => {
  // It reads the environment when asked: caught, because it is asked here.
  const reads = `export default { views: { about: new Proxy({ path: '/a' }, { get: () => '/' + process.env.${VARIABLE} }) } };\n`;
  assert.equal(refusal(await load({ 'luxel.config.ts': reads }, 'luxel.config.ts', DATA)), 'LUXEL-E054 luxel.config.ts:1');
  // It answers with a literal the first time and would answer with something else later: the copy has the first answer only.
  const twoFaced = "let asked = 0;\nconst about = new Proxy({ path: '/a' }, { get: (target, key) => (key === 'path' ? ((asked += 1) === 1 ? '/first' : '/later') : target[key]) });\nexport default { views: { about }, list: new Proxy(['x', 'y'], {}) };\n";
  const loaded = await load({ 'luxel.config.ts': twoFaced }, 'luxel.config.ts', DATA);
  assert.equal(loaded.ok, true);
  if (!loaded.ok) return;
  assertPlain(loaded.module['default']);
  assert.deepEqual(loaded.module['default'], { views: { about: { path: '/first' } }, list: ['x', 'y'] });
  assert.deepEqual(Object.keys(loaded.module), ['default']);
});

test('what a configuration and a contract really hold is copied whole: shared objects, null prototypes, a "__proto__" key as data', async () => {
  const source = "const fields = { name: { type: 'text' } };\nconst bare = Object.assign(Object.create(null), { a: 1 });\nexport default { one: { fields }, two: { fields }, bare, odd: JSON.parse('{\"__proto__\": {\"path\": \"/x\"}}'), n: [1, 2.5, true, null, undefined, ''] };\n";
  const loaded = await load({ 'luxel.config.ts': source }, 'luxel.config.ts', DATA);
  assert.equal(loaded.ok, true);
  if (!loaded.ok) return;
  const value = loaded.module['default'] as Record<string, Record<string, unknown>>;
  assertPlain(value);
  assert.deepEqual(value['one'], { fields: { name: { type: 'text' } } });
  assert.equal(value['one']?.['fields'], value['two']?.['fields']);
  assert.deepEqual(value['bare'], { a: 1 });
  assert.deepEqual(value['n'], [1, 2.5, true, null, undefined, '']);
  // The key is data on the copy; the copy's prototype is Object.prototype, with no `path`.
  assert.equal(Object.hasOwn(value['odd'] as object, '__proto__'), true);
  assert.equal((value['odd'] as { path?: unknown }).path, undefined);
});
