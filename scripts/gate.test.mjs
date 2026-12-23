// scripts/gate.mjs: how a suite's log becomes its counts, and that the suite list names real npm scripts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { counts, SUITES } from './gate.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const GATE = join(import.meta.dirname, 'gate.mjs');

test('the counts of a node:test log: every run in the log is added, a skip keeps its reason', () => {
  const log = ['✔ one (1ms)', '﹣ two (0.01ms) # needs Linux', 'ℹ tests 3', 'ℹ suites 0', 'ℹ pass 2', 'ℹ fail 0', 'ℹ cancelled 0', 'ℹ skipped 1', 'ℹ todo 0', 'ℹ duration_ms 12.5', '', 'ℹ tests 4', 'ℹ pass 3', 'ℹ fail 1', 'ℹ cancelled 0', 'ℹ skipped 0', 'ℹ todo 0'].join('\n');
  assert.deepEqual(counts(log), { pass: 5, fail: 1, skip: 1, other: 0, skips: ['﹣ two (0.01ms) # needs Linux'] });
});

test('the counts of a Playwright log: passed, failed, skipped; flaky, interrupted and not-run tests are never a pass', () => {
  const log = ['  ✓  1 a.spec.mjs:1:1 › works (1.0s)', '  -  2 [webkit] › a.spec.mjs:9:1 › signs in', '\u001b[32m  3 passed\u001b[39m (4.2s)', '  1 skipped', '', '  2 failed', '  1 flaky', '  4 did not run', '  5 passed (1.1m)'].join('\n');
  assert.deepEqual(counts(log), { pass: 8, fail: 2, skip: 1, other: 5, skips: ['-  2 [webkit] › a.spec.mjs:9:1 › signs in'] });
});

test('a log with no count line counts nothing (the gate then fails the suite: no test ran)', () => {
  assert.deepEqual(counts('ready\n12 passed the border\nℹ pass many\n'), { pass: 0, fail: 0, skip: 0, other: 0, skips: [] });
});

test('every npm script the gate names exists', () => {
  const scripts = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts;
  const named = SUITES.flatMap((suite) => (Array.isArray(suite.steps) ? suite.steps : [])).filter((step) => step.run[0] === 'npm' && step.run[1] === 'run' && !step.run.includes('-w'));
  assert.ok(named.length >= 12);
  for (const step of named) assert.ok(scripts[step.run[3]], `package.json has no script ${step.run[3]}`);
  assert.ok(scripts['test:security'], 'the security suite');
  assert.equal(new Set(SUITES.map((s) => s.name)).size, SUITES.length, 'suite names are unique');
});

test('an unknown suite or option is refused before anything runs', () => {
  for (const args of [['--only', 'unit,nope'], ['--skip', 'nope'], ['--fast'], ['--only']]) {
    const r = spawnSync(process.execPath, [GATE, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /^gate: /);
  }
  const list = spawnSync(process.execPath, [GATE, '--list'], { encoding: 'utf8' });
  assert.equal(list.status, 0);
  assert.deepEqual(list.stdout.trimEnd().split('\n').map((l) => l.split(' ')[0]), SUITES.map((s) => s.name));
});
