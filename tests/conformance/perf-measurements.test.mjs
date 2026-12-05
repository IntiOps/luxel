// Sprint 12.6, E7 (items 5 and 22): the measurement scripts in docs/perf/ run, and measure what their documentation
// says. Measurement only: no behaviour of the packages is checked here, and no number is asserted beyond its sign
// and its order (the numbers themselves are in docs/perf/results-*.md, from a full run).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';

const ROOT = join(import.meta.dirname, '..', '..');
const PERF = join(ROOT, 'docs', 'perf');
/** Runs a script in its quick mode and reads its JSON result. `node`: options for node; `args`: for the script. */
const run = (script, { node = [], args = [] } = {}) => JSON.parse(execFileSync(process.execPath, [...node, join(PERF, script), '--quick', '--json', ...args], { cwd: ROOT, encoding: 'utf8', timeout: 120_000 }));

test('E7: docs/perf has its README, a results file, and the scripts the README names', () => {
  const readme = readFileSync(join(PERF, 'README.md'), 'utf8');
  for (const script of ['heap-second-copy.mjs', 'confirm-latency.mjs', 'a4-plain-copy.mjs', 'lab.mjs']) {
    assert.ok(existsSync(join(PERF, script)), `docs/perf/${script}`);
    assert.ok(readme.includes(script), `the README names ${script}`);
  }
  const results = readdirSync(PERF).filter((name) => /^results-\d{4}-\d{2}-\d{2}\.md$/.test(name));
  assert.ok(results.length > 0, 'a results file');
  for (const name of results) assert.ok(readme.includes(name), `the README links ${name}`);
});

test('E7: the second copy is A4\'s: deep, equal, frozen at every depth, sharing no object with the answer', async () => {
  const { secondCopy, ANSWER_COPY_BOUNDS } = await import('../../docs/perf/a4-plain-copy.mjs');
  const { LIMITS } = await import('@luxel-framework/protocol');
  assert.deepEqual({ ...ANSWER_COPY_BOUNDS }, { depth: 32, values: Math.floor(LIMITS.maxMessageBytes / 2) });
  const answer = { stateVersion: 3, zones: { rows: { items: [{ key: 'a', text: ['x', 'y'] }] }, summary: { text: 's' } }, fill: { 'rows.options': [{ key: 'k', label: 'L' }] } };
  const copy = secondCopy(answer);
  assert.ok(isDeepStrictEqual(copy, answer));
  const objects = (value, out = []) => {
    if (typeof value === 'object' && value !== null) {
      out.push(value);
      for (const inner of Object.values(value)) objects(inner, out);
    }
    return out;
  };
  const original = new Set(objects(answer));
  for (const object of [...objects(copy.zones), ...objects(copy.fill)]) {
    assert.ok(Object.isFrozen(object), 'frozen');
    assert.ok(!original.has(object), 'not shared with the answer');
  }
  assert.throws(() => secondCopy({ stateVersion: 1, zones: { z: { get text() { return 'run'; } } } }), /accessor/);
});

test('E7: heap-second-copy measures the load, the second copy and the host\'s bytes per request', () => {
  const result = run('heap-second-copy.mjs', { node: ['--expose-gc'] });
  assert.equal(result.rows, 50);
  for (const key of ['answerJsonBytes', 'loadAllocatedBytes', 'secondCopyAllocatedBytes', 'answerRetainedBytes', 'secondCopyRetainedBytes']) assert.ok(result.partA[key] > 0, key);
  for (const kind of ['page', 'state']) {
    const row = result.partB[kind];
    assert.ok(row.withoutSecondCopy > 0, `${kind}: measured`);
    assert.equal(row.withSecondCopy, row.withoutSecondCopy + result.partA.secondCopyAllocatedBytes, `${kind}: with = without + the copy`);
  }
});

test('E7: confirm-latency times confirm on the first request of each session (memory store)', () => {
  const result = run('confirm-latency.mjs', { args: ['--store', 'memory'] });
  const [memory] = result.stores;
  assert.equal(memory.store, 'memory');
  assert.ok(memory.storeCallsOfFirstRequest.includes('confirm'), 'a first request confirms its session');
  assert.equal(memory.confirmMs.n, result.sessions);
  for (const key of ['confirmMs', 'confirmStepMs', 'firstTtfbMs', 'laterTtfbMs']) {
    const s = memory[key];
    assert.ok(s.p50 >= 0 && s.p50 <= s.p95 && s.p95 <= s.max, `${key}: p50 <= p95 <= max`);
  }
  assert.ok(memory.confirmStepMs.p50 >= memory.confirmMs.p50, 'the step holds the call');
});
