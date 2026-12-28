// Public types, part 2 (tests/types-compat/README.md): programs written for a released version keep
// compiling. programs/<version>/ holds consumer programs written from that version's public documentation; they
// are frozen (programs.sha256) and type-checked
//   1. against the published packages of their own version: the corpus is valid where it claims to be;
//   2. against the current tree: zero errors, except the breaks recorded in expected-errors.json, each with its
//      reason and who accepted it. A recorded break that no longer happens is a failure too (remove the record).
// A break is never made green by editing or deleting a program.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { baselineApp, packages } from '../../scripts/types-compat.mjs';

const ROOT = resolve(import.meta.dirname, '..', '..');
const DIR = join(import.meta.dirname, 'programs');
const TSC = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
const VERSIONS = readdirSync(DIR, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
const PROGRAMS = VERSIONS.flatMap((v) => readdirSync(join(DIR, v)).sort().map((f) => `${v}/${f}`));

/** The errors tsc reports for a project, as { program, line, code, message }; `prefix` is cut from each path. */
function errorsOf(project, cwd, prefix) {
  const run = spawnSync(process.execPath, [TSC, '-p', project, '--pretty', 'false'], { encoding: 'utf8', cwd });
  const errors = [...run.stdout.matchAll(/^(\S.*?)\((\d+),\d+\): error (TS\d+): (.*)$/gm)].map((m) => ({ program: m[1].split('\\').join('/').replace(prefix, ''), line: Number(m[2]), code: m[3], message: m[4] }));
  // An exit status without a parsed error (a broken tsconfig, a crash) is never read as "no error".
  assert.ok(run.status === 0 || errors.length > 0, `tsc exited ${run.status} with no error line:\n${run.stdout}${run.stderr}`.slice(0, 2000));
  return errors;
}

test('the corpus is frozen: every program has the recorded hash, and nothing was added or removed without a record', () => {
  const recorded = new Map(readFileSync(join(import.meta.dirname, 'programs.sha256'), 'utf8').trim().split('\n').map((line) => line.split(/\s+/).reverse()));
  const actual = new Map(PROGRAMS.map((p) => [p, createHash('sha256').update(readFileSync(join(DIR, p))).digest('hex')]));
  assert.deepEqual([...actual.keys()].sort(), [...recorded.keys()].sort(), 'programs.sha256 lists exactly the programs');
  for (const [program, hash] of actual) assert.equal(hash, recorded.get(program), `${program} was edited: a frozen program is not changed to follow a later version (a new program gets a new file)`);
  for (const version of ['0.3.1', '0.4.0', '0.4.1', '0.5.0']) assert.ok(VERSIONS.includes(version), `the programs of ${version} are in the corpus`);
});

for (const version of VERSIONS) {
  test(`programs of ${version} compile against the published ${version}`, () => {
    const app = baselineApp(version, packages().map((p) => p.name));
    rmSync(join(app, 'programs'), { recursive: true, force: true });
    cpSync(join(DIR, version), join(app, 'programs', version), { recursive: true });
    const config = JSON.parse(readFileSync(join(DIR, 'tsconfig.json'), 'utf8'));
    config.compilerOptions.typeRoots = [join(ROOT, 'node_modules', '@types')];
    config.include = ['programs/*/*.ts', 'programs/*/*.tsx'];
    writeFileSync(join(app, 'tsconfig.json'), JSON.stringify(config));
    assert.deepEqual(errorsOf(join(app, 'tsconfig.json'), app, 'programs/'), [], `a program of ${version} is not valid on ${version}: the corpus is wrong, not the tree`);
  });
}

test('programs of every released version compile against the current tree, except the recorded breaks', (t) => {
  const expected = JSON.parse(readFileSync(join(import.meta.dirname, 'expected-errors.json'), 'utf8')).entries;
  for (const e of expected) {
    assert.ok(PROGRAMS.includes(e.program), `expected-errors.json names ${e.program}, which is not a program`);
    assert.ok(Number.isInteger(e.line) && /^TS\d+$/.test(e.code), `${e.program}: line and code`);
    assert.ok(typeof e.reason === 'string' && e.reason.trim().length >= 10 && !e.reason.includes('\n'), `${e.program}:${e.line}: a one-line reason`);
    assert.ok(typeof e.brokenIn === 'string' && typeof e.approvedBy === 'string' && e.approvedBy.trim() !== '', `${e.program}:${e.line}: the version that broke it and who accepted the break`);
  }
  const errors = errorsOf(join(DIR, 'tsconfig.json'), DIR, /^.*tests\/types-compat\/programs\//);
  assert.ok(PROGRAMS.length >= 7, 'the corpus was found');
  const id = (e) => `${e.program}:${e.line} ${e.code}`;
  const want = new Set(expected.map(id));
  const got = new Set(errors.map(id));
  const unexpected = errors.filter((e) => !want.has(id(e))).map((e) => `${id(e)} ${e.message.slice(0, 220)}`);
  const stale = expected.filter((e) => !got.has(id(e))).map(id);
  t.diagnostic(`${PROGRAMS.length} programs of ${VERSIONS.join(', ')}: ${errors.length} error(s), ${expected.length} recorded break(s)`);
  for (const e of expected) t.diagnostic(`recorded break: ${id(e)} (since ${e.brokenIn}): ${e.reason}`);
  assert.deepEqual(unexpected, [], 'a program written for a released version no longer compiles: fix the type, or record the break once it is accepted (tests/types-compat/README.md)');
  assert.deepEqual(stale, [], 'a recorded break no longer happens: remove it from expected-errors.json');
});
