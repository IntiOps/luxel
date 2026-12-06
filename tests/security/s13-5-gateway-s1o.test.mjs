// Sprint 13.5, S1 blind review S1o (ADR-065 §20), under the owner's boundary (ADR-065 §13):
//   1. only a token the gate VERIFIED is the request's credential, and the framework's own headers (CSP, Trusted
//      Types…) are never examined or dropped: a client cannot strip a page's CSP by naming it as its credential;
//   2. a session opened for a request is admitted only when the response that delivers its cookie starts: every
//      awaited call before that (the load limiter) is followed by the identity check; any refusal (429 included)
//      undoes the open and sends no cookie (page and state);
//   3. under gateway-jwt a hand-written event adapter must declare (and do) the in-transaction session check;
//   4. the verified claims are frozen at every level: the app's mapping cannot change them for the next request.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { startHost } from '@luxel-framework/gateway';
import { createGateway } from '../../packages/gateway/dist/src/gateway.js';
import { createGatewayIdentity, parseIdentityConfig } from '../../packages/gateway/dist/src/identity.js';
import { createMemorySessionStore } from '../../packages/gateway/dist/src/session-store.js';
import { createRateLimiter, sendDynamic, withLogSecrets } from '../../packages/gateway/dist/src/support.js';
import { mintViewToken, parseViewKeys, sessionBinding } from '../../packages/gateway/dist/src/view-token.js';
import { PROTOCOL_VERSION } from '../../packages/protocol/dist/src/index.js';
import { jwk, makeKeys, send, sessionCookieOf, signJwt, startJwksServer, startMemorySessionBackend } from './hosts/identity-kit.mjs';

const CSP = "default-src 'none'; script-src 'sha256-abc'; require-trusted-types-for 'script'; trusted-types 'none'";
const DIRECTIVE = "require-trusted-types-for 'script'";

/* ── Part A ───────────────────────────────────────────────────────────────────────────────────── */

function fakeRes() {
  return {
    req: { method: 'GET', headers: {} },
    status: 0,
    headers: {},
    body: undefined,
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
      return this;
    },
    end(body) {
      this.body = body;
      return this;
    },
  };
}

test("S1o blocker 1 (sendDynamic, the reviewer's case): a credential that names a CSP directive does not strip the CSP of a clean page: sent with its CSP; control: app-supplied headers and the body are still checked", () => {
  const page = Buffer.from('<!DOCTYPE html><html><body>hello</body></html>');
  const res = fakeRes();
  withLogSecrets([DIRECTIVE], () => sendDynamic(res, 200, page, 'text/html; charset=utf-8', { 'Content-Security-Policy': CSP }));
  assert.equal(res.status, 200, 'sent');
  assert.equal(res.headers['Content-Security-Policy'], CSP, 'with its CSP');
  const app = fakeRes();
  withLogSecrets([DIRECTIVE], () => sendDynamic(app, 200, page, 'text/html; charset=utf-8', { 'Content-Security-Policy': CSP }, { 'X-App': `x ${DIRECTIVE}` }));
  assert.equal(app.status, 500, 'control: an app-supplied header holding it is refused');
  assert.equal(app.headers['Content-Security-Policy'], CSP, 'control: still with the CSP');
  assert.equal(app.headers['X-App'], undefined);
  const body = fakeRes();
  withLogSecrets([DIRECTIVE], () => sendDynamic(body, 200, Buffer.from(`<p>${DIRECTIVE}</p>`), 'text/html; charset=utf-8', { 'Content-Security-Policy': CSP }));
  assert.equal(body.status, 500, 'control: a body holding it is refused');
  assert.equal(body.headers['Content-Security-Policy'], CSP, 'control: with the CSP');
});

// A gateway whose state path takes a load limiter the test controls; the session is "opened for the request" (held)
// by the wrapper, as luxel-host does after its identity gate.
const keys = parseViewKeys(`o1:${Buffer.alloc(32, 8).toString('base64')}`);
const T0 = 1_900_000_000_000;
const MANIFEST = {
  vsa: PROTOCOL_VERSION,
  type: 'StaticManifest',
  manifestVersion: '1.0.0',
  viewId: 'acct',
  title: 'acct',
  requires: [{ name: 'zone.text', version: '^1.0.0' }],
  optional: [],
  trustDomain: 'app',
  dataClass: 'internal',
  zones: [
    { zoneId: 'amount', kind: 'input', input: { inputType: 'text', maxLength: 16, required: true } },
    { zoneId: 'go', kind: 'action', action: { event: 'acct.pay' } },
    { zoneId: 'result', kind: 'status' },
  ],
  events: [{ event: 'acct.pay', fields: [{ name: 'amount', type: 'text' }] }],
  addresses: ['amount', 'go', 'result'],
};
const ALICE = { id: 'a'.repeat(43), userId: 'u-alice', csrfToken: 'csrf-alice-0123456789' };
const ctl = { hold: null, refuse: false, frozen: false, live: true, undone: [], loads: 0, asks: true, eventCalls: 0 };
const adapter = {
  viewId: 'acct',
  checksSessionInTransaction: true,
  async load() {
    ctl.loads += 1;
    return { stateVersion: 3, zones: { result: { text: 'protected' } } };
  },
  async handleEvent(_session, event) {
    ctl.eventCalls += 1;
    if (ctl.asks && !(await event.sessionLive())) return { ok: false, code: 'UNAUTHENTICATED', message: 'no', recovery: 'none' };
    return { ok: true, stateVersion: 4, ops: [{ op: 'set', zoneId: 'result', state: { text: 'done' } }], replayed: false };
  },
};
const gateway = createGateway({
  views: [adapter],
  manifests: (id) => (id === 'acct' ? MANIFEST : undefined),
  resolveSession: () => ALICE,
  viewKeys: keys,
  viewTokenTtlMs: 900_000,
  buildId: (id) => `build-${id}`,
  rateLimiter: createRateLimiter({ capacity: 1000, refillPerSecond: 1000 }),
  loadRateLimiter: {
    kind: 'test',
    shared: false,
    async take(key) {
      if (key.startsWith('l:s:')) {
        if (ctl.hold) await ctl.hold();
        if (ctl.refuse) return { ok: false, retryAfterMs: 2000 };
      }
      return { ok: true, retryAfterMs: 0 };
    },
  },
  sessionLive: async () => ctl.live,
  sessionsFrozen: () => ctl.frozen,
  logger: () => {},
  now: () => T0,
});
let server;
let origin;
before(async () => {
  server = createServer((req, res) => {
    if (req.url?.startsWith('/_luxel/view/')) gateway.holdOpen(req, res, { session: ALICE, setCookie: 'sid=new-session; Path=/; HttpOnly', undo: async () => void ctl.undone.push(ALICE.id) });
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
const reset = () => Object.assign(ctl, { hold: null, refuse: false, frozen: false, live: true, undone: [], loads: 0, asks: true, eventCalls: 0 });

test('S1o blocker 2 (state, gateway): a held open whose identity stops holding (an outage, an expired token) while the load limiter waits is undone, the protected load never runs and no cookie is sent; the limiter refusing (429) undoes it too; control: delivered with its cookie', async () => {
  try {
    for (const [name, change, status] of [
      ['outage', () => (ctl.frozen = true), 503],
      ['expired', () => (ctl.live = false), 401],
    ]) {
      reset();
      ctl.hold = async () => change();
      const r = await send(origin, '/_luxel/view/acct', { headers: meta });
      assert.equal(r.status, status, `${name}: ${r.text}`);
      assert.equal(r.headers['set-cookie'], undefined, `${name}: no cookie`);
      assert.equal(ctl.loads, 0, `${name}: the protected load did not run`);
      assert.deepEqual(ctl.undone, [ALICE.id], `${name}: the open undone`);
      assert.ok(!r.text.includes('protected'), `${name}: no protected data`);
    }
    reset();
    ctl.refuse = true;
    const limited = await send(origin, '/_luxel/view/acct', { headers: meta });
    assert.equal(limited.status, 429);
    assert.equal(limited.headers['set-cookie'], undefined, '429: no cookie');
    await new Promise((done) => setImmediate(done));
    assert.deepEqual(ctl.undone, [ALICE.id], '429: the open undone');
    reset();
    const ok = await send(origin, '/_luxel/view/acct', { headers: meta });
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual(ok.headers['set-cookie'], ['sid=new-session; Path=/; HttpOnly'], 'control: the cookie with the answer');
    assert.deepEqual(ctl.undone, [], 'control: kept');
  } finally {
    reset();
  }
});

function postEvent(eventId) {
  const avt = mintViewToken(keys, { viewId: 'acct', buildId: 'build-acct', sessionBinding: sessionBinding(ALICE.id), issuedAt: T0, expiresAt: T0 + 900_000 });
  const url = new URL(`${origin}/_luxel/event`);
  return new Promise((resolve, reject) => {
    const r = request(
      { host: url.hostname, port: url.port, path: url.pathname, method: 'POST', headers: { ...meta, Origin: origin, 'Content-Type': 'application/json', Cookie: 'sid=alice', 'X-CSRF-Token': ALICE.csrfToken, Avt: avt } },
      (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    r.on('error', reject);
    r.end(JSON.stringify([PROTOCOL_VERSION, 'acct', 0, eventId, 3, ['10']]));
  });
}

test('S1o blocker 3 (gateway): an adapter that declares checksSessionInTransaction and asks sessionLive is answered (and refuses when it answers false); one that declares it and never asks is refused (500); control: the declaring adapter that asks', async () => {
  try {
    reset();
    const ok = await postEvent('UYxlmyqh64e3Hycwz5NSjD');
    assert.equal(ok.status, 200, ok.text);
    reset();
    ctl.live = false;
    const closed = await postEvent('UYxlmyqh64e3Hycwz5NSjE');
    assert.equal(closed.status, 401, `the session closed: refused by the adapter: ${closed.text}`);
    reset();
    ctl.asks = false;
    const broken = await postEvent('UYxlmyqh64e3Hycwz5NSjF');
    assert.equal(broken.status, 500, `a declaring adapter that never asked: ${broken.text}`);
    assert.equal(ctl.eventCalls, 1);
  } finally {
    reset();
  }
});

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ISS_A = 'https://sso.example.test/realms/acme';
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
const signedA = (payload) => {
  const input = `${b64({ alg: 'RS256', kid: 'rsa-1' })}.${b64(payload)}`;
  return `${input}.${sign('sha256', Buffer.from(input), rsa.privateKey).toString('base64url')}`;
};

test('S1o major 4: the verified claims are frozen at every level: a mapping that pushes to a nested roles array changes nothing, for this request or the next (the cached claims); control: the claims the mapping reads', async () => {
  const seen = [];
  const store = createMemorySessionStore({ map: new Map(), now: () => T0 });
  const identity = createGatewayIdentity({
    config: parseIdentityConfig({ mode: 'gateway-jwt', issuer: ISS_A, authorizedParty: 'luxel-pilot', jwksUrl: 'https://sso.example.test/jwks' }, { production: false }),
    store,
    principal: (claims) => {
      try {
        claims.realm_access.roles.push('admin');
      } catch {}
      try {
        claims.realm_access.extra = 'x';
      } catch {}
      seen.push({ roles: [...claims.realm_access.roles], extra: claims.realm_access.extra, frozen: Object.isFrozen(claims.realm_access.roles) });
      return { userId: `u:${String(claims.sub)}`, roles: [...claims.realm_access.roles] };
    },
    logger: () => {},
    fetch: async () => new Response(JSON.stringify({ keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa-1' }] }), { status: 200 }),
    now: () => T0,
    establishLimiter: createRateLimiter({ capacity: 1000, refillPerSecond: 1000 }),
  });
  await identity.warm();
  const token = signedA({ iss: ISS_A, sub: 'ada', aud: 'account', azp: 'luxel-pilot', iat: T0 / 1000 - 5, exp: T0 / 1000 + 300, realm_access: { roles: ['user'] } });
  const req = { headers: { authorization: `Bearer ${token}` }, rawHeaders: ['authorization', `Bearer ${token}`] };
  const first = await identity.gate(req, { establish: true });
  const second = await identity.gate(req, { establish: true });
  assert.ok(first.ok && second.ok);
  assert.deepEqual(seen[0], { roles: ['user'], extra: undefined, frozen: true }, 'this request: unchanged');
  assert.deepEqual(seen[1], { roles: ['user'], extra: undefined, frozen: true }, 'the next request (the cached claims): unchanged');
});

/* ── Part B: luxel-host ───────────────────────────────────────────────────────────────────────── */

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-gateway-s1o');
const ISS = 'https://sso.example.test/realms/s1o';
const SECRET = 'test-backend-secret-0123456789abcdef-s1o-0123456789';
const kit = makeKeys();
const nowS = () => Math.floor(Date.now() / 1000);
/** A token that expires `life` seconds from now (the identity config has no clock skew). */
const tokenFor = (sub, life = 300) => signJwt({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1' }, { iss: ISS, sub, aud: 'account', azp: 'luxel-pilot', iat: nowS() - 1, exp: nowS() + life }, kit.rsa.privateKey);

const BINDINGS = `
import { createRateLimiter } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
// Stage S1-A: the bundled memory store (identity-kit, startMemorySessionBackend); a delegated one is refused (LUXEL-M002).
export const sessionStore = globalThis[Symbol.for('luxel.test.kit.stores')].get(process.env.LUXEL_TEST_SESSION_BACKEND);
export const identityPrincipal = (claims) => ({ userId: 'kc-' + claims.sub, roles: ['user'], displayName: 'User' });
export const rateLimiter = createRateLimiter({ capacity: 100000, refillPerSecond: 100000 });
// S1o: the session load bucket ("l:s:") is held or refused as the test says (globalThis.__s1oLoad).
export const loadRateLimiter = {
  kind: 'test',
  shared: false,
  async take(key) {
    const ctl = globalThis.__s1oLoad;
    if (ctl && key.startsWith('l:s:')) {
      if (ctl.hold) await ctl.hold();
      if (ctl.refuse) return { ok: false, retryAfterMs: 2000 };
    }
    return { ok: true, retryAfterMs: 0 };
  },
};
export const eventStore = createMemoryEventStore();
export const formatMoney = (cents) => String(cents);
export const scopes = { contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids) };
`;

let jwks;
let backend;
let hostOrigin;
let plainOrigin;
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
let app;
let identityConfigFile;

function build(withIdentity) {
  const dir = mkdtempSync(join(TMP, withIdentity ? 'id-' : 'plain-'));
  cpSync(FIXTURE, dir, { recursive: true });
  if (withIdentity) {
    const configTs = join(dir, 'luxel.config.ts');
    const identityTs = `identity: { mode: 'gateway-jwt', issuer: '${ISS}', audience: 'account', authorizedParty: 'luxel-pilot', jwksUrl: 'http://127.0.0.1:9/jwks', clockSkewSeconds: 0 },`;
    writeFileSync(configTs, readFileSync(configTs, 'utf8').replace("  home: '/dom/contacts',", `  home: '/dom/contacts',\n  ${identityTs}`));
    writeFileSync(join(dir, 'server', 'bindings.mjs'), BINDINGS);
  }
  const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: dir, encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`${run.stdout}\n${run.stderr}`);
  return dir;
}

before(async () => {
  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_TEST_SESSION_BACKEND', 'LUXEL_TEST_SESSION_SECRET', 'LUXEL_ENV', 'LUXEL_STREAM']) env[key] = process.env[key];
  process.env.LUXEL_VIEW_KEYS = `s1o:${Buffer.alloc(32, 5).toString('base64')}`;
  delete process.env.LUXEL_GATEWAY_LOG;
  delete process.env.LUXEL_ENV;
  delete process.env.LUXEL_STREAM;
  jwks = await startJwksServer([jwk(kit.rsa.publicKey, 'rsa-1')]);
  backend = await startMemorySessionBackend();
  process.env.LUXEL_TEST_SESSION_BACKEND = backend.url;
  process.env.LUXEL_TEST_SESSION_SECRET = SECRET;
  mkdirSync(TMP, { recursive: true });
  try {
    app = build(true);
    const plain = build(false);
    const base = JSON.parse(readFileSync(join(app, 'luxel.config.json'), 'utf8'));
    identityConfigFile = join(app, 'luxel.config.main.json');
    writeFileSync(identityConfigFile, JSON.stringify({ ...base, identity: { ...base.identity, jwksUrl: jwks.url, jwksMinRefreshSeconds: 1 } }));
    process.stdout.write = capture('out');
    process.stderr.write = capture('err');
    const started = await startHost(identityConfigFile, 0);
    hosts.push(started);
    hostOrigin = `http://127.0.0.1:${started.port}`;
    const plainHost = await startHost(join(plain, 'luxel.config.json'), 0);
    hosts.push(plainHost);
    plainOrigin = `http://127.0.0.1:${plainHost.port}`;
  } catch (error) {
    buildFailure = String(error?.stack ?? error);
  }
});
after(async () => {
  process.stdout.write = original.out;
  process.stderr.write = original.err;
  globalThis.__s1oLoad = undefined;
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
const until = (ms) => new Promise((done) => setTimeout(done, Math.max(0, ms)));
const abandonsOf = (userOps) => backend.ops.filter((o) => o.op === 'abandon' && userOps.some((open) => open.key === o.key)).length;

test('S1o blocker 2 (host, page and state): the token expires while the load limiter holds a request whose session the gate just opened: 401, no cookie, the open undone and no live session; the limiter refusing (429) also undoes it with no cookie; control: delivered with its cookie', async () => {
  assert.equal(buildFailure, null, buildFailure ?? '');
  try {
    for (const [name, path, headers] of [
      ['page', '/dom/contacts', nav],
      ['state', '/_luxel/view/contacts', api(hostOrigin)],
    ]) {
      // Expiry while the limiter waits.
      const sub = `exp-${name}`;
      const token = tokenFor(sub, 2);
      const expiresAt = (nowS() + 2) * 1000;
      globalThis.__s1oLoad = { hold: () => until(expiresAt - Date.now() + 1200), refuse: false };
      const r = await send(hostOrigin, path, { headers: { ...headers, Authorization: `Bearer ${token}` } });
      assert.equal(r.status, 401, `${name} expired: ${r.status} ${r.text.slice(0, 120)}`);
      assert.equal(sessionCookieOf(r), undefined, `${name} expired: no session cookie`);
      const opens = backend.opened().filter((o) => o.userId === `kc-${sub}`);
      assert.equal(opens.length, 1, `${name}: the gate opened one`);
      await until(50);
      assert.equal(abandonsOf(opens), 1, `${name} expired: the open undone`);
      assert.equal(backend.signedIn().filter((s) => s.principal.userId === `kc-${sub}`).length, 0, `${name} expired: no live session`);
      // The limiter refuses.
      const sub2 = `lim-${name}`;
      globalThis.__s1oLoad = { hold: null, refuse: true };
      const limited = await send(hostOrigin, path, { headers: { ...headers, Authorization: `Bearer ${tokenFor(sub2)}` } });
      assert.equal(limited.status, 429, `${name} limited: ${limited.status}`);
      assert.equal(sessionCookieOf(limited), undefined, `${name} limited: no session cookie`);
      await until(50);
      const opens2 = backend.opened().filter((o) => o.userId === `kc-${sub2}`);
      assert.equal(abandonsOf(opens2), 1, `${name} limited: the open undone`);
      assert.equal(backend.signedIn().filter((s) => s.principal.userId === `kc-${sub2}`).length, 0, `${name} limited: no live session`);
      // Control.
      const sub3 = `ok-${name}`;
      globalThis.__s1oLoad = { hold: null, refuse: false };
      const ok = await send(hostOrigin, path, { headers: { ...headers, Authorization: `Bearer ${tokenFor(sub3)}` } });
      assert.equal(ok.status, 200, `${name} control: ${ok.status} ${ok.text.slice(0, 120)}`);
      assert.ok(sessionCookieOf(ok), `${name} control: the session cookie`);
      assert.equal(backend.signedIn().filter((s) => s.principal.userId === `kc-${sub3}`).length, 1, `${name} control: a live session`);
    }
  } finally {
    globalThis.__s1oLoad = undefined;
  }
});

test('S1o blocker 3 (host): under gateway-jwt a hand-written event adapter that does not declare checksSessionInTransaction stops the host at start; control: one that declares it passes that check', async () => {
  assert.equal(buildFailure, null, buildFailure ?? '');
  const base = JSON.parse(readFileSync(identityConfigFile, 'utf8'));
  const handwritten = (declares) => `${BINDINGS}
export const views = [{ viewId: 'extra', ${declares ? 'checksSessionInTransaction: true, ' : ''}async load() { return { stateVersion: 0, zones: {} }; }, async handleEvent(_s, event) { if (!(await event.sessionLive())) return { ok: false, code: 'UNAUTHENTICATED', message: 'no', recovery: 'none' }; return { ok: true, stateVersion: 0, ops: [], replayed: false }; } }];
`;
  writeFileSync(join(app, 'server', 'bindings-undeclared.mjs'), handwritten(false));
  writeFileSync(join(app, 'server', 'bindings-declared.mjs'), handwritten(true));
  const undeclared = join(app, 'luxel.config.undeclared.json');
  writeFileSync(undeclared, JSON.stringify({ ...base, bindings: 'server/bindings-undeclared.mjs' }));
  await assert.rejects(startHost(undeclared, 0), (error) => error.message === 'LUXEL-S053 (identity-adapter-unchecked) count=1');
  const declared = join(app, 'luxel.config.declared.json');
  writeFileSync(declared, JSON.stringify({ ...base, bindings: 'server/bindings-declared.mjs' }));
  const started = await startHost(declared, 0).then(
    (h) => {
      hosts.push(h);
      return 'started';
    },
    (error) => String(error?.message ?? error),
  );
  assert.ok(!/LUXEL-S053/.test(started), `control: not refused for the contract (${started})`);
});

/* ── Part C: a host without gateway identity ─────────────────────────────────────────────────── */

test("S1o blocker 1 (host without gateway identity): an Authorization value naming the CSP directive of a filled page (sent through sendDynamic) changes nothing: the page is sent with its CSP; control: the same page without it", async () => {
  assert.equal(buildFailure, null, buildFailure ?? '');
  // Sign in through the static form (the fixture's demo user), for a page filled per session.
  const form = await send(plainOrigin, '/_luxel/view/login', { headers: api(plainOrigin) });
  assert.equal(form.status, 200, `the form token: ${form.status}`);
  const signIn = await send(plainOrigin, '/_luxel/event', {
    method: 'POST',
    body: JSON.stringify([PROTOCOL_VERSION, 'login', 0, 0, ['demo', 'demo-password']]),
    headers: { ...api(plainOrigin), 'Content-Type': 'application/json', Avt: JSON.parse(form.text).viewToken },
  });
  const cookie = sessionCookieOf(signIn);
  assert.ok(cookie, `signed in: ${signIn.status} ${signIn.text.slice(0, 120)}`);
  const control = await send(plainOrigin, '/dom/contacts', { headers: { ...nav, Cookie: cookie } });
  assert.equal(control.status, 200, `control: ${control.status}`);
  const csp = String(control.headers['content-security-policy']);
  assert.match(csp, /require-trusted-types-for 'script'/);
  for (const value of [`Bearer ${DIRECTIVE}`, DIRECTIVE]) {
    const r = await send(plainOrigin, '/dom/contacts', { headers: { ...nav, Cookie: cookie, Authorization: value } });
    assert.equal(r.status, 200, `${value}: ${r.status}`);
    assert.equal(r.headers['content-security-policy'], csp, `${value}: the same CSP`);
  }
});
