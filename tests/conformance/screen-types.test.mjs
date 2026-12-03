// D2, D3 (Sprint 12.3, ADR-061): mistakes in a screen file are TypeScript errors. The corpus is
// tests/types/screen/screens.tsx. Two checks, as in define-types.test.mjs:
//   1. as written, it compiles: every `@ts-expect-error` is consumed and the control is valid;
//   2. with the directives removed, TypeScript reports an error on each case's line (or the next
//      one), and on no other line; the five cases the criterion names (T1–T5) are all present.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const ROOT = join(import.meta.dirname, '..', '..');
const DIR = join(ROOT, 'tests', 'types', 'screen');
const TSC = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
const tsc = (project) => spawnSync(process.execPath, [TSC, '-p', project, '--pretty', 'false'], { encoding: 'utf8' });

test('screen types: the corpus compiles with every expected error consumed', () => {
  const run = tsc(join(DIR, 'tsconfig.json'));
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test('screen types: without the directives, each case is a type error on its own line', () => {
  const source = readFileSync(join(DIR, 'screens.tsx'), 'utf8').split('\n');
  const cases = [];
  const stripped = source.map((line, index) => {
    const m = /\/\/ @ts-expect-error (T\d+) (.*)$/.exec(line);
    if (!m) return line;
    cases.push({ id: m[1], what: m[2], line: index + 2 }); // the next line, 1-based
    return line.replace(/\/\/ @ts-expect-error/, '// (expected error)');
  });
  for (const id of ['T1', 'T2', 'T3', 'T4', 'T5']) assert.ok(cases.some((c) => c.id === id), `the criterion's case ${id} is in the corpus`);
  const tmp = join(DIR, '.stripped');
  mkdirSync(tmp, { recursive: true });
  try {
    writeFileSync(join(tmp, 'screens.tsx'), stripped.join('\n'));
    writeFileSync(join(tmp, 'tsconfig.json'), readFileSync(join(DIR, 'tsconfig.json')));
    const run = tsc(join(tmp, 'tsconfig.json'));
    const errors = [...run.stdout.matchAll(/screens\.tsx\((\d+),\d+\): error (TS\d+): (.*)/g)].map((m) => ({ line: Number(m[1]), code: m[2], message: m[3] }));
    const report = cases.map((c) => ({ ...c, errors: errors.filter((e) => e.line === c.line || e.line === c.line + 1).map((e) => `${e.code} ${e.message.slice(0, 120)}`) }));
    for (const c of report) assert.ok(c.errors.length > 0, `${c.id} (${c.what}) compiles without a TypeScript error`);
    const caseLines = new Set(cases.flatMap((c) => [c.line, c.line + 1]));
    assert.deepEqual(errors.filter((e) => !caseLines.has(e.line)), [], 'errors outside the cases (the control must compile)');
    mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
    writeFileSync(join(import.meta.dirname, '.results', 'screen-types.json'), `${JSON.stringify({ cases: report.length, detected: report.filter((c) => c.errors.length).length, report }, null, 2)}\n`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
