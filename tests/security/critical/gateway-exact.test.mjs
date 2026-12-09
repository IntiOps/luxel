// Sprint 11 (H-MUTATION, second pass): the gateway checks the first gateway mutation run left
// untested. Each refusal's whole answer (status, body, content type, headers) and its log line; the
// key of every rate-limit bucket (sessions and addresses never share one); the limits that apply
// only to anonymous sessions on public views; accountLimit at its boundary; the static form's
// adapter refusals, write events and parameters; what an adapter's mistakes log; a view resolved on
// demand; register/unregister; pageSession and viewState, which a host uses to fill pages.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, request } from 'node:http';
import { after, test } from 'node:test';
import { ACCOUNT_DELAY_MAX_MS, createGateway, STATIC_SESSION } from '../../../packages/gateway/dist/src/gateway.js';
import { createMemoryReplayGuard } from '../../../packages/gateway/dist/src/support.js';
import { mintViewToken, parseViewKeys, sessionBinding, verifyViewToken } from '../../../packages/gateway/dist/src/view-token.js';
import { PROTOCOL_VERSION } from '../../../packages/protocol/dist/src/index.js';

process.env.LUXEL_TRUST_PROXY = '127.0.0.1,::1';
const keys = parseViewKeys(`g1:${Buffer.alloc(32, 7).toString('base64')}`);
const EID = 'UYxlmyqh64e3Hycwz5NSjA';
const JSON_TYPE = 'application/json; charset=utf-8';
const UUID = /^r-[0-9a-f]{24}$/;
const redact = () => 'never logged';
const routeOf = (path) => (/^\/_luxel\/view\/[a-z][a-z0-9-]{0,62}$/.test(path) ? '/_luxel/view/:viewId' : path === '/_luxel/event' || path === '/_luxel/logout' ? path : 'unmatched');
const line = ({ path, session, eventId, code, ...rest }) => ({ ...rest, route: routeOf(path), ...(code === undefined ? {} : { code }) });
const hash = (label, value) => createHash('sha256').update(`${label}:${value}`).digest('base64url').slice(0, 22);

const baseZones = [
  { zoneId: 'amount', kind: 'input', input: { inputType: 'text', maxLength: 16, required: true } },
  { zoneId: 'go', kind: 'action', action: { event: 'acct.pay' } },
  { zoneId: 'result', kind: 'status' },
];
const manifest = (viewId, events, extraZones = []) => ({
  vsa: PROTOCOL_VERSION,
  type: 'StaticManifest',
  manifestVersion: '1.0.0',
  viewId,
  title: viewId,
  requires: [{ name: 'zone.text', version: '^1.0.0' }],
  optional: [],
  trustDomain: 'app',
  dataClass: 'internal',
  zones: [...baseZones, ...extraZones],
  events,
  addresses: ['amount', 'go', 'result', ...extraZones.map((z) => z.zoneId)],
});
const payEvent = { event: 'acct.pay', fields: [{ name: 'amount', type: 'text' }] };
const userZones = [
  { zoneId: 'username', kind: 'input', input: { inputType: 'text', maxLength: 64, required: true } },
  { zoneId: 'password', kind: 'input', input: { inputType: 'text', maxLength: 64, required: true } },
];
const MANIFESTS = {
  acct: manifest('acct', [payEvent]),
  pub: manifest('pub', [payEvent]),
  dyn: manifest('dyn', [payEvent]),
  login: manifest(
    'login',
    [
      { event: 'session.login', fields: [{ name: 'username', type: 'text' }, { name: 'password', type: 'text' }], read: true },
      { event: 'session.note', fields: [{ name: 'username', type: 'text' }, { name: 'password', type: 'text' }] },
      { event: 'session.pick', fields: [{ name: 'username', type: 'text' }, { name: 'password', type: 'text' }], read: true, param: true },
    ],
    userZones,
  ),
};
const SESSIONS = {
  alice: { id: 'a'.repeat(43), userId: 'u-alice', csrfToken: 'csrf-alice-0123456789' },
  bob: { id: 'c'.repeat(43), userId: 'u-bob', csrfToken: 'csrf-bob-0123456789' },
  anon: { id: 'b'.repeat(43), userId: null, csrfToken: 'csrf-anon-0123456789' },
};
let calls = [];
const answers = [];
const adapter = (viewId, extra = {}) => ({
  viewId,
  async load(session) {
    return { stateVersion: 3, zones: { result: { text: `hello ${session.userId ?? 'nobody'}` } } };
  },
  async handleEvent(session, event) {
    calls.push({ viewId, session, event });
    return answers.shift() ?? { ok: true, stateVersion: 4, ops: [{ op: 'set', zoneId: 'result', state: { text: 'done' } }], replayed: false };
  },
  ...extra,
});
/** A rate limiter that records every key and answers from `refuse(key)` (null: allowed). */
const recorder = (refuse = () => null) => {
  const keys = [];
  return {
    keys,
    take: async (key) => {
      keys.push(key);
      const ms = refuse(key);
      return ms === null ? { ok: true } : { ok: false, retryAfterMs: ms };
    },
  };
};
const open = () => recorder();
const clock = 1_800_000_000_000;
let logs = [];
let starts = 0;
let signedIn = [];
let ended = [];
const gw = (options = {}) =>
  createGateway({
    views: [adapter('acct'), adapter('pub', { public: true }), adapter('login', { public: true })],
    manifests: (id) => MANIFESTS[id],
    resolveSession: (cookie) => {
      const name = /sid=(\w+)/.exec(cookie ?? '')?.[1];
      return name ? (SESSIONS[name] ?? null) : null;
    },
    startSession: () => {
      starts += 1;
      return { session: SESSIONS.anon, setCookie: 'sid=anon; Path=/' };
    },
    viewKeys: keys,
    viewTokenTtlMs: 900_000,
    buildId: (id) => `build-${id}`,
    maxEventBytes: 400,
    rateLimiter: open(),
    anonymousRateLimiter: open(),
    sessionStartLimiter: open(),
    publicRateLimiter: open(),
    signIn: async (previous, principal) => {
      signedIn.push({ previous, principal });
      return 'sid=new; Path=/; HttpOnly';
    },
    endSession: async (session) => {
      ended.push(session);
      return 'sid=; Max-Age=0';
    },
    staticViews: (id) => (id === 'login' ? { identity: 'username' } : undefined),
    replayGuard: createMemoryReplayGuard(),
    logger: (...line) => logs.push(line),
    now: () => clock,
    ...options,
  });

const servers = [];
after(() => {
  for (const s of servers) {
    s.closeAllConnections();
    s.close();
  }
});
async function serve(gateway) {
  const s = createServer((req, res) => {
    if (!gateway.handle(req, res)) res.writeHead(599).end('not mine');
  });
  servers.push(s);
  await new Promise((d) => s.listen(0, '127.0.0.1', d));
  return `http://127.0.0.1:${s.address().port}`;
}

const meta = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
/** Raw HTTP with exactly the headers given (null removes one). */
function call(o, path, { method = 'GET', headers = {}, body } = {}) {
  const h = { ...headers };
  for (const k of Object.keys(h)) if (h[k] === null) delete h[k];
  const url = new URL(`${o}${path}`);
  return new Promise((resolve, reject) => {
    const r = request({ host: url.hostname, port: url.port, path: `${url.pathname}${url.search}`, method, headers: h }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {}
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) for (const x of [v].flat()) headers.append(k, String(x));
        resolve({ status: res.statusCode, json, text, headers });
      });
    });
    r.on('error', reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
}
const tokenFor = (session, view, issuedAt = clock) => mintViewToken(keys, { viewId: view, buildId: `build-${view}`, sessionBinding: sessionBinding(session.id), issuedAt, expiresAt: issuedAt + 900_000 });
const state = (o, view, { who, from = '192.0.2.1', headers = {} } = {}) => call(o, `/_luxel/view/${view}`, { headers: { ...meta, 'X-Forwarded-For': from, ...(who ? { Cookie: `sid=${who}` } : {}), ...headers } });
function event(o, body, { who = 'alice', token, from = '192.0.2.1', headers = {}, path = '/_luxel/event' } = {}) {
  const session = SESSIONS[who];
  return call(o, path, {
    method: 'POST',
    headers: { ...meta, Origin: o, 'Content-Type': 'application/json', 'X-Forwarded-For': from, ...(session ? { Cookie: `sid=${who}`, 'X-CSRF-Token': session.csrfToken } : {}), Avt: token ?? (session ? tokenFor(session, body[1]) : 'x'.repeat(20)), ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}
const pay = (view = 'acct') => [PROTOCOL_VERSION, view, 0, EID, 3, ['10']];
let nextAddress = 0;
async function staticSend(o, { body, from = `198.51.100.${(nextAddress++ % 250) + 1}`, headers = {}, token } = {}) {
  const t = token ?? (await state(o, 'login', { from })).json.viewToken;
  return call(o, '/_luxel/event', {
    method: 'POST',
    headers: { ...meta, Origin: o, 'Content-Type': 'application/json', Avt: t, 'X-Forwarded-For': from, ...headers },
    body: JSON.stringify(body ?? [PROTOCOL_VERSION, 'login', 0, 0, ['demo', 'pw']]),
  });
}
const lastLog = () => logs.at(-1);
const failures = () => logs.filter(([, msg]) => msg === 'luxel.failure').map(([level, , f]) => ({ level, error: f.error, uuid: UUID.test(f.reqId), route: f.route }));
const INTERNAL = { e: 'INTERNAL', m: 'Error interno.', r: 'retry', w: 1000 };

test('every refusal: whole body, JSON content type, headers, and a warn log line with its fields', async () => {
  const o = await serve(gw({ views: [adapter('acct'), adapter('pub', { public: true }), adapter('login', { public: true }), adapter('orphan'), adapter('lonely', { public: true })], staticViews: (id) => (id === 'login' || id === 'lonely' ? { identity: 'username' } : undefined) }));
  const ali = redact(sessionBinding(SESSIONS.alice.id));
  const VALIDATION = (m) => ({ e: 'VALIDATION', m, r: 'none' });
  const ORIGIN = { e: 'FORBIDDEN', m: 'Origen no permitido.', r: 'none' };
  const NO_SESSION = { e: 'UNAUTHENTICATED', m: 'Sesión no válida.', r: 'none' };
  const NO_VIEW = { e: 'NOT_FOUND', m: 'Vista no encontrada.', r: 'none' };
  const NOT_FOUND = { e: 'NOT_FOUND', m: 'No encontrado.', r: 'none' };
  const VERSION = { e: 'INCOMPATIBLE', m: `Versión de protocolo 0.8.1 no soportada (gateway ${PROTOCOL_VERSION}).`, r: 'full-sync' };
  const LEGACY_HEADER = { e: 'INCOMPATIBLE', m: 'Cabecera de contexto obsoleta. Vuelve a cargar la página.', r: 'full-sync' };
  const FORM_INVALID = { e: 'TOKEN_INVALID', m: 'Token de formulario inválido.', r: 'refresh' };
  const cases = [
    // [name, run, status, body, path, log fields beyond reqId/path/status/ms, headers]
    ['state: POST', () => call(o, '/_luxel/view/acct', { method: 'POST' }), 405, VALIDATION('Método no permitido.'), '/_luxel/view/acct', { code: 'VALIDATION' }, { allow: 'GET' }],
    ['state: cross-site', () => state(o, 'acct', { who: 'alice', headers: { 'Sec-Fetch-Site': 'cross-site' } }), 403, ORIGIN, '/_luxel/view/acct', { code: 'FORBIDDEN' }],
    ['state: no session', () => state(o, 'acct'), 401, NO_SESSION, '/_luxel/view/acct', { code: 'UNAUTHENTICATED' }],
    ['state: unknown view', () => state(o, 'nope', { who: 'alice' }), 404, NO_VIEW, '/_luxel/view/nope', { code: 'NOT_FOUND', session: ali }],
    ['state: a path past the view id', () => state(o, 'acct/x', { who: 'alice' }), 404, NOT_FOUND, '/_luxel/view/acct/x', { code: 'NOT_FOUND' }],
    ['state: a view path inside another path', () => call(o, '/_luxel/x/_luxel/view/acct', { headers: { ...meta, Cookie: 'sid=alice' } }), 404, NOT_FOUND, '/_luxel/x/_luxel/view/acct', { code: 'NOT_FOUND' }],
    ['event: GET', () => call(o, '/_luxel/event'), 405, VALIDATION('Método no permitido.'), '/_luxel/event', { code: 'VALIDATION' }, { allow: 'POST' }],
    ['event: a query string', () => event(o, pay(), { path: '/_luxel/event?t=1' }), 400, VALIDATION('Mensaje inválido (URL).'), '/_luxel/event', { code: 'VALIDATION' }],
    ['event: cross-site', () => event(o, pay(), { headers: { 'Sec-Fetch-Site': 'cross-site' } }), 403, ORIGIN, '/_luxel/event', { code: 'FORBIDDEN' }],
    ['event: text/plain', () => event(o, pay(), { headers: { 'Content-Type': 'text/plain' } }), 415, VALIDATION('Se espera application/json.'), '/_luxel/event', { code: 'VALIDATION' }],
    ['event: application/json last in another type', () => event(o, pay(), { headers: { 'Content-Type': 'text/plain; x=application/json' } }), 415, VALIDATION('Se espera application/json.'), '/_luxel/event', { code: 'VALIDATION' }],
    ['event: too large', () => event(o, JSON.stringify([...pay(), 'x'.repeat(500)])), 413, { e: 'PAYLOAD_TOO_LARGE', m: 'Solicitud demasiado grande.', r: 'none' }, '/_luxel/event', { code: 'PAYLOAD_TOO_LARGE' }, { connection: 'close' }],
    ['event: no session', () => event(o, pay(), { who: 'nobody', headers: { Cookie: 'sid=ghost', 'X-CSRF-Token': 'x' } }), 401, NO_SESSION, '/_luxel/event', { code: 'UNAUTHENTICATED' }],
    ['event: no CSRF', () => event(o, pay(), { headers: { 'X-CSRF-Token': null } }), 403, { e: 'FORBIDDEN', m: 'Token CSRF ausente o inválido.', r: 'none' }, '/_luxel/event', { code: 'FORBIDDEN', session: ali }],
    ['event: not JSON', () => event(o, '{'), 400, VALIDATION('Mensaje inválido ($).'), '/_luxel/event', { code: 'VALIDATION', session: ali }],
    ['event: another version', () => event(o, ['0.8.1', 'acct', 0, EID, 3, ['10']]), 400, VERSION, '/_luxel/event', { code: 'INCOMPATIBLE', session: ali }],
    ['event: the legacy header', () => event(o, pay(), { headers: { 'X-Luxel-View': 'x' } }), 400, LEGACY_HEADER, '/_luxel/event', { code: 'INCOMPATIBLE', session: ali }],
    ['event: unknown view', () => event(o, pay('nope'), { token: 'x'.repeat(20) }), 404, NO_VIEW, '/_luxel/event', { code: 'NOT_FOUND', session: ali }],
    ['event: a view without a manifest', () => event(o, pay('orphan'), { token: 'x'.repeat(20) }), 404, NO_VIEW, '/_luxel/event', { code: 'NOT_FOUND', session: ali }],
    ['event: a bad event id', () => event(o, [PROTOCOL_VERSION, 'acct', 0, 'bad', 3, ['10']]), 400, VALIDATION('Mensaje inválido ($[3]).'), '/_luxel/event', { code: 'VALIDATION', session: ali }],
    ['event: anonymous on a private view', () => event(o, pay(), { who: 'anon' }), 401, NO_SESSION, '/_luxel/event', { code: 'UNAUTHENTICATED', session: redact(sessionBinding(SESSIONS.anon.id)), eventId: EID }],
    ['event: a token of another view', () => event(o, pay(), { token: tokenFor(SESSIONS.alice, 'pub') }), 403, { e: 'TOKEN_INVALID', m: 'Token de vista inválido.', r: 'refresh' }, '/_luxel/event', { code: 'TOKEN_INVALID', session: ali, eventId: EID }],
    ['event: an expired token', () => event(o, pay(), { token: tokenFor(SESSIONS.alice, 'acct', clock - 900_000) }), 401, { e: 'TOKEN_EXPIRED', m: 'La vista caducó. Vuelve a cargarla.', r: 'refresh' }, '/_luxel/event', { code: 'TOKEN_EXPIRED', session: ali, eventId: EID }],
    ['static: no Fetch Metadata', () => staticSend(o, { headers: { 'Sec-Fetch-Site': null, 'Sec-Fetch-Mode': null, 'Sec-Fetch-Dest': null } }), 403, { e: 'FORBIDDEN', m: 'Este formulario necesita un navegador actual (Fetch Metadata). Actualízalo o usa otro navegador.', r: 'none' }, '/_luxel/event', { code: 'FORBIDDEN' }],
    ['static: another version', () => staticSend(o, { body: ['0.8.1', 'login', 0, 0, ['a', 'b']] }), 400, VERSION, '/_luxel/event', { code: 'INCOMPATIBLE' }],
    ['static: the legacy header', () => staticSend(o, { headers: { 'X-Luxel-View': 'x' } }), 400, LEGACY_HEADER, '/_luxel/event', { code: 'INCOMPATIBLE' }],
    ['static: a view without a manifest', () => staticSend(o, { body: [PROTOCOL_VERSION, 'lonely', 0, 0, ['a', 'b']], token: 'x'.repeat(20) }), 404, NO_VIEW, '/_luxel/event', { code: 'NOT_FOUND' }],
    ['static: an event id on a read', () => staticSend(o, { body: [PROTOCOL_VERSION, 'login', 0, EID, 0, ['a', 'b']] }), 400, VALIDATION('Mensaje inválido ($[3]).'), '/_luxel/event', { code: 'VALIDATION' }],
    ['static: no event id on a write', () => staticSend(o, { body: [PROTOCOL_VERSION, 'login', 1, 'bad', 0, ['a', 'b']] }), 400, VALIDATION('Mensaje inválido ($[3]).'), '/_luxel/event', { code: 'VALIDATION' }],
    ['static: a forged token', () => staticSend(o, { token: `f1.g1.${'A'.repeat(22)}.aaaa.zzzz.${'B'.repeat(22)}` }), 403, FORM_INVALID, '/_luxel/event', { code: 'TOKEN_INVALID' }],
    ['static: a write event with a forged token logs its id', () => staticSend(o, { body: [PROTOCOL_VERSION, 'login', 1, EID, 0, ['a', 'b']], token: `f1.g1.${'A'.repeat(22)}.aaaa.zzzz.${'B'.repeat(22)}` }), 403, FORM_INVALID, '/_luxel/event', { code: 'TOKEN_INVALID', eventId: EID }],
    ['other: an unknown path', () => call(o, '/_luxel/nothing'), 404, NOT_FOUND, '/_luxel/nothing', { code: 'NOT_FOUND' }],
  ];
  for (const [name, run, status, body, path, fields, headers = {}] of cases) {
    logs = [];
    const r = await run();
    assert.equal(r.status, status, `${name}: ${r.text}`);
    assert.deepEqual(r.json, body, name);
    assert.equal(r.headers.get('content-type'), JSON_TYPE, name);
    assert.equal(r.headers.get('cache-control'), 'no-store', name);
    for (const [k, v] of Object.entries(headers)) assert.equal(r.headers.get(k), v, `${name}: ${k}`);
    const [level, msg, f] = lastLog();
    assert.deepEqual([level, msg], ['warn', 'luxel.request'], name);
    assert.match(f.reqId, UUID, name);
    assert.deepEqual({ ...f, reqId: 'x' }, line({ reqId: 'x', path, status, ms: 0, ...fields }), name);
  }
});

test('expired static form token: its own message; a token spent once is refused the second time', async () => {
  let now = clock;
  const o = await serve(gw({ now: () => now }));
  const token = (await state(o, 'login', { from: '198.51.100.200' })).json.viewToken;
  now += 121_000;
  const expired = await staticSend(o, { token });
  assert.equal(expired.status, 401);
  assert.deepEqual(expired.json, { e: 'TOKEN_EXPIRED', m: 'El formulario caducó. Vuelve a intentarlo.', r: 'refresh' });
  const fresh = (await state(o, 'login', { from: '198.51.100.201' })).json.viewToken;
  assert.equal((await staticSend(o, { token: fresh })).status, 200);
  const again = await staticSend(o, { token: fresh });
  assert.equal(again.status, 403);
  assert.deepEqual(again.json, { e: 'TOKEN_INVALID', m: 'Token de formulario inválido.', r: 'refresh' });
});

test('answers and their log lines: info for a 200, warn for the legacy 400, ms from the request start', async () => {
  const o = await serve(gw());
  const ali = redact(sessionBinding(SESSIONS.alice.id));
  logs = [];
  const s = await state(o, 'acct', { who: 'alice' });
  assert.equal(s.headers.get('content-type'), JSON_TYPE);
  let [level, msg, f] = lastLog();
  assert.deepEqual([level, msg, { ...f, reqId: UUID.test(f.reqId) }], ['info', 'luxel.request', line({ reqId: true, path: '/_luxel/view/acct', status: 200, ms: 0, session: ali, eventId: undefined, code: undefined })]);
  logs = [];
  const legacy = await event(o, JSON.stringify({ vsa: '0.5.0', type: 'EventRequest' }));
  assert.equal(legacy.status, 400);
  [level, msg, f] = lastLog();
  assert.deepEqual([level, msg, { ...f, reqId: UUID.test(f.reqId) }], ['warn', 'luxel.request', line({ reqId: true, path: '/_luxel/event', status: 400, ms: 0, session: ali, eventId: undefined, code: 'INCOMPATIBLE' })]);
  logs = [];
  const w = await event(o, pay());
  assert.equal(w.status, 200);
  assert.equal(w.headers.get('content-type'), JSON_TYPE);
  [level, msg, f] = lastLog();
  assert.deepEqual([level, msg, { ...f, reqId: UUID.test(f.reqId) }], ['info', 'luxel.request', line({ reqId: true, path: '/_luxel/event', status: 200, ms: 0, session: ali, eventId: EID })]);
  logs = [];
  answers.push({ ok: true, stateVersion: 0, ops: [], replayed: false });
  const st = await staticSend(o, { body: [PROTOCOL_VERSION, 'login', 1, EID, 0, ['note', 'pw']] });
  assert.equal(st.status, 200, st.text);
  assert.equal(st.headers.get('content-type'), JSON_TYPE);
  [level, msg, f] = lastLog();
  assert.deepEqual([level, msg, { ...f, reqId: UUID.test(f.reqId) }], ['info', 'luxel.request', line({ reqId: true, path: '/_luxel/event', status: 200, ms: 0, eventId: EID })]);
  // The logout line, too.
  logs = [];
  const out = await call(o, '/_luxel/logout', { method: 'POST', headers: { ...meta, Origin: o, Cookie: 'sid=alice', 'X-CSRF-Token': SESSIONS.alice.csrfToken } });
  assert.equal(out.status, 204);
  [level, msg, f] = lastLog();
  assert.deepEqual([level, msg, { ...f, reqId: UUID.test(f.reqId) }], ['info', 'luxel.logout', line({ reqId: true, path: '/_luxel/logout', status: 204, ms: 0, session: ali })]);
});

test('an event with a charset in its content type is accepted', async () => {
  const o = await serve(gw());
  assert.equal((await event(o, pay(), { headers: { 'Content-Type': 'application/json; charset=utf-8' } })).status, 200);
});

test('rate-limit buckets: one per session, one per address, never the session id; sign-in buckets per address and account', async () => {
  const rateLimiter = recorder();
  const anonymousRateLimiter = recorder();
  const sessionStartLimiter = recorder();
  const publicRateLimiter = recorder();
  const o = await serve(gw({ rateLimiter, anonymousRateLimiter, sessionStartLimiter, publicRateLimiter }));
  await event(o, pay(), { who: 'alice' });
  await event(o, pay(), { who: 'bob' });
  await event(o, pay(), { who: 'nobody', from: '203.0.113.5' });
  await call(o, '/_luxel/logout', { method: 'POST', headers: { ...meta, Origin: o, Cookie: 'sid=bob', 'X-CSRF-Token': SESSIONS.bob.csrfToken } });
  await call(o, '/_luxel/logout', { method: 'POST', headers: { ...meta, Origin: o, 'X-Forwarded-For': '203.0.113.6' } });
  await state(o, 'login', { from: '203.0.113.7' });
  assert.deepEqual(rateLimiter.keys, [`s:${sessionBinding(SESSIONS.alice.id)}`, `s:${sessionBinding(SESSIONS.bob.id)}`, 'a:203.0.113.5', `s:${sessionBinding(SESSIONS.bob.id)}`, 'a:203.0.113.6', 'a:203.0.113.7']);
  await state(o, 'pub', { from: '203.0.113.8' });
  assert.deepEqual(sessionStartLimiter.keys, ['n:203.0.113.8']);
  await event(o, pay('pub'), { who: 'anon', from: '203.0.113.9' });
  assert.deepEqual(anonymousRateLimiter.keys, [`s:${hash('addr', '203.0.113.9')}`]);
  rateLimiter.keys.length = 0;
  await staticSend(o, { from: '203.0.113.10', body: [PROTOCOL_VERSION, 'login', 0, 0, [' Victim ', 'pw']] });
  assert.deepEqual(publicRateLimiter.keys, [`p:${hash('addr', '203.0.113.10')}`, `i:${hash('identity', 'login|victim')}`], 'the account is trimmed and lower-cased');
  // A blank identity takes no account bucket and is not throttled.
  publicRateLimiter.keys.length = 0;
  calls = [];
  await staticSend(o, { from: '203.0.113.11', body: [PROTOCOL_VERSION, 'login', 0, 0, ['   ', 'pw']] });
  assert.deepEqual(publicRateLimiter.keys, [`p:${hash('addr', '203.0.113.11')}`]);
  assert.ok(!('throttled' in calls[0].event));
});

test('refusals of every limiter: 429 with retry, Retry-After in whole seconds, the delay in ms', async () => {
  const no = () => 2500;
  const RATE = { e: 'RATE_LIMITED', m: 'Demasiadas solicitudes.', r: 'retry', w: 2500 };
  const ATTEMPTS = { e: 'RATE_LIMITED', m: 'Demasiados intentos. Espera un momento.', r: 'retry', w: 2500 };
  const checks = [
    ['the static state', gw({ rateLimiter: recorder(no) }), (o) => state(o, 'login'), RATE],
    ['a session start', gw({ sessionStartLimiter: recorder(no) }), (o) => state(o, 'pub'), RATE],
    ['an event', gw({ rateLimiter: recorder(no) }), (o) => event(o, pay()), RATE],
    ['an anonymous event on a public view', gw({ anonymousRateLimiter: recorder(no) }), (o) => event(o, pay('pub'), { who: 'anon' }), ATTEMPTS],
    ['a static form address', gw({ publicRateLimiter: recorder((k) => (k.startsWith('p:') ? 2500 : null)) }), (o) => staticSend(o), ATTEMPTS],
    ['a static form account', gw({ publicRateLimiter: recorder((k) => (k.startsWith('i:') ? 2500 : null)) }), (o) => staticSend(o), ATTEMPTS],
  ];
  for (const [name, g, run, body] of checks) {
    const before = starts;
    calls = [];
    logs = [];
    const r = await run(await serve(g));
    assert.equal(r.status, 429, name);
    assert.deepEqual(r.json, body, name);
    assert.equal(r.headers.get('retry-after'), '3', name);
    assert.equal(r.headers.get('set-cookie'), null, name);
    assert.equal(starts, before, `${name}: no session started`);
    assert.equal(calls.length, 0, `${name}: no adapter reached`);
    assert.deepEqual(lastLog().slice(0, 2), ['warn', 'luxel.request'], name);
    assert.equal(lastLog()[2].code, 'RATE_LIMITED', name);
  }
});

test('the anonymous limits apply to anonymous sessions on public views only; the default allows 30 a burst', async () => {
  const anonymousRateLimiter = recorder();
  const o = await serve(gw({ anonymousRateLimiter }));
  assert.equal((await event(o, pay(), { who: 'alice' })).status, 200);
  assert.equal((await event(o, pay('pub'), { who: 'alice' })).status, 200);
  assert.deepEqual(anonymousRateLimiter.keys, [], 'a signed-in session is not limited as anonymous');
  assert.equal((await event(o, pay('pub'), { who: 'anon' })).status, 200);
  assert.equal(anonymousRateLimiter.keys.length, 1);
  const d = await serve(gw({ anonymousRateLimiter: undefined }));
  for (let i = 0; i < 30; i += 1) assert.equal((await event(d, pay('pub'), { who: 'anon', from: '203.0.113.50' })).status, 200, `attempt ${i + 1}`);
  const r = await event(d, pay('pub'), { who: 'anon', from: '203.0.113.50' });
  assert.equal(r.status, 429);
  assert.equal(r.headers.get('retry-after'), '1');
});

test('a state read: a signed-in session on a public view starts none; a private view never starts one', async () => {
  const o = await serve(gw());
  const before = starts;
  const pub = await state(o, 'pub', { who: 'alice' });
  assert.equal(pub.status, 200);
  assert.equal(pub.headers.get('set-cookie'), null);
  assert.equal(pub.json.zones.result.text, 'hello u-alice');
  const priv = await state(o, 'acct');
  assert.equal(priv.status, 401);
  assert.equal(priv.headers.get('set-cookie'), null);
  assert.equal(starts, before);
});

test('accountLimit: delay waits up to its maximum and then goes on unthrottled; longer is refused; handler on a non-static sign-in view', async () => {
  const at = (ms) => recorder((k) => (k.startsWith('i:') ? ms : null));
  const delay = { staticViews: (id) => (id === 'login' ? { identity: 'username', accountLimit: 'delay' } : undefined) };
  const refused = await staticSend(await serve(gw({ ...delay, publicRateLimiter: at(ACCOUNT_DELAY_MAX_MS + 1) })));
  assert.equal(refused.status, 429);
  assert.equal(refused.json.w, ACCOUNT_DELAY_MAX_MS + 1);
  assert.equal(refused.headers.get('retry-after'), '7');
  calls = [];
  const o = await serve(gw({ ...delay, publicRateLimiter: at(ACCOUNT_DELAY_MAX_MS) }));
  const started = Date.now();
  const waited = await staticSend(o);
  assert.equal(waited.status, 200, waited.text);
  assert.ok(Date.now() - started >= ACCOUNT_DELAY_MAX_MS - 50, 'it waited');
  assert.ok(!('throttled' in calls[0].event), 'a delayed attempt is not marked throttled');
  // A sign-in view that is not static (an anonymous session acts on it): handler marks the attempt.
  calls = [];
  const h = await serve(gw({ signInViews: (id) => (id === 'pub' ? { identity: 'amount', accountLimit: 'handler' } : undefined), publicRateLimiter: at(5000) }));
  assert.equal((await event(h, pay('pub'), { who: 'anon' })).status, 200);
  assert.equal(calls[0].event.throttled, true);
  const r = await serve(gw({ signInViews: (id) => (id === 'pub' ? { identity: 'amount' } : undefined), publicRateLimiter: at(5000) }));
  const no = await event(r, pay('pub'), { who: 'anon' });
  assert.equal(no.status, 429);
  assert.deepEqual(no.json, { e: 'RATE_LIMITED', m: 'Demasiados intentos. Espera un momento.', r: 'retry', w: 5000 });
});

test('static form: adapter refusals keep their status and version; a write carries its id; a parameter is passed', async () => {
  const o = await serve(gw());
  const map = { STATE_CONFLICT: [409, 'refresh'], INSUFFICIENT_FUNDS: [422, 'none'], IDEMPOTENCY_MISMATCH: [409, 'none'], VALIDATION: [400, 'none'], FORBIDDEN: [403, 'none'], UNAUTHENTICATED: [401, 'none'], NOT_FOUND: [404, 'none'], OTHER: [400, 'none'] };
  for (const [code, [status, recovery]] of Object.entries(map)) {
    answers.push({ ok: false, code, message: 'no', recovery, ...(code === 'STATE_CONFLICT' ? { stateVersion: 9 } : {}) });
    const r = await staticSend(o);
    assert.equal(r.status, status, code);
    assert.deepEqual(r.json, { e: code, m: 'no', r: recovery, ...(code === 'STATE_CONFLICT' ? { v: 9 } : {}) }, code);
  }
  calls = [];
  answers.push({ ok: true, stateVersion: 1, ops: [], replayed: false, navigate: 'pub' });
  const w = await staticSend(o, { body: [PROTOCOL_VERSION, 'login', 1, EID, 0, ['a', 'b']] });
  assert.deepEqual(w.json, [1, [], { n: 'pub' }]);
  assert.deepEqual(calls[0].event, { event: 'session.note', eventId: EID, stateVersion: 0, payload: { username: 'a', password: 'b' } });
  await staticSend(o, { body: [PROTOCOL_VERSION, 'login', 2, 0, ['a', 'b'], 'row-1'] });
  assert.deepEqual(calls[1].event, { event: 'session.pick', stateVersion: 0, payload: { username: 'a', password: 'b' }, param: 'row-1' });
  // 2026-12-08 RT3B-1-R2: adapters get a copy
  assert.deepEqual(calls[1].session, STATIC_SESSION);
});

test('what an adapter or a configuration gets wrong is a 500, logged as a failure with what went wrong', async () => {
  const bad = (viewId, extra) => adapter(viewId, extra);
  const views = [
    adapter('acct'),
    adapter('pub', { public: true }),
    adapter('login', { public: true }),
    bad('broken', { async load() { return { stateVersion: -1, zones: {} }; } }),
    bad('brokenform', { public: true, async load() { return { stateVersion: -1, zones: {} }; } }),
  ];
  const plain = gw({ views, manifests: (id) => MANIFESTS[id] ?? manifest(id, [payEvent]), staticViews: (id) => (id === 'login' || id === 'brokenform' ? { identity: 'username' } : undefined), signIn: undefined, endSession: undefined });
  const o = await serve(plain);
  const cases = [
    ['an invalid DynamicState', () => state(o, 'broken', { who: 'alice' }), /^adapter broken produced an invalid DynamicState: /],
    ['an invalid static DynamicState', () => state(o, 'brokenform'), /^adapter brokenform produced an invalid DynamicState: /],
    ['an invalid version', () => {
      answers.push({ ok: true, stateVersion: 2 ** 53, ops: [], replayed: false });
      return event(o, pay());
    }, /^adapter acct: a state version is a non-negative safe integer$/],
    ['an invalid answer', () => {
      answers.push({ ok: true, stateVersion: 1, ops: [], replayed: false, navigate: 'Not A View' });
      return event(o, pay());
    }, /^adapter acct produced an invalid answer: /],
    ['a sign-in without a store', () => {
      answers.push({ ok: true, stateVersion: 1, ops: [], replayed: false, signIn: { userId: 'u' } });
      return event(o, pay());
    }, /^adapter acct: signIn needs a session store$/],
    ['a sign-out without a store', () => {
      answers.push({ ok: true, stateVersion: 1, ops: [], replayed: false, endSession: true });
      return event(o, pay());
    }, /^adapter acct: endSession needs a session store$/],
    ['retry without a delay', () => {
      answers.push({ ok: false, code: 'RATE_LIMITED', message: 'x', recovery: 'retry' });
      return event(o, pay());
    }, /^gateway: illegal recovery retry for RATE_LIMITED$/],
    ['static: an invalid version', () => {
      answers.push({ ok: true, stateVersion: -1, ops: [], replayed: false });
      return staticSend(o);
    }, /^adapter login: a state version is a non-negative safe integer$/],
    ['static: an invalid answer', () => {
      answers.push({ ok: true, stateVersion: 1, ops: [], replayed: false, navigate: 'Not A View' });
      return staticSend(o);
    }, /^adapter login produced an invalid answer: /],
    ['static: a sign-in without a store', () => {
      answers.push({ ok: true, stateVersion: 1, ops: [], replayed: false, signIn: { userId: 'u' } });
      return staticSend(o);
    }, /^adapter login: signIn needs a session store$/],
    ['static: a sign-out', () => {
      answers.push({ ok: true, stateVersion: 1, ops: [], replayed: false, endSession: true });
      return staticSend(o);
    }, /^adapter login: a static view has no session to end$/],
  ];
  for (const [name, run, message] of cases) {
    logs = [];
    answers.length = 0;
    const r = await run();
    assert.equal(r.status, 500, `${name}: ${r.text}`);
    assert.deepEqual(r.json, INTERNAL, name);
    assert.equal(r.headers.get('content-type'), JSON_TYPE, name);
    const [f] = failures();
    assert.ok(f, `${name}: logged`);
    assert.equal(f.level, 'error', name);
    assert.ok(f.uuid, name);
    assert.equal(f.error, 'uncoded', `${name}: decision (1), its code, never its message (${message})`);
  }
  // With the stores, the static view still refuses to end a session; sign-in and sign-out cookies go out.
  const full = await serve(gw());
  answers.push({ ok: true, stateVersion: 1, ops: [], replayed: false, endSession: true });
  assert.equal((await staticSend(full)).status, 500);
  signedIn = [];
  answers.push({ ok: true, stateVersion: 1, ops: [], replayed: false, signIn: { userId: 'u-x' }, setCookies: ['a=1'] });
  const s = await staticSend(full);
  assert.deepEqual(s.headers.getSetCookie(), ['a=1', 'sid=new; Path=/; HttpOnly']);
  assert.deepEqual(signedIn, [{ previous: null, principal: { userId: 'u-x' } }]);
  ended = [];
  answers.push({ ok: true, stateVersion: 1, ops: [], replayed: false, endSession: true });
  const e = await event(full, pay());
  assert.deepEqual(e.headers.getSetCookie(), ['sid=; Max-Age=0']);
  assert.deepEqual(ended, [SESSIONS.alice]);
});

test('a failure after the answer went out ends the response once and is logged', async () => {
  const lines = [];
  const g = gw({
    logger: (...line) => {
      lines.push(line);
      if (line[0] === 'info') throw new Error('log sink down');
    },
  });
  const o = await serve(g);
  const r = await event(o, pay());
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, [4, [[2, { t: 'done' }]]]);
  await new Promise((d) => setImmediate(d));
  const failure = lines.find(([, msg]) => msg === 'luxel.failure');
  assert.equal(failure?.[2].error, 'uncoded', 'decision (1): the code, never the message');
});

test('token re-issue: not at exactly a third of its lifetime left, only under it', async () => {
  const o = await serve(gw());
  const at = await event(o, pay(), { token: tokenFor(SESSIONS.alice, 'acct', clock - 600_000) });
  assert.equal(at.json.length, 2, 'exactly a third left: no new token');
  const under = await event(o, pay(), { token: tokenFor(SESSIONS.alice, 'acct', clock - 601_000) });
  assert.equal(typeof under.json[2]?.t, 'string');
});

test('a view resolved on demand: by a state read and by an event; refused when the host says no', async () => {
  let resolved = [];
  const g = gw({
    resolveView: async (viewId, session) => {
      resolved.push([viewId, session.userId]);
      if (viewId !== 'dyn') return false;
      g.register(adapter('dyn'), MANIFESTS.dyn);
      return true;
    },
  });
  const o = await serve(g);
  assert.equal((await event(o, pay('dyn'))).status, 200, 'an event resolves it first');
  assert.deepEqual(resolved, [['dyn', 'u-alice']]);
  g.unregister('dyn');
  resolved = [];
  const s = await state(o, 'dyn', { who: 'alice' });
  assert.equal(s.status, 200, s.text);
  assert.deepEqual(resolved, [['dyn', 'u-alice']]);
  resolved = [];
  assert.equal((await state(o, 'other', { who: 'alice' })).status, 404);
  assert.deepEqual(resolved, [['other', 'u-alice']]);
  // A compiled view is never resolved again.
  resolved = [];
  assert.equal((await event(o, pay())).status, 200);
  assert.equal((await state(o, 'acct', { who: 'alice' })).status, 200);
  assert.deepEqual(resolved, []);
});

test('register and unregister: only run-time views, never a compiled one', async () => {
  const g = gw();
  const o = await serve(g);
  assert.throws(() => g.register(adapter('dyn'), MANIFESTS.acct), { message: 'register: adapter and manifest of different views' });
  assert.throws(() => g.register(adapter('acct'), MANIFESTS.acct), { message: 'register: "acct" is a compiled view' });
  g.register(adapter('dyn'), MANIFESTS.dyn);
  g.register(adapter('dyn', { async load() { return { stateVersion: 8, zones: {} }; } }), MANIFESTS.dyn);
  assert.equal((await state(o, 'dyn', { who: 'alice' })).json.stateVersion, 8, 'registered again: the new adapter');
  g.unregister('acct');
  assert.equal((await state(o, 'acct', { who: 'alice' })).status, 200, 'a compiled view stays');
  g.unregister('dyn');
  assert.equal((await state(o, 'dyn', { who: 'alice' })).status, 404);
  assert.equal((await event(o, pay('dyn'), { token: 'x'.repeat(20) })).status, 404);
  assert.throws(() => createGateway({ views: [], manifests: () => undefined, resolveSession: () => null, viewKeys: [] }), { message: 'at least one view key is required' });
});

test('pageSession: the session of a page request, an anonymous one only when every view is public, limited per address', async () => {
  let resolves = 0;
  const sessionStartLimiter = recorder((k) => (k === 'n:203.0.113.99' ? 4000 : null));
  const g = gw({ sessionStartLimiter, resolveSession: (cookie) => {
      resolves += 1;
      return cookie === 'sid=alice' ? SESSIONS.alice : cookie === 'sid=anon' ? SESSIONS.anon : null;
    },
  });
  const before = starts;
  assert.equal(await g.pageSession('sid=alice', ['acct', 'nope']), null, 'an unknown view');
  assert.deepEqual(await g.pageSession('sid=alice', ['acct', 'pub']), { session: SESSIONS.alice });
  assert.equal(resolves, 1);
  assert.deepEqual(await g.pageSession('ignored', ['acct'], SESSIONS.alice), { session: SESSIONS.alice }, 'a resolved session is used as is');
  assert.equal(resolves, 1);
  assert.equal(await g.pageSession('sid=anon', ['pub', 'acct']), null, 'an anonymous session cannot see a private view');
  assert.deepEqual(await g.pageSession('sid=anon', ['pub']), { session: SESSIONS.anon });
  assert.equal(await g.pageSession(undefined, ['pub', 'acct']), null, 'no session and a private view');
  assert.equal(starts, before);
  assert.deepEqual(await g.pageSession(undefined, ['pub'], null), { session: SESSIONS.anon, setCookie: 'sid=anon; Path=/' });
  assert.equal(starts, before + 1);
  assert.deepEqual(sessionStartLimiter.keys, [], 'no address: no start bucket');
  assert.deepEqual(await g.pageSession(undefined, ['pub'], null, '2001:db8:1:2:3:4:5:6'), { session: SESSIONS.anon, setCookie: 'sid=anon; Path=/' });
  assert.deepEqual(sessionStartLimiter.keys, ['n:2001:db8:1:2::/64']);
  assert.deepEqual(await g.pageSession(undefined, ['pub'], null, '203.0.113.99'), { limited: 4000 });
  assert.equal(starts, before + 2);
  const bare = gw({ startSession: undefined });
  assert.equal(await bare.pageSession(undefined, ['pub'], null), null, 'no session store: no anonymous session');
});

test('viewState: the same checks as a state read, a fresh token, and the fill only when the adapter has one', async () => {
  const g = gw({
    views: [
      adapter('acct'),
      adapter('pub', { public: true, async load() { return { stateVersion: 2, zones: {}, fill: { rows: 1 } }; } }),
      adapter('broken', { async load() { return { stateVersion: 'x', zones: {} }; } }),
    ],
  });
  await assert.rejects(g.viewState(SESSIONS.alice, 'nope'), { message: 'view nope is not available to this session' });
  await assert.rejects(g.viewState(SESSIONS.anon, 'acct'), { message: 'view acct is not available to this session' });
  await assert.rejects(g.viewState(SESSIONS.alice, 'broken'), /^Error: adapter broken produced an invalid DynamicState: /);
  const priv = await g.viewState(SESSIONS.alice, 'acct');
  assert.deepEqual({ ...priv, viewToken: 'x' }, { vsa: PROTOCOL_VERSION, type: 'DynamicState', viewId: 'acct', stateVersion: 3, viewToken: 'x', zones: { result: { text: 'hello u-alice' } } });
  assert.ok(!('fill' in priv));
  assert.equal(verifyViewToken(keys, priv.viewToken, { viewId: 'acct', buildId: 'build-acct', sessionBinding: sessionBinding(SESSIONS.alice.id), now: clock }).ok, true);
  const pub = await g.viewState(SESSIONS.anon, 'pub');
  assert.deepEqual(pub.fill, { rows: 1 });
  assert.equal(pub.stateVersion, 2);
});

test('an adapter version: 0 is valid, a negative one is refused by the gateway itself', async () => {
  const o = await serve(gw());
  answers.push({ ok: true, stateVersion: 0, ops: [], replayed: false });
  assert.equal((await event(o, pay())).status, 200, 'version 0');
  logs = [];
  answers.push({ ok: true, stateVersion: -1, ops: [], replayed: false });
  const r = await event(o, pay());
  assert.equal(r.status, 500);
  assert.deepEqual(failures().map((f) => f.error), ['uncoded'], 'decision (1): the code, never the message');
});

test('a refused logout logs who asked (the session, redacted) and the request id', async () => {
  const o = await serve(gw());
  logs = [];
  const r = await call(o, '/_luxel/logout', { method: 'POST', headers: { ...meta, Origin: o, Cookie: 'sid=alice', 'X-CSRF-Token': 'wrong' } });
  assert.equal(r.status, 403);
  const [level, msg, f] = lastLog();
  assert.deepEqual([level, msg, { ...f, reqId: UUID.test(f.reqId) }], ['warn', 'luxel.request', line({ reqId: true, path: '/_luxel/logout', status: 403, ms: 0, session: redact(sessionBinding(SESSIONS.alice.id)), eventId: undefined, code: 'FORBIDDEN' })]);
});

test('a view whose manifest has no address table: its answer is checked against its zones', async () => {
  const { addresses, ...bare } = MANIFESTS.dyn;
  const g = gw();
  g.register(adapter('dyn'), bare);
  const o = await serve(g);
  const r = await event(o, pay('dyn'));
  assert.equal(r.status, 200, r.text);
});

test('a malformed request head names the field: the version, the view id', async () => {
  const o = await serve(gw());
  const bad = await event(o, JSON.stringify(['x.y', 'acct', 0, EID, 3, ['10']]));
  assert.deepEqual(bad.json, { e: 'VALIDATION', m: 'Mensaje inválido ($[0]).', r: 'none' });
  const view = await event(o, JSON.stringify([PROTOCOL_VERSION, 'Acct', 0, EID, 3, ['10']]), { token: 'x'.repeat(20) });
  assert.deepEqual(view.json, { e: 'VALIDATION', m: 'Mensaje inválido ($[1]).', r: 'none' });
});
