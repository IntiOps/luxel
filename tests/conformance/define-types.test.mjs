// H-DEFINE-TYPES (Sprint 6, ADR-018): errors in defineEvent/defineLoad handlers are TypeScript
// errors, from the types luxel build generates (examples/03-luxel/.luxel/server.ts). The corpus is
// tests/types/define-event/handlers.ts (at least 8 cases). Two checks:
//   1. as written, it compiles: every `@ts-expect-error` is consumed and the controls are valid;
//   2. with the directives removed, TypeScript reports an error on each case's line, and on no
//      other line (so no case passes by accident, and the controls stay error-free).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const ROOT = join(import.meta.dirname, '..', '..');
const DIR = join(ROOT, 'tests', 'types', 'define-event');
const TSC = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
const tsc = (project) => spawnSync(process.execPath, [TSC, '-p', project, '--pretty', 'false'], { encoding: 'utf8' });

test('H-DEFINE-TYPES: the corpus compiles with every expected error consumed', () => {
  const run = tsc(join(DIR, 'tsconfig.json'));
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test('H-DEFINE-TYPES: without the directives, each case is a type error on its own line', () => {
  const source = readFileSync(join(DIR, 'handlers.ts'), 'utf8').split('\n');
  const cases = [];
  const stripped = source.map((line, index) => {
    const m = /\/\/ @ts-expect-error (E\d+) (.*)$/.exec(line);
    if (!m) return line;
    cases.push({ id: m[1], what: m[2], line: index + 2 }); // the next line, 1-based
    return line.replace(/\/\/ @ts-expect-error/, '// (expected error)');
  });
  assert.ok(cases.length >= 8, `at least 8 erroneous handlers (${cases.length})`);
  const tmp = join(DIR, '.stripped');
  mkdirSync(tmp, { recursive: true });
  try {
    writeFileSync(join(tmp, 'handlers.ts'), stripped.join('\n').replaceAll("'../../../examples/", "'../../../../examples/"));
    writeFileSync(join(tmp, 'tsconfig.json'), readFileSync(join(DIR, 'tsconfig.json')));
    const run = tsc(join(tmp, 'tsconfig.json'));
    const errors = [...run.stdout.matchAll(/handlers\.ts\((\d+),\d+\): error (TS\d+): (.*)/g)].map((m) => ({ line: Number(m[1]), code: m[2], message: m[3] }));
    const report = cases.map((c) => ({ ...c, errors: errors.filter((e) => e.line === c.line || e.line === c.line + 1).map((e) => `${e.code} ${e.message.slice(0, 120)}`) }));
    for (const c of report) assert.ok(c.errors.length > 0, `${c.id} (${c.what}) compiles without a TypeScript error`);
    const caseLines = new Set(cases.flatMap((c) => [c.line, c.line + 1]));
    const stray = errors.filter((e) => !caseLines.has(e.line));
    assert.deepEqual(stray, [], 'errors outside the cases (the controls must compile)');
    mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
    writeFileSync(join(import.meta.dirname, '.results', 'define-types.json'), `${JSON.stringify({ cases: report.length, detected: report.filter((c) => c.errors.length).length, report }, null, 2)}\n`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
