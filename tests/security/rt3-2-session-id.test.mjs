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

test('a stored handler session ID renders in the page, state and event and is stable and distinct per session', async (t) => {
  const send = await host(t);
  const Cookie = await cookieFor('cookie-user');
  const headers = { Cookie };
  const loaded = await state(send, headers);
  const from = fixture.observed.length;
  const answer = await save(send, headers, loaded, 'id');
  assert.equal(answer.status, 200);
  assertCookieAbsent(answer, Cookie);
  const { line: id } = fixture.records.get('cookie-user');
  assert.match(id, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(answer.text.includes(id), 'the event returned the stored ID');
  assert.deepEqual(fixture.observed.slice(from), [['authorize', id], ['lock', id], ['event', id]]);

  for (const response of [await page(send, headers), await state(send, headers)]) {
    assert.equal(response.status, 200);
    assertCookieAbsent(response, Cookie);
    assert.ok(response.text.includes(id), 'the stored ID was rendered');
  }
  const again = await save(send, headers, await state(send, headers), 'id', 'rt3-2-event-again');
  assert.equal(again.status, 200);
  assert.equal(fixture.records.get('cookie-user').line, id, 'the same session keeps its ID');
  const other = { Cookie: await cookieFor('cookie-user') };
  assert.equal((await save(send, other, await state(send, other), 'id', 'rt3-2-event-other')).status, 200);
  assert.notEqual(fixture.records.get('cookie-user').line, id, 'another session of the same user has a distinct ID');
});

const derivedId = (cookie) => createHash('sha256').update('luxel.session-id.v1\0').update(readSessionCookie(cookie)).digest('base64url');

test('loads, object scopes and surface producers see the same derived ID', async (t) => {
  const send = await host(t);
  const user = 'callback-user';
  const Cookie = await cookieFor(user);
  const id = derivedId(Cookie);
  for (const read of [page, state]) {
    const answer = await read(send, { Cookie, 'X-Fixture-Answer': 'id' });
    assert.equal(answer.status, 200);
    assertCookieAbsent(answer, Cookie);
    assert.ok(answer.text.includes(id));
  }

  const surface = await send('/dom/helper', { headers: { ...nav, Cookie } });
  assert.equal(surface.status, 200);
  assert.ok(surface.text.includes('Helper'));
  assert.deepEqual(fixture.observed.at(-1), ['surface', id]);

  const { contactOps } = await import(pathToFileURL(join(app, 'server', 'contacts.mjs')).href);
  const contact = contactOps.add(user, { name: 'Scope control', email: 'control@example.test', addedAt: 0 });
  const contacts = JSON.parse(readFileSync(join(app, config.views.contacts.manifest), 'utf8'));
  const loaded = await send('/_luxel/view/contacts', { headers: { ...api, Cookie } });
  const removed = await event(send, { Cookie }, loaded, contacts, { event: 'contact.remove', eventId: 'rt3-2-scope-control', param: contact.id, payload: {} });
  assert.equal(removed.status, 200, 'the scope permits an owned contact');
  assert.deepEqual(fixture.observed.at(-1), ['scope', id]);
});

for (const [name, streaming, read, status] of [
  ['buffered page', false, page, 500],
  ['streamed page', true, page, 200],
  ['view state', false, state, 500],
]) {
  test(`${name} refuses data containing the incoming cookie`, async (t) => {
    const send = await host(t, { stream: streaming });
    const Cookie = await cookieFor('read-' + name);
    const ordinary = await read(send, { Cookie });
    assert.equal(ordinary.status, 200);
    assert.ok(ordinary.text.includes('ordinary'));
    const from = logs.length;
    const answer = await read(send, { Cookie, 'X-Fixture-Answer': 'raw' });
    assertRefused(answer, Cookie, status, from);
    if (streaming) assert.match(answer.text, /<p role="alert"[^>]*>Something went wrong/);
  });
}

for (const [mode, result] of [['raw', 'successful result'], ['reject', 'refusal'], ['principal', 'sign-in result']]) {
  test(`a ${result} containing the incoming cookie rolls back inside the event transaction`, async (t) => {
    const send = await host(t);
    const user = 'write-' + mode;
    const Cookie = await cookieFor(user);
    const headers = { Cookie };
    const control = await save(send, headers, await state(send, headers), 'ordinary', 'rt3-2-control-event');
    assert.equal(control.status, 200);
    assert.ok(control.text.includes('ordinary'));
    assertCookieAbsent(control, Cookie);
    const loaded = await state(send, headers);
    const before = structuredClone({ record: fixture.records.get(user), claims: bindings.eventStore.claims });
    for (let i = 0; i < 2; i += 1) {
      const from = logs.length;
      const calls = fixture.observed.length;
      const answer = await save(send, headers, loaded, mode);
      assertRefused(answer, Cookie, 500, from);
      assert.equal(JSON.parse(answer.text).r, 'retry');
      assert.equal(answer.headers['set-cookie'], undefined);
      assert.deepEqual({ record: fixture.records.get(user), claims: bindings.eventStore.claims }, before);
      assert.equal(fixture.observed.slice(calls).filter(([name]) => name === 'event').length, 1, 'the event ID can retry');
    }
  });
}

test('a replay refuses a cookie kept in an older event claim', async (t) => {
  const send = await host(t);
  const Cookie = await cookieFor('replay-user');
  const headers = { Cookie };
  const loaded = await state(send, headers);
  const slots = new Set(bindings.eventStore.claims.keys());
  const control = await save(send, headers, loaded, 'ordinary');
  assert.equal(control.status, 200);
  assert.equal((await save(send, headers, loaded, 'ordinary')).status, 200);
  const [, claim] = [...bindings.eventStore.claims].find(([key]) => !slots.has(key));
  const change = claim.result.changes.find((entry) => entry.kind === 'set');
  change.value = readSessionCookie(Cookie);

  const calls = fixture.observed.filter(([name]) => name === 'event').length;
  const from = logs.length;
  const refused = await save(send, headers, loaded, 'ordinary');
  assertRefused(refused, Cookie, 500, from);
  assert.equal(JSON.parse(refused.text).r, 'refresh');
  assert.equal(fixture.observed.filter(([name]) => name === 'event').length, calls, 'the replay did not run the handler');
});

test('the standalone gateway screens app-supplied headers at send time', async (t) => {
  captureLogs(t);
  const Cookie = await cookieFor('handwritten-user');
  const gateway = createGateway({
    views: [{
      viewId,
      async load() { return { stateVersion: 1, zones: { line: { text: 'ordinary' } } }; },
      async handleEvent(_session, event) {
        return {
          ok: true, stateVersion: 2, replayed: false, ops: [],
          setCookies: ['prefs=compact', ...(event.payload.mode === 'raw' ? [`echo=${readSessionCookie(Cookie)}`] : [])],
        };
      },
    }],
    manifests: () => manifest,
    resolveSession: storeSessions(bindings.sessionStore).resolveSession,
    viewKeys: [{ kid: 'rt3', secret: Buffer.alloc(32, 7) }],
  });
  const send = inMemoryHttp(createServer(gateway.handle));
  const loaded = await state(send, { Cookie });
  const control = await save(send, { Cookie }, loaded, 'ordinary');
  assert.equal(control.status, 200);
  assert.deepEqual(control.headers['set-cookie'], ['prefs=compact']);
  const from = logs.length;
  const refused = await save(send, { Cookie }, loaded, 'raw');
  assertRefused(refused, Cookie, 500, from);
  assert.equal(JSON.parse(refused.text).r, 'refresh');
  assert.deepEqual(refused.headers['set-cookie'], ['prefs=compact']);
});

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

test('a first anonymous gateway-jwt visit without a cookie serves the public page', async (t) => {
  const { send } = await jwtHost(t);
  fixture.cookiesToEcho.set(null, 'first visit');
  t.after(() => fixture.cookiesToEcho.delete(null));
  const from = logs.length;
  const answer = await publicPage(send);
  assert.equal(answer.status, 200);
  assert.match(answer.text, /<p data-zone="line"[^>]*>first visit<\/p>/);
  const Cookie = sessionCookieOf(answer);
  assert.ok(Cookie);
  assert.equal((await bindings.sessionStore.resolve(readSessionCookie(Cookie)))?.principal, null);
  assert.equal(answer.text.includes(readSessionCookie(Cookie)), false);
  assert.equal(logs.slice(from).filter((line) => JSON.parse(line).msg === 'luxel.response.refused').length, 0);
});

test('a custom session ID under 16 characters does not cause a false refusal', async (t) => {
  const send = await host(t);
  const from = logs.length;
  const headers = { Cookie: shortCookie, 'X-Fixture-Answer': 'raw' };
  const answer = await page(send, headers);
  assert.equal(answer.status, 200);
  assert.match(answer.text, /<p data-zone="line"[^>]*>fifteen-char-id<\/p>/);
  const loaded = await state(send, headers);
  assert.equal(loaded.status, 200);
  assert.deepEqual(JSON.parse(loaded.text).zones.line, { text: shortId });
  const eventAnswer = await save(send, headers, loaded, 'raw');
  assert.equal(eventAnswer.status, 200);
  assert.equal(fixture.records.get('short-id-user').line, shortId);
  assert.equal(logs.slice(from).filter((line) => JSON.parse(line).msg === 'luxel.response.refused').length, 0);
});

test('a gateway-jwt visitor load gets the derived session ID', async (t) => {
  const { send } = await jwtHost(t);
  const first = await publicPage(send);
  assert.equal(first.status, 200);
  const Cookie = sessionCookieOf(first);
  assert.ok(Cookie);
  const answer = await publicState(send, { Cookie });
  assert.equal(answer.status, 200);
  assert.deepEqual(JSON.parse(answer.text).zones.line, { text: derivedId(Cookie) });
  assertCookieAbsent(answer, Cookie);
  assert.equal(first.text.includes(readSessionCookie(Cookie)), false);
});

test('a signed-in gateway-jwt handler gets the derived session ID and still refuses the verified JWT', async (t) => {
  const { send, token, Authorization } = await jwtHost(t);
  const first = await page(send, { Authorization });
  assert.equal(first.status, 200);
  const Cookie = sessionCookieOf(first);
  assert.ok(Cookie);
  const headers = { Authorization, Cookie };
  const id = derivedId(Cookie);
  const answer = await save(send, headers, await state(send, headers), 'id');
  assert.equal(answer.status, 200);
  assert.equal(fixture.records.get('jwt-user').line, id);
  assertCookieAbsent(answer, Cookie);
  assert.equal(answer.text.includes(id), true);
  assert.deepEqual(fixture.observed.slice(-3), [['authorize', id], ['lock', id], ['event', id]]);
  const refused = await save(send, headers, await state(send, headers), 'jwt', 'rt3-2-jwt-refused');
  assert.equal(refused.status, 500);
  assert.ok(!refused.text.includes(token));
  assert.equal(fixture.records.get('jwt-user').line, id, 'the JWT result rolled back');
});

test('a gateway-jwt surface producer gets the derived session ID', async (t) => {
  const { send, Authorization } = await jwtHost(t, 'surface');
  const first = await page(send, { Authorization });
  assert.equal(first.status, 200);
  const Cookie = sessionCookieOf(first);
  assert.ok(Cookie);
  const answer = await send('/dom/helper', { headers: { ...nav, Authorization, Cookie } });
  assert.equal(answer.status, 200);
  assert.deepEqual(fixture.observed.at(-1), ['surface', derivedId(Cookie)]);
  assertCookieAbsent(answer, Cookie);
});

for (const [name, user] of [['visitor', null], ['signed-in', 'jwt-read']]) {
  for (const [route, read] of [['page', publicPage], ['state', publicState]]) {
    test(`gateway-jwt refuses a ${name} ${route} containing the incoming cookie`, async (t) => {
      const { send, Authorization } = await jwtHost(t, 'read');
      const authHeaders = user === null ? {} : { Authorization };
      fixture.cookiesToEcho.set(user, 'ordinary');
      t.after(() => fixture.cookiesToEcho.delete(user));
      const first = await publicPage(send, authHeaders);
      assert.equal(first.status, 200);
      const Cookie = sessionCookieOf(first);
      assert.ok(Cookie);
      const headers = { ...authHeaders, Cookie };
      const control = await read(send, headers);
      assert.equal(control.status, 200);
      assert.equal(control.text.includes('ordinary'), true);
      assertCookieAbsent(control, Cookie);
      fixture.cookiesToEcho.set(user, readSessionCookie(Cookie));
      const from = logs.length;
      const answer = await read(send, headers);
      assertRefused(answer, Cookie, 500, from);
      if (route === 'page') assert.equal(answer.text, 'Internal Server Error');
      else assert.deepEqual(JSON.parse(answer.text), { e: 'INTERNAL', m: 'Error interno.', r: 'retry' });
    });
  }
}

test('gateway-jwt screens the incoming visitor cookie even when sign-in replaces its session', async (t) => {
  const { send, Authorization } = await jwtHost(t, 'rotate');
  const first = await publicPage(send);
  assert.equal(first.status, 200);
  const Cookie = sessionCookieOf(first);
  assert.ok(Cookie);
  fixture.cookiesToEcho.set('jwt-rotate', readSessionCookie(Cookie));
  t.after(() => fixture.cookiesToEcho.delete('jwt-rotate'));
  const from = logs.length;
  const answer = await publicPage(send, { Cookie, Authorization });
  assertRefused(answer, Cookie, 500, from);
  assert.equal(answer.headers['set-cookie'], undefined);
});

test('a gateway-jwt event result containing the incoming cookie rolls back', async (t) => {
  const { send, Authorization } = await jwtHost(t, 'write');
  const first = await page(send, { Authorization });
  assert.equal(first.status, 200);
  const Cookie = sessionCookieOf(first);
  assert.ok(Cookie);
  const headers = { Authorization, Cookie };
  const user = 'jwt-write';
  const control = await save(send, headers, await state(send, headers), 'ordinary', 'rt3-2-jwt-write-control');
  assert.equal(control.status, 200);
  assertCookieAbsent(control, Cookie);
  const loaded = await state(send, headers);
  assert.deepEqual(JSON.parse(loaded.text).zones.line, { text: 'ordinary' });
  const before = structuredClone({ record: fixture.records.get(user), claims: bindings.eventStore.claims });
  fixture.cookiesToEcho.set(user, readSessionCookie(Cookie));
  t.after(() => fixture.cookiesToEcho.delete(user));
  for (let i = 0; i < 2; i += 1) {
    const from = logs.length;
    const calls = fixture.observed.length;
    const answer = await save(send, headers, loaded, 'raw', 'rt3-2-jwt-write-refused');
    assertRefused(answer, Cookie, 500, from);
    assert.deepEqual(JSON.parse(answer.text), { e: 'INTERNAL', m: 'Error interno.', r: 'retry', w: 1000 });
    assert.equal(answer.headers['set-cookie'], undefined);
    assert.deepEqual({ record: fixture.records.get(user), claims: bindings.eventStore.claims }, before);
    assert.deepEqual(fixture.observed.slice(calls).map(([name]) => name), ['authorize', 'lock', 'event']);
  }
});
