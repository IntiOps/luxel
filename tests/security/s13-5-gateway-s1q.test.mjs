// Sprint 13.5, S1 blind review S1q (ADR-065 §21, ADR-067): every answer passes the same check, and a session opened
// for a response whose client left is never admitted.
//   - finding 1: a sign-out answer whose credential stopped holding after the session ended carries only the
//     clearing cookie (no ops, navigation, view token or app cookies);
//   - finding 2: a static form's success is checked right before its write;
//   - finding 4 (without a database): inside an event's transaction the identity never closes a session (no store
//     call through another connection); the check outside the transaction closes it;
//   - finding 6: a client that leaves while its visitor session (gateway) or its signed-in session (luxel-host's
//     gate) is being opened: the open is undone and nothing is admitted.
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { startHost } from '@luxel-framework/gateway';
import { createGateway } from '../../packages/gateway/dist/src/gateway.js';
import { createGatewayIdentity, parseIdentityConfig } from '../../packages/gateway/dist/src/identity.js';
import { createMemorySessionStore } from '../../packages/gateway/dist/src/session-store.js';
import { createMemoryReplayGuard, createRateLimiter } from '../../packages/gateway/dist/src/support.js';
import { mintViewToken, parseViewKeys, sessionBinding } from '../../packages/gateway/dist/src/view-token.js';
import { PROTOCOL_VERSION } from '../../packages/protocol/dist/src/index.js';
import { jwk, makeKeys, sessionCookieOf, signJwt, startJwksServer, startMemorySessionBackend } from './hosts/identity-kit.mjs';

/* ── Part A: the gateway ──────────────────────────────────────────────────────────────────────── */

const keys = parseViewKeys(`q1:${Buffer.alloc(32, 7).toString('base64')}`);
const T0 = 1_900_000_000_000;
const manifestOf = (viewId, events, extraZones = []) => ({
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
    { zoneId: 'go', kind: 'action', action: { event: 'acct.pay' } },
    { zoneId: 'result', kind: 'status' },
    ...extraZones,
  ],
  events,
  addresses: ['amount', 'go', 'result', ...extraZones.map((z) => z.zoneId)],
});
const MANIFESTS = {
  acct: manifestOf('acct', [{ event: 'acct.pay', fields: [{ name: 'amount', type: 'text' }] }]),
  pub: manifestOf('pub', [{ event: 'acct.pay', fields: [{ name: 'amount', type: 'text' }] }]),
  login: manifestOf('login', [{ event: 'session.login', fields: [{ name: 'username', type: 'text' }, { name: 'password', type: 'text' }], read: true }], [
    { zoneId: 'username', kind: 'input', input: { inputType: 'text', maxLength: 64, required: true } },
    { zoneId: 'password', kind: 'input', input: { inputType: 'text', maxLength: 64, required: true } },
  ]),
};
const ALICE = { id: 'a'.repeat(43), userId: 'u-alice', csrfToken: 'csrf-alice-0123456789' };
const ctl = {};
const reset = () =>
  Object.assign(ctl, { live: new Set([ALICE.id]), credential: true, frozen: false, next: null, onEvent: null, onStart: null, afterEnd: null, abandoned: [], ended: [] });
reset();
const adapter = (viewId, extra = {}) => ({
  viewId,
  checksSessionInTransaction: true,
  ...extra,
  async load(session) {
    return { stateVersion: 3, zones: { result: { text: `protected for ${session.userId ?? 'visitor'}` } } };
  },
  async handleEvent(_session, event) {
    await event.sessionLive();
    if (ctl.onEvent) await ctl.onEvent();
    const r = ctl.next ?? { ok: true, stateVersion: 4, ops: [{ op: 'set', zoneId: 'result', state: { text: 'protected answer' } }], replayed: false };
    ctl.next = null;
    return r;
  },
});
const gateway = createGateway({
  views: [adapter('acct'), adapter('pub', { public: true }), adapter('login', { public: true })],
  manifests: (id) => MANIFESTS[id],
  resolveSession: (cookie) => (/sid=alice/.test(cookie ?? '') ? ALICE : null),
  startSession: async (options) => {
    if (ctl.onStart) await ctl.onStart();
    ctl.live.add(options.id);
    return { session: { id: options.id, userId: null, csrfToken: `csrf-${options.id.slice(0, 8)}` }, setCookie: `sid=v-${options.id.slice(0, 6)}; Path=/; HttpOnly` };
  },
  endSession: async (session) => {
    ctl.ended.push(session.id);
    ctl.live.delete(session.id);
    ctl.afterEnd?.();
    return 'sid=; Max-Age=0';
  },
  abandonSession: async (session) => {
    ctl.abandoned.push(session.id);
    ctl.live.delete(session.id);
  },
  // ADR-065 §24 (M-OPEN): a visitor open under the identity hooks is provisional and confirmed when delivered.
  confirmSession: async () => true,
  viewKeys: keys,
  viewTokenTtlMs: 900_000,
  buildId: (id) => `build-${id}`,
  rateLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  sessionStartLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  publicRateLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  staticViews: (id) => (id === 'login' ? { identity: 'username', accountLimit: 'refuse' } : undefined),
  formTokenTtlMs: 120_000,
  replayGuard: createMemoryReplayGuard(),
  // The credential (null session) and, for a session, the store too.
  sessionLive: async (_req, session) => ctl.credential && (!session || ctl.live.has(session.id)),
  sessionsFrozen: () => ctl.frozen,
  logger: () => {},
  now: () => T0,
});
let server;
let origin;
before(async () => {
  server = createServer((req, res) => {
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
function call(path, { method = 'GET', headers = {}, body, base = origin, onRequest } = {}) {
  const url = new URL(`${base}${path}`);
  return new Promise((resolve, reject) => {
    const r = request({ host: url.hostname, port: url.port, path: url.pathname, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    r.on('error', reject);
    onRequest?.(r);
    r.end(body);
  });
}
const cookiesOf = (r) => [r.headers['set-cookie'] ?? []].flat();
const payEvent = (eventId) =>
  call('/_luxel/event', {
    method: 'POST',
    headers: {
      ...meta,
      Origin: origin,
      'Content-Type': 'application/json',
      Cookie: 'sid=alice',
      'X-CSRF-Token': ALICE.csrfToken,
      Avt: mintViewToken(keys, { viewId: 'acct', buildId: 'build-acct', sessionBinding: sessionBinding(ALICE.id), issuedAt: T0 - 800_000, expiresAt: T0 + 100_000 }),
    },
    body: JSON.stringify([PROTOCOL_VERSION, 'acct', 0, eventId, 3, ['10']]),
  });

test('S1q finding 1: a sign-out answer whose credential stopped holding after its session ended carries only the clearing cookie (401; 503 in an outage): no ops, view token or app cookies; control: the full answer', async () => {
  try {
    let n = 0;
    for (const [name, status] of [
      ['expired', 401],
      ['outage', 503],
    ]) {
      reset();
      ctl.next = { ok: true, stateVersion: 1, ops: [{ op: 'set', zoneId: 'result', state: { text: 'protected bye' } }], replayed: false, endSession: true, setCookies: ['app=secret-pref; Path=/'] };
      // The session ends; the token expires (or the key set fails) right after.
      ctl.afterEnd = () => {
        if (name === 'expired') ctl.credential = false;
        else ctl.frozen = true;
      };
      const r = await payEvent(`UYxlmyqh64e3Hycwz5NSq${n++}`);
      assert.equal(r.status, status, `${name}: ${r.text}`);
      assert.deepEqual(cookiesOf(r), ['sid=; Max-Age=0'], `${name}: only the clearing cookie`);
      assert.ok(!r.text.includes('protected'), `${name}: no ops`);
      assert.ok(!r.text.includes('v2.'), `${name}: no view token`);
      assert.deepEqual(ctl.ended, [ALICE.id], `${name}: the session was ended`);
    }
    reset();
    ctl.next = { ok: true, stateVersion: 1, ops: [{ op: 'set', zoneId: 'result', state: { text: 'protected bye' } }], replayed: false, endSession: true, setCookies: ['app=secret-pref; Path=/'] };
    const ok = await payEvent('UYxlmyqh64e3Hycwz5NSqc');
    assert.equal(ok.status, 200, ok.text);
    assert.ok(ok.text.includes('protected bye'), 'control: the ops');
    assert.deepEqual(cookiesOf(ok).sort(), ['app=secret-pref; Path=/', 'sid=; Max-Age=0'].sort(), 'control: both cookies');
  } finally {
    reset();
  }
});

let address = 0;
async function staticLogin(cookie) {
  const from = `198.51.100.${(address++ % 250) + 1}`;
  const t = JSON.parse((await call('/_luxel/view/login', { headers: meta })).text).viewToken;
  return call('/_luxel/event', {
    method: 'POST',
    headers: { ...meta, Origin: origin, 'Content-Type': 'application/json', Avt: t, 'X-Forwarded-For': from, ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify([PROTOCOL_VERSION, 'login', 0, 0, ['demo', 'pw']]),
  });
}

test('S1q finding 2: a static form\'s success for the session the request carries, revoked while the handler ran, carries no data (401); control: the answer', async () => {
  try {
    reset();
    ctl.onEvent = async () => ctl.live.delete(ALICE.id);
    const r = await staticLogin('sid=alice');
    assert.equal(r.status, 401, r.text);
    assert.ok(!r.text.includes('protected'), 'no data');
    reset();
    const ok = await staticLogin('sid=alice');
    assert.equal(ok.status, 200, ok.text);
    assert.ok(ok.text.includes('protected answer'), 'control');
  } finally {
    reset();
  }
});

test('S1q finding 6 (visitor): a client that leaves while its visitor session is being opened: the open is undone and nothing admitted; control: the cookie', async () => {
  try {
    reset();
    let clientRequest;
    let opened = null;
    ctl.onStart = async () => {
      clientRequest.destroy();
      await new Promise((done) => setTimeout(done, 100)); // the server sees the close while the store is opening
    };
    const done = call('/_luxel/view/pub', { headers: meta, onRequest: (r) => (clientRequest = r) }).catch(() => 'aborted');
    assert.equal(await done, 'aborted');
    for (let i = 0; i < 50 && ctl.abandoned.length === 0; i++) await new Promise((d) => setTimeout(d, 20));
    opened = [...ctl.live].filter((id) => id !== ALICE.id);
    assert.equal(ctl.abandoned.length, 1, 'the open was undone');
    assert.deepEqual(opened, [], 'no visitor session stays open');
    reset();
    const ok = await call('/_luxel/view/pub', { headers: meta });
    assert.equal(ok.status, 200, ok.text);
    assert.ok(String(cookiesOf(ok)[0]).startsWith('sid=v-'), 'control: the cookie');
    assert.deepEqual(ctl.abandoned, [], 'control: nothing undone');
  } finally {
    reset();
  }
});

test('S1q finding 4 (no database): inside an event\'s transaction an expired token answers false and closes nothing; the check outside the transaction closes the session', async () => {
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const ISS = 'https://sso.example.test/realms/s1q';
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  let clock = Date.now();
  const token = (exp) => {
    const input = `${b64({ alg: 'RS256', kid: 'rsa-1' })}.${b64({ iss: ISS, sub: 'carol', aud: 'account', exp })}`;
    return `${input}.${sign('sha256', Buffer.from(input), rsa.privateKey).toString('base64url')}`;
  };
  const base = createMemorySessionStore();
  const logouts = [];
  const store = { ...base, kind: base.kind, logout: async (id) => { logouts.push(id); return base.logout(id); } };
  for (const name of Object.keys(base)) if (typeof base[name] === 'function' && name !== 'logout') store[name] = base[name].bind(base);
  const identity = createGatewayIdentity({
    config: parseIdentityConfig({ mode: 'gateway-jwt', issuer: ISS, audience: 'account', jwksUrl: 'https://sso.example.test/jwks', clockSkewSeconds: 0, jwksCacheSeconds: 3600 }, { production: false }),
    store,
    principal: (claims) => ({ userId: `u:${claims.sub}` }),
    logger: () => {},
    now: () => clock,
    fetch: async () => new Response(JSON.stringify({ keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa-1' }] }), { status: 200 }),
  });
  const request = (headers) => ({ headers, rawHeaders: [], socket: { remoteAddress: '127.0.0.1' } });
  const t = token(Math.floor(clock / 1000) + 60);
  const opened = await identity.gate(request({ authorization: `Bearer ${t}` }));
  assert.ok(opened.ok && opened.session, JSON.stringify(opened));
  // S1u (ADR-065 §24): the event comes in another request, after the response that delivered the session: the response
  // gate confirmed the session before that response left (a provisional session exists for its own request only).
  assert.equal(await opened.open.confirm(), 'confirmed', 'the session was delivered');
  const cookie = opened.setCookie.split(';')[0];
  const req = request({ authorization: `Bearer ${t}`, cookie });
  assert.equal(await identity.live(req, opened.session, {}), true, 'live in the transaction');
  clock += 2 * 60_000; // the token expires while the handler runs (the key set stays fresh)
  assert.equal(await identity.live(req, opened.session, {}), false, 'expired: false inside the transaction');
  assert.deepEqual(logouts, [], 'nothing closed from inside the transaction');
  assert.equal(await identity.live(req, opened.session), false, 'the check outside the transaction');
  assert.deepEqual(logouts, [opened.session.id], 'which closes the session');
});

/* ── Part B: luxel-host (the gate's open) ─────────────────────────────────────────────────────── */

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-gateway-s1q');
const ISS = 'https://sso.example.test/realms/s1q-host';
const SECRET = 'test-backend-secret-0123456789abcdef-s1q-0123456789';
const kit = makeKeys();
const nowS = () => Math.floor(Date.now() / 1000);
const tokenFor = (sub) => signJwt({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1' }, { iss: ISS, sub, aud: 'account', azp: 'luxel-pilot', iat: nowS() - 1, exp: nowS() + 600 }, kit.rsa.privateKey);
// The store's open awaits a hook the test sets (globalThis.__s1qOpen). Stage S1-A: the bundled memory store
// (identity-kit, startMemorySessionBackend); a delegated one is refused under gateway-jwt (LUXEL-M002).
const BINDINGS = `
import { createRateLimiter, watchSessionStore } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
const inner = globalThis[Symbol.for('luxel.test.kit.stores')].get(process.env.LUXEL_TEST_SESSION_BACKEND);
// watchSessionStore: the one wrapper luxel-host admits under gateway-jwt (ninth owner set, LUXEL-M002).
export const sessionStore = watchSessionStore(inner, {
  async after({ method }) {
    const hook = globalThis.__s1qOpen;
    if ((method === 'createAnonymous' || method === 'rotate') && hook) await hook();
  },
});
export const identityPrincipal = (claims) => ({ userId: 'kc-' + claims.sub, roles: ['user'], displayName: 'User' });
export const rateLimiter = createRateLimiter({ capacity: 100000, refillPerSecond: 100000 });
export const eventStore = createMemoryEventStore();
export const formatMoney = (cents) => String(cents);
export const scopes = { contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids) };
`;
let jwks;
let backend;
let hostOrigin;
let buildFailure = null;
const hosts = [];
const env = {};
before(async () => {
  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_TEST_SESSION_BACKEND', 'LUXEL_TEST_SESSION_SECRET', 'LUXEL_ENV', 'LUXEL_STREAM']) env[key] = process.env[key];
  process.env.LUXEL_VIEW_KEYS = `s1q:${Buffer.alloc(32, 5).toString('base64')}`;
  process.env.LUXEL_GATEWAY_LOG = '0';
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
    const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: dir, encoding: 'utf8' });
    if (run.status !== 0) throw new Error(`${run.stdout}\n${run.stderr}`);
    const base = JSON.parse(readFileSync(join(dir, 'luxel.config.json'), 'utf8'));
    const file = join(dir, 'luxel.config.main.json');
    writeFileSync(file, JSON.stringify({ ...base, identity: { ...base.identity, jwksUrl: jwks.url, jwksMinRefreshSeconds: 1 } }));
    const started = await startHost(file, 0);
    hosts.push(started);
    hostOrigin = `http://127.0.0.1:${started.port}`;
  } catch (error) {
    buildFailure = String(error?.stack ?? error);
  }
});
after(async () => {
  globalThis.__s1qOpen = undefined;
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

test('S1q finding 6 (host): a client that leaves while the gate opens its session: the open is undone at the backend and nothing admitted; control: the page with its cookie', async () => {
  assert.equal(buildFailure, null, buildFailure ?? '');
  try {
    let clientRequest;
    globalThis.__s1qOpen = async () => {
      clientRequest.destroy();
      await new Promise((done) => setTimeout(done, 150));
    };
    const sub = 'left';
    const outcome = await call('/dom/contacts', { base: hostOrigin, headers: { ...nav, Authorization: `Bearer ${tokenFor(sub)}` }, onRequest: (r) => (clientRequest = r) }).catch(() => 'aborted');
    assert.equal(outcome, 'aborted');
    globalThis.__s1qOpen = undefined;
    const opened = () => backend.opened().filter((o) => o.userId === `kc-${sub}`);
    const abandons = () => backend.ops.filter((o) => o.op === 'abandon' && opened().some((open) => open.key === o.key)).length;
    for (let i = 0; i < 100 && abandons() === 0; i++) await new Promise((d) => setTimeout(d, 20));
    assert.equal(opened().length, 1, 'the gate opened one session');
    assert.equal(abandons(), 1, 'and it was undone');
    assert.equal(backend.signedIn().filter((s) => s.principal?.userId === `kc-${sub}`).length, 0, 'no session of this user stays');
    const ok = await call('/dom/contacts', { base: hostOrigin, headers: { ...nav, Authorization: `Bearer ${tokenFor('stayed')}` } });
    assert.equal(ok.status, 200);
    assert.ok(sessionCookieOf(ok), 'control: the cookie');
    assert.equal(backend.signedIn().filter((s) => s.principal?.userId === 'kc-stayed').length, 1, 'control: the session stays');
  } finally {
    globalThis.__s1qOpen = undefined;
  }
});
