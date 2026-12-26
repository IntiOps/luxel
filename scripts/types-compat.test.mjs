// scripts/types-compat.mjs: how a declaration file becomes comparable declarations, what counts as a change, what
// the allowlist must hold, which version is the baseline, and that a baseline that cannot be fetched is an error.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { baselineVersion, checkAllowlist, compare, declarations, entryExports, fetchBaseline, fingerprint, probe, stripComments, surface, typeEntries, typeParameters } from './types-compat.mjs';

function tree(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'luxel-types-compat-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), typeof text === 'string' ? text : JSON.stringify(text));
  }
  return dir;
}

test('comments are removed, strings are kept, the lines stay where they were', () => {
  assert.equal(stripComments('a /* x */ b // c\nd'), 'a  b \nd');
  assert.equal(stripComments('type U = "http://x" | `a//b` | \'/*\'; // gone'), 'type U = "http://x" | `a//b` | \'/*\'; ');
  assert.equal(stripComments('/**\n * doc\n */\nexport type A = 1;').split('\n').length, 4);
});

test('a declaration file is cut into named top-level declarations; white space and comments do not count', () => {
  const a = declarations(['/** doc */', 'export interface A {', '    /** the id */', '    readonly id: string;', '}', 'type Hidden = 1;', 'export declare function f(a: string): void;', 'export declare function f(a: number): void;', "export { x } from './x.js';", "export * from './y.js';", 'export {};'].join('\n'));
  assert.deepEqual([...a.keys()], ['A', 'Hidden', 'f', '(module)']);
  assert.deepEqual(a.get('A'), { exported: true, text: 'export interface A { readonly id: string; }', keywords: ['interface'] });
  assert.deepEqual(a.get('f').keywords, ['function', 'function']);
  assert.equal(a.get('Hidden').exported, false);
  assert.equal(a.get('f').text, 'export declare function f(a: string): void;\nexport declare function f(a: number): void;');
  const b = declarations('export interface A {\n  readonly id: string; // changed comment\n}\n');
  assert.equal(b.get('A').text, a.get('A').text);
});

test('the surface of a package: its exports map and every declaration reachable from a types entry', (t) => {
  const dir = tree(t, {
    'package.json': { name: 'p', version: '1.2.3', exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' }, './sub': { types: './dist/sub.d.ts', default: './dist/sub.js' }, './package.json': './package.json' } },
    'dist/index.d.ts': "import type { Inner } from './inner.js';\nexport declare const VERSION = \"1.2.3\";\nexport type Outer = Inner;\n",
    'dist/inner.d.ts': 'export interface Inner {\n  a: string;\n}\n',
    'dist/sub.d.ts': 'export type Sub = import("./deep/x.js").X;\n',
    'dist/deep/x.d.ts': 'export type X = 1;\n',
    'dist/unreachable.d.ts': 'export type Never = 1;\n',
  });
  const s = surface(dir);
  assert.deepEqual([...s.keys()].sort(), ['dist/deep/x.d.ts X', 'dist/index.d.ts (module)', 'dist/index.d.ts Outer', 'dist/index.d.ts VERSION', 'dist/inner.d.ts Inner', 'dist/sub.d.ts Sub', 'exports .', 'exports ./package.json', 'exports ./sub']);
  assert.equal(s.get('dist/index.d.ts VERSION').text, 'export declare const VERSION = "<version>";', "the package's own version is not a change");
  assert.deepEqual(typeEntries({ types: './d.d.ts' }), [{ subpath: '.', target: './d.d.ts' }]);
});

test('a changed member, a removed declaration and a removed subpath are changes; an added declaration is "added"', () => {
  const before = new Map([['f A', { exported: true, text: 'export interface A { a: string; }' }], ['f B', { exported: true, text: 'export type B = 1;' }], ['exports ./x', { exported: true, text: '"./x.js"' }]]);
  const after = new Map([['f A', { exported: true, text: 'export interface A { a: string; b: number; }' }], ['f C', { exported: true, text: 'export type C = 2;' }]]);
  assert.deepEqual(compare(before, after).map((c) => `${c.kind} ${c.key}`), ['removed exports ./x', 'changed f A', 'removed f B', 'added f C']);
  assert.deepEqual(compare(before, before), []);
});

test('the allowlist: every change needs an entry, an added export too; an entry is pinned to the exact change and cannot contradict the checker', () => {
  const change = { package: 'p', key: '. A', kind: 'changed', computed: 'unknown', before: 'export type A = 1;', after: 'export type A = 1 | 2;', detail: '' };
  change.hash = fingerprint(change);
  const added = { package: 'p', key: '. N', kind: 'added', computed: null, before: null, after: 'export type N = 1;', detail: '' };
  added.hash = fingerprint(added);
  const result = { baseline: '1.0.0', changes: [change, added] };
  const entry = { package: 'p', declaration: '. A', kind: 'changed', hash: change.hash, reason: 'A admits 2, which nothing returned before.', breaksPreviousPrograms: 'no' };
  const forAdded = { package: 'p', declaration: '. N', kind: 'added', hash: added.hash, reason: 'A new name for the count of rows.', breaksPreviousPrograms: 'no' };
  const problems = (entries, r = result) => checkAllowlist(r, { baseline: '1.0.0', entries }).problems;

  assert.deepEqual(problems([entry, forAdded]), []);
  // 0.5.0: what a release adds is listed too.
  assert.deepEqual(problems([entry]), [`unlisted added declaration: p . N (hash ${added.hash})`]);
  assert.match(problems([forAdded])[0], /^unlisted changed declaration: p \. A/);
  // The declaration changed again after the entry was reviewed: the entry no longer covers it.
  const again = { ...change, after: 'export type A = string;' };
  again.hash = fingerprint(again);
  assert.equal(problems([entry], { baseline: '1.0.0', changes: [again] }).length, 2, 'unlisted change and an entry that matches nothing');
  // The same texts with another verdict of the checker are another change.
  assert.notEqual(fingerprint({ ...change, computed: 'breaks' }), change.hash);
  assert.match(problems([{ ...entry, reason: '' }, forAdded])[0], /one-line reason/);
  assert.match(problems([{ ...entry, breaksPreviousPrograms: 'maybe' }, forAdded])[0], /"yes" or "no"/);
  assert.match(problems([{ ...entry, breaksPreviousPrograms: 'yes' }, forAdded])[0], /who approved/);
  assert.deepEqual(problems([{ ...entry, breaksPreviousPrograms: 'yes', approvedBy: 'owner' }, forAdded]), []);
  assert.match(checkAllowlist(result, { baseline: '0.9.0', entries: [entry, forAdded] }).problems[0], /reviewed against 0\.9\.0/);
  assert.match(problems([entry, forAdded, { ...entry, declaration: '. Gone' }])[0], /matches no change/);
  // Where the checker computed a break, or a name is gone, "no" is not an answer.
  for (const computed of [{ ...change, computed: 'breaks', detail: 'TS2322 …' }, { ...change, kind: 'removed', computed: 'breaks', after: null }]) {
    computed.hash = fingerprint(computed);
    const listed = { ...entry, kind: computed.kind, hash: computed.hash };
    assert.match(problems([listed], { baseline: '1.0.0', changes: [computed] })[0], /the entry says "no", the type checker says a previous program can stop compiling/);
    assert.deepEqual(problems([{ ...listed, breaksPreviousPrograms: 'yes', approvedBy: 'owner' }], { baseline: '1.0.0', changes: [computed] }), []);
  }
});

test('type parameters are read from a declaration, with their constraints and without their defaults', () => {
  assert.deepEqual(typeParameters('export type Complete<S, M> = [keyof S] extends [never] ? 1 : 2;'), [{ name: 'S', constraint: null }, { name: 'M', constraint: null }]);
  assert.deepEqual(typeParameters('export interface A<V extends ViewSpec, Tx = unknown> extends B<V, Tx> { }'), [{ name: 'V', constraint: 'ViewSpec' }, { name: 'Tx', constraint: null }]);
  assert.deepEqual(typeParameters('export type F<const T extends (a: string) => Map<string, number>, U extends Record<string, T> = Record<never, never>> = T;'), [{ name: 'T', constraint: '(a: string) => Map<string, number>' }, { name: 'U', constraint: 'Record<string, T>' }]);
  assert.deepEqual(typeParameters('export interface Plain { a: string; }'), []);
  assert.deepEqual(typeParameters('export declare function f<T>(a: T): void;'), [], 'a value is compared by typeof: its parameters are its own');
});

/** Two versions of a package `p` (and of `q`, which re-exports it), as installed trees with declaration files. */
function versions(t, before, after) {
  const pkg = (version, index, extra = {}) => ({
    'p/package.json': { name: 'p', version, exports: { '.': { types: './dist/index.d.ts' }, './sub': { types: './dist/sub.d.ts' } } },
    'p/dist/index.d.ts': index,
    'p/dist/inner.d.ts': 'export interface Inner {\n    a: string;\n}\nexport declare const KEY: unique symbol;\n',
    'p/dist/sub.d.ts': "export type { Inner as Renamed } from './inner.js';\n",
    'q/package.json': { name: 'q', version, exports: { '.': { types: './dist/index.d.ts' } } },
    'q/dist/index.d.ts': "export * from 'p';\n",
    ...extra,
  });
  const old = tree(t, pkg('1.0.0', before));
  const now = tree(t, pkg('1.1.0', after));
  const work = tree(t, {});
  const dirs = (root) => new Map([['p', join(root, 'p')], ['q', join(root, 'q')]]);
  const verdicts = probe({ work, previous: dirs(old), current: dirs(now), typeRoots: [resolve(import.meta.dirname, '..', 'node_modules', '@types')] });
  return { verdicts, work, of: (name, from = 'p .') => verdicts.get(`${from} ${name}`)?.verdict };
}

test('the type checker compares two versions of each export: equivalent, breaks, compatible, or it cannot say', (t) => {
  const HEAD = "import type { Inner } from './inner.js';\nimport { KEY } from './inner.js';\nexport { type Inner, KEY } from './inner.js';\n";
  const before = `${HEAD}${[
    'export interface Same {\n    a: string;\n    b: number;\n    readonly [KEY]: Inner;\n}',
    'export interface Reordered {\n    a: string;\n    b?: number;\n}',
    'export interface GainsRequired {\n    a: string;\n}',
    'export interface GainsOptional {\n    a: string;\n}',
    "export type Widened = 'a' | 'b';",
    'export type Generic<T extends Inner, U = string> = {\n    readonly [K in keyof T]: T[K] | U;\n};',
    'export type GenericNarrowed<T> = {\n    readonly [K in keyof T]?: T[K] | (() => T[K]);\n};',
    'export type Tighter<T> = T[];',
    'export declare function sameFn(a: Inner): string;',
    'export declare function takesLess(a: GainsRequired): void;',
    'export declare function returnsNarrower(): string | number;',
    'export declare const VERSION = "1.0.0";',
    'export declare class Opaque {\n    #private;\n    private hidden;\n    go(): void;\n}',
    'export declare namespace NS {\n    const x: number;\n}',
    'export type Gone = 1;',
  ].join('\n')}\n`;
  const after = `${HEAD}${[
    'export interface Same {\n    a: string;\n    b: number;\n    readonly [KEY]: Inner;\n}',
    '/** Members in another order, a comment, a helper inlined. */\nexport interface Reordered {\n    b?: number | undefined;\n    a: string;\n}',
    'export interface GainsRequired {\n    a: string;\n    signal: AbortSignal;\n}',
    'export interface GainsOptional {\n    a: string;\n    extra?: number;\n}',
    "export type Widened = 'a' | 'b' | 'c';",
    'export type Generic<T extends Inner, U = string> = {\n    readonly [K in keyof T]: U | T[K];\n};',
    'export type GenericNarrowed<T> = {\n    readonly [K in keyof T]?: T[K];\n};',
    'export type Tighter<T extends string> = T[];',
    'export declare function sameFn(value: Inner): string;',
    'export declare function takesLess(a: GainsRequired): void;',
    'export declare function returnsNarrower(): string;',
    'export declare const VERSION = "1.1.0";',
    'export declare class Opaque {\n    #private;\n    private hidden;\n    go(): void;\n}',
    'export declare namespace NS {\n    const x: number;\n}',
    'export type Fresh = 2;',
  ].join('\n')}\n`;
  const { of, verdicts, work } = versions(t, before, after);
  // Not a change: identical, reordered, a renamed parameter, the package's own version, a unique symbol key.
  for (const name of ['Same', 'Reordered', 'Generic', 'sameFn', 'VERSION', 'Inner', 'KEY', 'Opaque']) assert.equal(of(name), 'equivalent', name);
  // An optional member more is assignable both ways: equivalent for a program that compiled before.
  assert.equal(of('GainsOptional'), 'equivalent');
  // A program can stop compiling: it builds the value (a member became required), or reads it (the type widened),
  // for every type argument (a generic mapped type), or its type arguments are no longer accepted.
  assert.equal(of('GainsRequired'), 'breaks');
  assert.deepEqual([verdicts.get('p . GainsRequired').oldToNew, verdicts.get('p . GainsRequired').newToOld], [false, true]);
  assert.match(verdicts.get('p . GainsRequired').detail, /Property 'signal' is missing in type 'old:GainsRequired'/);
  assert.equal(of('Widened'), 'breaks');
  assert.deepEqual([verdicts.get('p . Widened').oldToNew, verdicts.get('p . Widened').newToOld], [true, false]);
  assert.equal(of('GenericNarrowed'), 'breaks');
  assert.equal(of('Tighter'), 'breaks');
  // A function is compared as a value: the new one must be usable where the old one was.
  assert.equal(of('takesLess'), 'breaks', 'it asks for more of its argument');
  assert.equal(of('returnsNarrower'), 'compatible', 'usable wherever the old one was, but not the same');
  assert.equal(of('NS'), 'unknown', 'a namespace is not probed');
  // Only names both versions have are asked; the rest is added or removed (diffAgainstBaseline).
  assert.equal(of('Gone'), undefined);
  assert.equal(of('Fresh'), undefined);
  // Another entry point, a renamed re-export, and a package that re-exports another one whole.
  assert.equal(of('Renamed', 'p ./sub'), 'equivalent');
  assert.equal(of('GainsRequired', 'q .'), 'breaks');
  const names = entryExports(join(work, 'new', 'node_modules', 'q')).entries.get('.').names;
  assert.ok(names.has('Fresh') && !names.has('Gone') && names.get('Generic').type && names.get('sameFn').value);
});

test('the control: a declaration the checker cannot relate to its own copy is "it cannot say", never a break', (t) => {
  // A class with a protected member is nominal: two copies of the same declaration are unrelated types.
  const hard = 'export declare class Base {\n    protected state: string;\n}\nexport declare function uses(base: Base): void;\n';
  const { of } = versions(t, hard, hard.replace('): void', ', more?: string): void'));
  assert.equal(of('Base'), 'unknown');
  assert.equal(of('uses'), 'unknown');
});

test('the baseline is the newest release section of the changelog older than the manifests\' version', (t) => {
  const root = (version, changelog) =>
    tree(t, { 'packages/a/package.json': { name: 'a', version }, 'packages/b/package.json': { name: 'b', version, private: true }, 'CHANGELOG.md': changelog });
  const log = '## [Unreleased]\n\n## [0.4.1] - 2026-12-25\n\n## [0.4.0] - 2026-12-23\n\n## [0.4.0-beta.1] - 2026-12-20\n\n## [0.3.1] - 2026-12-23\n';
  assert.equal(baselineVersion(root('0.4.1', log)), '0.4.0', 'a release head: its own version is not published yet');
  assert.equal(baselineVersion(root('0.5.0', log)), '0.4.1');
  assert.equal(baselineVersion(root('0.4.0', log)), '0.3.1', 'a pre-release section is not a baseline');
  assert.equal(baselineVersion(root('0.4.1-beta.1', log)), '0.4.0');
  assert.throws(() => baselineVersion(root('0.3.1', log)), /no release section older than 0\.3\.1/);
});

test('a baseline that cannot be fetched is an error that says so: nothing is compared, nothing passes', (t) => {
  const cache = tree(t, {});
  const saved = { ...process.env };
  t.after(() => {
    for (const key of ['npm_config_registry', 'npm_config_fetch_retries', 'npm_config_offline']) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });
  // No registry answers on the discard port; no retry, so the test does not wait for npm's back-off.
  process.env.npm_config_registry = 'http://127.0.0.1:9/';
  process.env.npm_config_fetch_retries = '0';
  assert.throws(() => fetchBaseline('0.4.0', ['@luxel-framework/server'], { cache }), /cannot fetch @luxel-framework\/server@0\.4\.0 from the registry[\s\S]*Nothing was compared/);
});
