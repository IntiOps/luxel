// Sprint 13.5, S1 blind review S1p (ADR-065 §21): ONE invariant under gateway-jwt: no byte that carries protected
// data or a session cookie is written unless a full credential check (the token valid by the clock and the key set,
// no outage, the session — signed in or visitor, new or existing — still live in the store) completed after the last
// await that precedes that write. Each path below gets a credential failure or a revocation injected right before
// its write, and a control:
//   - a refusal is written only after the held open was undone at the store (and a failed undo answers 503);
//   - state (existing session, visitor open), event answer, the in-transaction ask recorded only when true;
//   - luxel-host: page buffered (existing session), page streamed (existing session, before and after the first
//     byte), a request that opened a session is never streamed, state (existing session).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { startHost } from '@luxel-framework/gateway';
import { createGateway } from '../../packages/gateway/dist/src/gateway.js';
import { createRateLimiter } from '../../packages/gateway/dist/src/support.js';
import { mintViewToken, parseViewKeys, sessionBinding } from '../../packages/gateway/dist/src/view-token.js';
import { PROTOCOL_VERSION } from '../../packages/protocol/dist/src/index.js';
import { jwk, makeKeys, send, sessionCookieOf, signJwt, startJwksServer, startMemorySessionBackend, DEFERRED } from './hosts/identity-kit.mjs';

/* ── Part A: the gateway ──────────────────────────────────────────────────────────────────────── */

const keys = parseViewKeys(`p1:${Buffer.alloc(32, 9).toString('base64')}`);
const T0 = 1_900_000_000_000;
const manifestOf = (viewId) => ({
  vsa: PROTOCOL_VERSION,
  type: 'StaticManifest',
  manifestVersion: '1.0.0',
  viewId,
  title: viewId,
  requires: [{ name: 'zone.text', version: '^1.0.0' }],
  optional: [],
  trustDomain: 'app',
  dataClass: 'internal',
  zones: [
    { zoneId: 'amount', kind: 'input', input: { inputType: 'text', maxLength: 16, required: true } },
    { zoneId: 'go', kind: 'action', action: { event: `${viewId}.pay` } },
    { zoneId: 'result', kind: 'status' },
  ],
  events: [{ event: `${viewId}.pay`, fields: [{ name: 'amount', type: 'text' }] }],
  addresses: ['amount', 'go', 'result'],
});
const ALICE = { id: 'a'.repeat(43), userId: 'u-alice', csrfToken: 'csrf-alice-0123456789' };
const ctl = {};
const reset = () =>
  Object.assign(ctl, { live: new Set([ALICE.id]), frozen: false, refuse: false, onLoad: null, onEvent: null, asks: true, hold: false, undo: null, undoneAt: 0, visitors: 0, elapsed: 0 });
reset();
const live = (session) => Boolean(session) && ctl.live.has(session.id);
const adapter = (viewId, extra = {}) => ({
  viewId,
  checksSessionInTransaction: true,
  ...extra,
  async load(session) {
    if (ctl.onLoad) await ctl.onLoad(session);
    return { stateVersion: 3, zones: { result: { text: `protected for ${session.userId ?? 'visitor'}` } } };
  },
  async handleEvent(_session, event) {
    if (ctl.asks) await event.sessionLive();
    if (ctl.onEvent) await ctl.onEvent();
    return { ok: true, stateVersion: 4, ops: [{ op: 'set', zoneId: 'result', state: { text: 'protected answer' } }], replayed: false };
  },
});
const visitorStore = new Map();
const gateway = createGateway({
  views: [adapter('acct'), adapter('pub', { public: true })],
  manifests: (id) => (id === 'acct' || id === 'pub' ? manifestOf(id) : undefined),
  resolveSession: (cookie) => (/sid=alice/.test(cookie ?? '') ? ALICE : null),
  startSession: async (options) => {
    ctl.visitors += 1;
    const session = { id: options.id, userId: null, csrfToken: `csrf-${options.id.slice(0, 8)}` };
    visitorStore.set(session.id, session);
    ctl.live.add(session.id);
    return { session, setCookie: `sid=v-${options.id.slice(0, 6)}; Path=/; HttpOnly` };
  },
  endSession: async (session) => {
    ctl.live.delete(session.id);
    return 'sid=; Max-Age=0';
  },
  abandonSession: async (session) => {
    if (ctl.undo) return ctl.undo(session);
    ctl.live.delete(session.id);
  },
  // ADR-065 §24 (M-OPEN): a visitor open under the identity hooks is provisional and confirmed when delivered.
  confirmSession: async () => true,
  viewKeys: keys,
  viewTokenTtlMs: 900_000,
  buildId: (id) => `build-${id}`,
  rateLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  sessionStartLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  loadRateLimiter: {
    kind: 'test',
    shared: false,
    async take(key) {
      return key.startsWith('l:s:') && ctl.refuse ? { ok: false, retryAfterMs: 2000 } : { ok: true, retryAfterMs: 0 };
    },
  },
  sessionLive: async (_req, session) => (session ? live(session) : true),
  sessionsFrozen: () => ctl.frozen,
  logger: () => {},
  // ADR-065 §24 (M-OPEN): the clock can be moved past an open's deadline (`ctl.elapsed`).
  now: () => T0 + ctl.elapsed,
});
let server;
let origin;
before(async () => {
  server = createServer((req, res) => {
    // A gate-opened session, held as luxel-host holds it (x-held: 1).
    if (req.headers['x-held'] === '1') {
      ctl.live.add(ALICE.id);
      gateway.holdOpen(req, res, {
        session: ALICE,
        setCookie: 'sid=new-alice; Path=/; HttpOnly',
        undo: async () => {
          await new Promise((done) => setTimeout(done, 150));
          if (ctl.undo) await ctl.undo(ALICE);
          ctl.live.delete(ALICE.id);
          ctl.undoneAt = Date.now();
        },
      });
    }
    if (!gateway.handle(req, res)) res.writeHead(599).end();
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});
const meta = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
/** A request that notes when its response headers arrived. */
function timed(path, { method = 'GET', headers = {}, body } = {}) {
  const url = new URL(`${origin}${path}`);
  return new Promise((resolve, reject) => {
    const r = request({ host: url.hostname, port: url.port, path: url.pathname, method, headers }, (res) => {
      const headersAt = Date.now();
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8'), headersAt }));
    });
    r.on('error', reject);
    r.end(body);
  });
}

test('S1p blocker 1 (ordering): a refusal (429) to a request that holds an open reaches the client only after the store finished the undo; a failed undo answers 503; no cookie either way; control: delivered with its cookie', async () => {
  try {
    reset();
    ctl.refuse = true;
    const limited = await timed('/_luxel/view/acct', { headers: { ...meta, Cookie: 'sid=alice', 'x-held': '1' } });
    assert.equal(limited.status, 429);
    assert.equal(limited.headers['set-cookie'], undefined, 'no cookie');
    assert.ok(ctl.undoneAt > 0 && ctl.undoneAt <= limited.headersAt, `the undo completed (${ctl.undoneAt}) before the headers arrived (${limited.headersAt})`);
    reset();
    ctl.refuse = true;
    ctl.undo = async () => {
      throw new Error('the backend is down');
    };
    // ADR-065 §24 (M-OPEN): an undo the store does not acknowledge is retried, and the refusal is held until the
    // provisional session's deadline (plus the clock margin) has passed; there is no replacement 503 any more.
    const pending = timed('/_luxel/view/acct', { headers: { ...meta, Cookie: 'sid=alice', 'x-held': '1' } });
    let answered = false;
    pending.then(
      () => (answered = true),
      () => (answered = true),
    );
    await new Promise((done) => setTimeout(done, 500));
    assert.equal(answered, false, 'a failed undo: nothing is answered while the session may still be live');
    ctl.elapsed = 35_000; // the delivery lifetime (30 s) plus the clock margin (5 s)
    const failed = await pending;
    assert.equal(failed.status, 429, 'a failed undo: the refusal, once the session ended at its deadline');
    assert.equal(failed.headers['set-cookie'], undefined, 'no cookie');
    reset();
    const ok = await timed('/_luxel/view/acct', { headers: { ...meta, Cookie: 'sid=alice', 'x-held': '1' } });
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual(ok.headers['set-cookie'], ['sid=new-alice; Path=/; HttpOnly'], 'control: the cookie');
  } finally {
    reset();
  }
});

test('S1p major 5 (state, existing session): a session revoked (or an outage) while its state loads gets no data (401 / 503); control: the state', async () => {
  try {
    for (const [name, inject, status] of [
      ['revoked', () => ctl.live.delete(ALICE.id), 401],
      ['outage', () => (ctl.frozen = true), 503],
    ]) {
      reset();
      ctl.onLoad = async () => inject();
      const r = await timed('/_luxel/view/acct', { headers: { ...meta, Cookie: 'sid=alice' } });
      assert.equal(r.status, status, `${name}: ${r.text}`);
      assert.ok(!r.text.includes('protected'), `${name}: no data`);
    }
    reset();
    const ok = await timed('/_luxel/view/acct', { headers: { ...meta, Cookie: 'sid=alice' } });
    assert.equal(ok.status, 200);
    assert.ok(ok.text.includes('protected for u-alice'), 'control');
  } finally {
    reset();
  }
});

test('S1p blocker 3 (visitor open): a visitor session revoked in the store while its first state loads is checked against the store: 401, no cookie, no data; control: delivered with its cookie', async () => {
  try {
    reset();
    ctl.onLoad = async (session) => ctl.live.delete(session.id);
    const r = await timed('/_luxel/view/pub', { headers: meta });
    assert.equal(r.status, 401, r.text);
    assert.equal(r.headers['set-cookie'], undefined, 'no cookie');
    assert.ok(!r.text.includes('protected'), 'no data');
    assert.equal(ctl.visitors, 1, 'a visitor session was opened');
    reset();
    const ok = await timed('/_luxel/view/pub', { headers: meta });
    assert.equal(ok.status, 200, ok.text);
    assert.ok(String(ok.headers['set-cookie']).startsWith('sid=v-'), 'control: the cookie');
  } finally {
    reset();
  }
});

function postEvent(eventId) {
  const avt = mintViewToken(keys, { viewId: 'acct', buildId: 'build-acct', sessionBinding: sessionBinding(ALICE.id), issuedAt: T0, expiresAt: T0 + 900_000 });
  return timed('/_luxel/event', {
    method: 'POST',
    headers: { ...meta, Origin: origin, 'Content-Type': 'application/json', Cookie: 'sid=alice', 'X-CSRF-Token': ALICE.csrfToken, Avt: avt },
    body: JSON.stringify([PROTOCOL_VERSION, 'acct', 0, eventId, 3, ['10']]),
  });
}

test('S1p blocker 4 (event): an answer whose session was revoked after the adapter returned carries no data (401); a declaring adapter whose ask answered false is not counted as asking (500); control: the answer', async () => {
  try {
    reset();
    ctl.onEvent = async () => ctl.live.delete(ALICE.id);
    const revoked = await postEvent('UYxlmyqh64e3Hycwz5NSjG');
    assert.equal(revoked.status, 401, revoked.text);
    assert.ok(!revoked.text.includes('protected'), 'no data');
    reset();
    ctl.live.delete(ALICE.id); // the ask answers false; this adapter ignores it and accepts
    // ADR-065 §24 (M-GATE): every response passes the response gate, a 500 too. The session is back in the store when
    // the answer is written, so what the client sees is the 500 of the answer that was never asked for.
    ctl.onEvent = async () => ctl.live.add(ALICE.id);
    const ignored = await postEvent('UYxlmyqh64e3Hycwz5NSjH');
    assert.equal(ignored.status, 500, `an ask that answered false is not an ask: ${ignored.text}`);
    // With the session still gone when that 500 is written, the gate replaces it by the identity refusal: no data.
    reset();
    ctl.live.delete(ALICE.id);
    const gone = await postEvent('UYxlmyqh64e3Hycwz5NSjK');
    assert.equal(gone.status, 401, gone.text);
    assert.ok(!gone.text.includes('protected'), 'no data');
    reset();
    const ok = await postEvent('UYxlmyqh64e3Hycwz5NSjI');
    assert.equal(ok.status, 200, ok.text);
    assert.ok(ok.text.includes('protected answer'), 'control');
  } finally {
    reset();
  }
});

/* ── Part B: luxel-host ───────────────────────────────────────────────────────────────────────── */

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-gateway-s1p');
const ISS = 'https://sso.example.test/realms/s1p';
const SECRET = 'test-backend-secret-0123456789abcdef-s1p-0123456789';
const kit = makeKeys();
const nowS = () => Math.floor(Date.now() / 1000);
const tokenFor = (sub) => signJwt({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1' }, { iss: ISS, sub, aud: 'account', azp: 'luxel-pilot', iat: nowS() - 1, exp: nowS() + 600 }, kit.rsa.privateKey);
const BINDINGS = `
import { createRateLimiter } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
// Stage S1-A: the bundled memory store (identity-kit, startMemorySessionBackend); a delegated one is refused (LUXEL-M002).
export const sessionStore = globalThis[Symbol.for('luxel.test.kit.stores')].get(process.env.LUXEL_TEST_SESSION_BACKEND);
export const identityPrincipal = (claims) => ({ userId: 'kc-' + claims.sub, roles: ['user'], displayName: 'User' });
export const rateLimiter = createRateLimiter({ capacity: 100000, refillPerSecond: 100000 });
export const loadRateLimiter = {
  kind: 'test',
  shared: false,
  async take(key) {
    const hook = globalThis.__s1pLimiter;
    if (hook && key.startsWith('l:s:')) await hook();
    return { ok: true, retryAfterMs: 0 };
  },
};
export const eventStore = createMemoryEventStore();
export const formatMoney = (cents) => String(cents);
export const scopes = { contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids) };
`;
// A screen whose load calls a hook the test sets (globalThis.__s1pLoad), and shows data marked "secret-".
const SLOW = `import { allow, screen, text } from '@luxel-framework/server/screen';
import { Text, View } from '@luxel-framework/ui';
import login from './login.screen.js';
const s = screen({ state: { line: text() } });
type Hook = (userId: string) => Promise<void>;
export default s.define({
  route: { loginView: login },
  load: s.load(allow(['user']), async (ctx) => {
    const hook = (globalThis as { __s1pLoad?: Hook }).__s1pLoad;
    if (hook) await hook(ctx.session.userId);
    return ctx.snapshot(1, { line: 'secret-' + ctx.session.userId });
  }),
  events: {},
  view: ({ state }) => (
    <View title="Slow" dataClass="internal">
      <Text id="line" bind={state.line} />
    </View>
  ),
});
`;

let jwks;
let backend;
let hostOrigin;
/** The built app's configuration file (a second host is started from it with a short delivery lifetime). */
let mainConfig;
let buildFailure = null;
const hosts = [];
const env = {};
const logs = [];
const original = { out: process.stdout.write.bind(process.stdout), err: process.stderr.write.bind(process.stderr) };
const capture = (stream) => (chunk, ...rest) => {
  const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
  if (text.startsWith('{"ts":') || text.startsWith('{"access":')) {
    logs.push(text);
    return true;
  }
  return original[stream](chunk, ...rest);
};

before(async () => {
  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_TEST_SESSION_BACKEND', 'LUXEL_TEST_SESSION_SECRET', 'LUXEL_ENV', 'LUXEL_STREAM']) env[key] = process.env[key];
  process.env.LUXEL_VIEW_KEYS = `s1p:${Buffer.alloc(32, 6).toString('base64')}`;
  delete process.env.LUXEL_GATEWAY_LOG;
  delete process.env.LUXEL_ENV;
  delete process.env.LUXEL_STREAM;
  jwks = await startJwksServer([jwk(kit.rsa.publicKey, 'rsa-1')]);
  backend = await startMemorySessionBackend();
  process.env.LUXEL_TEST_SESSION_BACKEND = backend.url;
  process.env.LUXEL_TEST_SESSION_SECRET = SECRET;
  mkdirSync(TMP, { recursive: true });
  try {
    const dir = mkdtempSync(join(TMP, 'app-'));
    cpSync(FIXTURE, dir, { recursive: true });
    const configTs = join(dir, 'luxel.config.ts');
    const identityTs = `identity: { mode: 'gateway-jwt', issuer: '${ISS}', audience: 'account', authorizedParty: 'luxel-pilot', jwksUrl: 'http://127.0.0.1:9/jwks' },`;
    writeFileSync(configTs, readFileSync(configTs, 'utf8').replace("  home: '/dom/contacts',", `  home: '/dom/contacts',\n  ${identityTs}`));
    writeFileSync(join(dir, 'server', 'bindings.mjs'), BINDINGS);
    writeFileSync(join(dir, 'src', 'screens', 'slow.screen.tsx'), SLOW);
    const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: dir, encoding: 'utf8' });
    if (run.status !== 0) throw new Error(`${run.stdout}\n${run.stderr}`);
    const base = JSON.parse(readFileSync(join(dir, 'luxel.config.json'), 'utf8'));
    const file = join(dir, 'luxel.config.main.json');
    writeFileSync(file, JSON.stringify({ ...base, identity: { ...base.identity, jwksUrl: jwks.url, jwksMinRefreshSeconds: 1 } }));
    process.stdout.write = capture('out');
    process.stderr.write = capture('err');
    mainConfig = file;
    const started = await startHost(file, 0);
    hosts.push(started);
    hostOrigin = `http://127.0.0.1:${started.port}`;
  } catch (error) {
    buildFailure = String(error?.stack ?? error);
  }
});
after(async () => {
  process.stdout.write = original.out;
  process.stderr.write = original.err;
  globalThis.__s1pLoad = undefined;
  globalThis.__s1pLimiter = undefined;
  for (const h of hosts) await h.close();
  await jwks?.close();
  await backend?.close();
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(TMP, { recursive: true, force: true });
});

const nav = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
const api = (o) => ({ Origin: o, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' });
/** Ends every backend session of this user (the app's backend closes or revokes it). */
const revoke = (userId) => {
  for (const [key, s] of backend.sessions) if (s.principal?.userId === userId) backend.sessions.delete(key);
};
/** A signed-in session of `sub` (its cookie) and the token that opened it. */
async function signedIn(sub) {
  const token = tokenFor(sub);
  const first = await send(hostOrigin, '/dom/slow', { headers: { ...nav, Authorization: `Bearer ${token}` } });
  assert.equal(first.status, 200, `sign-in page: ${first.status} ${first.text.slice(0, 120)}`);
  return { token, cookie: sessionCookieOf(first) };
}
const clean = () => {
  globalThis.__s1pLoad = undefined;
  globalThis.__s1pLimiter = undefined;
  delete process.env.LUXEL_STREAM;
};

test('S1p (host, page buffered and state, existing session): revoked while the view loads: no data (401); control: the page and the state', async () => {
  assert.equal(buildFailure, null, buildFailure ?? '');
  try {
    for (const [name, path, headers] of [
      ['page', '/dom/slow', nav],
      ['state', '/_luxel/view/slow', api(hostOrigin)],
    ]) {
      const { token, cookie } = await signedIn(`buf-${name}`);
      globalThis.__s1pLoad = async (userId) => revoke(userId);
      const r = await send(hostOrigin, path, { headers: { ...headers, Authorization: `Bearer ${token}`, Cookie: cookie } });
      assert.equal(r.status, 401, `${name}: ${r.status}`);
      assert.ok(!r.text.includes('secret-'), `${name}: no data`);
      globalThis.__s1pLoad = undefined;
      const fresh = await signedIn(`buf-ok-${name}`);
      const ok = await send(hostOrigin, path, { headers: { ...headers, Authorization: `Bearer ${fresh.token}`, Cookie: fresh.cookie } });
      assert.equal(ok.status, 200, `${name} control: ${ok.status}`);
      assert.ok(ok.text.includes(`secret-kc-buf-ok-${name}`), `${name} control: the data`);
    }
  } finally {
    clean();
  }
});

// Stage S1-A: under gateway-jwt no page is streamed (LUXEL-M001 at start; LUXEL_STREAM=1 set after the start refuses
// every request), and the read after the head this test checks is what the seventh set forbids. Deferred to S1-B.
test('S1p (host, page streamed, existing session): revoked before the head (during the load limiter): 401, no data; revoked while the views load (after the first byte): the page ends in its error state with no data, logged; control: streamed with the data', { skip: DEFERRED.S1B }, async () => {
  assert.equal(buildFailure, null, buildFailure ?? '');
  try {
    const before1 = await signedIn('st-before');
    process.env.LUXEL_STREAM = '1';
    globalThis.__s1pLimiter = async () => revoke('kc-st-before');
    const r1 = await send(hostOrigin, '/dom/slow', { headers: { ...nav, Authorization: `Bearer ${before1.token}`, Cookie: before1.cookie } });
    assert.equal(r1.status, 401, `before the head: ${r1.status}`);
    assert.ok(!r1.text.includes('secret-'));
    globalThis.__s1pLimiter = undefined;
    delete process.env.LUXEL_STREAM;
    const after1 = await signedIn('st-after');
    process.env.LUXEL_STREAM = '1';
    const from = logs.length;
    globalThis.__s1pLoad = async (userId) => revoke(userId);
    const r2 = await send(hostOrigin, '/dom/slow', { headers: { ...nav, Authorization: `Bearer ${after1.token}`, Cookie: after1.cookie } });
    assert.equal(r2.status, 200, 'the head had left');
    assert.equal(r2.headers['content-length'], undefined, 'streamed');
    assert.ok(!r2.text.includes('secret-'), 'no data after the first byte');
    assert.ok(logs.slice(from).some((l) => l.includes('the session check before the data chunk failed')), 'logged');
    globalThis.__s1pLoad = undefined;
    delete process.env.LUXEL_STREAM;
    const ok = await signedIn('st-ok');
    process.env.LUXEL_STREAM = '1';
    const r3 = await send(hostOrigin, '/dom/slow', { headers: { ...nav, Authorization: `Bearer ${ok.token}`, Cookie: ok.cookie } });
    assert.equal(r3.status, 200);
    assert.equal(r3.headers['content-length'], undefined, 'control: streamed');
    assert.ok(r3.text.includes('secret-kc-st-ok'), 'control: the data');
  } finally {
    clean();
  }
});

// Stage S1-A (ninth owner set): this test set LUXEL_STREAM=1 after the start; under gateway-jwt that now refuses every
// request (LUXEL-M001, s13-5-gateway-matrix) instead of buffering, so the open is checked without it.
test('S1p blocker 2 (host): a request that opens a session is never streamed: buffered with its cookie; revoked while its view loads: 401, no cookie, the abandon done before the answer arrived; control: buffered with the cookie', async () => {
  assert.equal(buildFailure, null, buildFailure ?? '');
  try {
    const sub = 'open-revoked';
    globalThis.__s1pLoad = async (userId) => revoke(userId);
    const r = await send(hostOrigin, '/dom/slow', { headers: { ...nav, Authorization: `Bearer ${tokenFor(sub)}` } });
    const opens = backend.opened().filter((o) => o.userId === `kc-${sub}`);
    const abandoned = backend.ops.filter((o) => o.op === 'abandon' && opens.some((open) => open.key === o.key)).length;
    assert.equal(r.status, 401, `${r.status} ${r.text.slice(0, 80)}`);
    assert.equal(sessionCookieOf(r), undefined, 'no cookie');
    assert.ok(!r.text.includes('secret-'), 'no data');
    assert.equal(abandoned, 1, 'the abandon was done before the answer arrived');
    globalThis.__s1pLoad = undefined;
    const ok = await send(hostOrigin, '/dom/slow', { headers: { ...nav, Authorization: `Bearer ${tokenFor('open-ok')}` } });
    assert.equal(ok.status, 200);
    assert.ok(sessionCookieOf(ok), 'control: the cookie');
    assert.ok(ok.headers['content-length'] !== undefined, 'control: buffered, not streamed');
    assert.ok(ok.text.includes('secret-kc-open-ok'), 'control: the data');
  } finally {
    clean();
  }
});

// ADR-065 §24 (M-OPEN), on luxel-host with the HTTP session delegate: the session the gate opens is provisional at the
// backend (its `open` carries `pendingUntil`), it is confirmed only after its page was answered, and an undo the
// backend refuses holds the answer until the session's deadline and the clock margin have passed.
test('S24 (host, M-OPEN): the backend receives the deadline with the open and the confirmation after the page; an error answer whose undo the backend refuses arrives only after the deadline, with no cookie, and the session has ended by itself', async () => {
  assert.equal(buildFailure, null, buildFailure ?? '');
  const saved = { delivery: process.env.LUXEL_OPEN_DELIVERY_MS, margin: process.env.LUXEL_OPEN_CLOCK_MARGIN_MS };
  const LIFETIME = 1_500;
  const MARGIN = 300;
  process.env.LUXEL_OPEN_DELIVERY_MS = String(LIFETIME);
  process.env.LUXEL_OPEN_CLOCK_MARGIN_MS = String(MARGIN);
  const pause = (ms) => new Promise((done) => setTimeout(done, ms));
  try {
    const short = await startHost(mainConfig, 0);
    hosts.push(short);
    const o = `http://127.0.0.1:${short.port}`;
    // Control: a page that is delivered.
    const asked0 = Date.now();
    const ok = await send(o, '/dom/slow', { headers: { ...nav, Authorization: `Bearer ${tokenFor('s24-ok')}` } });
    assert.equal(ok.status, 200, `control: ${ok.status} ${ok.text.slice(0, 80)}`);
    assert.ok(sessionCookieOf(ok), 'control: the cookie');
    const [opened] = backend.opened().filter((op) => op.userId === 'kc-s24-ok');
    assert.ok(opened, 'control: one open');
    // The head with the cookie leaves first, the confirmation follows it and the rest of the page follows the
    // confirmation's answer: when the page has arrived in full, the backend has already confirmed (no polling).
    const order = backend.ops.filter((op) => op.key === opened.key).map((op) => op.op);
    assert.ok(order.includes('confirm'), `control: the delivered session was confirmed before the page ended (${order.join(',')})`);
    assert.ok(order.indexOf('open') < order.indexOf('confirm'), 'control: after its open');
    assert.equal(backend.sessions.get(opened.key)?.pendingUntil, null, 'control: its deadline is removed');
    assert.equal(backend.confirmed().filter((s) => s.principal?.userId === 'kc-s24-ok').length, 1);
    await pause(LIFETIME + MARGIN - (Date.now() - asked0) + 100);
    const again = await send(o, '/dom/slow', { headers: { ...nav, Authorization: `Bearer ${tokenFor('s24-ok')}`, Cookie: sessionCookieOf(ok) } });
    assert.equal(again.status, 200, 'control: the confirmed session outlives the deadline');
    assert.equal(backend.opened().filter((op) => op.userId === 'kc-s24-ok').length, 1, 'control: no second open');

    // The view fails (500) after the gate opened a session; the backend refuses every abandon.
    backend.refuse.abandon = 1_000_000;
    globalThis.__s1pLoad = async () => {
      throw new Error('the view failed');
    };
    const asked = Date.now();
    const failed = await send(o, '/dom/slow', { headers: { ...nav, Authorization: `Bearer ${tokenFor('s24-undo')}` } });
    const answered = Date.now();
    const [lost] = backend.opened().filter((op) => op.userId === 'kc-s24-undo');
    assert.ok(lost, 'a session was opened');
    assert.ok(failed.status >= 500, `an error answer: ${failed.status}`);
    assert.equal(sessionCookieOf(failed), undefined, 'no cookie');
    assert.ok(!failed.text.includes('secret-'), 'no data');
    const kept = backend.sessions.get(lost.key);
    assert.ok(kept && typeof kept.pendingUntil === 'number', 'the backend kept it provisional (the undo was refused)');
    assert.ok(kept.pendingUntil >= asked + LIFETIME && kept.pendingUntil <= answered, `its deadline is the host clock plus the delivery lifetime (${kept.pendingUntil - asked} ms after the request)`);
    assert.ok(answered >= kept.pendingUntil + MARGIN, `the answer left only after the deadline and the margin (${answered - kept.pendingUntil} ms after the deadline)`);
    assert.ok(backend.ops.filter((op) => op.op === 'abandon' && op.key === lost.key).length >= 3, 'the undo was retried');
    assert.ok(!backend.ops.some((op) => op.op === 'confirm' && op.key === lost.key), 'it was never confirmed');
    assert.equal(backend.confirmed().filter((s) => s.principal?.userId === 'kc-s24-undo').length, 0, 'the user has no usable session');
  } finally {
    backend.refuse.abandon = 0;
    clean();
    for (const [name, value] of [
      ['LUXEL_OPEN_DELIVERY_MS', saved.delivery],
      ['LUXEL_OPEN_CLOCK_MARGIN_MS', saved.margin],
    ]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
