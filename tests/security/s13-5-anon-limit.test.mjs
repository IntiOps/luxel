// Sprint 13.5, A8 (SEC-ANON-LIMIT, owner decisions 2026-12-03a): requests without a session are rate
// limited on every dynamic path, by the address's bucket, before any answer.
// Reported by a black-box audit of an app in production: 150 state loads without a session in 1.2 s, all
// answered 401, none 429. In the gateway the state load answered 401 before any rate limiter; the event
// path takes an address bucket (`a:<address>`) first; the load bucket (`l:s:…`) is per session only.
//   1. luxel-host (the create-luxel template): a burst of state loads without a session to a view that is
//      not public gets 429 with Retry-After after the address budget.
//   2. The budget is shared per address: state loads, events and pages without a session draw from one
//      bucket (the event path's, `a:<address>`), so a burst split over them still gets 429.
//   3. Every other answer of a dynamic path spends from a bucket first: an anonymous session on a view that
//      is not public (its load bucket), a state read with another method or a cross-site read, an unknown
//      /_luxel/ path, the event and sign-out routes with another method or a query string.
//   4. No session id in any key: the keys are the address's (`a:`), or the session's binding (`l:s:`, `s:`).
// Second review (A8, Codex):
//   5. The page routes' own answers spend from a bucket: another method (405) from the shared one, an id
//      address's redirect (302) and a trailing slash's (308) from the redirects' own; an address that is no
//      route (404) is not limited (protected route-table assertions send bursts of them).
//   6. Surfaces: a surface page and both manifest routes (in memory, and from the shared store on another
//      node) spend from the bucket; a limiter that fails on a manifest gets 500, no unhandled rejection.
//   7. A malformed event or sign-out request (another method, a query string, no session store) costs
//      no session lookup: the address's bucket and the refusal only, also once the budget is spent.
//   8. Exact answers: each route answers its own refusal until the budget is spent, then 429 with
//      Retry-After (a route that always answers 429 fails); the mixes with Retry-After and more headroom.
//   9. A normal visit and sign-in from one address work within the budget; without LUXEL_TRUST_PROXY
//      every forwarded address shares the peer's one bucket.
//  10. The memory limiter keeps at most `maxKeys` buckets, and the gateway's default limiters are bounded.
// The host takes the client address from X-Forwarded-For (LUXEL_TRUST_PROXY lists the peer, as behind one proxy), so
// that each test has an address, and a bucket, of its own.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import * as gatewayModule from '@luxel-framework/gateway';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';
import { CLI, templateApp } from '../helpers/template-app.mjs';

const { createGateway, createRateLimiter, parseViewKeys, sessionBinding, startHost } = gatewayModule;

const KEPT = Object.fromEntries(['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_TRUST_PROXY'].map((name) => [name, process.env[name]]));
/** The default address budget (createRateLimiter's default for the event limiter: 30, then 10 a second). */
const BUDGET = 30;
let app;
let host;
let origin;
let addresses = 0;
/** A client address of its own (a bucket of its own). */
const address = () => {
  addresses += 1;
  return `198.51.100.${addresses}`;
};

before(async () => {
  process.env.LUXEL_VIEW_KEYS = `a8:${Buffer.alloc(32, 88).toString('base64')}`;
  process.env.LUXEL_GATEWAY_LOG = '0';
  process.env.LUXEL_TRUST_PROXY = '127.0.0.1,::1';
  app = templateApp();
  host = await startHost(join(app.dir, 'luxel.config.json'), 0, '127.0.0.1');
  origin = `http://127.0.0.1:${host.port}`;
});

after(async () => {
  await host?.close();
  app?.remove();
  for (const [name, value] of Object.entries(KEPT)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const META = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
const stateLoad = (from) => fetch(`${origin}/_luxel/view/contacts`, { headers: { ...META, 'X-Forwarded-For': from } });
const event = (from) =>
  fetch(`${origin}/_luxel/event`, {
    method: 'POST',
    headers: { ...META, Origin: origin, 'Content-Type': 'application/json', 'X-Forwarded-For': from },
    body: '["0.9.0","contacts",0,1,[]]',
  });
const page = (from) => fetch(`${origin}/`, { headers: { 'X-Forwarded-For': from }, redirect: 'manual' });

/** Sends `count` requests one after the other; the statuses, and the first 429's Retry-After. */
async function burst(count, send) {
  const statuses = [];
  let retryAfter = null;
  for (let i = 0; i < count; i += 1) {
    const res = await send(i);
    await res.arrayBuffer();
    statuses.push(res.status);
    if (res.status === 429 && retryAfter === null) retryAfter = res.headers.get('retry-after');
  }
  return { statuses, retryAfter };
}
const summary = (statuses) => {
  const counts = new Map();
  for (const status of statuses) counts.set(status, (counts.get(status) ?? 0) + 1);
  return [...counts].map(([status, n]) => `${status}×${n}`).join(' ');
};

test('1. a burst of state loads without a session to a view that is not public: 401, then 429 with Retry-After after the address budget', async () => {
  const from = address();
  const { statuses, retryAfter } = await burst(BUDGET + 20, () => stateLoad(from));
  assert.ok(statuses.includes(429), `no 429 in ${statuses.length} state loads without a session: ${summary(statuses)}`);
  assert.ok(Number(retryAfter) >= 1, `Retry-After: ${retryAfter}`);
  assert.ok(statuses.indexOf(429) >= BUDGET - 5, `not before the budget: ${summary(statuses)}`);
  assert.deepEqual([...new Set(statuses)].sort(), [401, 429], summary(statuses));
  // Another address is not limited by this one.
  assert.equal((await stateLoad(address())).status, 401);
});

test('2. the budget is shared per address: state loads, events and pages without a session draw from one bucket', async (t) => {
  // The limiter's clock stands still (review A8d): sharing, not request timing, decides the result.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  // A burst of state loads uses the address budget up; an event from the same address is then limited.
  const problems = [];
  for (const [first, then, name] of [
    [stateLoad, event, 'events after state loads'],
    [event, stateLoad, 'state loads after events'],
    [stateLoad, page, 'pages after state loads'],
    [page, stateLoad, 'state loads after pages'],
  ]) {
    const from = address();
    await burst(BUDGET, () => first(from));
    const { statuses } = await burst(5, () => then(from));
    if (!statuses.includes(429)) problems.push(`${name} (${BUDGET} then 5, one address): ${summary(statuses)}`);
  }
  assert.deepEqual(problems, []);
  // Control: a burst of pages alone from a fresh address is limited too (302 to the sign-in page, then 429).
  const fresh = address();
  const alone = await burst(BUDGET + 10, () => page(fresh));
  assert.ok(alone.statuses.includes(429), summary(alone.statuses));
  assert.deepEqual([...new Set(alone.statuses)].sort(), [302, 429], summary(alone.statuses));
});

/** A gateway with small buckets that record their keys; resolveSession answers `session` (or null). */
async function gatewayWith(session, { endSession = true, lookups = { count: 0 } } = {}) {
  const keys = [];
  const recording = (capacity) => {
    const inner = createRateLimiter({ capacity, refillPerSecond: 0.001 });
    return {
      kind: 'test',
      take: (key) => {
        keys.push(key);
        return inner.take(key);
      },
    };
  };
  const view = { viewId: 'v', async load() { return { stateVersion: 1, zones: {} }; }, async handleEvent() { return { ok: true, stateVersion: 1, ops: [], replayed: false }; } };
  const gateway = createGateway({
    views: [view],
    manifests: () => undefined,
    resolveSession: () => {
      lookups.count += 1;
      return session;
    },
    viewKeys: parseViewKeys(`k:${Buffer.alloc(32, 8).toString('base64')}`),
    rateLimiter: recording(5),
    loadRateLimiter: recording(5),
    ...(endSession ? { endSession: async () => 'sid=; Max-Age=0' } : {}),
    logger: () => {},
  });
  const server = createServer((req, res) => {
    if (!gateway.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const at = `http://127.0.0.1:${server.address().port}`;
  const close = () =>
    new Promise((done) => {
      server.closeAllConnections();
      server.close(done);
    });
  return { keys, at, close };
}

test('3. every other answer of a dynamic path spends from a bucket first: 429 after the budget, never an endless 401/403/404/405', async () => {
  const anonymous = { id: 'anon-session-id-0001', userId: null, csrfToken: 'c' };
  const cases = {
    // An anonymous session arrives with its cookie (review A8b: a request without a Cookie header spends the
    // address's token before the lookup).
    'an anonymous session, a view that is not public (401)': [anonymous, (at) => fetch(`${at}/_luxel/view/v`, { headers: { ...META, Cookie: 'sid=anon' } })],
    'no session, a state read (401)': [null, (at) => fetch(`${at}/_luxel/view/v`, { headers: META })],
    'a state read with another method (405)': [null, (at) => fetch(`${at}/_luxel/view/v`, { method: 'DELETE', headers: META })],
    'a cross-site state read (403)': [null, (at) => fetch(`${at}/_luxel/view/v`, { headers: { ...META, 'Sec-Fetch-Site': 'cross-site' } })],
    'an unknown /_luxel/ path (404)': [null, (at) => fetch(`${at}/_luxel/nothing`)],
    'the event route with another method (405)': [null, (at) => fetch(`${at}/_luxel/event`)],
    'the event route with a query string (400)': [null, (at) => fetch(`${at}/_luxel/event?t=1`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '[]' })],
    'the sign-out route with another method (405)': [null, (at) => fetch(`${at}/_luxel/logout`)],
  };
  const problems = [];
  for (const [name, [session, send]] of Object.entries(cases)) {
    const g = await gatewayWith(session);
    try {
      const { statuses, retryAfter } = await burst(8, () => send(g.at));
      if (!statuses.includes(429) || !(Number(retryAfter) >= 1)) problems.push(`${name}: ${summary(statuses)}, Retry-After ${retryAfter}`);
      // 4. No session id in any key; the address's key without a session, the session's binding with one.
      for (const key of g.keys) assert.ok(!key.includes(anonymous.id), `${name}: a key carries the session id: ${key}`);
      if (session) assert.ok(g.keys.every((key) => key === `l:s:${sessionBinding(session.id)}`), `${name}: ${g.keys.join(' ')}`);
      else assert.ok(g.keys.every((key) => /^a:127\.0\.0\.1$/.test(key)), `${name}: ${g.keys.join(' ')}`);
    } finally {
      await g.close();
    }
  }
  assert.deepEqual(problems, []);
});

// ---- Second review (A8, Codex) ----

/** `count` requests; the first `budget` must all be `expected`, then at least one 429 with Retry-After, nothing else. */
function exact(name, statuses, retryAfter, expected, budget) {
  const problems = [];
  const first = statuses.slice(0, budget);
  if (!first.every((s) => s === expected)) problems.push(`${name}: the first ${budget} are not all ${expected}: ${summary(statuses)}`);
  if (!statuses.includes(429)) problems.push(`${name}: no 429 after the budget: ${summary(statuses)}`);
  if (!statuses.every((s) => s === expected || s === 429)) problems.push(`${name}: another answer: ${summary(statuses)}`);
  if (statuses.includes(429) && !(Number(retryAfter) >= 1)) problems.push(`${name}: Retry-After ${retryAfter}`);
  return problems;
}

test('5. the page routes own answers spend from a bucket: another method (the shared one), redirects (their own); an address that is no route is not limited', async (t) => {
  // The limiter's clock stands still (review A8e): a slow runner cannot refill the bucket between requests.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  // [send, expected, shared]: shared, the address's budget of state loads, events and pages; otherwise the
  // route redirects' own bucket (ADR-066 decision 5: the shared one conflicts with a protected assertion).
  const cases = {
    'POST to a page (405)': [(from) => fetch(`${origin}/`, { method: 'POST', headers: { 'X-Forwarded-For': from }, body: 'x' }), 405, true],
    'an id address redirect (302)': [(from) => fetch(`${origin}/dom/contacts`, { headers: { 'X-Forwarded-For': from }, redirect: 'manual' }), 302, false],
    'a trailing slash redirect (308)': [(from) => fetch(`${origin}/sign-in/`, { headers: { 'X-Forwarded-For': from }, redirect: 'manual' }), 308, false],
  };
  const problems = [];
  for (const [name, [send, expected, shared]] of Object.entries(cases)) {
    // Alone, from a fresh address: its own answer for the budget, then 429.
    const from = address();
    const { statuses, retryAfter } = await burst(BUDGET + 10, () => send(from));
    problems.push(...exact(name, statuses, retryAfter, expected, BUDGET));
    if (!shared) continue;
    // After state loads from the same address: limited.
    const other = address();
    await burst(BUDGET, () => stateLoad(other));
    const after = await burst(15, () => send(other));
    if (!after.statuses.includes(429)) problems.push(`${name} after ${BUDGET} state loads: ${summary(after.statuses)}`);
  }
  // An address that is no route: the same bytes for everyone, no session read, not limited (ADR-066).
  const from = address();
  const missing = await burst(BUDGET + 10, () => fetch(`${origin}/no-such-page`, { headers: { 'X-Forwarded-For': from } }));
  if (!missing.statuses.every((status) => status === 404)) problems.push(`no route: ${summary(missing.statuses)}`);
  assert.deepEqual(problems, []);
});

test('7. a malformed event or sign-out request costs no session lookup: the address bucket and the refusal only, also once the budget is spent', async () => {
  const cases = {
    'the event route with another method (405)': [{}, (at) => fetch(`${at}/_luxel/event`, { headers: { Cookie: 'sid=nonexistent' } }), 405],
    'the event route with a query string (400)': [{}, (at) => fetch(`${at}/_luxel/event?t=1`, { method: 'POST', headers: { Cookie: 'sid=nonexistent', 'Content-Type': 'application/json' }, body: '[]' }), 400],
    'the sign-out route with another method (405)': [{}, (at) => fetch(`${at}/_luxel/logout`, { headers: { Cookie: 'sid=nonexistent' } }), 405],
    'the sign-out route without a session store (404)': [{ endSession: false }, (at) => fetch(`${at}/_luxel/logout`, { method: 'POST', headers: { Cookie: 'sid=nonexistent' } }), 404],
  };
  const problems = [];
  for (const [name, [options, send, expected]] of Object.entries(cases)) {
    const lookups = { count: 0 };
    const g = await gatewayWith(null, { ...options, lookups });
    try {
      const { statuses, retryAfter } = await burst(8, () => send(g.at));
      problems.push(...exact(name, statuses, retryAfter, expected, 5));
      if (lookups.count !== 0) problems.push(`${name}: ${lookups.count} session lookups`);
      if (!g.keys.every((key) => key === 'a:127.0.0.1')) problems.push(`${name}: keys ${g.keys.join(' ')}`);
    } finally {
      await g.close();
    }
  }
  assert.deepEqual(problems, []);
});

test('8. exact answers on the gateway: each route its own refusal for the budget, then 429 with Retry-After', async () => {
  const anonymous = { id: 'anon-session-id-0002', userId: null, csrfToken: 'c' };
  const cases = {
    'an anonymous session, a view that is not public (401)': [anonymous, {}, (at) => fetch(`${at}/_luxel/view/v`, { headers: { ...META, Cookie: 'sid=anon' } }), 401],
    'no session, a state read (401)': [null, {}, (at) => fetch(`${at}/_luxel/view/v`, { headers: META }), 401],
    'a state read with another method (405)': [null, {}, (at) => fetch(`${at}/_luxel/view/v`, { method: 'DELETE', headers: META }), 405],
    'a cross-site state read (403)': [null, {}, (at) => fetch(`${at}/_luxel/view/v`, { headers: { ...META, 'Sec-Fetch-Site': 'cross-site' } }), 403],
    'an unknown /_luxel/ path (404)': [null, {}, (at) => fetch(`${at}/_luxel/nothing`), 404],
    'the event route with another method (405)': [null, {}, (at) => fetch(`${at}/_luxel/event`), 405],
    'the event route with a query string (400)': [null, {}, (at) => fetch(`${at}/_luxel/event?t=1`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '[]' }), 400],
    'the sign-out route with another method (405)': [null, {}, (at) => fetch(`${at}/_luxel/logout`), 405],
    'the sign-out route without a session store (404)': [null, { endSession: false }, (at) => fetch(`${at}/_luxel/logout`, { method: 'POST' }), 404],
  };
  const problems = [];
  for (const [name, [session, options, send, expected]] of Object.entries(cases)) {
    const g = await gatewayWith(session, options);
    try {
      const { statuses, retryAfter } = await burst(8, () => send(g.at));
      problems.push(...exact(name, statuses, retryAfter, expected, 5));
    } finally {
      await g.close();
    }
  }
  assert.deepEqual(problems, []);
});

test('8. the mixes on the host, with Retry-After and more headroom', async () => {
  const problems = [];
  for (const [first, then, name] of [
    [stateLoad, event, 'events after state loads'],
    [event, stateLoad, 'state loads after events'],
    [stateLoad, page, 'pages after state loads'],
    [page, stateLoad, 'state loads after pages'],
  ]) {
    const from = address();
    await burst(BUDGET, () => first(from));
    const { statuses, retryAfter } = await burst(15, () => then(from));
    if (!statuses.includes(429) || !(Number(retryAfter) >= 1)) problems.push(`${name}: ${summary(statuses)}, Retry-After ${retryAfter}`);
  }
  assert.deepEqual(problems, []);
});

test('10. the memory limiter keeps at most maxKeys buckets; the gateway default limiters are bounded', () => {
  const limiter = createRateLimiter({ capacity: 1, refillPerSecond: 0.001, maxKeys: 3 });
  for (const key of ['a:1', 'a:2', 'a:3', 'a:4', 'a:5']) limiter.take(key);
  assert.equal(limiter.size(), 3);
  // The most recently used key keeps its spent bucket.
  assert.equal(limiter.take('a:5').ok, false);
  assert.throws(() => createRateLimiter({ capacity: 1, refillPerSecond: 1, maxKeys: 0 }), /maxKeys/);
  assert.ok(Number.isInteger(gatewayModule.DEFAULT_LIMITER_KEYS) && gatewayModule.DEFAULT_LIMITER_KEYS > 0, `DEFAULT_LIMITER_KEYS: ${gatewayModule.DEFAULT_LIMITER_KEYS}`);
});

// Surfaces (ADR-017): a copy of the template with one dynamic surface, a shared surface store, and a rate
// limiter the test can make fail; two hosts on the same build share the bindings module (its sessions,
// its store), as two nodes would.
const SURFACE_BINDINGS = `
import { createRateLimiter } from '@luxel-framework/gateway';
export const surfaces = { helper: async () => ({ surface: 'helper', contract: 'contacts', title: 'Helper', dataClass: 'internal', components: [{ type: 'Text', id: 'intro', as: 'h1', text: 'Hello' }] }) };
const stored = new Map();
export const surfaceStore = {
  async put(entry, owner) {
    const kept = stored.get(entry.viewId) ?? { entry, owners: new Set() };
    kept.owners.add(owner);
    stored.set(entry.viewId, kept);
  },
  async get(viewId, owner) {
    const kept = stored.get(viewId);
    return kept && kept.owners.has(owner) ? kept.entry : null;
  },
};
export const failing = { on: false };
const inner = createRateLimiter({ capacity: 30, refillPerSecond: 10 });
export const rateLimiter = { kind: 'test', shared: false, take: (key) => (failing.on ? Promise.reject(new Error('limiter down')) : inner.take(key)) };
`;

test('6. surfaces: the page and both manifest routes spend from the bucket; a failing limiter on a manifest gets 500, no unhandled rejection', async (t) => {
  // The limiter's clock stands still (review A8e): a slow runner cannot refill the bucket between requests.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const made = templateApp({ build: false });
  const rejections = [];
  const onRejection = (reason) => rejections.push(String(reason));
  process.on('unhandledRejection', onRejection);
  const nodes = [];
  try {
    const cfg = join(made.dir, 'luxel.config.ts');
    writeFileSync(cfg, readFileSync(cfg, 'utf8').replace('  variants: {', "  surfaces: { helper: { contract: 'contacts', title: 'Helper', loginView: 'login' } },\n  variants: {"));
    appendFileSync(join(made.dir, 'server', 'bindings.mjs'), SURFACE_BINDINGS);
    const built = spawnSync(process.execPath, [CLI, 'build'], { cwd: made.dir, encoding: 'utf8' });
    assert.equal(built.status, 0, built.stderr);
    for (let i = 0; i < 2; i += 1) nodes.push(await startHost(join(made.dir, 'luxel.config.json'), 0, '127.0.0.1'));
    const [a, b] = nodes.map((n) => `http://127.0.0.1:${n.port}`);
    const { failing } = await import(pathToFileURL(join(made.dir, 'server', 'bindings.mjs')).href);
    // A session (signed in on node a), a surface made for it on node a: its manifest URL.
    const signer = address();
    const form = await (await fetch(`${a}/_luxel/view/login`, { headers: { ...META, 'X-Forwarded-For': signer } })).json();
    const signIn = await fetch(`${a}/_luxel/event`, {
      method: 'POST',
      headers: { ...META, 'X-Forwarded-For': signer, Origin: a, 'Content-Type': 'application/json', Avt: form.viewToken },
      body: JSON.stringify([PROTOCOL_VERSION, 'login', 0, 0, ['demo', 'demo-password']]),
    });
    const cookie = signIn.headers.getSetCookie()[0].split(';')[0];
    const shown = await fetch(`${a}/dom/helper`, { headers: { Cookie: cookie, 'X-Forwarded-For': signer } });
    assert.equal(shown.status, 200);
    const url = /\/_luxel\/m\/[a-z0-9.-]+\.json/.exec(await shown.text())[0];
    assert.equal((await fetch(`${b}${url}`, { headers: { Cookie: cookie, 'X-Forwarded-For': signer } })).status, 200, 'node b serves it from the shared store');
    const problems = [];
    for (const [name, at, path, expected] of [
      ['the surface page, no session (302)', a, '/dom/helper', 302],
      ['the manifest in memory, no session (404)', a, url, 404],
      ['the manifest from the shared store, no session (404)', b, url, 404],
    ]) {
      const from = address();
      const { statuses, retryAfter } = await burst(BUDGET + 10, () => fetch(`${at}${path}`, { headers: { 'X-Forwarded-For': from }, redirect: 'manual' }));
      problems.push(...exact(name, statuses, retryAfter, expected, BUDGET));
    }
    assert.deepEqual(problems, []);
    // The limiter fails (its store is down): both manifest routes answer 500, nothing is left unanswered.
    failing.on = true;
    const outcome = {};
    for (const [name, at] of [
      ['in memory', a],
      ['shared store', b],
    ]) {
      const answer = await fetch(`${at}${url}`, { headers: { Cookie: cookie, 'X-Forwarded-For': address() }, signal: AbortSignal.timeout(3000) }).then(
        (res) => res.status,
        (failure) => `no answer (${failure.name})`,
      );
      outcome[name] = answer;
    }
    failing.on = false;
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(outcome, { 'in memory': 500, 'shared store': 500 });
    assert.deepEqual(rejections, [], 'no unhandled rejection');
  } finally {
    process.off('unhandledRejection', onRejection);
    for (const n of nodes) await n.close();
    made.remove();
  }
});

test('9. without LUXEL_TRUST_PROXY every forwarded address shares the peer one bucket', async () => {
  delete process.env.LUXEL_TRUST_PROXY;
  try {
    await burst(BUDGET, (i) => stateLoad(`203.0.113.${i + 1}`));
    const { statuses, retryAfter } = await burst(15, (i) => stateLoad(`198.18.0.${i + 1}`));
    assert.ok(statuses.includes(429), `other forwarded addresses, the same peer: ${summary(statuses)}`);
    assert.ok(Number(retryAfter) >= 1);
  } finally {
    process.env.LUXEL_TRUST_PROXY = '127.0.0.1,::1';
  }
});

// ---- Second review (A8b, Codex) ----
// 11. A synchronous throw from the limiter or from the session resolver is answered (500), never an
//     uncaught exception or a request left unanswered; so is a resolver that rejects.
// 12. A well-formed request without a session cookie, over the address budget, causes no session lookup:
//     the address token is taken first. The lookups are counted, on the gateway and on luxel-host.
// 13. The mixed bursts include surface pages, both manifest routes and a well-formed sign-out without a session.
// 14. A sign-in after the address budget is spent: 429 with Retry-After; after that wait it works.
// 10. createGateway applies DEFAULT_LIMITER_KEYS to its default limiters when nothing is configured.

// A template copy with one dynamic surface, a shared surface store, a counting session resolver over the
// template's session store and a limiter, both of which the tests can make fail.
const REVIEW_BINDINGS = `
import { createRateLimiter as makeLimiter, storeSessions } from '@luxel-framework/gateway';
export const surfaces = { helper: async () => ({ surface: 'helper', contract: 'contacts', title: 'Helper', dataClass: 'internal', components: [{ type: 'Text', id: 'intro', as: 'h1', text: 'Hello' }] }) };
const stored = new Map();
export const surfaceStore = {
  async put(entry, owner) {
    const kept = stored.get(entry.viewId) ?? { entry, owners: new Set() };
    kept.owners.add(owner);
    stored.set(entry.viewId, kept);
  },
  async get(viewId, owner) {
    const kept = stored.get(viewId);
    return kept && kept.owners.has(owner) ? kept.entry : null;
  },
};
export const counted = { lookups: 0 };
export const failing = { limiterSync: false, resolverSync: false, resolverAsync: false };
const viaStore = storeSessions(sessionStore);
export const resolveSession = (cookie) => {
  counted.lookups += 1;
  if (failing.resolverSync) throw new Error('resolver down (sync)');
  if (failing.resolverAsync) return Promise.reject(new Error('resolver down'));
  return viaStore.resolveSession(cookie);
};
const inner = makeLimiter({ capacity: 30, refillPerSecond: 10 });
export const rateLimiter = { kind: 'test', shared: false, take: (key) => { if (failing.limiterSync) throw new Error('limiter down (sync)'); return inner.take(key); } };
`;

let reviewed;
/** Two hosts on one build of the review copy, a signed-in session and its surface's manifest URL (built once). */
async function reviewHosts() {
  if (reviewed) return reviewed;
  const made = templateApp({ build: false });
  const cfg = join(made.dir, 'luxel.config.ts');
  writeFileSync(cfg, readFileSync(cfg, 'utf8').replace('  variants: {', "  surfaces: { helper: { contract: 'contacts', title: 'Helper', loginView: 'login' } },\n  variants: {"));
  appendFileSync(join(made.dir, 'server', 'bindings.mjs'), REVIEW_BINDINGS);
  const built = spawnSync(process.execPath, [CLI, 'build'], { cwd: made.dir, encoding: 'utf8' });
  assert.equal(built.status, 0, built.stderr);
  const nodes = [];
  for (let i = 0; i < 2; i += 1) nodes.push(await startHost(join(made.dir, 'luxel.config.json'), 0, '127.0.0.1'));
  const [a, b] = nodes.map((n) => `http://127.0.0.1:${n.port}`);
  const bindings = await import(pathToFileURL(join(made.dir, 'server', 'bindings.mjs')).href);
  const signer = address();
  const form = await (await fetch(`${a}/_luxel/view/login`, { headers: { ...META, 'X-Forwarded-For': signer } })).json();
  const signIn = await fetch(`${a}/_luxel/event`, {
    method: 'POST',
    headers: { ...META, 'X-Forwarded-For': signer, Origin: a, 'Content-Type': 'application/json', Avt: form.viewToken },
    body: JSON.stringify([PROTOCOL_VERSION, 'login', 0, 0, ['demo', 'demo-password']]),
  });
  assert.equal(signIn.status, 200, await signIn.clone().text());
  const cookie = signIn.headers.getSetCookie()[0].split(';')[0];
  const shown = await fetch(`${a}/dom/helper`, { headers: { Cookie: cookie, 'X-Forwarded-For': signer } });
  assert.equal(shown.status, 200);
  const url = /\/_luxel\/m\/[a-z0-9.-]+\.json/.exec(await shown.text())[0];
  assert.equal((await fetch(`${b}${url}`, { headers: { Cookie: cookie, 'X-Forwarded-For': signer } })).status, 200, 'node b serves it from the shared store');
  reviewed = { made, nodes, a, b, url, cookie, ...bindings };
  return reviewed;
}
after(async () => {
  if (!reviewed) return;
  for (const n of reviewed.nodes) await n.close();
  reviewed.made.remove();
});

/** The status, or how it failed, within 3 s. */
const answerOf = (url, init = {}) =>
  fetch(url, { redirect: 'manual', ...init, signal: AbortSignal.timeout(3000) }).then(
    async (res) => {
      await res.arrayBuffer();
      return res.status;
    },
    (failure) => `no answer (${failure.name})`,
  );

test('11. a synchronous throw from the limiter or the session resolver, or a rejecting resolver, is answered 500', async () => {
  const r = await reviewHosts();
  const uncaught = [];
  const rejections = [];
  const onUncaught = (failure) => uncaught.push(String(failure));
  const onRejection = (reason) => rejections.push(String(reason));
  process.on('uncaughtException', onUncaught);
  process.on('unhandledRejection', onRejection);
  const outcome = {};
  try {
    const sends = {
      'a page POST (405)': () => answerOf(`${r.a}/`, { method: 'POST', headers: { 'X-Forwarded-For': address() } }),
      'a route redirect (302)': () => answerOf(`${r.a}/dom/contacts`, { headers: { 'X-Forwarded-For': address() } }),
      'the manifest in memory': () => answerOf(`${r.a}${r.url}`, { headers: { Cookie: r.cookie, 'X-Forwarded-For': address() } }),
      'the manifest from the shared store': () => answerOf(`${r.b}${r.url}`, { headers: { Cookie: r.cookie, 'X-Forwarded-For': address() } }),
      'a page': () => answerOf(`${r.a}/`, { headers: { Cookie: r.cookie, 'X-Forwarded-For': address() } }),
      'the surface page': () => answerOf(`${r.a}/dom/helper`, { headers: { Cookie: r.cookie, 'X-Forwarded-For': address() } }),
      'a state load': () => answerOf(`${r.a}/_luxel/view/contacts`, { headers: { ...META, Cookie: r.cookie, 'X-Forwarded-For': address() } }),
    };
    for (const [mode, flag, names] of [
      ['the limiter throws', 'limiterSync', ['a page POST (405)', 'a route redirect (302)', 'the manifest in memory', 'the manifest from the shared store']],
      ['the resolver throws', 'resolverSync', ['the manifest in memory', 'the manifest from the shared store', 'a page', 'the surface page', 'a state load']],
      ['the resolver rejects', 'resolverAsync', ['the manifest in memory', 'the manifest from the shared store', 'a page', 'the surface page', 'a state load']],
    ]) {
      r.failing[flag] = true;
      try {
        for (const name of names) outcome[`${mode}: ${name}`] = await sends[name]();
      } finally {
        r.failing[flag] = false;
      }
    }
    await new Promise((done) => setTimeout(done, 100));
  } finally {
    process.off('uncaughtException', onUncaught);
    process.off('unhandledRejection', onRejection);
  }
  const wrong = Object.entries(outcome).filter(([, status]) => status !== 500);
  assert.deepEqual(wrong, [], JSON.stringify(outcome));
  assert.deepEqual(uncaught, [], 'no uncaught exception');
  assert.deepEqual(rejections, [], 'no unhandled rejection');
});

test('12. well-formed requests without a session cookie, over the address budget, cause no session lookup (gateway)', async (t) => {
  // The limiter's clock stands still (review A8c): an exact budget cannot refill during a slow burst.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const cases = {
    'a state read': (at) => fetch(`${at}/_luxel/view/v`, { headers: META }),
    'an event': (at) => fetch(`${at}/_luxel/event`, { method: 'POST', headers: { ...META, Origin: at, 'Content-Type': 'application/json' }, body: '["0.9.0","v",0,1,[]]' }),
    'a sign-out': (at) => fetch(`${at}/_luxel/logout`, { method: 'POST', headers: { ...META, Origin: at } }),
  };
  const problems = [];
  for (const [name, send] of Object.entries(cases)) {
    const lookups = { count: 0 };
    const g = await gatewayWith(null, { lookups });
    try {
      const { statuses } = await burst(12, () => send(g.at));
      if (statuses.slice(5).some((s) => s !== 429)) problems.push(`${name}: ${summary(statuses)}`);
      if (lookups.count > 5) problems.push(`${name}: ${lookups.count} lookups for 12 requests (budget 5)`);
    } finally {
      await g.close();
    }
  }
  assert.deepEqual(problems, []);
});

test('12. well-formed requests without a session cookie, over the address budget, cause no session lookup (luxel-host)', async (t) => {
  // The limiter's clock stands still (review A8c): an exact budget cannot refill during a slow burst.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const r = await reviewHosts();
  const cases = {
    'a page': [r.a, () => ({ path: '/', init: {} })],
    'the surface page': [r.a, () => ({ path: '/dom/helper', init: {} })],
    'the manifest in memory': [r.a, () => ({ path: r.url, init: {} })],
    'the manifest from the shared store': [r.b, () => ({ path: r.url, init: {} })],
    'a state read': [r.a, () => ({ path: '/_luxel/view/contacts', init: { headers: META } })],
    'an event': [r.a, () => ({ path: '/_luxel/event', init: { method: 'POST', headers: { ...META, Origin: r.a, 'Content-Type': 'application/json' }, body: '["0.9.0","contacts",0,1,[]]' } })],
    'a sign-out': [r.a, () => ({ path: '/_luxel/logout', init: { method: 'POST', headers: { ...META, Origin: r.a } } })],
  };
  const problems = [];
  for (const [name, [at, make]] of Object.entries(cases)) {
    const from = address();
    const before = r.counted.lookups;
    const { statuses } = await burst(BUDGET + 10, () => {
      const { path, init } = make(from);
      return fetch(`${at}${path}`, { redirect: 'manual', ...init, headers: { ...(init.headers ?? {}), 'X-Forwarded-For': from } });
    });
    const lookups = r.counted.lookups - before;
    if (statuses.slice(BUDGET).some((s) => s !== 429)) problems.push(`${name}: ${summary(statuses)}`);
    if (lookups > BUDGET) problems.push(`${name}: ${lookups} lookups for ${BUDGET + 10} requests (budget ${BUDGET})`);
  }
  assert.deepEqual(problems, []);
});

test('13. mixed bursts with surface pages, both manifest routes and a well-formed sign-out without a session share one budget', async (t) => {
  // The limiter's clock stands still (review A8c): an exact budget cannot refill during a slow burst.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const r = await reviewHosts();
  const kinds = {
    'a state load': (from) => fetch(`${r.a}/_luxel/view/contacts`, { headers: { ...META, 'X-Forwarded-For': from } }),
    'an event': (from) => fetch(`${r.a}/_luxel/event`, { method: 'POST', headers: { ...META, Origin: r.a, 'Content-Type': 'application/json', 'X-Forwarded-For': from }, body: '["0.9.0","contacts",0,1,[]]' }),
    'a page': (from) => fetch(`${r.a}/`, { headers: { 'X-Forwarded-For': from }, redirect: 'manual' }),
    'the surface page': (from) => fetch(`${r.a}/dom/helper`, { headers: { 'X-Forwarded-For': from }, redirect: 'manual' }),
    'the manifest in memory': (from) => fetch(`${r.a}${r.url}`, { headers: { 'X-Forwarded-For': from } }),
    'the manifest from the shared store': (from) => fetch(`${r.b}${r.url}`, { headers: { 'X-Forwarded-For': from } }),
    'a sign-out': (from) => fetch(`${r.a}/_luxel/logout`, { method: 'POST', headers: { ...META, Origin: r.a, 'X-Forwarded-For': from } }),
  };
  const names = Object.keys(kinds);
  const problems = [];
  // Each kind spends the budget once (the others then follow), so each is both a spender and a follower.
  for (const spender of names) {
    const from = address();
    await burst(BUDGET, () => kinds[spender](from));
    for (const follower of names) {
      const res = await kinds[follower](from);
      await res.arrayBuffer();
      if (res.status !== 429 || !(Number(res.headers.get('retry-after')) >= 1)) problems.push(`${follower} after ${BUDGET} × ${spender}: ${res.status}, Retry-After ${res.headers.get('retry-after')}`);
    }
  }
  // Rotating through every kind from one address: exactly the budget is answered, then 429.
  const from = address();
  const { statuses } = await burst(BUDGET + names.length, (i) => kinds[names[i % names.length]](from));
  if (statuses.slice(0, BUDGET).includes(429) || statuses.slice(BUDGET).some((s) => s !== 429)) problems.push(`rotating: ${summary(statuses)}`);
  assert.deepEqual(problems, []);
});

test('14. a sign-in after the address budget is spent: 429 with Retry-After; after that wait it works', async (t) => {
  // The limiter's clock stands still (review A8c): an exact budget cannot refill during a slow burst.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const from = address();
  const xff = { 'X-Forwarded-For': from };
  // A normal visit within the budget first (folded in from the former test 9, review A8d): two of its tokens.
  const home = await fetch(`${origin}/`, { headers: xff, redirect: 'manual' });
  assert.equal(home.status, 302, 'home without a session: to the sign-in page');
  assert.equal((await fetch(`${origin}/sign-in`, { headers: xff })).status, 200, 'the sign-in page');
  await burst(BUDGET - 2, () => stateLoad(from));
  const refused = await fetch(`${origin}/_luxel/view/login`, { headers: { ...META, ...xff } });
  await refused.arrayBuffer();
  assert.equal(refused.status, 429, 'the form token, budget spent');
  const wait = Number(refused.headers.get('retry-after'));
  assert.ok(wait >= 1, `Retry-After: ${wait}`);
  t.mock.timers.tick(wait * 1000 + 100);
  const formRes = await fetch(`${origin}/_luxel/view/login`, { headers: { ...META, ...xff } });
  assert.equal(formRes.status, 200, 'the form token, after Retry-After');
  const form = await formRes.json();
  const signIn = await fetch(`${origin}/_luxel/event`, {
    method: 'POST',
    headers: { ...META, ...xff, Origin: origin, 'Content-Type': 'application/json', Avt: form.viewToken },
    body: JSON.stringify([PROTOCOL_VERSION, 'login', 0, 0, ['demo', 'demo-password']]),
  });
  assert.equal(signIn.status, 200, await signIn.clone().text());
  const cookie = signIn.headers.getSetCookie()[0].split(';')[0];
  // Signed in, the session's own buckets: the address's spent budget does not matter any more.
  await burst(BUDGET, () => stateLoad(from));
  assert.equal((await fetch(`${origin}/`, { headers: { ...xff, Cookie: cookie } })).status, 200, 'home, signed in');
  assert.equal((await fetch(`${origin}/_luxel/view/contacts`, { headers: { ...META, ...xff, Cookie: cookie } })).status, 200, 'the state, signed in');
});

test('10. createGateway applies DEFAULT_LIMITER_KEYS to its default limiters when nothing is configured', async (t) => {
  const cap = gatewayModule.DEFAULT_LIMITER_KEYS;
  // The clock stands still (the default buckets refill 10 a second): a spent bucket stays spent unless it is dropped.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const g = createGateway({ views: [], manifests: () => undefined, viewKeys: parseViewKeys(`c:${Buffer.alloc(32, 9).toString('base64')}`), resolveSession: () => null, logger: () => {} });
  const at = (n) => ({ headers: {}, socket: { remoteAddress: `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}` } });
  // The address limiter: one address spends its bucket; `cap` other addresses then push it out.
  const spent = { headers: {}, socket: { remoteAddress: '192.0.2.1' } };
  while ((await g.takeAddress(spent)).ok);
  assert.equal((await g.takeAddress(spent)).ok, false, 'spent');
  for (let n = 1; n <= cap; n += 1) await g.takeAddress(at(n));
  assert.equal((await g.takeAddress(spent)).ok, true, `after ${cap} other addresses its spent bucket was dropped (the cap applies)`);
  // The load limiter, by session (l:s:…): the same.
  const session = (n) => ({ id: `session-${n}`, userId: 'u', csrfToken: 'c' });
  const one = { headers: {}, socket: { remoteAddress: '192.0.2.2' } };
  while ((await g.takeLoad(one, session(0))).ok);
  for (let n = 1; n <= cap; n += 1) await g.takeLoad(one, session(n));
  assert.equal((await g.takeLoad(one, session(0))).ok, true, 'the load limiter: the cap applies');
});
