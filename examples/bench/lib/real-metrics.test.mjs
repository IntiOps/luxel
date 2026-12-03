// Sprint 12: unit tests of the measurement library (statistics, tie rule, filmstrip, cgroup parsing).
//   node --test examples/bench/lib/real-metrics.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  analyzeFilmstrip,
  blankFrame,
  bootstrapMedianCI,
  cgroupCandidates,
  cgroupCpu,
  compareMedians,
  firstChangedFrameAfter,
  frameDiff,
  groupInteractions,
  mulberry32,
  parseCgroupCpu,
  percentile,
  seedFrom,
  summarize,
  THROTTLE_4G,
  traceNavigation,
} from './real-metrics.mjs';
import { finalVerdict, nextRsc, paintLab, paintPilot, taskPilot, totalCost } from './sprint12-verdicts.mjs';

test('percentile is nearest rank (as phase0.mjs)', () => {
  const xs = [5, 1, 4, 2, 3];
  assert.equal(percentile(xs, 0.5), 3);
  assert.equal(percentile(xs, 0.75), 4);
  assert.equal(percentile(xs, 0.95), 5);
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2);
  const twenty = Array.from({ length: 20 }, (_, i) => i + 1);
  assert.equal(percentile(twenty, 0.5), 10);
  assert.equal(percentile(twenty, 0.75), 15);
  assert.equal(percentile(twenty, 0.95), 19);
  assert.equal(percentile([], 0.5), null);
  assert.equal(percentile([null, Number.NaN, 7], 0.5), 7);
});

test('mulberry32 is deterministic and seedFrom depends on the label', () => {
  const a = mulberry32(42);
  const b = mulberry32(42);
  for (let i = 0; i < 100; i += 1) assert.equal(a(), b());
  assert.notEqual(seedFrom('lab A fcp 03-luxel-dom'), seedFrom('lab A fcp 04-vanilla-css'));
  assert.equal(seedFrom('x'), seedFrom('x'));
});

test('bootstrap CI of the median: reproducible with a seed, contains the median, needs ≥ 2 000 resamples', () => {
  const random = mulberry32(7);
  const xs = Array.from({ length: 20 }, () => 300 + random() * 100);
  const one = bootstrapMedianCI(xs, { seed: 99 });
  const two = bootstrapMedianCI(xs, { seed: 99 });
  assert.deepEqual(one, two);
  assert.equal(one.resamples, 2000);
  assert.equal(one.level, 0.95);
  const median = percentile(xs, 0.5);
  assert.ok(one.low <= median && median <= one.high, `${one.low} ≤ ${median} ≤ ${one.high}`);
  assert.ok(one.low >= Math.min(...xs) && one.high <= Math.max(...xs));
  // Pinned: the same numbers and seed give the same interval on any machine (the algorithm is frozen).
  const pinned = Array.from({ length: 20 }, (_, i) => ((i * 37) % 20) * 10 + 100);
  assert.deepEqual(bootstrapMedianCI(pinned, { seed: 2026 }), { low: 150, high: 230, level: 0.95, resamples: 2000, seed: 2026 });
  assert.throws(() => bootstrapMedianCI(xs, { resamples: 500 }), /2 000/);
  // A constant series has a zero-width interval.
  assert.deepEqual([bootstrapMedianCI([5, 5, 5, 5]).low, bootstrapMedianCI([5, 5, 5, 5]).high], [5, 5]);
});

test('summarize gives p50, p75, p95 and the CI, seeded by its label', () => {
  const xs = Array.from({ length: 20 }, (_, i) => 100 + i);
  const s = summarize(xs, { label: 'fcp' });
  assert.equal(s.n, 20);
  assert.equal(s.p50, 109);
  assert.equal(s.p75, 114);
  assert.equal(s.p95, 118);
  assert.deepEqual(summarize(xs, { label: 'fcp' }), s);
  assert.equal(s.ci95.seed, seedFrom('fcp'));
  assert.deepEqual(summarize([], { label: 'x' }).p50, null);
});

test('tie rule: ±3 % of the reference median; "igual o mejor" counts a tie as met, "mejor" does not', () => {
  assert.equal(compareMedians(100, 100).outcome, 'tie');
  assert.equal(compareMedians(103, 100).outcome, 'tie');
  assert.equal(compareMedians(103, 100).met, true);
  assert.equal(compareMedians(103.1, 100).outcome, 'worse');
  assert.equal(compareMedians(103.1, 100).met, false);
  assert.equal(compareMedians(97, 100).outcome, 'tie');
  assert.equal(compareMedians(96.9, 100).outcome, 'better');
  assert.equal(compareMedians(102, 100, { requirement: 'better' }).met, false);
  assert.equal(compareMedians(90, 100, { requirement: 'better' }).met, true);
  assert.equal(compareMedians(null, 100).outcome, 'NOT MEASURED');
  assert.equal(compareMedians(110, 100, { lowerIsBetter: false }).outcome, 'better');
});

/* Synthetic frames: 100 × 50 RGBA. */
const W = 100;
const H = 50;
function frame(ts, paint = () => {}) {
  const f = blankFrame(W, H, ts);
  paint(f);
  return f;
}
const rect = (x0, y0, w, h, v = 0) => (f) => {
  for (let y = y0; y < y0 + h; y += 1) for (let x = x0; x < x0 + w; x += 1) f.data.fill(v, (y * W + x) * 4, (y * W + x) * 4 + 3);
};
const noise = (amount) => (f) => {
  for (let i = 0; i < f.data.length; i += 4) f.data[i] = 255 - (i % 7 === 0 ? amount : 0);
};

test('frameDiff counts pixels above the threshold; JPEG-like noise below it is ignored', () => {
  const a = frame(0);
  assert.equal(frameDiff(a, frame(0)), 0);
  assert.equal(frameDiff(a, frame(0, noise(10))), 0);
  assert.equal(frameDiff(a, frame(0, rect(0, 0, 10, 5))), (10 * 5) / (W * H));
  assert.equal(frameDiff(a, blankFrame(W + 1, H)), 1);
});

test('filmstrip: first visual change and visually complete on synthetic frames (µs trace clock)', () => {
  const nav = 1_000_000;
  const frames = [
    frame(nav - 5_000), // the blank page before the navigation (the reference)
    frame(nav + 10_000), // still blank after navigation start
    frame(nav + 120_000, rect(0, 0, 100, 5)), // header painted: first visual change at 120 ms
    frame(nav + 300_000, (f) => (rect(0, 0, 100, 5)(f), rect(10, 10, 50, 20)(f))), // content
    frame(nav + 450_000, (f) => (rect(0, 0, 100, 5)(f), rect(10, 10, 50, 20)(f), rect(70, 40, 1, 2)(f))), // a caret (2 px)
    frame(nav + 600_000, (f) => (rect(0, 0, 100, 5)(f), rect(10, 10, 50, 20)(f))), // caret off
  ];
  const r = analyzeFilmstrip(frames, { navStartTs: nav });
  assert.equal(r.reference, 'last frame before navigation start');
  assert.equal(r.firstVisualChange, 120);
  // The caret (2 px of 5 000 = 0.04 %) is under the 0.2 % tolerance: complete at 300 ms.
  assert.equal(r.visuallyComplete, 300);
  assert.equal(r.frames, 5);
  assert.ok(r.speedIndex > 120 && r.speedIndex < 300, String(r.speedIndex));
});

test('filmstrip: without a frame before navigation start the reference is a white frame; a late change moves completeness', () => {
  const nav = 0;
  const frames = [
    frame(5_000),
    frame(50_000, rect(0, 0, 50, 50)),
    frame(80_000, rect(0, 0, 50, 50)),
    frame(400_000, (f) => (rect(0, 0, 50, 50)(f), rect(60, 0, 40, 50, 128)(f))), // a late image: 40 % of the frame
  ];
  const r = analyzeFilmstrip(frames, { navStartTs: nav });
  assert.equal(r.reference, 'synthetic white frame');
  assert.equal(r.firstVisualChange, 50);
  assert.equal(r.visuallyComplete, 400);
});

test('filmstrip: a page that never paints has no visual change', () => {
  const r = analyzeFilmstrip([frame(0), frame(10_000), frame(20_000)], { navStartTs: 1 });
  assert.equal(r.firstVisualChange, null);
  assert.equal(r.visuallyComplete, null);
});

test('task frame: the first frame at or after the DOM change that differs from its predecessor', () => {
  const frames = [frame(0), frame(100_000, rect(0, 0, 100, 5)), frame(200_000, rect(0, 0, 100, 5)), frame(260_000, (f) => (rect(0, 0, 100, 5)(f), rect(0, 20, 60, 10)(f)))];
  assert.equal(firstChangedFrameAfter(frames, 150_000).ts, 260_000);
  assert.equal(firstChangedFrameAfter(frames, 50_000).ts, 100_000);
  assert.equal(firstChangedFrameAfter(frames, 300_000), null);
});

test('traceNavigation matches FCP and LCP to the navigation by navigationId', () => {
  const events = [
    { name: 'navigationStart', ts: 1000, args: { data: { documentLoaderURL: '', isLoadingMainFrame: true, navigationId: 'blank' } } },
    { name: 'navigationStart', ts: 2000, args: { data: { documentLoaderURL: 'http://localhost/a', isLoadingMainFrame: true, isOutermostMainFrame: true, navigationId: 'N' } } },
    { name: 'firstContentfulPaint', ts: 52000, args: { data: { navigationId: 'N' } } },
    { name: 'largestContentfulPaint::Candidate', ts: 52000, args: { data: { navigationId: 'N', type: 'text' } } },
    { name: 'largestContentfulPaint::Candidate', ts: 302000, args: { data: { navigationId: 'N', type: 'image' } } },
    { name: 'firstContentfulPaint', ts: 9000, args: { data: { navigationId: 'other' } } },
  ];
  const nav = traceNavigation(events, { url: 'http://localhost/a' });
  assert.equal(nav.fcp, 50);
  assert.equal(nav.lcp, 300);
  assert.equal(nav.lcpType, 'image');
  assert.equal(nav.lcpCandidates, 2);
});

test('Event Timing entries group into interactions by interactionId (latency = the largest duration)', () => {
  const o = 1_000;
  const g = groupInteractions([
    { origin: o, id: 5, name: 'pointerdown', start: 100, duration: 24 },
    { origin: o, id: 5, name: 'click', start: 101, duration: 40 },
    { origin: o, id: 0, name: 'pointermove', start: 50, duration: 100 },
    { origin: o, id: 9, name: 'keydown', start: 300, duration: 16 },
    { origin: 2_000, id: 5, name: 'click', start: 10, duration: 56 }, // same id in another document
  ]);
  assert.deepEqual(g.map((x) => [x.id, x.duration, x.types.join('+')]), [
    [5, 40, 'click+pointerdown'],
    [9, 16, 'keydown'],
    [5, 56, 'click'],
  ]);
});

test('cgroup counters: v2 cpu.stat usage_usec and v1 cpuacct.usage, candidate paths, NOT MEASURED when unreadable', () => {
  assert.equal(parseCgroupCpu('usage_usec 1500\nuser_usec 1000\nsystem_usec 500\n', 2), 1_500_000);
  assert.equal(parseCgroupCpu('123456789\n', 1), 123456789);
  assert.throws(() => parseCgroupCpu('user_usec 1', 2));
  const id = 'a'.repeat(64);
  const paths = cgroupCandidates(id, '/host/cgroup', '0::/system.slice/docker-x.scope\n').map((c) => c.path);
  assert.equal(paths[0], '/host/cgroup/system.slice/docker-x.scope/cpu.stat');
  assert.ok(paths.includes(`/host/cgroup/system.slice/docker-${id}.scope/cpu.stat`));
  assert.ok(paths.includes(`/host/cgroup/cpuacct/docker/${id}/cpuacct.usage`));
  const v1 = cgroupCandidates(id, '/r', '4:cpu,cpuacct:/docker/abc\n').map((c) => c.path);
  assert.ok(v1.includes('/r/cpu,cpuacct/docker/abc/cpuacct.usage'));
  // A fake cgroup root with one v2 and one v1 container.
  const root = mkdtempSync(join(tmpdir(), 'cg-'));
  try {
    const v2id = 'b'.repeat(64);
    const v1id = 'c'.repeat(64);
    mkdirSync(join(root, 'system.slice', `docker-${v2id}.scope`), { recursive: true });
    writeFileSync(join(root, 'system.slice', `docker-${v2id}.scope`, 'cpu.stat'), 'usage_usec 2000\n');
    mkdirSync(join(root, 'cpuacct', 'docker', v1id), { recursive: true });
    writeFileSync(join(root, 'cpuacct', 'docker', v1id, 'cpuacct.usage'), '5000000\n');
    const reader = cgroupCpu({ frontend: { id: v2id }, db: { id: v1id } }, { root });
    assert.equal(reader.available, true);
    assert.deepEqual(reader.read(), { frontend: 2_000_000, db: 5_000_000 });
    const missing = cgroupCpu({ frontend: { id: v2id }, backend: { id: 'd'.repeat(64) } }, { root });
    assert.equal(missing.available, false);
    assert.match(missing.reason, /backend: no readable CPU counter/);
    assert.equal(missing.read().backend, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Block A verdicts: tie rule for medians, thresholds without margin, n < 20 is NOT VALID, missing is NOT MEASURED', () => {
  const s = (p50, n = 20) => ({ p50, n });
  const controls = ['04-vanilla-css', '05-htmx-css'];
  assert.equal(paintLab({ '03-luxel-dom': s(300), '04-vanilla-css': s(295), '05-htmx-css': s(320) }, { controls }).verdict, 'VERIFIED (tie, ±3 %)');
  assert.equal(paintLab({ '03-luxel-dom': s(310), '04-vanilla-css': s(295) }, { controls }).verdict, 'REFUTED');
  assert.equal(paintLab({ '03-luxel-dom': s(300, 3), '04-vanilla-css': s(400, 3) }, { controls }).verdict, 'NOT VALID (n = 3 < 20: rule 4)');
  assert.equal(paintPilot({ login: { luxel: s(150), next: s(300) } }).verdict, 'VERIFIED'); // 0.5 × exactly: not "> 0.5"
  assert.equal(paintPilot({ login: { luxel: s(151), next: s(300) } }).verdict, 'REFUTED'); // no tie margin on a threshold
  assert.equal(taskPilot({ a: { luxel: s(81), next: s(100) } }).verdict, 'REFUTED');
  assert.equal(totalCost({ home: { luxel: s(10.1), next: s(10) } }).verdict, 'REFUTED');
  assert.equal(totalCost({ home: { luxel: null, next: s(10) } }).verdict, 'NOT MEASURED');
  const rsc = nextRsc({ jsByScreen: { login: { luxel: 26, rsc: 100 } }, lcpByScreen: {}, taskByName: {}, cpuByScreen: {} });
  assert.equal(rsc.verdict, 'REFUTED'); // bytes: no margin
  assert.equal(nextRsc({ jsByScreen: {}, lcpByScreen: { login: { luxel: s(103), rsc: s(100) } }, taskByName: {}, cpuByScreen: { login: { luxel: null, rsc: null } } }).verdict, 'NOT MEASURED (in part)');
  assert.equal(finalVerdict(['VERIFIED', 'VERIFIED (tie, ±3 %)']), 'VERIFIED (tie, ±3 %)');
});

test('the throttling profile is the one phase0.mjs uses for its 4G series', () => {
  const phase0 = readFileSync(join(import.meta.dirname, '..', 'phase0.mjs'), 'utf8');
  assert.match(phase0, /latency: 150, downloadThroughput: \(1\.6 \* 1024 \* 1024\) \/ 8, uploadThroughput: \(750 \* 1024\) \/ 8, cpu: 4/);
  assert.deepEqual({ ...THROTTLE_4G }, { latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8, cpu: 4 });
});
