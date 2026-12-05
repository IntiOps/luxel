// Sprint 12.6, item E4 (the clock margin), blind review round 1: the start-up clock check judges an interval at full
// precision (finding 3), never treats the round trip or a host clock step as an allowance for skew (finding 1), and
// never reports an undecided measurement as healthy (finding 2). Deterministic: fake wall and monotonic clocks.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type ClockSample, judgeSkew, skewBounds, startClockCheck } from '../src/clock-check.js';

const judge = (sample: ClockSample, margin: number) => judgeSkew(skewBounds(sample), margin);
const sample = (sentWall: number, receivedWall: number, reference: number, elapsedMs = receivedWall - sentWall): ClockSample => ({ sentWall, receivedWall, elapsedMs, reference });
const settle = (ms = 5) => new Promise((done) => setTimeout(done, ms));

test('finding 3: the reviewer\'s case (sent 100000, answered 100001, reference 94999, margin 5000) is beyond: the reference is at least 5001 ms behind; its mirror is beyond too', () => {
  assert.deepEqual(skewBounds(sample(100_000, 100_001, 94_999)), { low: -5_002, high: -5_001 });
  assert.equal(judge(sample(100_000, 100_001, 94_999), 5_000), 'beyond');
  assert.equal(judge(sample(100_000, 100_001, 105_002), 5_000), 'beyond');
});

test('finding 3: signed boundaries are symmetric: exactly the margin is within, half a millisecond past it is beyond, on both sides', () => {
  assert.equal(judge(sample(100_000, 100_000, 105_000), 5_000), 'within');
  assert.equal(judge(sample(100_000, 100_000, 95_000), 5_000), 'within');
  assert.equal(judge(sample(100_000, 100_000, 105_000.5), 5_000), 'beyond');
  assert.equal(judge(sample(100_000, 100_000, 94_999.5), 5_000), 'beyond');
  assert.equal(judge(sample(100_000, 100_000, 105_000.001), 5_000), 'beyond', 'fractional timestamps are not rounded into the margin');
  assert.equal(judge(sample(100_000, 100_000, 94_999.999), 5_000), 'beyond');
});

test('finding 3: an odd-millisecond round trip that straddles the margin is undecided on both sides, never within', () => {
  // Sent 100000, answered 100003: the host read the reference between those; 105001.5 puts the skew in [4998.5, 5001.5].
  assert.deepEqual(skewBounds(sample(100_000, 100_003, 105_001.5)), { low: 4_998.5, high: 5_001.5 });
  assert.equal(judge(sample(100_000, 100_003, 105_001.5), 5_000), 'undecided');
  assert.equal(judge(sample(100_000, 100_003, 95_001.5), 5_000), 'undecided', 'the mirror: [-5001.5, -4998.5]');
  assert.equal(judge(sample(100_000, 100_003, 105_003), 5_000), 'undecided', 'touching the margin from inside is not enough: [5000, 5003]');
  assert.equal(judge(sample(100_000, 100_003, 105_003.5), 5_000), 'beyond', 'wholly past it: [5000.5, 5003.5]');
  assert.equal(judge(sample(100_000, 100_003, 104_003), 5_000), 'within', 'wholly inside it: [4000, 4003]');
});

test('zero margin: within only when the interval is exactly zero; any round trip or offset is undecided or beyond', () => {
  assert.equal(judge(sample(100_000, 100_000, 100_000), 0), 'within');
  assert.equal(judge(sample(100_000, 100_001, 100_000), 0), 'undecided');
  assert.equal(judge(sample(100_000, 100_000, 100_000.5), 0), 'beyond');
  assert.equal(judge(sample(100_000, 100_000, 99_999.5), 0), 'beyond');
});

test('finding 1: a slow answer is no allowance: 6000 ms ahead read at the send and answered 2000 ms later is not within a 5000 ms margin (nor its negative mirror)', () => {
  assert.deepEqual(skewBounds(sample(100_000, 102_000, 106_000)), { low: 4_000, high: 6_000 });
  assert.equal(judge(sample(100_000, 102_000, 106_000), 5_000), 'undecided');
  assert.equal(judge(sample(100_000, 102_000, 96_000), 5_000), 'undecided');
});

test('finding 1: a host clock that steps 120 s forward during a 100 ms call widens the interval to cover both readings: undecided, not within', () => {
  // Wall clock: 100000 at the send, 220100 at the answer; monotonic: 100 ms. The reference agrees with the host before the step.
  const stepped = sample(100_000, 220_100, 100_050, 100);
  const bounds = skewBounds(stepped);
  assert.ok(bounds.low <= -120_000 && bounds.high >= 0, JSON.stringify(bounds));
  assert.equal(judgeSkew(bounds, 5_000), 'undecided');
  // A step backwards too.
  assert.equal(judge(sample(100_000, -19_900, 100_050, 100), 5_000), 'undecided');
});

/** A clock check on fake clocks: `answers` are what successive calls return (a value, an Error, or a function of the call). */
function fakeCheck(answers: Array<unknown>, { margin = 5_000, readTimeoutMs = 40, startWaitMs = 40, retryMs = [10], wallSteps = {} as Record<number, number> } = {}) {
  let wallNow = 1_000_000;
  let wallReads = 0;
  let monoNow = 0;
  const lines: Array<{ level: string; msg: string; fields: Record<string, unknown> }> = [];
  let calls = 0;
  const check = startClockCheck({
    read: () => {
      const answer = answers[Math.min(calls, answers.length - 1)];
      calls += 1;
      if (answer instanceof Error) throw answer;
      return typeof answer === 'function' ? (answer as (clock: { wall: number }) => unknown)({ wall: wallNow }) : answer;
    },
    marginMs: margin,
    store: 'fake',
    log: (level, msg, fields) => void lines.push({ level, msg, fields }),
    // `wallSteps[n]`: the host's wall clock steps by that much just before its n-th reading (1-based).
    wall: () => {
      wallReads += 1;
      wallNow += wallSteps[wallReads] ?? 0;
      return wallNow;
    },
    mono: () => monoNow,
    readTimeoutMs,
    startWaitMs,
    retryMs,
  });
  return {
    check,
    lines,
    calls: () => calls,
    advance: (wallMs: number, monoMs = wallMs) => {
      wallNow += wallMs;
      monoNow += monoMs;
    },
  };
}

test('finding 2: a reference clock that fails is unmeasured (C002), not ok; a later call within the margin makes it ok', async () => {
  const f = fakeCheck([new Error('down'), ({ wall }: { wall: number }) => wall + 10]);
  await f.check.started;
  assert.equal(f.check.state, 'unmeasured');
  assert.equal(f.lines[0]?.fields['code'], 'LUXEL-C002');
  assert.ok(!JSON.stringify(f.lines).includes('down'), "the backend's message is not printed");
  await settle(40);
  assert.equal(f.check.state, 'ok');
  assert.ok(f.lines.some((l) => l.msg === 'luxel.clock.measured'));
  f.check.stop();
});

test('finding 2: an answer that is not a time is unmeasured, and stays so while the answers stay bad (retried)', async () => {
  const f = fakeCheck(['soon']);
  await f.check.started;
  assert.equal(f.check.state, 'unmeasured');
  await settle(40);
  assert.equal(f.check.state, 'unmeasured');
  assert.ok(f.calls() >= 2, `retried (${f.calls()} calls)`);
  f.check.stop();
});

test('finding 2: a call that times out is unmeasured; its late answer far beyond the margin is still judged: skew (C001)', async () => {
  let answer: (value: number) => void = () => {};
  const f = fakeCheck([() => new Promise<number>((done) => (answer = done)), () => new Promise(() => {})], { retryMs: [1_000] });
  await f.check.started;
  await settle(60);
  assert.equal(f.check.state, 'unmeasured', 'timed out: not ok');
  f.advance(3_100);
  answer(1_000_000 - 60_000);
  await settle();
  assert.equal(f.check.state, 'skew');
  const warning = f.lines.find((l) => l.msg === 'luxel.clock.skew');
  assert.equal(warning?.fields['code'], 'LUXEL-C001');
  f.check.stop();
});

test('finding 1: a call that is always slow relative to the margin never becomes ok (undecided, retried, C002)', async () => {
  // Each call: the reference 6000 ms ahead at the send, answered 2000 ms later (wall and monotonic agree).
  const f = fakeCheck([
    ({ wall }: { wall: number }) => {
      const reference = wall + 6_000;
      f.advance(2_000);
      return reference;
    },
  ]);
  await f.check.started;
  await settle(40);
  assert.notEqual(f.check.state, 'ok');
  assert.equal(f.lines.find((l) => l.msg === 'luxel.clock.unmeasured')?.fields['code'], 'LUXEL-C002');
  f.check.stop();
});

test('finding 1: a host clock step during the call is discarded; the next sample after the step decides (skew)', async () => {
  let first = true;
  const f = fakeCheck([
    ({ wall }: { wall: number }) => {
      if (first) {
        first = false;
        f.advance(120_100, 100); // the wall clock jumps 120 s; 100 ms pass
        return wall + 50;
      }
      return wall - 120_000; // the reference never jumped: the host is now 120 s ahead
    },
  ]);
  await f.check.started;
  assert.equal(f.check.state, 'skew');
  f.check.stop();
});

test('samples are never combined: two straddling samples taken across a host clock step between the calls do not intersect into ok (the host is 1500 ms behind the reference after the step)', async () => {
  // Margin 1000. Call 1: the reference is read 1500 ms into a 2300 ms call, 700 ms behind: skew in [-1500, 800]
  // (straddles -1000). Then, between the calls (before the 3rd wall reading), the host steps 2200 ms back: the skew is
  // now +1500. Call 2: read at the send, 2300 ms call: skew in [-800, 1500] (straddles +1000). Their intersection,
  // [-800, 800], would read as within. Call 3 answers at once: [1500, 1500], beyond.
  let n = 0;
  const f = fakeCheck(
    [
      ({ wall }: { wall: number }) => {
        n += 1;
        if (n === 3) return wall + 1_500;
        f.advance(2_300);
        return wall + (n === 1 ? 800 : 1_500);
      },
    ],
    { margin: 1_000, wallSteps: { 3: -2_200 } },
  );
  await f.check.started;
  assert.notEqual(f.check.state, 'ok');
  assert.equal(f.check.state, 'skew');
  f.check.stop();
});

test('a call that hangs is not joined by another on each retry (one stuck call at most); when it finally answers within the margin, the clock is ok', async () => {
  let answer: (value: number) => void = () => {};
  const f = fakeCheck([({ wall }: { wall: number }) => new Promise<number>((done) => (answer = () => done(wall + 10)))], { retryMs: [10] });
  await f.check.started;
  await settle(150);
  assert.equal(f.check.state, 'unmeasured');
  assert.equal(f.calls(), 1, `no new call while one hangs (${f.calls()} calls)`);
  answer(0);
  await settle();
  assert.equal(f.check.state, 'ok');
  f.check.stop();
});

test('stop() ends the retries and ignores later answers', async () => {
  const f = fakeCheck([new Error('down')]);
  await f.check.started;
  f.check.stop();
  const calls = f.calls();
  await settle(40);
  assert.equal(f.calls(), calls);
  assert.equal(f.check.state, 'unmeasured');
});
