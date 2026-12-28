// The type-escape rule of scripts/lint-rules.mjs (Sprint 12.3, criterion D2): each escape in an app
// written as screen files fails the lint, on its line; the same file without them passes; a word
// that only contains "any", a string and a comment do not count.
// 0.6.0, the synchronous-child rule (at the end): a test file that calls fetch( and runs a synchronous child
// fails the lint until scripts/sync-child-exceptions.txt names it with a reason.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const SCRIPT = join(import.meta.dirname, 'lint-rules.mjs');
const TMP = mkdtempSync(join(tmpdir(), 'luxel-lint-'));
after(() => rmSync(TMP, { recursive: true, force: true }));

function lint(files) {
  const root = mkdtempSync(join(TMP, 'tree-'));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  mkdirSync(join(root, 'packages', 'protocol', 'src'), { recursive: true });
  const run = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', env: { ...process.env, LUXEL_LINT_ROOT: root } });
  return { status: run.status, lines: run.stderr.split('\n').filter((line) => line.includes('type escape')) };
}

const SCREEN = 'tests/fixtures/screen-app/src/screens/probe.screen.tsx';
const HELPER = 'tests/fixtures/screen-app/src/parts/format.ts';

test('each type escape in a screen file or a helper fails the lint on its line', () => {
  const result = lint({
    [SCREEN]: ['const a = value as never;', 'const b = value as unknown as string;', 'const c: any = value;', '// @ts-ignore', 'const d = 1;', '// @ts-expect-error', 'const e = 2;', ''].join('\n'),
    [HELPER]: ['export const f = (x: Array<any>) => x;', ''].join('\n'),
  });
  assert.equal(result.status, 1);
  assert.deepEqual(
    result.lines.map((line) => line.split(': ')[0]).sort(),
    [`${HELPER}:1`, `${SCREEN}:1`, `${SCREEN}:2`, `${SCREEN}:3`, `${SCREEN}:4`, `${SCREEN}:6`].sort(),
  );
});

test('the control: no escape, and the word in a name, a string or a comment, pass', () => {
  const result = lint({
    [SCREEN]: ["const company = 'any text, as never said';", '// any comment, as never', 'const many = [company];', "const label = { 'any-key': many };", 'export default label;', ''].join('\n'),
  });
  assert.deepEqual(result.lines, []);
  assert.equal(result.status, 0);
});

// The create-luxel template is in the rule's scope since it is written as screen files.
const TEMPLATE_SCREEN = 'packages/create-luxel/template/src/screens/probe.screen.tsx';
const TEMPLATE_HELPER = 'packages/create-luxel/template/server/format.ts';

test('the create-luxel template is in scope: an escape in a screen or a helper of it fails the lint', () => {
  const result = lint({
    [TEMPLATE_SCREEN]: ['const a = value as never;', 'export default a;', ''].join('\n'),
    [TEMPLATE_HELPER]: ['// @ts-expect-error', 'export const f: number = "x";', ''].join('\n'),
  });
  assert.equal(result.status, 1);
  assert.deepEqual(result.lines.map((line) => line.split(': ')[0]).sort(), [`${TEMPLATE_HELPER}:1`, `${TEMPLATE_SCREEN}:1`].sort());
  const control = lint({ [TEMPLATE_SCREEN]: ['const a = value;', 'export default a;', ''].join('\n') });
  assert.deepEqual(control.lines, []);
  assert.equal(control.status, 0);
});

test('a cast split across lines fails the lint, on the line of its `as`', () => {
  const result = lint({
    [SCREEN]: [
      'const a = value as', //                1
      '  never;', //                          2
      'const b = value as', //                3 (TypeScript takes no line break before an `as`)
      '  unknown as', //                      4
      '  string;', //                         5
      'const c = value as /* why */ never;', // 6
      'const d = value as // why', //         7
      '  never;', //                          8
      'const e:', //                          9
      '  any = value;', //                    10
      '',
    ].join('\n'),
  });
  assert.equal(result.status, 1);
  assert.deepEqual(result.lines.map((line) => line.split(': ')[0]), [`${SCREEN}:1`, `${SCREEN}:3`, `${SCREEN}:6`, `${SCREEN}:7`, `${SCREEN}:10`]);
});

test('a cast inside a template literal fails the lint; the text of the literal does not', () => {
  const result = lint({
    [SCREEN]: [
      'const a = `total ${count as never} items`;', //                    1
      'const b = `as never ${`inner ${(x as unknown as string).length}`} any`;', // 2
      'const c = `first', //                                              3
      '  as never ${value as', //                                         4
      '  never} any`;', //                                                5
      "const d = `${{ key: 'as never' }.any}`;", //                       6: a property, a string
      'const e = `${f({ g: `}` })} ${h as never}`;', //                   7
      '',
    ].join('\n'),
  });
  assert.equal(result.status, 1);
  assert.deepEqual(result.lines.map((line) => line.split(': ')[0]), [`${SCREEN}:1`, `${SCREEN}:2`, `${SCREEN}:4`, `${SCREEN}:7`]);
});

test('the control: text that reads like an escape in a template literal, a string or a comment passes', () => {
  const result = lint({
    [SCREEN]: [
      'const a = `any text, as never said, as unknown as text`;',
      'const b = `several lines',
      '  as never, any of them`;',
      "const c = 'a string with a ` backtick, as never';",
      '/* a block comment over lines: any,',
      '   as never */',
      "const d = { key: 1, 'as never': 2 };",
      'const e = d.any;',
      "const f = <Text id=\"t\">Don't stop</Text>;",
      'const g = `${a} and ${b}`; // any trailing comment, as never',
      'export default [a, b, c, d, e, f, g];',
      '',
    ].join('\n'),
  });
  assert.deepEqual(result.lines, []);
  assert.equal(result.status, 0);
});

test('a directive in any comment fails the lint; the same words in a string do not', () => {
  const result = lint({
    [SCREEN]: ['const a = 1; // @ts-ignore', 'const b = 2;', '/* @ts-expect-error */', "const c = '@ts-ignore';", 'const d = `@ts-expect-error`;', ''].join('\n'),
  });
  assert.equal(result.status, 1);
  assert.deepEqual(result.lines.map((line) => line.split(': ')[0]), [`${SCREEN}:1`, `${SCREEN}:3`]);
});

// The rule parses TSX: JSX text is text, whatever it looks like, and an expression in it is code.
test('JSX: a cast in an expression is found next to text that looks like a comment; prose is not code', () => {
  const result = lint({
    [SCREEN]: [
      'const a = <Text id="a">See https://example.test {value as never}</Text>;', //  1: the reviewer's first case
      'const b = <Text id="b">Add any contact</Text>;', //                            2: prose
      'const c = <Field for={input as never} label="any label, as never" />;', //     3: an attribute expression
      'const d = <Text id="d">as never, as unknown as text // @ts-ignore</Text>;', // 4: prose
      'const e = <Text id="e">{`${count as unknown as string} items`}</Text>;', //    5
      "const f = <Text id=\"f\">Don't {total as never} can't</Text>;", //             6: apostrophes around it
      'export default [a, b, c, d, e, f];',
      '',
    ].join('\n'),
  });
  assert.equal(result.status, 1);
  assert.deepEqual(result.lines.map((line) => line.split(': ')[0]), [`${SCREEN}:1`, `${SCREEN}:3`, `${SCREEN}:5`, `${SCREEN}:6`]);
  const control = lint({
    [SCREEN]: ['const a = <Text id="a">See https://example.test {value}</Text>;', 'const b = <Text id="b">Add any contact, as never before // @ts-ignore</Text>;', 'const s = "as never";', 'export default [a, b, s];', ''].join('\n'),
  });
  assert.deepEqual(control.lines, []);
  assert.equal(control.status, 0);
});

test('the other spellings: a cast through parentheses, an angle-bracket cast in a .ts helper, after text that is not ASCII', () => {
  const result = lint({
    [SCREEN]: ["const label = 'Añadiendo… · página';", 'const a = (value as unknown) as string; // «después»', 'const b = <Text id="b">Página · {n as never}</Text>;', 'export default [label, a, b];', ''].join('\n'),
    [HELPER]: ['export const f = (x: unknown) => <never>x;', 'export const g = (x: unknown) => <string>(<unknown>x);', 'export const h = (x: number | null) => x!;', 'export const i = (x: unknown) => x as string;', ''].join('\n'),
  });
  assert.equal(result.status, 1);
  // A non-null assertion and a cast to another type are not among the escapes the criterion names.
  assert.deepEqual(result.lines.map((line) => line.split(': ')[0]).sort(), [`${HELPER}:1`, `${HELPER}:2`, `${SCREEN}:2`, `${SCREEN}:3`].sort());
});

// Second blind review: parentheses around the asserted type, and `satisfies` or `!` between two casts.
test('a parenthesized type and a `satisfies` or `!` in the chain hide no cast', () => {
  const result = lint({
    [HELPER]: [
      'export const a = (x: unknown) => x as (never);', //                           1
      'export const b = (x: unknown) => (x as (unknown)) as string;', //             2
      'export const c = (x: unknown) => x as ((never));', //                         3
      'export const d = (x: unknown) => <(never)>x;', //                             4
      'export const e = (x: unknown) => <string>(<(unknown)>x);', //                 5
      'export const f: (any) = 1;', //                                               6
      'export const g = (x: unknown): Array<(any)> => [x];', //                      7
      'export const h = (x: unknown) => x as never satisfies string;', //            8
      'export const i = (x: unknown) => (x as unknown satisfies unknown) as string;', // 9
      'export const j = (x: unknown) => (x as unknown)! as string;', //              10
      'export const k = (x: unknown) => x as (any);', //                             11
      'export const l = (x: string) => x satisfies (string);', //                    12: no escape
      'export const m = (x: unknown) => x as (string);', //                          13: no escape
      'export const n = (x: unknown) => (x as (string)) as (number | string);', //   14: no escape
      '',
    ].join('\n'),
  });
  assert.equal(result.status, 1);
  assert.deepEqual(result.lines.map((line) => line.split(': ')[0]), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((n) => `${HELPER}:${n}`));
});

// 0.6.0: a test file that calls fetch( and runs a synchronous child is listed with its reason, or awaits its children.
const EXCEPTIONS = 'scripts/sync-child-exceptions.txt';
function lintChildren(files) {
  const root = mkdtempSync(join(TMP, 'tree-'));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  mkdirSync(join(root, 'packages', 'protocol', 'src'), { recursive: true });
  const run = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', env: { ...process.env, LUXEL_LINT_ROOT: root } });
  return { status: run.status, lines: run.stderr.split('\n').filter((line) => line.includes('sync-child-exceptions')) };
}
const ASKS = "const answer = await fetch('http://127.0.0.1:1/healthz');";
const PROBE = 'tests/security/probe.test.mjs';

test('a test file with fetch( and a synchronous child fails the lint until it is listed with a reason', () => {
  const blocking = ["import { spawnSync } from 'node:child_process';", ASKS, "spawnSync('node', ['x']);", ''].join('\n');
  const found = lintChildren({ [PROBE]: blocking });
  assert.equal(found.status, 1);
  assert.equal(found.lines.length, 1);
  assert.match(found.lines[0], /^tests\/security\/probe\.test\.mjs:1: calls fetch\( and runs a synchronous child: .*\(found: spawnSync\)$/);
  const listed = lintChildren({ [PROBE]: blocking, [EXCEPTIONS]: `# why\n${PROBE} :: the child ends before the first request (by reading)\n` });
  assert.deepEqual(listed.lines, []);
  assert.equal(listed.status, 0);
  // A unit test of a package is a test file too; execFileSync and execSync are synchronous children too.
  for (const [file, call] of [['packages/cli/test/probe.test.ts', "execFileSync('node');"], ['tests/e2e/probe.spec.mjs', "execSync('git status');"]]) {
    const other = lintChildren({ [file]: [ASKS, call, ''].join('\n') });
    assert.equal(other.status, 1, file);
    assert.match(other.lines[0] ?? '', new RegExp(`^${file.replaceAll('.', '\\.')}:1: `));
  }
});

test('the synchronous helpers count as children; a copy without a build, the awaited helpers and a comment do not', () => {
  const cases = {
    'the synchronous luxel': [["import { luxel } from '../helpers/screen-app.mjs';", ASKS, "luxel(['check'], dir);"], 'luxel \\(synchronous\\)'],
    'a helper build': [["import { templateApp } from '../helpers/template-app.mjs';", ASKS, 'const app = templateApp();'], 'templateApp \\(a synchronous build\\)'],
    'a helper build under another name': [["import { CLI, screenApp as fixture } from '../helpers/screen-app.mjs';", ASKS, 'const app = fixture({ build: true });'], 'screenApp \\(a synchronous build\\)'],
  };
  for (const [name, [lines, found]] of Object.entries(cases)) {
    const result = lintChildren({ [PROBE]: [...lines, ''].join('\n') });
    assert.equal(result.status, 1, name);
    assert.match(result.lines[0] ?? '', new RegExp(`\\(found: ${found}\\)$`), name);
  }
  const controls = {
    'a copy without a build': ["import { HOST, screenApp } from '../helpers/screen-app.mjs';", ASKS, 'const app = screenApp({ build: false });'],
    'the awaited helpers': ["import { classicApp, luxel, run } from '../helpers/run-child.mjs';", ASKS, 'const app = await classicApp();', "await luxel(['check'], app.dir);", "await run(['x']);"],
    'a child with no request': ["import { spawnSync } from 'node:child_process';", "spawnSync('node', ['x']);"],
    'a request with no child': [ASKS],
    'the words in comments': ['// spawnSync( is what this file no longer calls', ASKS, '/**', " * execSync('x') in a block comment", ' */'],
  };
  for (const [name, lines] of Object.entries(controls)) {
    const result = lintChildren({ [PROBE]: [...lines, ''].join('\n') });
    assert.deepEqual(result.lines, [], name);
    assert.equal(result.status, 0, name);
  }
});

test('the list says what is true now: an entry for a file that no longer needs one, for no file, or with no reason fails', () => {
  const awaited = ["import { run } from '../helpers/run-child.mjs';", ASKS, "await run(['x']);", ''].join('\n');
  const stale = lintChildren({ [PROBE]: awaited, [EXCEPTIONS]: `${PROBE} :: the child ends before the first request\n` });
  assert.equal(stale.status, 1);
  assert.deepEqual(stale.lines, [`${EXCEPTIONS}:1: ${PROBE} no longer calls fetch( with a synchronous child: remove the entry`]);
  const missing = lintChildren({ [EXCEPTIONS]: '\n# a comment\ntests/security/gone.test.mjs :: it was safe\n' });
  assert.equal(missing.status, 1);
  assert.deepEqual(missing.lines, [`${EXCEPTIONS}:3: tests/security/gone.test.mjs is not a test file of this tree: remove the entry`]);
  const bare = lintChildren({ [PROBE]: ["import { spawnSync } from 'node:child_process';", ASKS, "spawnSync('node');", ''].join('\n'), [EXCEPTIONS]: `${PROBE}\n` });
  assert.equal(bare.status, 1);
  assert.ok(bare.lines.some((line) => line === `${EXCEPTIONS}:1: an entry is "<path> :: <reason>"`), bare.lines.join('\n'));
  assert.ok(bare.lines.some((line) => line.startsWith(`${PROBE}:1: `)), 'a file listed without a reason is not listed');
});

test('the tree itself: every listed file is still a file with both, and no other test file has both', () => {
  const run = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^lint-rules: 8 rules, no problems$/m);
});
