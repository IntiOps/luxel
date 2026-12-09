// Sprint 13.5, S1 blind review S1k (ADR-065 §16), under the owner's boundary of 2026-12-04 (ADR-065 §13):
//   1. a user revocation that lands while an open is in flight, BEFORE the store inserts the new record, is made
//      effective: the open is closed and the request refused (a per-user revocation counter, read before and after);
//   2. an open that the store records and then rejects (its answer lost) is still closed: the caller chooses the new
//      session's id before the call and the undo targets it (the gate's rotate and the gateway's visitor open);
//   3. the request's gateway token, which load and event handlers receive, never reaches a log line through any
//      error handler (a page, a streamed page, a view's state, an event);
//   4. a request with identity headers (X-User-*, X-Actor) and no verified token gets no session of any kind: no
//      visitor session either; a session-backed public view is refused (401) for it (the page and the state);
//   5. a visitor's cookie does not exempt a sign-in from the address budget (beforeOpen runs for every open).
// Part A: the gate (createGatewayIdentity) and the gateway (createGateway) on the built code, with stubbed stores.
// Part B: luxel-host on the fixture app (tests/fixtures/screen-app) with two screens added for this file.
// Each refusal has its control (the same request without the fault is admitted).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { startHost } from '@luxel-framework/gateway';
import { encodeEventRequest } from '@luxel-framework/protocol';
import { createGateway } from '../../packages/gateway/dist/src/gateway.js';
import { createGatewayIdentity, parseIdentityConfig } from '../../packages/gateway/dist/src/identity.js';
import { createMemorySessionStore, SESSION_COOKIE } from '../../packages/gateway/dist/src/session-store.js';
import * as support from '../../packages/gateway/dist/src/support.js';
import { parseViewKeys } from '../../packages/gateway/dist/src/view-token.js';
import { PROTOCOL_VERSION } from '../../packages/protocol/dist/src/index.js';
import { jwk, makeKeys, send, sessionCookieOf, signJwt, startJwksServer, startMemorySessionBackend, DEFERRED } from './hosts/identity-kit.mjs';

const { createRateLimiter, jsonLogger } = support;
// A pass-through where the code under test has no request log secrets (so this file runs, and fails, before S1k).
const withLogSecrets = support.withLogSecrets ?? ((_secrets, fn) => fn());

/* ── Part A: the gate ─────────────────────────────────────────────────────────────────────────── */

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ISS_A = 'https://sso.example.test/realms/acme';
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
const signedA = (header, payload) => {
  const input = `${b64(header)}.${b64(payload)}`;
  return `${input}.${sign('sha256', Buffer.from(input), rsa.privateKey).toString('base64url')}`;
};

/** The memory store with hooks before and after the inner rotate (it forwards the chosen id). */
function hookedStore(inner, { epoch = true } = {}) {
  const hooks = { beforeRotate: null, afterRotate: null };
  const calls = [];
  const store = {
    kind: inner.kind,
    shared: inner.shared,
    // S1u (ADR-065 §24): the read's options are passed through (a provisional session is read only by its own request).
    resolve: (id, options) => inner.resolve(id, options),
    createAnonymous: (options) => inner.createAnonymous(options),
    async rotate(previous, principal, options) {
      calls.push(['rotate', options?.id]);
      if (hooks.beforeRotate) await hooks.beforeRotate();
      const record = await inner.rotate(previous, principal, options);
      if (hooks.afterRotate) await hooks.afterRotate(record);
      return record;
    },
    async logout(id) {
      calls.push(['logout', id]);
      return inner.logout(id);
    },
    revokeUser: (userId) => inner.revokeUser(userId),
    purgeExpired: (at) => inner.purgeExpired(at),
    ...(epoch ? { revocationEpoch: (userId) => inner.revocationEpoch(userId) } : {}),
    // S1m (ADR-065 §18): the gate undoes an open with abandon.
    async abandon(id) {
      calls.push(['abandon', id]);
      return inner.abandon(id);
    },
    // ADR-065 §24 (M-OPEN): the gate's opens are provisional; the store's confirm is passed through.
    confirm: (id) => inner.confirm(id),
  };
  return { store, hooks, calls };
}

async function gateSetup(storeOptions) {
  const clock = { now: 1_900_000_000_000 };
  const lines = [];
  const fakeFetch = async () => new Response(JSON.stringify({ keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa-1' }] }), { status: 200 });
  const map = new Map();
  const inner = createMemorySessionStore({ map, now: () => clock.now });
  const { store, hooks, calls } = hookedStore(inner, storeOptions);
  const identity = createGatewayIdentity({
    config: parseIdentityConfig({ mode: 'gateway-jwt', issuer: ISS_A, authorizedParty: 'luxel-pilot', jwksUrl: 'https://sso.example.test/jwks', jwksMinRefreshSeconds: 1 }, { production: false }),
    store,
    principal: (c) => ({ userId: `u:${String(c.sub)}` }),
    logger: (level, event, fields) => lines.push({ level, event, ...fields }),
    fetch: fakeFetch,
    now: () => clock.now,
    establishLimiter: createRateLimiter({ capacity: 1000, refillPerSecond: 1000 }),
  });
  await identity.warm();
  const token = (extra = {}) => signedA({ alg: 'RS256', kid: 'rsa-1' }, { iss: ISS_A, sub: 'alice', aud: 'account', azp: 'luxel-pilot', iat: clock.now / 1000 - 5, exp: clock.now / 1000 + 300, ...extra });
  const req = (headers) => ({ headers, rawHeaders: Object.entries(headers).flat() });
  /** The sessions of `userId` the store holds now. */
  const sessionsOf = (userId) => [...map.values()].filter((row) => row.principal?.userId === userId).length;
  return { clock, inner, store, hooks, calls, identity, token, req, lines, sessionsOf };
}

test('S1k blocker 1: a revocation that lands before the store inserts the new session closes the open (401, no session); controls: no revocation, and one that ended before the open began', async () => {
  const control = await gateSetup();
  const ok = await control.identity.gate(control.req({ authorization: `Bearer ${control.token()}` }), { establish: true });
  assert.ok(ok.ok && ok.session && ok.setCookie, 'control: the open is admitted');
  assert.equal(control.sessionsOf('u:alice'), 1, 'control: one session of alice');

  const earlier = await gateSetup();
  await earlier.inner.revokeUser('u:alice');
  const after1 = await earlier.identity.gate(earlier.req({ authorization: `Bearer ${earlier.token()}` }), { establish: true });
  assert.ok(after1.ok && after1.session, 'control: a revocation that ended before the open began does not refuse it');

  const s = await gateSetup();
  // The revocation runs and completes while the open is in flight, before the record exists: it sees nothing to end.
  s.hooks.beforeRotate = async () => {
    s.hooks.beforeRotate = null;
    assert.equal(await s.inner.revokeUser('u:alice'), 0, 'the revocation found no session (the insert had not happened)');
  };
  const out = await s.identity.gate(s.req({ authorization: `Bearer ${s.token()}` }), { establish: true });
  assert.equal(out.ok, false, 'refused');
  assert.equal(out.status, 401);
  assert.equal(out.setCookie === undefined || /Max-Age=0/.test(out.setCookie), true, 'no session cookie');
  assert.equal(s.sessionsOf('u:alice'), 0, 'the session opened after the revocation is closed');
  assert.ok(s.lines.some((l) => l.reason === 'revoked-at-open'), 'logged as revoked at open');
});

test('S1k blocker 1 (design): gateway-jwt refuses a session store with no revocation counter at start; control: a store with one', async () => {
  await assert.rejects(gateSetup({ epoch: false }), /revocationEpoch/);
  await gateSetup({ epoch: true });
});

test('S1k blocker 2: a rotate that records the session and then rejects is undone by the id the gate chose (no session left); control: it is admitted', async () => {
  const control = await gateSetup();
  const ok = await control.identity.gate(control.req({ authorization: `Bearer ${control.token()}` }), { establish: true });
  assert.ok(ok.ok && ok.session);
  assert.equal(control.sessionsOf('u:alice'), 1, 'control: the session exists');

  const s = await gateSetup();
  s.hooks.afterRotate = async () => {
    throw new Error('the store recorded the open, then its answer was lost');
  };
  await assert.rejects(s.identity.gate(s.req({ authorization: `Bearer ${s.token()}` }), { establish: true }), /answer was lost/);
  assert.equal(s.sessionsOf('u:alice'), 0, 'the recorded session is closed');
  const chosen = s.calls.find(([op]) => op === 'rotate')?.[1];
  assert.ok(chosen, 'the gate chose the id before the call');
  assert.ok(s.calls.some(([op, id]) => op === 'abandon' && id === chosen), 'the undo targets the chosen id');
});

test('S1k major 5: a visitor cookie with a valid token pays the address budget for the sign-in (beforeOpen runs; refused: 429, nothing opened); control: a bound session does not pay', async () => {
  const s = await gateSetup();
  const visitor = await s.inner.createAnonymous();
  const cookie = `${SESSION_COOKIE}=${visitor.id}`;
  let paid = 0;
  const pays = async () => {
    paid++;
    return { ok: true };
  };
  const signedIn = await s.identity.gate(s.req({ cookie, authorization: `Bearer ${s.token()}` }), { establish: true, beforeOpen: pays });
  assert.ok(signedIn.ok && signedIn.session?.userId === 'u:alice', 'the visitor signs in');
  assert.equal(paid, 1, 'the visitor-to-signed-in open paid the address budget');
  // S1u (ADR-065 §24): the next request comes after the response that delivered the session, which the response gate
  // confirmed before that response left (a provisional session exists for its own request only).
  assert.equal(await signedIn.open.confirm(), 'confirmed', 'the session was delivered');

  // Control: the signed-in session, bound to the token, opens nothing and pays nothing.
  const bound = `${SESSION_COOKIE}=${signedIn.session.id}`;
  const again = await s.identity.gate(s.req({ cookie: bound, authorization: `Bearer ${s.token()}` }), { establish: true, beforeOpen: pays });
  assert.ok(again.ok && again.session?.id === signedIn.session.id);
  assert.equal(paid, 1, 'control: no open, no payment');

  // An exhausted budget refuses the visitor's sign-in before any store work.
  const t = await gateSetup();
  const visitor2 = await t.inner.createAnonymous();
  const refused = await t.identity.gate(t.req({ cookie: `${SESSION_COOKIE}=${visitor2.id}`, authorization: `Bearer ${t.token()}` }), { establish: true, beforeOpen: async () => ({ ok: false, retryAfterMs: 1000 }) });
  assert.deepEqual(refused, { ok: false, status: 429, retryAfterMs: 1000 });
  assert.equal(t.calls.filter(([op]) => op === 'rotate').length, 0, 'nothing opened');
});

test('S1k blocker 4 (gate): identity headers without a token give no session of any kind (noSession), with or without a visitor cookie; control: the visitor session is handed on', async () => {
  const s = await gateSetup();
  const visitor = await s.inner.createAnonymous();
  const cookie = `${SESSION_COOKIE}=${visitor.id}`;
  const control = await s.identity.gate(s.req({ cookie }), { establish: true });
  assert.ok(control.ok && control.session?.id === visitor.id && !control.noSession, 'control');
  for (const headers of [{ 'x-user-id': 'alice' }, { 'x-actor': 'alice', cookie }, { 'x-user-email': 'alice@example.test', cookie }]) {
    const out = await s.identity.gate(s.req(headers), { establish: true });
    assert.deepEqual({ ok: out.ok, session: out.session, noSession: out.noSession }, { ok: true, session: null, noSession: true }, JSON.stringify(Object.keys(headers)));
  }
});

/* ── Part A: the gateway (visitor open; the rejection handler's log) ──────────────────────────── */

const viewKeys = parseViewKeys(`u1:${Buffer.alloc(32, 9).toString('base64')}`);
const MANIFEST = {
  vsa: PROTOCOL_VERSION,
  type: 'StaticManifest',
  manifestVersion: '1.0.0',
  viewId: 'pub',
  title: 'pub',
  requires: [{ name: 'zone.text', version: '^1.0.0' }],
  optional: [],
  trustDomain: 'app',
  dataClass: 'internal',
  zones: [{ zoneId: 'result', kind: 'status' }],
  events: [],
  addresses: ['result'],
};
const LEAKED = signedA({ alg: 'RS256', kid: 'rsa-1' }, { iss: ISS_A, sub: 'leaky', exp: 4_000_000_000 });
const g = { startThrows: false, ignoresId: false, loadThrows: false, started: [], ended: [], lines: [] };
const reset = () => Object.assign(g, { startThrows: false, ignoresId: false, loadThrows: false, started: [], ended: [], lines: [] });
let serial = 0;
const gateway = createGateway({
  views: [
    {
      viewId: 'pub',
      public: true,
      async load() {
        // A handler that propagates a backend error quoting its Authorization value, and the signature alone.
        if (g.loadThrows) throw new Error(`upstream said 401 to Authorization: Bearer ${LEAKED} (signature ${LEAKED.split('.')[2]})`);
        return { stateVersion: 1, zones: { result: { text: 'hello' } } };
      },
      async handleEvent() {
        return { ok: true, stateVersion: 1, ops: [], replayed: false };
      },
    },
  ],
  manifests: () => MANIFEST,
  resolveSession: () => null,
  startSession: async (options) => {
    const id = g.ignoresId ? String(++serial).padStart(43, 'w') : options?.id;
    g.started.push(id);
    if (g.startThrows) throw new Error('the backend recorded the open, then the connection dropped');
    return { session: { id, userId: null, csrfToken: `csrf-${id}` }, setCookie: `sid=${id}; Path=/; HttpOnly` };
  },
  endSession: async (session) => {
    g.ended.push(session.id);
    return 'sid=; Max-Age=0';
  },
  sessionLive: async () => true,
  sessionsFrozen: () => false,
  // ADR-065 §24 (M-OPEN): a visitor open under the identity hooks is provisional and confirmed when delivered.
  confirmSession: async () => true,
  viewKeys,
  viewTokenTtlMs: 900_000,
  buildId: () => 'build-pub',
  rateLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  sessionStartLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  publicRateLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  logger: (level, message, fields) => g.lines.push(JSON.stringify({ level, message, ...fields })),
});

let gwServer;
let gwOrigin;
before(async () => {
  gwServer = createServer((req, res) => {
    // As luxel-host does: the request's credential values are log secrets while it is handled.
    const auth = req.headers.authorization ?? '';
    withLogSecrets([auth, auth.replace(/^Bearer\s+/i, '')], () => {
      if (!gateway.handle(req, res)) res.writeHead(599).end('not mine');
    });
  });
  await new Promise((d) => gwServer.listen(0, '127.0.0.1', d));
  gwOrigin = `http://127.0.0.1:${gwServer.address().port}`;
});
after(() => {
  gwServer.closeAllConnections();
  gwServer.close();
});
const meta = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
const vreq = () => ({ headers: {}, rawHeaders: [], socket: { remoteAddress: '203.0.113.9' } });

test('S1k blocker 2 (gateway): a visitor open that the store records and then rejects is closed by the id chosen before the call; control: it is admitted and nothing is closed', async () => {
  reset();
  g.startThrows = true;
  await assert.rejects(gateway.pageSession(undefined, ['pub'], null, undefined, vreq()), /connection dropped/);
  assert.equal(g.started.length, 1);
  assert.deepEqual(g.ended, g.started, 'the recorded open is closed by its chosen id');

  reset();
  const control = await gateway.pageSession(undefined, ['pub'], null, undefined, vreq());
  assert.ok(control?.session?.id, 'control: a visitor session');
  assert.deepEqual(g.ended, [], 'control: nothing closed');
  assert.equal(control.session.id, g.started[0], 'control: the session has the chosen id');

  // A starter that does not honour the chosen id (under the identity hooks): its session is closed, 503.
  reset();
  g.ignoresId = true;
  const out = await gateway.pageSession(undefined, ['pub'], null, undefined, vreq());
  assert.ok(!out?.session, 'no session handed on');
  // S1l (ADR-065 §17): the chosen id is closed too; the session opened under another id is among the closed ones.
  assert.ok(g.ended.includes(g.started[0]), 'the session it opened under another id is closed');
  reset();
});

test('S1k blocker 3 (gateway): the rejection handler logs no token and no token segment (the request carries it); control: the failure is logged', async () => {
  reset();
  g.loadThrows = true;
  const answer = await send(gwOrigin, '/_luxel/view/pub', { headers: { ...meta, Authorization: `Bearer ${LEAKED}` } });
  assert.equal(answer.status, 500);
  const failure = g.lines.filter((l) => l.includes('luxel.failure'));
  assert.equal(failure.length, 1, `control: the failure is logged (${g.lines.join(' | ')})`);
  assert.ok(failure[0].includes('"error":"uncoded"') && !failure[0].includes('upstream said 401'), `control: the code, not the message: ${failure[0]}`);
  for (const line of g.lines) {
    assert.ok(!line.includes(LEAKED), 'no token');
    for (const part of LEAKED.split('.')) assert.ok(!line.includes(part), `no token segment: ${line}`);
  }
  reset();
});

test('S1k blocker 3 (jsonLogger): a line written while a request is handled has its secrets replaced; control: other text is kept', () => {
  const written = [];
  const original = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk) => {
    written.push(String(chunk));
    return true;
  };
  try {
    const opaque = 'opaque-gateway-token-0123456789abcdef';
    withLogSecrets([opaque], () => jsonLogger('error', 'luxel.test', { error: `backend said no to ${opaque} and to ${LEAKED}` }));
  } finally {
    process.stderr.write = original;
  }
  assert.equal(written.length, 1);
  assert.ok(!written[0].includes('opaque-gateway-token'), 'the request secret');
  assert.ok(!written[0].includes(LEAKED.split('.')[2]), 'the JWT (outside the request secrets too)');
  assert.ok(written[0].includes('"msg":"luxel.log.invalid"') && written[0].includes('"dropped":1'), `control: the line is written, its field counted: ${written[0]}`);
});

/* ── Part B: luxel-host on the fixture app ─────────────────────────────────────────────────────── */

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-gateway-s1k');
const ISS = 'https://sso.example.test/realms/s1k';
const SECRET = 'test-backend-secret-0123456789abcdef-s1k-0123456789';
const keys = makeKeys();
const issued = new Set();
const now = () => Math.floor(Date.now() / 1000);
function token(sub) {
  const t = signJwt({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1' }, { iss: ISS, sub, aud: 'account', azp: 'luxel-pilot', iat: now() - 5, exp: now() + 300, name: `Name of ${sub}` }, keys.rsa.privateKey);
  issued.add(t);
  return t;
}

const BINDINGS = `
import { createRateLimiter } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
// Stage S1-A: the bundled memory store (identity-kit, startMemorySessionBackend); a delegated one is refused (LUXEL-M002).
export const sessionStore = globalThis[Symbol.for('luxel.test.kit.stores')].get(process.env.LUXEL_TEST_SESSION_BACKEND);
export const identityPrincipal = (claims) => ({ userId: 'kc-' + claims.sub, roles: ['user'], displayName: String(claims.name ?? '') });
export const rateLimiter = createRateLimiter({ capacity: 100000, refillPerSecond: 100000 });
export const eventStore = createMemoryEventStore();
export const formatMoney = (cents) => String(cents);
export const scopes = { contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids) };
`;
// A public screen backed by a session (a visitor's), and a private one whose handlers fail quoting the token.
const NOTICE = `import { anyone, screen, text } from '@luxel-framework/server/screen';
import { Text, View } from '@luxel-framework/ui';
const s = screen({ state: { line: text() } });
export default s.define({
  load: s.load(anyone(), async (ctx) => ctx.snapshot(1, { line: 'Welcome' })),
  view: ({ state }) => (
    <View title="Notice" dataClass="public">
      <Text id="line" bind={state.line} />
    </View>
  ),
});
`;
const BOOM = `import { allow, input, screen, text } from '@luxel-framework/server/screen';
import { Action, Field, Stack, Status, Text, View } from '@luxel-framework/ui';
import login from './login.screen.js';
const s = screen({ state: { line: text() } });
// A backend error that quotes the Authorization value it was sent, and the signature alone.
const leak = (ctx: { session: { identity?: { token: string } } }) => {
  const t = ctx.session.identity?.token ?? 'no-identity';
  return new Error('upstream refused Authorization: Bearer ' + t + ' (signature ' + String(t.split('.')[2]) + ')');
};
export default s.define({ subject: 'none',
  route: { loginView: login },
  lockScope: 'user',
  load: s.load(allow(['user']), async (ctx) => {
    if (ctx.session.userId.startsWith('kc-boom-load')) throw leak(ctx);
    return ctx.snapshot(1, { line: 'ok' });
  }),
  events: {
    go: s.event({ target: 'own', policy: allow(['user']), inputs: { note: input({ maxLength: 40, required: true }) } }, async (_input, ctx) => {
      throw leak(ctx);
    }),
  },
  view: ({ state, events }) => (
    <View title="Boom" dataClass="internal">
      <Text id="line" bind={state.line} />
      <Stack as="form">
        <Field for={events.go.inputs.note} label="Note" />
        <Action id="go" event={events.go} status="result">Go</Action>
        <Status id="result" />
      </Stack>
    </View>
  ),
});
`;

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
let baseConfig;
let jwks;
let backend;
let boomManifest;
const env = {};
const hosts = [];
async function hostWith(name, extra = {}) {
  const file = join(app, `luxel.config.${name}.json`);
  writeFileSync(file, JSON.stringify({ ...baseConfig, ...extra, identity: { ...baseConfig.identity, jwksUrl: jwks.url, jwksMinRefreshSeconds: 1 } }));
  const started = await startHost(file, 0);
  hosts.push(started);
  return `http://127.0.0.1:${started.port}`;
}
let origin;
let streamed;

before(async () => {
  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_TEST_SESSION_BACKEND', 'LUXEL_TEST_SESSION_SECRET', 'LUXEL_ENV', 'LUXEL_STREAM']) env[key] = process.env[key];
  process.env.LUXEL_VIEW_KEYS = `s1k:${Buffer.alloc(32, 5).toString('base64')}`;
  delete process.env.LUXEL_GATEWAY_LOG;
  delete process.env.LUXEL_ENV;
  delete process.env.LUXEL_STREAM;
  jwks = await startJwksServer([jwk(keys.rsa.publicKey, 'rsa-1')]);
  backend = await startMemorySessionBackend();
  process.env.LUXEL_TEST_SESSION_BACKEND = backend.url;
  process.env.LUXEL_TEST_SESSION_SECRET = SECRET;
  mkdirSync(TMP, { recursive: true });
  app = mkdtempSync(join(TMP, 'app-'));
  cpSync(FIXTURE, app, { recursive: true });
  const configTs = join(app, 'luxel.config.ts');
  const identityTs = `identity: { mode: 'gateway-jwt', issuer: '${ISS}', audience: 'account', authorizedParty: 'luxel-pilot', jwksUrl: 'http://127.0.0.1:9/jwks' },`;
  writeFileSync(configTs, readFileSync(configTs, 'utf8').replace("  home: '/dom/contacts',", `  home: '/dom/contacts',\n  ${identityTs}`));
  writeFileSync(join(app, 'server', 'bindings.mjs'), BINDINGS);
  writeFileSync(join(app, 'src', 'screens', 'notice.screen.tsx'), NOTICE);
  writeFileSync(join(app, 'src', 'screens', 'boom.screen.tsx'), BOOM);
  const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: app, encoding: 'utf8' });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  baseConfig = JSON.parse(readFileSync(join(app, 'luxel.config.json'), 'utf8'));
  boomManifest = JSON.parse(readFileSync(join(app, baseConfig.views.boom.manifest), 'utf8'));
  process.stdout.write = capture('out');
  process.stderr.write = capture('err');
  origin = await hostWith('main');
  // Stage S1-A: a gateway-jwt host that streams does not start (LUXEL-M001); its case is deferred to S1-B (below).
});
after(async () => {
  process.stdout.write = original.out;
  process.stderr.write = original.err;
  for (const h of hosts) await h.close();
  await jwks?.close();
  await backend?.close();
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(TMP, { recursive: true, force: true });
});

const api = (o) => ({ Origin: o, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' });
const nav = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
const FORGED = { 'X-User-Id': 'alice', 'X-User-Email': 'alice@example.test', 'X-Actor': 'alice' };

test('S1k blocker 4 (host): identity headers without a token: a session-backed public view is refused (401) on its page and its state, and nothing is opened; control: without them, a visitor session', async () => {
  const opened = () => backend.openedAny().length;
  // Control: the public view, no headers: served with a visitor session.
  const before0 = opened();
  const controlPage = await send(origin, '/dom/notice', { headers: nav });
  assert.equal(controlPage.status, 200, `control page: ${controlPage.status} ${controlPage.text.slice(0, 120)} ${logs.slice(-3).join(' | ')}`);
  const visitor = sessionCookieOf(controlPage);
  assert.ok(visitor, 'control: a visitor cookie');
  assert.equal(opened(), before0 + 1, 'control: one visitor session opened');
  const controlState = await send(origin, '/_luxel/view/notice', { headers: { ...api(origin), Cookie: visitor } });
  assert.equal(controlState.status, 200, 'control: the state with the visitor session');

  for (const [name, path, headers] of [
    ['page', '/dom/notice', nav],
    ['state', '/_luxel/view/notice', api(origin)],
    ['page with a visitor cookie', '/dom/notice', { ...nav, Cookie: visitor }],
    ['state with a visitor cookie', '/_luxel/view/notice', { ...api(origin), Cookie: visitor }],
  ]) {
    const before1 = opened();
    const answer = await send(origin, path, { headers: { ...headers, ...FORGED } });
    assert.equal(answer.status, 401, `${name}: ${answer.status} ${answer.text.slice(0, 120)}`);
    assert.equal(sessionCookieOf(answer), undefined, `${name}: no session cookie`);
    assert.equal(opened(), before1, `${name}: no session opened`);
    assert.ok(!answer.text.includes('Welcome'), `${name}: nothing of the view`);
    assert.equal(answer.headers['cache-control'], 'no-store', name);
  }
});

/** Every log line written since `from`: none holds an issued token or a segment of one. */
function assertNoToken(name, from) {
  const lines = logs.slice(from);
  for (const line of lines) {
    for (const t of issued) {
      assert.ok(!line.includes(t), `${name}: a token in ${line}`);
      for (const part of t.split('.')) assert.ok(!line.includes(part), `${name}: a token segment in ${line}`);
    }
  }
  return lines;
}

test('S1k blocker 3 (host), the streamed page: a handler error quoting the token reaches no log line; control: the failure is logged', { skip: DEFERRED.S1B }, async () => {
  streamed = await hostWith('streamed', { stream: true });
  const name = 'streamed page';
  const from = logs.length;
  const answer = await send(streamed, '/dom/boom', { headers: { ...nav, Authorization: `Bearer ${token(`boom-load-${name.length}`)}` } });
  assert.ok(answer.status >= 500 || answer.text.length > 0, `${name}: answered`);
  await new Promise((d) => setTimeout(d, 50));
  const lines = assertNoToken(name, from);
  assert.ok(lines.some((l) => l.includes('"level":"error"') && l.includes('"error":"uncoded"')), `${name}: control, the failure is logged: ${lines.join(' | ')}`);
});

test('S1k blocker 3 (host): a handler error quoting the token reaches no log line: the page, the state, the event (the streamed page: deferred to S1-B, above); control: each failure is logged', async () => {
  for (const [name, o] of [['page', origin]]) {
    const from = logs.length;
    const answer = await send(o, '/dom/boom', { headers: { ...nav, Authorization: `Bearer ${token(`boom-load-${name.length}`)}` } });
    assert.ok(answer.status >= 500 || answer.text.length > 0, `${name}: answered`);
    await new Promise((d) => setTimeout(d, 50));
    const lines = assertNoToken(name, from);
    assert.ok(lines.some((l) => l.includes('"level":"error"') && l.includes('"error":"uncoded"')), `${name}: control, the failure is logged: ${lines.join(' | ')}`);
  }
  {
    const from = logs.length;
    const t = token('boom-load-state');
    const page = await send(origin, '/dom/contacts', { headers: { ...nav, Authorization: `Bearer ${t}` } });
    const cookie = sessionCookieOf(page);
    assert.ok(cookie, 'a signed-in session');
    const answer = await send(origin, '/_luxel/view/boom', { headers: { ...api(origin), Authorization: `Bearer ${t}`, Cookie: cookie } });
    assert.equal(answer.status, 500, `state: ${answer.status}`);
    const lines = assertNoToken('state', from);
    assert.ok(lines.some((l) => l.includes('"level":"error"') && l.includes('"error":"uncoded"')), `state: control, the failure is logged: ${lines.join(' | ')}`);
  }
  {
    const t = token('boom-event');
    const page = await send(origin, '/dom/boom', { headers: { ...nav, Authorization: `Bearer ${t}` } });
    assert.equal(page.status, 200, `event: the page loads (${page.status}) ${logs.slice(-3).join(' | ')}`);
    const cookie = sessionCookieOf(page);
    const state = await send(origin, '/_luxel/view/boom', { headers: { ...api(origin), Authorization: `Bearer ${t}`, Cookie: cookie } });
    assert.equal(state.status, 200);
    const view = JSON.parse(state.text);
    const from = logs.length;
    const body = encodeEventRequest(boomManifest, { event: 'go', eventId: randomUUID(), stateVersion: view.stateVersion, payload: { note: 'x' } });
    const answer = await send(origin, '/_luxel/event', { method: 'POST', body, headers: { ...api(origin), Authorization: `Bearer ${t}`, 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': state.headers['x-luxel-csrf'], Avt: view.viewToken } });
    assert.ok(answer.status >= 400, `event: refused (${answer.status})`);
    const lines = assertNoToken('event', from);
    assert.ok(lines.some((l) => l.includes('"level":"error"') && l.includes('"error":"uncoded"')), `event: control, the failure is logged: ${lines.join(' | ')}`);
  }
});
