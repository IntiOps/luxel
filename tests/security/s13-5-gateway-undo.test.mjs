// Sprint 13.5, S1 review round 10 (S1j) under the owner's boundary of 2026-12-04 (ADR-065 §13, criteria note of
// 2026-12-04): admission as of the gate; a check made after a store call that refuses the request closes every
// session that call opened before the response is sent, and the response is the refusal; a throw or a rejection
// anywhere after the open cannot skip that close; a revocation racing with an open is made effective.
//
// Two levels, both on the built code (packages/gateway/dist):
//   - the identity gate (createGatewayIdentity) over the memory session store wrapped so a test can act while a
//     store call is in flight (fail a key set refresh, let the token expire, revoke the user, make a call reject);
//   - the gateway (createGateway) with stubbed session hooks: a visitor open (a public view's state, a page) and a
//     static form whose single-use token is claimed while the identity stops holding.
// Each refusal has its control (the same request without the fault is admitted).
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createServer, request } from 'node:http';
import { after, before, test } from 'node:test';
import { createGateway } from '../../packages/gateway/dist/src/gateway.js';
import { createGatewayIdentity, parseIdentityConfig } from '../../packages/gateway/dist/src/identity.js';
import { createMemorySessionStore, SESSION_COOKIE } from '../../packages/gateway/dist/src/session-store.js';
import { createMemoryReplayGuard, createRateLimiter } from '../../packages/gateway/dist/src/support.js';
import { parseViewKeys } from '../../packages/gateway/dist/src/view-token.js';
import { PROTOCOL_VERSION } from '../../packages/protocol/dist/src/index.js';

/* ── the gate ─────────────────────────────────────────────────────────────────────────────────── */

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ISS = 'https://sso.example.test/realms/acme';
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
const signed = (header, payload) => {
  const input = `${b64(header)}.${b64(payload)}`;
  return `${input}.${sign('sha256', Buffer.from(input), rsa.privateKey).toString('base64url')}`;
};

/** The memory store, with a hook per call that runs while the call is in flight (after the store answered). */
function hookedStore(inner) {
  const hooks = { resolve: null, rotate: null, logout: null, abandon: null };
  const calls = [];
  const store = {
    kind: inner.kind,
    shared: inner.shared,
    // S1u (ADR-065 §24): the read's options are passed through (a provisional session is read only by its own request).
    async resolve(id, options) {
      const record = await inner.resolve(id, options);
      calls.push(['resolve', id]);
      const hook = hooks.resolve;
      return hook ? hook(id, record) : record;
    },
    // S1k (ADR-065 §16): the chosen id and the revocation counter are passed through.
    createAnonymous: (options) => inner.createAnonymous(options),
    async rotate(previous, principal, options) {
      const record = await inner.rotate(previous, principal, options);
      calls.push(['rotate', record.id]);
      if (hooks.rotate) await hooks.rotate(record);
      return record;
    },
    async logout(id) {
      calls.push(['logout', id]);
      if (hooks.logout) await hooks.logout(id);
      return inner.logout(id);
    },
    revokeUser: (userId) => inner.revokeUser(userId),
    revocationEpoch: (userId) => inner.revocationEpoch(userId),
    // S1m (ADR-065 §18): the gate undoes an open with abandon (recorded and hookable like the other calls).
    async abandon(id) {
      calls.push(['abandon', id]);
      if (hooks.abandon) await hooks.abandon(id);
      return inner.abandon(id);
    },
    // ADR-065 §24 (M-OPEN): the gate's opens are provisional; the store's confirm is passed through.
    confirm: (id) => inner.confirm(id),
    purgeExpired: (at) => inner.purgeExpired(at),
  };
  return { store, hooks, calls };
}

async function gateSetup() {
  const clock = { now: 1_900_000_000_000 };
  let jwksOffset = 0;
  const state = { fail: false };
  const lines = [];
  const fakeFetch = async () => {
    if (state.fail) throw new TypeError('fetch failed');
    return new Response(JSON.stringify({ keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa-1' }] }), { status: 200 });
  };
  const inner = createMemorySessionStore({ map: new Map(), now: () => clock.now });
  const { store, hooks, calls } = hookedStore(inner);
  const identity = createGatewayIdentity({
    config: parseIdentityConfig({ mode: 'gateway-jwt', issuer: ISS, authorizedParty: 'luxel-pilot', jwksUrl: 'https://sso.example.test/jwks', jwksMinRefreshSeconds: 1 }, { production: false }),
    store,
    principal: (c) => ({ userId: `u:${String(c.sub)}` }),
    logger: (level, event, fields) => lines.push({ level, event, ...fields }),
    fetch: fakeFetch,
    now: () => clock.now,
    jwksNow: () => clock.now + jwksOffset,
    establishLimiter: createRateLimiter({ capacity: 1000, refillPerSecond: 1000 }),
  });
  await identity.warm();
  const token = (header = {}, extra = {}) => signed({ alg: 'RS256', kid: 'rsa-1', ...header }, { iss: ISS, sub: 'alice', aud: 'account', azp: 'luxel-pilot', iat: clock.now / 1000 - 5, exp: clock.now / 1000 + 300, ...extra });
  const req = (headers) => ({ headers, rawHeaders: Object.entries(headers).flat() });
  /** Expires the key set without advancing token or session deadlines, then fails the refresh. */
  const failRefresh = async () => {
    state.fail = true;
    jwksOffset += 600_000;
    const trigger = await identity.gate(req({ authorization: `Bearer ${token({ kid: 'rotated' })}` }));
    assert.ok(!trigger.ok && trigger.status === 503, 'the concurrent request whose refresh fails');
  };
  /** Runs `fn` once, on the first call of the hook; later calls pass through. */
  const once = (fn) => {
    let done = false;
    return async (...args) => {
      if (!done) {
        done = true;
        return fn(...args);
      }
      return args[1];
    };
  };
  return { clock, state, inner, store, hooks, calls, identity, token, req, failRefresh, once, lines };
}

const openedIds = (calls) => calls.filter(([op]) => op === 'rotate').map(([, id]) => id);

test('S1j blocker: a visitor session is not handed on when a key set refresh fails while the store looks it up (503); control: it is', async () => {
  for (const fault of ['refresh fails', 'set ages out']) {
    const s = await gateSetup();
    const visitor = await s.inner.createAnonymous();
    const cookie = `${SESSION_COOKIE}=${visitor.id}`;
    const control = await s.identity.gate(s.req({ cookie }));
    assert.ok(control.ok && control.session?.id === visitor.id, `${fault}: control, the visitor's session is handed on`);
    s.hooks.resolve = s.once(async (_id, record) => {
      if (fault === 'refresh fails') await s.failRefresh();
      else s.clock.now += 601_000; // past jwksCacheSeconds (600): the set held is no longer usable
      return record;
    });
    const out = await s.identity.gate(s.req({ cookie }));
    assert.deepEqual(out, { ok: false, status: 503 }, `${fault}: refused with the generic 503, no session, no cookie`);
    assert.ok(await s.inner.resolve(visitor.id), `${fault}: the visitor's session is not ended (nothing ends during an outage)`);
  }
});

test('S1j blocker (re-check): an event of a visitor session is refused when a refresh fails while the store looks it up; control: it passes', async () => {
  const s = await gateSetup();
  const visitor = await s.inner.createAnonymous();
  const session = { id: visitor.id, userId: null, csrfToken: visitor.csrfToken };
  assert.deepEqual(await s.identity.recheck(s.req({}), session), { ok: true }, 'control');
  s.hooks.resolve = s.once(async (_id, record) => {
    await s.failRefresh();
    return record;
  });
  const out = await s.identity.recheck(s.req({}), session);
  assert.equal(out.ok, false);
  assert.equal(out.status, 503);
});

test('S1j major: a store call that rejects after the session was opened cannot skip its undo: the opened session is closed and the gate fails (no cookie); control: it is kept', async () => {
  const control = await gateSetup();
  const admitted = await control.identity.gate(control.req({ authorization: `Bearer ${control.token()}` }));
  assert.ok(admitted.ok && admitted.session && admitted.setCookie, 'control: opened and admitted');
  // S1u (ADR-065 §24): the open is provisional until its response confirms it: read as its own request reads it.
  assert.ok(await control.inner.resolve(admitted.session.id, { provisional: true }), 'control: the session is held');

  const s = await gateSetup();
  s.hooks.resolve = async (id, record) => {
    if (openedIds(s.calls).includes(id)) throw new Error('the store failed while validating the binding');
    return record;
  };
  await assert.rejects(s.identity.gate(s.req({ authorization: `Bearer ${s.token()}` })), /validating the binding/);
  const [opened] = openedIds(s.calls);
  assert.ok(opened, 'a session was opened');
  assert.equal(await s.inner.resolve(opened), null, 'the opened session is closed again');
  assert.ok(s.calls.some(([op, id]) => op === 'abandon' && id === opened), 'by the undo');
  assert.ok(s.lines.some((l) => l.event === 'luxel.identity.session.undone'), 'the undo is logged');
});

test('S1j major: an undo whose own store call fails is still attempted, and the gate fails (no outcome, so no cookie)', async () => {
  const s = await gateSetup();
  s.hooks.resolve = async (id, record) => {
    if (openedIds(s.calls).includes(id)) throw new Error('validate failed');
    return record;
  };
  s.hooks.abandon = async () => {
    throw new Error('revoke failed');
  };
  // ADR-065 §24 (M-OPEN): while the store does not acknowledge the undo, the gate gives no outcome until the
  // provisional session's deadline (plus the clock margin) has passed; then the session has ended by itself.
  const pending = s.identity.gate(s.req({ authorization: `Bearer ${s.token()}` }));
  let settled = false;
  pending.then(
    () => (settled = true),
    () => (settled = true),
  );
  await new Promise((done) => setTimeout(done, 200));
  assert.equal(settled, false, 'no outcome while the undo is unacknowledged and the deadline has not passed');
  s.clock.now += 35_000; // the delivery lifetime (30 s) plus the clock margin (5 s)
  await assert.rejects(pending);
  const [opened] = openedIds(s.calls);
  assert.ok(s.calls.some(([op, id]) => op === 'abandon' && id === opened), 'the undo was attempted');
  assert.ok(s.calls.filter(([op, id]) => op === 'abandon' && id === opened).length > 1, 'and retried');
  assert.equal(await s.inner.resolve(opened), null, 'the session ended at its deadline: nothing is left open');
});

test('owner boundary: a late refusal after the open (token expired, refresh failed, user revoked meanwhile) closes the opened session and answers the refusal; control: admitted', async () => {
  const cases = [
    ['the token expires while the session is opened', (s) => (s.clock.now += 400_000), 401],
    ['a key set refresh fails while the session is opened', (s) => s.failRefresh(), 503],
    ['the user is revoked while the session is opened', (s, record) => s.inner.revokeUser(record.principal.userId), 401],
  ];
  for (const [name, fault, status] of cases) {
    const s = await gateSetup();
    s.hooks.rotate = s.once(async (record) => fault(s, record));
    const out = await s.identity.gate(s.req({ authorization: `Bearer ${s.token()}` }));
    assert.equal(out.ok, false, name);
    assert.equal(out.status, status, `${name}: ${JSON.stringify(out)}`);
    assert.equal(out.setCookie, undefined, `${name}: no cookie`);
    const [opened] = openedIds(s.calls);
    assert.ok(opened, `${name}: a session was opened`);
    assert.equal(await s.inner.resolve(opened), null, `${name}: and closed again before the answer`);
    if (name.includes('revoked')) {
      assert.ok(s.lines.some((l) => l.event === 'luxel.identity.refused' && l.reason === 'revoked-at-open'), 'a revocation, not a store misconfiguration');
      assert.ok(!s.lines.some((l) => l.event === 'luxel.identity.store'), 'not logged as a store that drops the binding');
    }
  }
});

/* ── the gateway: visitor opens and the static form ───────────────────────────────────────────── */

const keys = parseViewKeys(`u1:${Buffer.alloc(32, 9).toString('base64')}`);
const manifest = (viewId, events, zones) => ({
  vsa: PROTOCOL_VERSION,
  type: 'StaticManifest',
  manifestVersion: '1.0.0',
  viewId,
  title: viewId,
  requires: [{ name: 'zone.text', version: '^1.0.0' }],
  optional: [],
  trustDomain: 'app',
  dataClass: 'internal',
  zones,
  events,
  addresses: zones.map((z) => z.zoneId),
});
const MANIFESTS = {
  pub: manifest('pub', [{ event: 'pub.note', fields: [{ name: 'note', type: 'text' }] }], [
    { zoneId: 'note', kind: 'input', input: { inputType: 'text', maxLength: 16, required: true } },
    { zoneId: 'result', kind: 'status' },
  ]),
  login: manifest('login', [{ event: 'session.login', fields: [{ name: 'username', type: 'text' }, { name: 'password', type: 'text' }], read: true }], [
    { zoneId: 'username', kind: 'input', input: { inputType: 'text', maxLength: 64, required: true } },
    { zoneId: 'password', kind: 'input', input: { inputType: 'text', maxLength: 64, required: true } },
    { zoneId: 'result', kind: 'status' },
  ]),
};
const handled = [];
const adapter = (viewId) => ({
  viewId,
  public: true,
  async load() {
    return { stateVersion: 1, zones: { result: { text: 'hello' } } };
  },
  async handleEvent(_session, event) {
    handled.push({ viewId, event });
    return { ok: true, stateVersion: 2, ops: [{ op: 'set', zoneId: 'result', state: { text: 'done' } }], replayed: false };
  },
});
const g = { live: true, frozen: false, liveThrows: false, onStart: () => {}, onClaim: () => {}, endThrows: false, started: [], ended: [] };
let serial = 0;
const innerReplay = createMemoryReplayGuard();
const gateway = createGateway({
  views: [adapter('pub'), adapter('login')],
  manifests: (id) => MANIFESTS[id],
  resolveSession: () => null,
  // S1k (ADR-065 §16): the session opens under the id the gateway chose (as luxel-host's starter does).
  startSession: async (options) => {
    const id = options?.id ?? String(++serial).padStart(43, 'v');
    g.started.push(id);
    await g.onStart();
    return { session: { id, userId: null, csrfToken: `csrf-${id}` }, setCookie: `sid=${id}; Path=/; HttpOnly` };
  },
  endSession: async (session) => {
    if (g.endThrows) throw new Error('the store failed while closing');
    g.ended.push(session.id);
    return 'sid=; Max-Age=0';
  },
  sessionLive: async () => {
    if (g.liveThrows) throw new Error('the identity check failed');
    return g.live;
  },
  sessionsFrozen: () => g.frozen,
  // ADR-065 §24 (M-OPEN): a visitor open under the identity hooks is provisional and confirmed when delivered. A
  // short delivery lifetime, so the case of an undo that keeps failing is answered within the test's time.
  confirmSession: async () => true,
  openDelivery: { lifetimeMs: 1_000, marginMs: 200 },
  viewKeys: keys,
  viewTokenTtlMs: 900_000,
  buildId: (id) => `build-${id}`,
  rateLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  sessionStartLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  staticViews: (id) => (id === 'login' ? { identity: 'username', accountLimit: 'refuse' } : undefined),
  formTokenTtlMs: 120_000,
  replayGuard: {
    kind: 'memory',
    shared: false,
    async claim(key, expiresAt, at) {
      const first = innerReplay.claim(key, expiresAt, at);
      await g.onClaim();
      return first;
    },
  },
  publicRateLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  logger: () => {},
});
const reset = () => Object.assign(g, { live: true, frozen: false, liveThrows: false, onStart: () => {}, onClaim: () => {}, endThrows: false, started: [], ended: [] });

let server;
let origin;
before(async () => {
  server = createServer((req, res) => {
    if (!gateway.handle(req, res)) res.writeHead(599).end('not mine');
  });
  await new Promise((d) => server.listen(0, '127.0.0.1', d));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

const meta = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
function call(path, { method = 'GET', headers = {}, body } = {}) {
  const url = new URL(`${origin}${path}`);
  return new Promise((resolve, reject) => {
    const r = request({ host: url.hostname, port: url.port, path: url.pathname, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {}
        resolve({ status: res.statusCode, json, text, cookies: [res.headers['set-cookie'] ?? []].flat() });
      });
    });
    r.on('error', reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
}
let address = 0;
const formToken = async () => (await call('/_luxel/view/login', { headers: meta })).json.viewToken;
const staticLogin = (token) =>
  call('/_luxel/event', {
    method: 'POST',
    headers: { ...meta, Origin: origin, 'Content-Type': 'application/json', Avt: token, 'X-Forwarded-For': `203.0.113.${(address++ % 250) + 1}` },
    body: JSON.stringify([PROTOCOL_VERSION, 'login', 0, 0, ['demo', 'pw']]),
  });

test('S1j major: a static form whose identity stops holding while its single-use token is claimed is refused, runs nothing, and its token stays spent (a fresh form follows); control: it runs once', async () => {
  try {
    for (const [name, fault, status] of [
      ['the token expires during the claim', () => (g.live = false), 401],
      ['a key set refresh fails during the claim', () => Object.assign(g, { live: false, frozen: true }), 503],
    ]) {
      reset();
      const t = await formToken();
      handled.length = 0;
      g.onClaim = fault;
      const refused = await staticLogin(t);
      assert.equal(refused.status, status, `${name}: ${refused.text}`);
      assert.equal(handled.length, 0, `${name}: the form's handler did not run`);
      assert.deepEqual(refused.cookies, [], `${name}: no cookie`);
      // Fails closed: the claim cannot be released, so the token is spent; the page is told to refresh.
      reset();
      const again = await staticLogin(t);
      assert.equal(again.status, 403, `${name}: the token stays spent`);
      assert.equal(again.json?.e, 'TOKEN_INVALID');
      assert.equal(again.json?.r, 'refresh', `${name}: the page asks for a fresh form token`);
      assert.equal(handled.length, 0);
    }
    reset();
    const t = await formToken();
    const first = await staticLogin(t);
    assert.equal(first.status, 200, `control: ${first.text}`);
    assert.equal(handled.length, 1, 'control: the handler ran');
  } finally {
    reset();
  }
});

test('owner boundary: a visitor session opened for a public view\'s state is closed again when the identity check after the open refuses or throws, and no cookie is set; control: 200 with the cookie', async () => {
  try {
    reset();
    const control = await call('/_luxel/view/pub', { headers: meta });
    assert.equal(control.status, 200, control.text);
    assert.equal(control.cookies.length, 1, 'control: the visitor cookie');
    assert.deepEqual(g.ended, [], 'control: nothing closed');
    for (const [name, fault, status] of [
      ['the token expires during the open', () => (g.live = false), 401],
      ['a key set refresh fails during the open', () => Object.assign(g, { live: false, frozen: true }), 503],
      ['the identity check throws after the open', () => (g.liveThrows = true), 500],
    ]) {
      reset();
      g.onStart = fault;
      const r = await call('/_luxel/view/pub', { headers: meta });
      assert.equal(r.status, status, `${name}: ${r.text}`);
      assert.deepEqual(r.cookies, [], `${name}: no cookie`);
      assert.equal(g.started.length, 1, `${name}: one session was opened`);
      assert.deepEqual(g.ended, g.started, `${name}: and closed again before the answer`);
      assert.ok(!r.text.includes('hello'), `${name}: no data in the refusal`);
    }
    // The undo's own failure (ADR-065 §24, M-OPEN): the undo is retried and the refusal is held until the provisional
    // session's deadline (plus the clock margin) has passed; then the refusal, still with no cookie.
    reset();
    g.onStart = () => (g.live = false);
    g.endThrows = true;
    const asked = Date.now();
    const failed = await call('/_luxel/view/pub', { headers: meta });
    assert.equal(failed.status, 401, failed.text);
    assert.deepEqual(failed.cookies, []);
    assert.ok(Date.now() - asked >= 1_200, `the refusal waited for the deadline and the margin (${Date.now() - asked} ms)`);
  } finally {
    reset();
  }
});

test('owner boundary: a visitor session opened for a page (pageSession) is closed again when the identity check after the open refuses; control: the session is given', async () => {
  try {
    const req = { headers: {}, rawHeaders: [] };
    reset();
    const control = await gateway.pageSession(undefined, ['pub'], null, undefined, req);
    assert.ok(control && 'session' in control && control.setCookie, 'control');
    assert.deepEqual(g.ended, []);
    for (const [name, fault, expected] of [
      ['the token expires during the open', () => (g.live = false), { unauthenticated: true }],
      ['a key set refresh fails during the open', () => Object.assign(g, { live: false, frozen: true }), { unavailable: true }],
    ]) {
      reset();
      g.onStart = fault;
      const out = await gateway.pageSession(undefined, ['pub'], null, undefined, req);
      assert.deepEqual(out, expected, name);
      assert.deepEqual(g.ended, g.started, `${name}: the opened session is closed again`);
    }
    reset();
    g.onStart = () => (g.liveThrows = true);
    await assert.rejects(gateway.pageSession(undefined, ['pub'], null, undefined, req));
    assert.deepEqual(g.ended, g.started, 'a throwing check cannot skip the undo');
  } finally {
    reset();
  }
});

test('S1 + A8 (ADR-065 §15): a request with no session spends its address budget after verification and before any store work; over budget: 429 and no store call; control: one take, then the open; a request with its session takes nothing', async () => {
  const s = await gateSetup();
  let takes = 0;
  const refuse = async () => {
    takes += 1;
    return { ok: false, retryAfterMs: 2_000 };
  };
  const over = await s.identity.gate(s.req({ authorization: `Bearer ${s.token()}` }), { beforeOpen: refuse });
  assert.deepEqual(over, { ok: false, status: 429, retryAfterMs: 2_000 });
  assert.equal(takes, 1);
  assert.deepEqual(s.calls, [], 'no store call at all');
  const invalid = await s.identity.gate(s.req({ authorization: 'Bearer not-a-token' }), { beforeOpen: refuse });
  assert.equal(invalid.status, 401, 'an invalid token is refused before the budget (verification first)');
  assert.equal(takes, 1, 'and spends nothing');

  const allow = async () => {
    takes += 1;
    return { ok: true };
  };
  takes = 0;
  const opened = await s.identity.gate(s.req({ authorization: `Bearer ${s.token()}` }), { beforeOpen: allow });
  assert.ok(opened.ok && opened.session && opened.setCookie, 'control: opened');
  assert.equal(takes, 1, 'control: one take');
  // S1u (ADR-065 §24): the next request comes after the response that delivered the session, which the response gate
  // confirmed before that response left (a provisional session exists for its own request only).
  assert.equal(await opened.open.confirm(), 'confirmed', 'the session was delivered');
  const cookie = `${SESSION_COOKIE}=${opened.session.id}`;
  const again = await s.identity.gate(s.req({ authorization: `Bearer ${s.token()}`, cookie }), { beforeOpen: allow });
  assert.ok(again.ok && again.session?.id === opened.session.id);
  assert.equal(takes, 1, 'a request with its session spends from its session buckets downstream, not here');
});
