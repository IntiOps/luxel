// Sprint 12.6, phase 1, item E4 (the clock margin, inventory item 17). Deadlines of a session open are chosen by one
// clock and judged by another (the hosts of a deployment and, for a delegated store, its backend): the guarantees
// assume those clocks agree within the clock margin (LUXEL_OPEN_CLOCK_MARGIN_MS, 5 s by default; GAPS.md). Where the
// session store offers a reference clock (`SessionStore.now()`: PostgreSQL's clock, a delegated backend's), luxel-host
// compares its own clock with it once at start:
//
//   - a skew larger than the margin logs the coded warning LUXEL-C001 (`luxel.clock.skew`) and fails readiness:
//     /healthz answers 503 "clock-skew", so a balancer keeps the node out (the host still starts);
//   - a skew within the margin changes nothing (/healthz 200);
//   - a reference clock that fails, hangs or answers something that is not a time, or a measurement that cannot decide
//     (a round trip too long for the margin, a host clock that stepped during it) logs LUXEL-C002
//     (`luxel.clock.unmeasured`) and fails readiness too (/healthz 503 "clock-unmeasured": uncertainty is not health);
//     the measurement is retried until it decides, and a late answer is still judged;
//   - a store with no reference clock (the memory store: the host's own clock) is not checked.
//
// The real luxel-host (startHost) on the screen-app fixture, without gateway identity, so any store can be handed
// to it; the PostgreSQL store under gateway identity is tests/sessions/pg-clock-margin.test.mjs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createDelegatedSessionStore, createMemorySessionStore, startHost } from '@luxel-framework/gateway';

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, `.tmp-e4-clock-margin-${process.pid}`);

const REGISTRY = Symbol.for('luxel.test.e4-clock');
const handedOver = [];
globalThis[REGISTRY] = { take: () => handedOver.shift() };

let app;
const env = {};
const hosts = [];

before(() => {
  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_ENV', 'LUXEL_STREAM', 'LUXEL_OPEN_CLOCK_MARGIN_MS']) {
    env[key] = process.env[key];
    delete process.env[key];
  }
  process.env.LUXEL_VIEW_KEYS = `e4:${Buffer.alloc(32, 17).toString('base64')}`;
  mkdirSync(TMP, { recursive: true });
  app = mkdtempSync(join(TMP, 'app-'));
  cpSync(FIXTURE, app, { recursive: true });
  const bindings = join(app, 'server', 'bindings.mjs');
  const source = readFileSync(bindings, 'utf8').replace('export const sessionStore = createMemorySessionStore();', "export const sessionStore = globalThis[Symbol.for('luxel.test.e4-clock')]?.take() ?? createMemorySessionStore();");
  assert.ok(source.includes('luxel.test.e4-clock'), 'the fixture bindings take the store this file hands over');
  writeFileSync(bindings, source);
  const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: app, encoding: 'utf8' });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
});

after(async () => {
  for (const host of hosts) await host.close();
  delete globalThis[REGISTRY];
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(TMP, { recursive: true, force: true });
});

/** The memory store with a reference clock of its own (`now`), as a store of another backend would offer it. */
const withClock = (now) => ({ ...createMemorySessionStore(), now });

/** Starts a host whose bindings take `store`; returns the host, its /healthz answer and the JSON lines it logged. */
let count = 0;
async function startWith(store, { margin } = {}) {
  // A copy of the built app per host: the bindings module is loaded once per path.
  const dir = join(TMP, `host-${++count}`);
  cpSync(app, dir, { recursive: true });
  handedOver.length = 0;
  handedOver.push(store);
  if (margin === undefined) delete process.env.LUXEL_OPEN_CLOCK_MARGIN_MS;
  else process.env.LUXEL_OPEN_CLOCK_MARGIN_MS = String(margin);
  const lines = [];
  const write = process.stderr.write;
  process.stderr.write = function (chunk, ...rest) {
    for (const line of String(chunk).split('\n')) {
      try {
        lines.push(JSON.parse(line));
      } catch {}
    }
    return write.call(this, chunk, ...rest);
  };
  let host;
  try {
    host = await startHost(join(dir, 'luxel.config.json'), 0);
  } finally {
    process.stderr.write = write;
    delete process.env.LUXEL_OPEN_CLOCK_MARGIN_MS;
  }
  hosts.push(host);
  assert.equal(handedOver.length, 0, 'the bindings took the store handed over');
  const health = await fetch(`http://127.0.0.1:${host.port}/healthz`);
  return { host, health: { status: health.status, state: (await health.json()).status }, lines, clock: lines.filter((l) => typeof l.msg === 'string' && l.msg.startsWith('luxel.clock.')) };
}

test('E4: a reference clock 60 s ahead of the host (default margin 5 s): the host starts, logs LUXEL-C001 with the skew and the margin, and /healthz answers 503 "clock-skew"', async () => {
  const { health, clock } = await startWith(withClock(async () => Date.now() + 60_000));
  assert.equal(health.status, 503, 'readiness fails');
  assert.equal(health.state, 'clock-skew');
  const warning = clock.find((l) => l.msg === 'luxel.clock.skew');
  assert.ok(warning, `the coded warning was logged (${JSON.stringify(clock)})`);
  assert.equal(warning.level, 'warn');
  assert.equal(warning.code, 'LUXEL-C001');
  assert.equal(warning.marginMs, 5_000, 'the margin it was judged against (the default)');
  assert.ok(warning.skewMs > 55_000 && warning.skewMs < 65_000, `the measured skew, the reference minus the host (${warning.skewMs})`);
});

test('E4: a reference clock 60 s behind the host is a skew too (LUXEL-C001, negative skewMs, /healthz 503)', async () => {
  const { health, clock } = await startWith(withClock(async () => Date.now() - 60_000));
  assert.equal(health.status, 503);
  const warning = clock.find((l) => l.msg === 'luxel.clock.skew');
  assert.equal(warning?.code, 'LUXEL-C001');
  assert.ok(warning.skewMs < -55_000, `behind: a negative skew (${warning.skewMs})`);
});

test('E4: a skew within the margin changes nothing: /healthz 200 "ok", no clock warning', async () => {
  const { health, clock } = await startWith(withClock(async () => Date.now() + 1_000));
  assert.equal(health.status, 200);
  assert.equal(health.state, 'ok');
  assert.deepEqual(clock, []);
});

test('E4: the margin is LUXEL_OPEN_CLOCK_MARGIN_MS: 30 s ahead passes a 60 s margin (its largest value); 3 s ahead fails a 500 ms margin', async () => {
  const wide = await startWith(withClock(async () => Date.now() + 30_000), { margin: 60_000 });
  assert.equal(wide.health.status, 200, 'within the configured margin');
  assert.deepEqual(wide.clock, []);
  const narrow = await startWith(withClock(async () => Date.now() + 3_000), { margin: 500 });
  assert.equal(narrow.health.status, 503, 'beyond the configured margin');
  assert.equal(narrow.clock.find((l) => l.msg === 'luxel.clock.skew')?.marginMs, 500);
});

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
/** Polls /healthz until it answers `state` or `ms` have passed; returns the last answer. */
async function healthUntil(host, state, ms = 8_000) {
  const until = Date.now() + ms;
  for (;;) {
    const answer = await fetch(`http://127.0.0.1:${host.port}/healthz`);
    const last = { status: answer.status, state: (await answer.json()).status };
    if (last.state === state || Date.now() > until) return last;
    await sleep(100);
  }
}

test('E4 (round 1, finding 2): a reference clock that fails, answers something that is not a time, or never answers: LUXEL-C002 "not measured" and /healthz 503 "clock-unmeasured" (an unmeasured skew is not health), and the start is not held', async () => {
  const failing = await startWith(withClock(async () => {
    throw new Error('backend unreachable');
  }));
  assert.equal(failing.health.status, 503, 'a clock that could not be measured does not count as within the margin');
  assert.equal(failing.health.state, 'clock-unmeasured');
  const unmeasured = failing.clock.find((l) => l.msg === 'luxel.clock.unmeasured');
  assert.equal(unmeasured?.code, 'LUXEL-C002', JSON.stringify(failing.clock));
  assert.equal(unmeasured.level, 'warn');
  assert.ok(!JSON.stringify(failing.clock).includes('backend unreachable'), "the backend's message is not printed");
  assert.ok(!failing.clock.some((l) => l.msg === 'luxel.clock.skew'));
  const garbage = await startWith(withClock(async () => 'soon'));
  assert.equal(garbage.health.status, 503);
  assert.equal(garbage.health.state, 'clock-unmeasured');
  assert.equal(garbage.clock.find((l) => l.msg === 'luxel.clock.unmeasured')?.code, 'LUXEL-C002');
  const started = Date.now();
  const hanging = await startWith(withClock(() => new Promise(() => {})));
  assert.ok(Date.now() - started < 15_000, `the start waits a bounded time for the reference clock (${Date.now() - started} ms)`);
  assert.equal(hanging.health.status, 503);
  assert.equal(hanging.health.state, 'clock-unmeasured');
});

test('E4 (round 1, finding 2): the measurement is retried while unmeasured: a reference clock that fails at start and then answers within the margin makes the host ready (/healthz 200)', async () => {
  let calls = 0;
  const { host, health } = await startWith(withClock(async () => {
    calls += 1;
    if (calls === 1) throw new Error('not yet');
    return Date.now();
  }));
  assert.equal(health.state, 'clock-unmeasured');
  const later = await healthUntil(host, 'ok');
  assert.equal(later.status, 200, `retried and measured within the margin (${calls} calls)`);
});

test('E4 (round 1, finding 2): a reference clock 60 s behind that answers only after the start stopped waiting (3.5 s) is still judged: /healthz turns 503 "clock-skew" with LUXEL-C001, never 200', async () => {
  const lines = [];
  const store = withClock(async () => {
    await sleep(3_500);
    return Date.now() - 60_000;
  });
  const { host, health } = await startWith(store);
  assert.equal(health.status, 503, 'not ready while the reference clock has not answered');
  assert.equal(health.state, 'clock-unmeasured');
  const write = process.stderr.write;
  process.stderr.write = function (chunk, ...rest) {
    for (const line of String(chunk).split('\n')) {
      try {
        lines.push(JSON.parse(line));
      } catch {}
    }
    return write.call(this, chunk, ...rest);
  };
  let later;
  try {
    later = await healthUntil(host, 'clock-skew');
  } finally {
    process.stderr.write = write;
  }
  assert.equal(later.status, 503);
  assert.equal(later.state, 'clock-skew', 'the late answer, 60 s behind, is a skew beyond the margin');
  assert.equal(lines.find((l) => l.msg === 'luxel.clock.skew')?.code, 'LUXEL-C001');
});

test('E4 (round 1, finding 1): a slow answer does not hide a skew: 6 s ahead read at the send, answered 2 s later (or 6 s behind read at the answer), margin 5 s, is never ready', async () => {
  const ahead = await startWith(withClock(async () => {
    const reference = Date.now() + 6_000;
    await sleep(2_000);
    return reference;
  }));
  assert.equal(ahead.health.status, 503, 'the round trip is no allowance for the skew');
  assert.notEqual(ahead.health.state, 'ok');
  const behind = await startWith(withClock(async () => {
    await sleep(2_000);
    return Date.now() - 6_000;
  }));
  assert.equal(behind.health.status, 503);
  assert.notEqual(behind.health.state, 'ok');
});

test('E4 (round 1, finding 1): a host clock that jumps 120 s forward during the measurement is no round-trip allowance: the sample is discarded and the next one finds the skew (LUXEL-C001, /healthz 503 "clock-skew")', async () => {
  const realNow = Date.now;
  let jumped = false;
  const store = withClock(async () => {
    const reference = realNow();
    if (!jumped) {
      await sleep(100);
      jumped = true;
      Date.now = () => realNow() + 120_000;
    }
    return reference;
  });
  let started;
  try {
    started = await startWith(store);
  } finally {
    Date.now = realNow;
  }
  assert.equal(started.health.status, 503);
  assert.equal(started.health.state, 'clock-skew');
  const warning = started.clock.find((l) => l.msg === 'luxel.clock.skew');
  assert.equal(warning?.code, 'LUXEL-C001', JSON.stringify(started.clock));
  assert.ok(warning.skewMs < -115_000, `the host is 120 s ahead of the reference (${warning.skewMs})`);
});

test('E4 (round 1, finding 3): the margin is compared at full precision and symmetrically: a reference 5000.5 ms behind (or ahead) fails a 5000 ms margin', async () => {
  const behind = await startWith(withClock(async () => Date.now() - 5_000.5));
  assert.equal(behind.health.state, 'clock-skew', 'behind by more than the margin, not rounded into it');
  const ahead = await startWith(withClock(async () => Date.now() + 5_000.5));
  assert.equal(ahead.health.status, 503);
  assert.notEqual(ahead.health.state, 'ok');
});

test('E4: the memory store has no reference clock (it is the host\'s own): nothing is checked, /healthz 200', async () => {
  const store = createMemorySessionStore();
  assert.equal(store.now, undefined, 'the memory store offers no reference clock');
  const { health, clock } = await startWith(store);
  assert.equal(health.status, 200);
  assert.deepEqual(clock, []);
});

test('E4: a delegated store offers its backend\'s clock when the delegate has now(); a skewed backend fails readiness with LUXEL-C001', async () => {
  const delegate = {
    open: async () => {},
    validate: async () => null,
    revoke: async () => {},
    revokeUser: async () => 0,
    purge: async () => 0,
  };
  assert.equal(createDelegatedSessionStore(delegate).now, undefined, 'no now() on the delegate: no reference clock');
  const store = createDelegatedSessionStore({ ...delegate, now: async () => Date.now() + 30_000 });
  assert.equal(typeof store.now, 'function', 'the delegate\'s clock is the store\'s reference clock');
  const { health, clock } = await startWith(store);
  assert.equal(health.status, 503);
  assert.equal(clock.find((l) => l.msg === 'luxel.clock.skew')?.code, 'LUXEL-C001');
});
