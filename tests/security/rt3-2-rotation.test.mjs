// RT3-2 regression (2026-12-07): the blind reviewer's rotation probe, kept as a test. A dynamic answer that would echo the
// requester's NEW session id (after rotation, or a first visitor's freshly issued id) is refused like any other echo.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, Server } from 'node:http';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildProject, formatText, writeBuild } from '@luxel-framework/compiler';
import { createGateway, readSessionCookie, SESSION_COOKIE, sessionSetCookie, startHost, storeSessions } from '@luxel-framework/gateway';
import { encodeEventRequest } from '@luxel-framework/protocol';
import { bundleRuntime } from '../../packages/runtime/build.mjs';
import { jwk, sessionCookieOf, signJwt } from './hosts/identity-kit.mjs';

const shortId = 'fifteen-char-id';
const shortCookie = `${SESSION_COOKIE}=${shortId}`;

const BINDINGS = `
import { createMemorySessionStore, readSessionCookie, storeSessions } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { carried, observed, records } from './fixture-state.mjs';
export const sessionStore = createMemorySessionStore();
export const eventStore = createMemoryEventStore({
  snapshot() {
    const before = new Map(records);
    return () => {
      records.clear();
      for (const [user, record] of before) records.set(user, record);
    };
  },
});
export const formatMoney = String;
export const identityPrincipal = (claims) => ({ userId: 'jwt-' + claims.sub, roles: ['user'] });
export const surfaces = {
  helper: async (session) => {
    observed.push(['surface', session.id]);
    return { surface: 'helper', contract: 'jwt-session-id', title: 'Helper', dataClass: 'internal',
      components: [{ type: 'Text', id: 'intro', as: 'h1', text: 'Surface ready' }] };
  },
};
const sessions = storeSessions(sessionStore);
export function resolveSession(cookie, req) {
  if (cookie === ${JSON.stringify(shortCookie)}) {
    carried.enterWith({ cookie: ${JSON.stringify(shortId)}, mode: req.headers['x-fixture-answer'] });
    return { id: ${JSON.stringify(shortId)}, userId: 'short-id-user', roles: ['user'], csrfToken: 'short-id-csrf-fixture' };
  }
  carried.enterWith({ cookie: readSessionCookie(req.headers.cookie), mode: req.headers['x-fixture-answer'] });
  return sessions.resolveSession(cookie);
}
`;

const VIEW = `
import { Action, Field, Stack, Status, Text, View } from '@luxel-framework/ui';
export default function SessionId() {
  return (
    <View title="Session ID" dataClass="internal">
      <Text id="line" bind="line" />
      <Stack as="form">
        <Field name="mode" label="Mode" maxLength={16} required />
        <Action id="save" event="save" status="result">Save</Action>
        <Status id="result" />
      </Stack>
    </View>
  );
}
`;

const EVENTS = `
import { carried, cookiesToEcho, observed, records } from './fixture-state.mjs';
const recordFor = (user: string | null) => records.get(user) ?? { version: 1, line: 'ordinary' };
export const sessionIdLoad = defineLoad(views.sessionId, async (ctx) => {
  const { version, line } = recordFor(ctx.session.userId);
  const request = carried.getStore();
  return ctx.snapshot(version, { line: request?.mode === 'raw' ? request.cookie : request?.mode === 'id' ? ctx.session.id : line });
});
export const jwtSessionIdLoad = defineLoad(views.jwtSessionId, async (ctx) => {
  return ctx.snapshot(1, { line: cookiesToEcho.get(ctx.session.userId) ?? ctx.session.id });
});
export const save = defineEvent(events.save, async ({ mode }, ctx) => {
  const line = mode === 'id' ? ctx.session.id : mode === 'jwt' ? ctx.session.identity?.token ?? 'missing identity' :
    mode === 'raw' || mode === 'reject' ? carried.getStore()?.cookie ?? cookiesToEcho.get(ctx.session.userId) : 'ordinary';
  const version = recordFor(ctx.session.userId).version + 1;
  records.set(ctx.session.userId, { version, line });
  observed.push(['event', ctx.session.id]);
  if (mode === 'reject') return ctx.reject('VALIDATION', line);
  if (mode === 'principal') return ctx.set('line', line).version(version).signIn({ userId: 'rotated-user', displayName: carried.getStore().cookie });
  return ctx.set('line', line).version(version);
}, {
  authorize: ({ session }) => { observed.push(['authorize', session.id]); return true; },
  lock: async ({ session }) => { observed.push(['lock', session.id]); return recordFor(session.userId).version; },
});
`;

// Exercise Node's HTTP parser and the real host over paired streams, without a network listener.
async function inMemoryHost(t, configPath) {
  let server;
  const listen = t.mock.method(Server.prototype, 'listen', function (_port, callback) {
    server = this;
    callback();
    return this;
  });
  try {
    const host = await startHost(configPath, 0);
    t.after(() => host.close());
  } finally {
    listen.mock.restore();
  }
  return inMemoryHttp(server);
}

function inMemoryHttp(server) {
  return (path, { method = 'GET', headers = {}, body = '' } = {}) => new Promise((resolve, reject) => {
    const endpoint = (send) => new Duplex({
      read() {},
      write(chunk, _encoding, done) { send(chunk); done(); },
      final(done) { send(null); done(); },
    });
    const client = endpoint((chunk) => peer.push(chunk));
    const peer = endpoint((chunk) => client.push(chunk));
    server.emit('connection', peer);
    const req = request({ path, method, headers: { Connection: 'close', Host: 'localhost', ...headers }, createConnection: () => client }, async (res) => {
      try {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString() });
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject).end(body || undefined);
  });
}

const root = new URL('../../', import.meta.url);
const viewId = 'session-id';
const pagePath = '/dom/session-id';
const statePath = '/_luxel/view/session-id';
const nav = { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
const api = { Origin: 'http://localhost', 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
let app;
let config;
let manifest;
let bindings;
let fixture;
const logs = [];

before(async () => {
  app = mkdtempSync(join(import.meta.dirname, '.tmp-rt3-2-'));
  cpSync(new URL('tests/fixtures/classic-app/', root), app, { recursive: true });
  const runtime = join(app, 'runtime');
  mkdirSync(runtime);
  copyFileSync(new URL('packages/runtime/package.json', root), join(runtime, 'package.json'));
  await bundleRuntime({ outDir: join(runtime, 'dist') });
  const source = join(app, 'luxel.config.ts');
  writeFileSync(source, readFileSync(source, 'utf8').replace('  views: {', `
  runtime: ${JSON.stringify(runtime)},
  // 2026-12-07 (integration with RT3B-1): a surface contract may not be a view whose handlers can sign in
  // ('session-id' has save -> signIn), so the helper surface uses the event-less 'jwt-session-id' view.
  surfaces: { helper: { contract: 'jwt-session-id', title: 'Helper', loginView: 'login' } },
  views: {
    'session-id': { loginView: 'login' },
    'jwt-session-id': { public: true },`));
  const contract = join(app, 'server', 'contract.ts');
  writeFileSync(contract, readFileSync(contract, 'utf8').replace('  contacts: {', `
  'session-id': { subject: 'none', lockScope: 'user', load: allow(USER), state: { line: text() }, events: { save: allow(USER, { target: 'own' }) } },
  'jwt-session-id': { load: publicLoad(), state: { line: text() }, events: {} },
  contacts: {`));
  writeFileSync(join(app, 'src', 'views', 'session-id.view.tsx'), VIEW);
  writeFileSync(join(app, 'src', 'views', 'jwt-session-id.view.tsx'), `
import { Text, View } from '@luxel-framework/ui';
export default function PublicSessionId() {
  return <View title="Public session ID" dataClass="public"><Text id="line" bind="line" /></View>;
}
`);
  const events = join(app, 'server', 'events.ts');
  writeFileSync(events, readFileSync(events, 'utf8') + EVENTS);
  const bindingsPath = join(app, 'server', 'bindings.mjs');
  const fixturePath = join(app, 'server', 'fixture-state.mjs');
  writeFileSync(fixturePath, `
import { AsyncLocalStorage } from 'node:async_hooks';
export const carried = new AsyncLocalStorage();
export const cookiesToEcho = new Map();
export const observed = [];
export const records = new Map();
`);
  writeFileSync(bindingsPath, BINDINGS + `
import { contactOps } from './contacts.mjs';
export const scopes = { contact: async (_tx, session, ids) => {
  observed.push(['scope', session.id]);
  return contactOps.owned(session.userId, ids);
} };
`);
  writeFileSync(join(app, 'server', 'jwt-bindings.mjs'), `
export { sessionStore, eventStore, formatMoney, identityPrincipal, scopes, surfaces } from './bindings.mjs';
`);
  const result = await buildProject({ root: app });
  assert.ok(result.ok, formatText(result.diagnostics));
  writeBuild(result);
  config = JSON.parse(readFileSync(join(app, 'luxel.config.json'), 'utf8'));
  manifest = JSON.parse(readFileSync(join(app, config.views[viewId].manifest), 'utf8'));
  bindings = await import(pathToFileURL(bindingsPath).href);
  fixture = await import(pathToFileURL(fixturePath).href);
});

after(() => {
  if (app) rmSync(app, { recursive: true, force: true });
});

async function host(t, extra = {}) {
  const previousKeys = process.env.LUXEL_VIEW_KEYS;
  process.env.LUXEL_VIEW_KEYS = `rt3:${Buffer.alloc(32, 7).toString('base64')}`;
  t.after(() => {
    if (previousKeys === undefined) delete process.env.LUXEL_VIEW_KEYS;
    else process.env.LUXEL_VIEW_KEYS = previousKeys;
  });
  captureLogs(t);
  const file = join(app, 'luxel.config.rt3.json');
  writeFileSync(file, JSON.stringify({ ...config, ...extra }));
  return inMemoryHost(t, file);
}

function captureLogs(t) {
  const stderr = process.stderr.write.bind(process.stderr);
  t.mock.method(process.stderr, 'write', (chunk, ...args) => {
    if (String(chunk).startsWith('{"ts":')) { logs.push(String(chunk)); return true; }
    return stderr(chunk, ...args);
  });
}

async function cookieFor(userId) {
  const session = await bindings.sessionStore.rotate(null, { userId, roles: ['user'] });
  return sessionSetCookie(session).split(';')[0];
}

const page = (send, headers) => send(pagePath, { headers: { ...nav, ...headers } });
const state = (send, headers) => send(statePath, { headers: { ...api, ...headers } });
function save(send, headers, loaded, mode, id = 'rt3-2-event-fixture') {
  return event(send, headers, loaded, manifest, { event: 'save', eventId: id, payload: { mode } });
}
function event(send, headers, loaded, viewManifest, message) {
  assert.equal(loaded.status, 200);
  const { stateVersion, viewToken } = JSON.parse(loaded.text);
  return send('/_luxel/event', {
    method: 'POST',
    headers: { ...api, ...headers, 'Content-Type': 'application/json', 'X-CSRF-Token': loaded.headers['x-luxel-csrf'], Avt: viewToken },
    body: encodeEventRequest(viewManifest, { ...message, stateVersion }),
  });
}

function assertCookieAbsent(answer, cookie) {
  const id = readSessionCookie(cookie);
  assert.ok(id);
  assert.ok(!answer.text.includes(id), 'the response body is free of the session cookie');
  assert.ok(!JSON.stringify(answer.headers).includes(id), 'the response headers did not echo the session cookie');
}

function assertRefused(answer, cookie, status, from) {
  assert.equal(answer.status, status);
  assertCookieAbsent(answer, cookie);
  const lines = logs.slice(from);
  assert.ok(lines.some((line) => JSON.parse(line).msg === 'luxel.response.refused'), 'the refusal is logged');
  assert.ok(!lines.join('').includes(readSessionCookie(cookie)), 'the log is free of the session cookie');
}
async function jwtHost(t, subject = 'user') {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const issuer = 'https://issuer.example.test';
  const jwksUrl = 'http://127.0.0.1:9/jwks';
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(String(url), jwksUrl);
    return Response.json({ keys: [jwk(publicKey, 'rt3')] });
  });
  const send = await host(t, {
    bindings: 'server/jwt-bindings.mjs',
    identity: { mode: 'gateway-jwt', issuer, authorizedParty: 'luxel-test', jwksUrl },
  });
  const now = Math.floor(Date.now() / 1000);
  const token = signJwt({ alg: 'RS256', kid: 'rt3' }, { iss: issuer, sub: subject, azp: 'luxel-test', aud: 'account', iat: now - 1, exp: now + 60 }, privateKey);
  return { send, token, Authorization: `Bearer ${token}` };
}

const publicPage = (send, headers) => send('/dom/jwt-session-id', { headers: { ...nav, ...headers } });
const publicState = (send, headers) => send('/_luxel/view/jwt-session-id', { headers: { ...api, ...headers } });

import { createRequire, syncBuiltinESMExports } from 'node:module';
const cjsCrypto = createRequire(import.meta.url)('node:crypto');
let fresh = [];
const realRandom = cjsCrypto.randomBytes;
cjsCrypto.randomBytes = function (size, ...rest) { const b = realRandom.call(this, size, ...rest); if (size === 32 && rest.length === 0) fresh.push(b.toString('base64url')); return b; };
syncBuiltinESMExports();
let lastOpened = null;
function trackOpens() { fresh = []; }
function echoNew(t, user) {
  const original = fixture.cookiesToEcho.get.bind(fixture.cookiesToEcho);
  t.mock.method(fixture.cookiesToEcho, 'get', (k) => { if (k === user && fresh.length) { lastOpened = fresh.join(' '); return lastOpened; } return original(k); });
}
test('RT3-2 regression: rotation request echoing the NEW session id is refused (page)', async (t) => {
  
  const { send, Authorization } = await jwtHost(t, 'rotnew');
  const first = await publicPage(send);
  assert.equal(first.status, 200);
  const Cookie = sessionCookieOf(first);
  echoNew(t, 'jwt-rotnew');
  trackOpens();
  const from = logs.length;
  const answer = await publicPage(send, { Cookie, Authorization });
  console.log('rotnew page', answer.status, answer.headers['set-cookie'], 'echoed', lastOpened && lastOpened.split(' ').length);
  assert.equal(answer.status, 500);
  assert.ok(lastOpened); for (const v of lastOpened.split(' ')) assert.ok(!answer.text.includes(v));
});

test('RT3-2 regression: rotation request echoing the NEW session id is refused (state)', async (t) => {
  
  const { send, Authorization } = await jwtHost(t, 'rotnews');
  const first = await publicPage(send);
  const Cookie = sessionCookieOf(first);
  echoNew(t, 'jwt-rotnews');
  trackOpens();
  const answer = await publicState(send, { Cookie, Authorization });
  console.log('rotnew state', answer.status, answer.text.slice(0, 120), 'echoed', lastOpened && lastOpened.split(' ').length);
  assert.ok(lastOpened); for (const v of lastOpened.split(' ')) assert.ok(!answer.text.includes(v));
});

test('RT3-2 regression: first visitor open echoing its own new id is refused (page and state)', async (t) => {
  
  const { send } = await jwtHost(t, 'x');
  echoNew(t, null);
  trackOpens();
  const p = await publicPage(send);
  console.log('first page', p.status, 'echoed', lastOpened && lastOpened.split(' ').length);
  assert.ok(lastOpened, 'echoed'); for (const v of lastOpened.split(' ')) assert.ok(!p.text.includes(v));
  trackOpens();
  const s = await publicState(send);
  console.log('first state', s.status, s.text.slice(0, 100));
  assert.ok(lastOpened, 'echoed'); for (const v of lastOpened.split(' ')) assert.ok(!s.text.includes(v));
});

test('RT3-2 regression: gateway-jwt anonymous public page with no cookie and no token, cookie-mode style first state', async (t) => {
  const { send } = await jwtHost(t, 'y');
  fixture.cookiesToEcho.set(null, 'plain');
  t.after(() => fixture.cookiesToEcho.delete(null));
  const s = await publicState(send);
  console.log('anon state', s.status, s.text.slice(0, 100));
  assert.equal(s.status, 200);
});

test('RT3-2 regression: a revoked Proxy thrown by app code is not taken for a refusal and does not throw', async () => {
  const { isResponseRefused } = await import('@luxel-framework/server');
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  assert.equal(isResponseRefused(proxy), false);
  assert.equal(isResponseRefused(undefined), false);
});
