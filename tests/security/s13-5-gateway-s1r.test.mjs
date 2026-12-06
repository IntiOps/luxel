// Sprint 13.5, S1 blind review S1r (ADR-065 §23, ADR-067):
//   - finding 1: one ordering for every dynamic answer (the scan for the request's credential FIRST, then the check,
//     then the admission and its cookie, then the write). A page or a state that echoes the request's token and opened
//     a session gets a 500 without that session's cookie, with the backend's abandon done before the headers;
//   - finding 2: a request that carried a gateway token gets the credential-only check before every write, without a
//     Luxel session too (a sessionless static form: expiry 401, outage 503); a request that carried none is judged by
//     its session alone;
//   - finding 3: under gateway-jwt the host refuses at start an event store that does not declare callsBeforeCommit.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { startHost } from '@luxel-framework/gateway';
import { createGateway } from '../../packages/gateway/dist/src/gateway.js';
import { createMemoryReplayGuard, createRateLimiter, withLogSecrets } from '../../packages/gateway/dist/src/support.js';
import { parseViewKeys } from '../../packages/gateway/dist/src/view-token.js';
import { PROTOCOL_VERSION } from '../../packages/protocol/dist/src/index.js';
import { jwk, makeKeys, sessionCookieOf, signJwt, startJwksServer, startMemorySessionBackend } from './hosts/identity-kit.mjs';

/* ── Part A: the gateway ──────────────────────────────────────────────────────────────────────── */

const keys = parseViewKeys(`r1:${Buffer.alloc(32, 3).toString('base64')}`);
const T0 = 1_900_000_000_000;
const SECRET_TOKEN = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJyMSJ9.c2lnbmF0dXJlLW9mLXRoZS1yZXF1ZXN0LXRva2Vu';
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
  zones: [{ zoneId: 'amount', kind: 'input', input: { inputType: 'text', maxLength: 16, required: true } }, { zoneId: 'go', kind: 'action', action: { event: 'acct.pay' } }, { zoneId: 'result', kind: 'status' }, ...extraZones],
  events,
  addresses: ['amount', 'go', 'result', ...extraZones.map((z) => z.zoneId)],
});
const MANIFESTS = {
  acct: manifestOf('acct', [{ event: 'acct.pay', fields: [{ name: 'amount', type: 'text' }] }]),
  login: manifestOf('login', [{ event: 'session.login', fields: [{ name: 'username', type: 'text' }, { name: 'password', type: 'text' }], read: true }], [
    { zoneId: 'username', kind: 'input', input: { inputType: 'text', maxLength: 64, required: true } },
    { zoneId: 'password', kind: 'input', input: { inputType: 'text', maxLength: 64, required: true } },
  ]),
};
const ALICE = { id: 'a'.repeat(43), userId: 'u-alice', csrfToken: 'csrf-alice-0123456789' };
const ctl = {};
const reset = () => Object.assign(ctl, { credential: true, frozen: false, echo: false, onEvent: null, undoneAt: 0, live: new Set() });
reset();
const adapter = (viewId, extra = {}) => ({
  viewId,
  checksSessionInTransaction: true,
  ...extra,
  async load(session) {
    return { stateVersion: 3, zones: { result: { text: ctl.echo ? `token ${SECRET_TOKEN}` : `protected for ${session.userId ?? 'visitor'}` } } };
  },
  async handleEvent(_session, event) {
    await event.sessionLive();
    if (ctl.onEvent) await ctl.onEvent();
    return { ok: true, stateVersion: 4, ops: [{ op: 'set', zoneId: 'result', state: { text: 'protected answer' } }], replayed: false };
  },
});
const gateway = createGateway({
  views: [adapter('acct'), adapter('login', { public: true })],
  manifests: (id) => MANIFESTS[id],
  resolveSession: (cookie) => (/sid=alice/.test(cookie ?? '') ? ALICE : null),
  viewKeys: keys,
  viewTokenTtlMs: 900_000,
  buildId: (id) => `build-${id}`,
  rateLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  publicRateLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  staticViews: (id) => (id === 'login' ? { identity: 'username', accountLimit: 'refuse' } : undefined),
  formTokenTtlMs: 120_000,
  replayGuard: createMemoryReplayGuard(),
  endSession: async () => 'sid=; Max-Age=0',
  // The credential (the request's token, the key set) and, for a session, the store too.
  sessionLive: async (_req, session) => ctl.credential && (!session || ctl.live.has(session.id)),
  sessionsFrozen: () => ctl.frozen,
  credentialCarried: (req) => typeof req.headers.authorization === 'string',
  logger: () => {},
  now: () => T0,
});
let server;
let origin;
before(async () => {
  server = createServer((req, res) =>
    // The request's credential, as luxel-host registers a verified token.
    withLogSecrets([SECRET_TOKEN], () => {
      if (req.headers['x-held'] === '1') {
        ctl.live.add(ALICE.id);
        gateway.holdOpen(req, res, {
          session: ALICE,
          setCookie: 'sid=new-alice; Path=/; HttpOnly',
          undo: async () => {
            await new Promise((done) => setTimeout(done, 150));
            ctl.live.delete(ALICE.id);
            ctl.undoneAt = Date.now();
          },
        });
      }
      if (!gateway.handle(req, res)) res.writeHead(599).end();
    }),
  );
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});
const meta = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
function call(path, { method = 'GET', headers = {}, body, base = origin } = {}) {
  const url = new URL(`${base}${path}`);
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
const cookiesOf = (r) => [r.headers['set-cookie'] ?? []].flat();

test('S1r finding 1 (gateway, state): a state that echoes the request\'s credential with an open held: 500, no cookie, the undo done before the headers; control: delivered with its cookie', async () => {
  try {
    reset();
    ctl.echo = true;
    const r = await call('/_luxel/view/acct', { headers: { ...meta, Cookie: 'sid=alice', 'x-held': '1' } });
    assert.equal(r.status, 500, r.text);
    assert.deepEqual(cookiesOf(r), [], 'no cookie');
    assert.ok(!r.text.includes(SECRET_TOKEN), 'no token');
    assert.ok(ctl.undoneAt > 0 && ctl.undoneAt <= r.headersAt, `the undo (${ctl.undoneAt}) before the headers (${r.headersAt})`);
    assert.equal(ctl.live.has(ALICE.id), false, 'no live session');
    reset();
    const ok = await call('/_luxel/view/acct', { headers: { ...meta, Cookie: 'sid=alice', 'x-held': '1' } });
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual(cookiesOf(ok), ['sid=new-alice; Path=/; HttpOnly'], 'control: the cookie');
  } finally {
    reset();
  }
});

let address = 0;
async function staticLogin(headers = {}) {
  const from = `198.51.100.${(address++ % 250) + 1}`;
  const t = JSON.parse((await call('/_luxel/view/login', { headers: meta })).text).viewToken;
  return call('/_luxel/event', {
    method: 'POST',
    headers: { ...meta, Origin: origin, 'Content-Type': 'application/json', Avt: t, 'X-Forwarded-For': from, ...headers },
    body: JSON.stringify([PROTOCOL_VERSION, 'login', 0, 0, ['demo', 'pw']]),
  });
}

test('S1r finding 2: a sessionless static form with a gateway token whose credential stops holding while the handler runs: no result (401 expiry, 503 outage); without a gateway token it is judged by its (absent) session alone; control: the result', async () => {
  try {
    for (const [name, inject, status] of [
      ['expired', () => (ctl.credential = false), 401],
      ['outage', () => (ctl.frozen = true), 503],
    ]) {
      reset();
      ctl.onEvent = async () => inject();
      const r = await staticLogin({ Authorization: 'Bearer some.gateway.token' });
      assert.equal(r.status, status, `${name}: ${r.text}`);
      assert.ok(!r.text.includes('protected'), `${name}: no result`);
    }
    reset();
    const ok = await staticLogin({ Authorization: 'Bearer some.gateway.token' });
    assert.equal(ok.status, 200, ok.text);
    assert.ok(ok.text.includes('protected answer'), 'control: the result');
    reset();
    ctl.onEvent = async () => (ctl.credential = false);
    const tokenless = await staticLogin();
    assert.equal(tokenless.status, 200, `no gateway token: no credential to check (${tokenless.text})`);
  } finally {
    reset();
  }
});

/* ── Part B: luxel-host ───────────────────────────────────────────────────────────────────────── */

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-gateway-s1r');
const ISS = 'https://sso.example.test/realms/s1r';
const SECRET = 'test-backend-secret-0123456789abcdef-s1r-0123456789';
const kit = makeKeys();
const nowS = () => Math.floor(Date.now() / 1000);
const tokenFor = (sub) => signJwt({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1' }, { iss: ISS, sub, aud: 'account', azp: 'luxel-pilot', iat: nowS() - 1, exp: nowS() + 600 }, kit.rsa.privateKey);
// The store's abandon records when it completed (globalThis.__s1rAbandoned), by the store's key of the id. Stage S1-A:
// the bundled memory store (identity-kit, startMemorySessionBackend); a delegated one is refused (LUXEL-M002).
const bindingsWith = (eventStore) => `
import { createRateLimiter, hashSessionId, watchSessionStore } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
const inner = globalThis[Symbol.for('luxel.test.kit.stores')].get(process.env.LUXEL_TEST_SESSION_BACKEND);
// watchSessionStore: the one wrapper luxel-host admits under gateway-jwt (ninth owner set, LUXEL-M002).
export const sessionStore = watchSessionStore(inner, {
  after({ method, args: [id] }) {
    if (method === 'abandon') (globalThis.__s1rAbandoned ??= []).push({ key: hashSessionId(id), at: Date.now() });
  },
});
export const identityPrincipal = (claims) => ({ userId: 'kc-' + claims.sub, roles: ['user'], displayName: 'User' });
export const rateLimiter = createRateLimiter({ capacity: 100000, refillPerSecond: 100000 });
const memory = createMemoryEventStore();
export const eventStore = ${eventStore};
export const formatMoney = (cents) => String(cents);
export const scopes = { contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids) };
`;
// A private screen that puts the request's token in its output for users whose name starts with "kc-echo".
const ECHO = `import { allow, screen, text } from '@luxel-framework/server/screen';
import { Text, View } from '@luxel-framework/ui';
import login from './login.screen.js';
const s = screen({ state: { line: text() } });
const tokenOf = (ctx: { session: { identity?: { token: string } } }) => ctx.session.identity?.token ?? 'no-identity';
export default s.define({
  route: { loginView: login },
  load: s.load(allow(['user']), async (ctx) => ctx.snapshot(1, { line: ctx.session.userId.startsWith('kc-echo') ? 'token ' + tokenOf(ctx) : 'plain' })),
  events: {},
  view: ({ state }) => (
    <View title="Echo" dataClass="internal">
      <Text id="line" bind={state.line} />
    </View>
  ),
});
`;
let jwks;
let backend;
let hostOrigin;
let buildFailure = null;
let plainStoreConfig = null;
const hosts = [];
const env = {};
before(async () => {
  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_TEST_SESSION_BACKEND', 'LUXEL_TEST_SESSION_SECRET', 'LUXEL_ENV', 'LUXEL_STREAM']) env[key] = process.env[key];
  process.env.LUXEL_VIEW_KEYS = `s1r:${Buffer.alloc(32, 4).toString('base64')}`;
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
    writeFileSync(join(dir, 'server', 'bindings.mjs'), bindingsWith('memory'));
    writeFileSync(join(dir, 'src', 'screens', 'echo.screen.tsx'), ECHO);
    const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: dir, encoding: 'utf8' });
    if (run.status !== 0) throw new Error(`${run.stdout}\n${run.stderr}`);
    // A copy of the built app whose event store does not declare callsBeforeCommit.
    const plain = mkdtempSync(join(TMP, 'plain-'));
    cpSync(dir, plain, { recursive: true });
    writeFileSync(join(plain, 'server', 'bindings.mjs'), bindingsWith('{ read: memory.read, write: memory.write, lockScopes: memory.lockScopes, lockScope: memory.lockScope, discardEffects: memory.discardEffects, appliedVersion: memory.appliedVersion }'));
    const base = JSON.parse(readFileSync(join(dir, 'luxel.config.json'), 'utf8'));
    const config = { ...base, identity: { ...base.identity, jwksUrl: jwks.url, jwksMinRefreshSeconds: 1 } };
    const file = join(dir, 'luxel.config.main.json');
    writeFileSync(file, JSON.stringify(config));
    plainStoreConfig = join(plain, 'luxel.config.main.json');
    writeFileSync(plainStoreConfig, JSON.stringify(config));
    const started = await startHost(file, 0);
    hosts.push(started);
    hostOrigin = `http://127.0.0.1:${started.port}`;
  } catch (error) {
    buildFailure = String(error?.stack ?? error);
  }
});
after(async () => {
  globalThis.__s1rAbandoned = undefined;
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

test('S1r finding 1 (host): a page and a state that echo the request\'s token and opened a session: 500, no session cookie, the backend\'s abandon done before the headers, no live session; control: 200 with the cookie', async () => {
  assert.equal(buildFailure, null, buildFailure ?? '');
  for (const [name, path, headers] of [
    ['page', '/dom/echo', nav],
    ['state', '/_luxel/view/echo', api(hostOrigin)],
  ]) {
    const sub = `echo-${name}`;
    const token = tokenFor(sub);
    const r = await call(path, { base: hostOrigin, headers: { ...headers, Authorization: `Bearer ${token}` } });
    assert.equal(r.status, 500, `${name}: ${r.status}`);
    assert.ok(!r.text.includes(token), `${name}: no token`);
    assert.equal(sessionCookieOf(r), undefined, `${name}: no session cookie`);
    const opened = backend.opened().filter((o) => o.userId === `kc-${sub}`);
    assert.equal(opened.length, 1, `${name}: the gate opened one session`);
    const abandoned = (globalThis.__s1rAbandoned ?? []).filter((a) => a.key === opened[0].key);
    assert.equal(abandoned.length, 1, `${name}: the backend saw the abandon`);
    assert.ok(abandoned[0].at <= r.headersAt, `${name}: the abandon (${abandoned[0].at}) before the headers (${r.headersAt})`);
    assert.equal(backend.signedIn().filter((s) => s.principal?.userId === `kc-${sub}`).length, 0, `${name}: no live session`);
    const ok = await call(path, { base: hostOrigin, headers: { ...headers, Authorization: `Bearer ${tokenFor(`plain-${name}`)}` } });
    assert.equal(ok.status, 200, `${name} control: ${ok.status}`);
    assert.ok(sessionCookieOf(ok), `${name} control: the cookie`);
  }
});

test('S1r finding 3 (host): under gateway-jwt an event store that does not declare callsBeforeCommit is refused at start; control: the memory store starts', async () => {
  assert.equal(buildFailure, null, buildFailure ?? '');
  await assert.rejects(
    (async () => {
      const started = await startHost(plainStoreConfig, 0);
      hosts.push(started);
    })(),
    (error) => error.message === 'LUXEL-S050 (identity-event-store-no-before-commit)',
  );
  assert.ok(hostOrigin, 'control: the host with the memory event store started');
});
