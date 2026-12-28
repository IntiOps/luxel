// Sprint 11 (H-MUTATION): the gateway's pipeline, in process and exactly: every refusal of the state
// and event endpoints (method, URL, rate limit, Fetch Metadata, Origin, content type, size, session,
// CSRF, grammar, versions, the legacy header, the view, the token), the HTTP status of each error,
// what an adapter receives (reads without an event id), token re-issue, sign-in and sign-out
// cookies, and the static form's own checks (form token, limits, accountLimit, replay).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createServer, request } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { after, before, test } from 'node:test';
import { createGateway, fetchMetadataAllows, STATIC_SESSION } from '../../../packages/gateway/dist/src/gateway.js';
import { createMemoryReplayGuard, createRateLimiter } from '../../../packages/gateway/dist/src/support.js';
import { mintViewToken, parseViewKeys, sessionBinding, verifyFormToken, verifyViewToken } from '../../../packages/gateway/dist/src/view-token.js';
import { PROTOCOL_VERSION } from '../../../packages/protocol/dist/src/index.js';

const keys = parseViewKeys(`g1:${Buffer.alloc(32, 4).toString('base64')}`);
const EID = 'UYxlmyqh64e3Hycwz5NSjA';
const zones = (extra) => [
  { zoneId: 'amount', kind: 'input', input: { inputType: 'text', maxLength: 16, required: true } },
  { zoneId: 'go', kind: 'action', action: { event: 'acct.pay' } },
  { zoneId: 'result', kind: 'status' },
  ...extra,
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
  zones: zones(extraZones),
  events,
  addresses: ['amount', 'go', 'result', ...extraZones.map((z) => z.zoneId)],
});
const MANIFESTS = {
  acct: manifest('acct', [{ event: 'acct.pay', fields: [{ name: 'amount', type: 'text' }] }, { event: 'acct.look', fields: [{ name: 'amount', type: 'text' }], read: true }]),
  pub: manifest('pub', [{ event: 'acct.pay', fields: [{ name: 'amount', type: 'text' }] }]),
  login: manifest('login', [{ event: 'session.login', fields: [{ name: 'username', type: 'text' }, { name: 'password', type: 'text' }], read: true }], [
    { zoneId: 'username', kind: 'input', input: { inputType: 'text', maxLength: 64, required: true } },
    { zoneId: 'password', kind: 'input', input: { inputType: 'text', maxLength: 64, required: true } },
  ]),
};
const SESSIONS = {
  alice: { id: 'a'.repeat(43), userId: 'u-alice', csrfToken: 'csrf-alice-0123456789' },
  anon: { id: 'b'.repeat(43), userId: null, csrfToken: 'csrf-anon-0123456789' },
};
const calls = [];
let next = null;
const adapter = (viewId, extra = {}) => ({
  viewId,
  ...extra,
  async load(session) {
    return { stateVersion: 3, zones: { result: { text: `hello ${session.userId ?? 'nobody'}` } } };
  },
  async handleEvent(session, event) {
    calls.push({ viewId, session, event });
    if (next) {
      const r = next;
      next = null;
      return r;
    }
    return { ok: true, stateVersion: 4, ops: [{ op: 'set', zoneId: 'result', state: { text: 'done' } }], replayed: false };
  },
});
let clock = 1_800_000_000_000;
let server;
let origin;
let signedIn = [];
let ended = [];
const publicLimiter = createRateLimiter({ capacity: 3, refillPerSecond: 1 });
let accountLimit = 'refuse';
const gateway = createGateway({
  views: [adapter('acct'), adapter('pub', { public: true }), adapter('login', { public: true })],
  manifests: (id) => MANIFESTS[id],
  resolveSession: (cookie) => {
    const name = /sid=(\w+)/.exec(cookie ?? '')?.[1];
    return name ? (SESSIONS[name] ?? null) : null;
  },
  startSession: () => ({ session: SESSIONS.anon, setCookie: 'sid=anon; Path=/' }),
  viewKeys: keys,
  viewTokenTtlMs: 900_000,
  buildId: (id) => `build-${id}`,
  maxEventBytes: 400,
  rateLimiter: createRateLimiter({ capacity: 1000, refillPerSecond: 1000 }),
  signIn: async (previous, principal) => {
    signedIn.push({ previous, principal });
    return 'sid=new; Path=/; HttpOnly';
  },
  endSession: async (session) => {
    ended.push(session);
    return 'sid=; Max-Age=0';
  },
  staticViews: (id) => (id === 'login' ? { identity: 'username', accountLimit } : undefined),
  formTokenTtlMs: 120_000,
  replayGuard: createMemoryReplayGuard(),
  publicRateLimiter: publicLimiter,
  logger: () => {},
  now: () => clock,
});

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
/** Raw HTTP (fetch would rewrite Sec-Fetch-* headers): exactly the headers given, null removes one. */
function call(path, { method = 'GET', headers = {}, body } = {}) {
  const h = { ...headers };
  for (const k of Object.keys(h)) if (h[k] === null) delete h[k];
  const url = new URL(`${origin}${path}`);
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
const state = (view, who) => call(`/_luxel/view/${view}`, { headers: { ...meta, ...(who ? { Cookie: `sid=${who}` } : {}) } });
const tokenFor = (session, view, issuedAt = clock) => mintViewToken(keys, { viewId: view, buildId: `build-${view}`, sessionBinding: sessionBinding(session.id), issuedAt, expiresAt: issuedAt + 900_000 });
function event(body, { who = 'alice', token, headers = {}, path = '/_luxel/event' } = {}) {
  const session = SESSIONS[who];
  return call(path, {
    method: 'POST',
    headers: { ...meta, Origin: origin, 'Content-Type': 'application/json', ...(session ? { Cookie: `sid=${who}`, 'X-CSRF-Token': session.csrfToken } : {}), Avt: token ?? (session ? tokenFor(session, body[1]) : 'x'.repeat(20)), ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}
const pay = (extra) => [PROTOCOL_VERSION, 'acct', 0, EID, 3, ['10'], ...(extra ?? [])];
const look = [PROTOCOL_VERSION, 'acct', 1, 3, ['10']];

test('fetchMetadataAllows: events need same-origin when sent; state reads too', () => {
  const r = (h) => ({ headers: h });
  assert.equal(fetchMetadataAllows(r({}), true), true);
  assert.equal(fetchMetadataAllows(r({}), false), true);
  assert.equal(fetchMetadataAllows(r({ 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }), true), true);
  assert.equal(fetchMetadataAllows(r({ 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'same-origin' }), true), true);
  for (const h of [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'none' }, { 'sec-fetch-mode': 'navigate' }, { 'sec-fetch-mode': 'no-cors' }, { 'sec-fetch-dest': 'document' }, { 'sec-fetch-dest': 'iframe' }]) {
    assert.equal(fetchMetadataAllows(r(h), true), false, JSON.stringify(h));
    assert.equal(fetchMetadataAllows(r(h), false), false, JSON.stringify(h));
  }
  assert.deepEqual({ ...STATIC_SESSION }, { id: '', userId: null, csrfToken: '' });
  assert.ok(Object.isFrozen(STATIC_SESSION));
});

test('paths outside /_luxel/ are not the gateway\'s; unknown paths are 404', async () => {
  assert.equal((await call('/elsewhere')).status, 599);
  const r = await call('/_luxel/nothing');
  assert.equal(r.status, 404);
  assert.deepEqual(r.json, { e: 'NOT_FOUND', m: 'No encontrado.', r: 'none' });
});

test('state endpoint: method, Fetch Metadata, session, unknown view, CSRF header, Vary, token', async () => {
  const post = await call('/_luxel/view/acct', { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET');
  assert.equal((await call('/_luxel/view/acct', { headers: { 'Sec-Fetch-Site': 'cross-site', Cookie: 'sid=alice' } })).status, 403);
  assert.equal((await state('acct')).status, 401);
  assert.equal((await state('acct', 'anon')).status, 401, 'an anonymous session cannot read a private view');
  assert.equal((await state('nope', 'alice')).status, 404);
  const ok = await state('acct', 'alice');
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('x-luxel-csrf'), SESSIONS.alice.csrfToken);
  assert.equal(ok.headers.get('vary'), 'Cookie');
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual({ ...ok.json, viewToken: 'x' }, { vsa: PROTOCOL_VERSION, type: 'DynamicState', viewId: 'acct', stateVersion: 3, viewToken: 'x', zones: { result: { text: 'hello u-alice' } } });
  assert.equal(verifyViewToken(keys, ok.json.viewToken, { viewId: 'acct', buildId: 'build-acct', sessionBinding: sessionBinding(SESSIONS.alice.id), now: clock }).ok, true);
  // A public view starts an anonymous session for a visitor without one.
  const pub = await state('pub');
  assert.equal(pub.status, 200);
  assert.equal(pub.headers.get('set-cookie'), 'sid=anon; Path=/');
  assert.equal(pub.json.zones.result.text, 'hello nobody');
});

test('state endpoint of a static view: a form token, no session, no cookie', async () => {
  const r = await call('/_luxel/view/login', { headers: { ...meta, Cookie: 'sid=alice' } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('set-cookie'), null);
  assert.equal(r.headers.get('x-luxel-csrf'), null);
  assert.equal(r.json.zones.result.text, 'hello nobody', 'its load got no session, not even the cookie\'s');
  const v = verifyFormToken(keys, r.json.viewToken, { viewId: 'login', buildId: 'build-login', now: clock });
  assert.equal(v.ok, true);
  assert.equal(v.expiresAt, Math.floor((clock + 120_000) / 1000) * 1000);
});

test('event endpoint: every refusal before the view, with its status', async () => {
  const cases = [
    ['GET', () => call('/_luxel/event'), 405, 'VALIDATION'],
    ['a query string', () => event(pay(), { path: '/_luxel/event?t=1' }), 400, 'VALIDATION'],
    ['Fetch Metadata cross-site', () => event(pay(), { headers: { 'Sec-Fetch-Site': 'cross-site' } }), 403, 'FORBIDDEN'],
    ['a navigation', () => event(pay(), { headers: { 'Sec-Fetch-Mode': 'navigate' } }), 403, 'FORBIDDEN'],
    ['no Origin', () => event(pay(), { headers: { Origin: null } }), 403, 'FORBIDDEN'],
    ['another Origin', () => event(pay(), { headers: { Origin: 'https://evil.example' } }), 403, 'FORBIDDEN'],
    ['text/plain', () => event(pay(), { headers: { 'Content-Type': 'text/plain' } }), 415, 'VALIDATION'],
    ['too large', () => event(JSON.stringify([...pay(), 'x'.repeat(500)])), 413, 'PAYLOAD_TOO_LARGE'],
    ['no session', () => event(pay(), { who: 'nobody', headers: { Cookie: 'sid=ghost', 'X-CSRF-Token': 'x' } }), 401, 'UNAUTHENTICATED'],
    ['no CSRF', () => event(pay(), { headers: { 'X-CSRF-Token': null } }), 403, 'FORBIDDEN'],
    ['a wrong CSRF', () => event(pay(), { headers: { 'X-CSRF-Token': 'csrf-alice-012345678X' } }), 403, 'FORBIDDEN'],
    ['a CSRF of another length', () => event(pay(), { headers: { 'X-CSRF-Token': 'csrf' } }), 403, 'FORBIDDEN'],
    ['not JSON', () => event('{'), 400, 'VALIDATION'],
    ['another version', () => event(['0.8.1', 'acct', 0, EID, 3, ['10']]), 400, 'INCOMPATIBLE'],
    ['the legacy header', () => event(pay(), { headers: { 'X-Luxel-View': 'x' } }), 400, 'INCOMPATIBLE'],
    ['an unknown view', () => event([PROTOCOL_VERSION, 'nope', 0, EID, 3, ['10']], { token: 'x'.repeat(20) }), 404, 'NOT_FOUND'],
    ['a bad body', () => event([PROTOCOL_VERSION, 'acct', 0, 'bad', 3, ['10']]), 400, 'VALIDATION'],
    ['no Avt', () => event(pay(), { token: '' }), 400, 'VALIDATION'],
    ['an anonymous session on a private view', () => event(pay(), { who: 'anon' }), 401, 'UNAUTHENTICATED'],
    ['a token of another view', () => event(pay(), { token: tokenFor(SESSIONS.alice, 'pub') }), 403, 'TOKEN_INVALID'],
    ['a token of another session', () => event(pay(), { token: tokenFor(SESSIONS.anon, 'acct') }), 403, 'TOKEN_INVALID'],
    ['an expired token', () => event(pay(), { token: tokenFor(SESSIONS.alice, 'acct', clock - 900_000) }), 401, 'TOKEN_EXPIRED'],
  ];
  const before = calls.length;
  for (const [name, run, status, code] of cases) {
    const r = await run();
    assert.equal(r.status, status, `${name}: ${r.text}`);
    assert.equal(r.json?.e, code, name);
    assert.equal(r.headers.get('cache-control'), 'no-store', name);
  }
  assert.equal(calls.length, before, 'no refused request reached an adapter');
  const get = await call('/_luxel/event');
  assert.equal(get.headers.get('allow'), 'POST');
  const legacy = await event(JSON.stringify({ vsa: '0.5.0', type: 'EventRequest' }));
  assert.equal(legacy.status, 400);
  assert.deepEqual(legacy.json, { vsa: '0.5.0', type: 'ErrorResponse', code: 'INCOMPATIBLE', message: 'Versión de protocolo no soportada.', recovery: 'full-sync' });
  const tokenInvalid = await event(pay(), { token: tokenFor(SESSIONS.alice, 'pub') });
  assert.equal(tokenInvalid.json.r, 'refresh');
  assert.equal((await event(['0.8.1', 'acct', 0, EID, 3, ['10']])).json.r, 'full-sync');
});

test('event endpoint: the rate limit refuses with Retry-After, before any work', async () => {
  const limited = createGateway({ views: [adapter('acct')], manifests: (id) => MANIFESTS[id], resolveSession: () => SESSIONS.alice, viewKeys: keys, rateLimiter: createRateLimiter({ capacity: 1, refillPerSecond: 0.5 }), logger: () => {}, now: () => clock });
  const s = createServer((req, res) => limited.handle(req, res));
  await new Promise((d) => s.listen(0, '127.0.0.1', d));
  try {
    const o = `http://127.0.0.1:${s.address().port}`;
    const send = () => fetch(`${o}/_luxel/event`, { method: 'POST', headers: { ...meta, Origin: o, 'Content-Type': 'application/json', 'X-CSRF-Token': SESSIONS.alice.csrfToken, Avt: 'x'.repeat(20) }, body: '[]' });
    assert.notEqual((await send()).status, 429);
    const r = await send();
    assert.equal(r.status, 429);
    assert.equal(r.headers.get('retry-after'), '2');
    const body = await r.json();
    assert.deepEqual({ ...body, w: 0 }, { e: 'RATE_LIMITED', m: 'Demasiadas solicitudes.', r: 'retry', w: 0 });
    assert.ok(body.w > 1900 && body.w <= 2000, `retry after ${body.w} ms`);
  } finally {
    s.closeAllConnections();
    s.close();
  }
});

test('event endpoint: a write carries its id to the adapter, a read none; the answer is encoded', async () => {
  calls.length = 0;
  const w = await event(pay());
  assert.equal(w.status, 200, w.text);
  assert.deepEqual(w.json, [4, [[2, { t: 'done' }]]]);
  assert.deepEqual(calls[0].event, { event: 'acct.pay', eventId: EID, stateVersion: 3, payload: { amount: '10' } });
  // 2026-12-08 RT3B-1-R2: adapters get a copy
  assert.deepEqual(calls[0].session, SESSIONS.alice);
  const r = await event(look);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(calls[1].event, { event: 'acct.look', stateVersion: 3, payload: { amount: '10' } });
  assert.ok(!('eventId' in calls[1].event));
  // A public view takes an anonymous session.
  assert.equal((await event([PROTOCOL_VERSION, 'pub', 0, EID, 3, ['1']], { who: 'anon' })).status, 200);
});

test('event endpoint: adapter refusals keep their HTTP meaning and recovery', async () => {
  const map = { STATE_CONFLICT: [409, 'refresh'], INSUFFICIENT_FUNDS: [422, 'none'], IDEMPOTENCY_MISMATCH: [409, 'none'], VALIDATION: [400, 'none'], FORBIDDEN: [403, 'none'], UNAUTHENTICATED: [401, 'none'], NOT_FOUND: [404, 'none'], INTERNAL: [400, 'none'] };
  for (const [code, [status, recovery]] of Object.entries(map)) {
    next = { ok: false, code, message: 'no', recovery, ...(code === 'STATE_CONFLICT' ? { stateVersion: 9 } : {}) };
    const r = await event(pay());
    assert.equal(r.status, status, code);
    assert.deepEqual(r.json, { e: code, m: 'no', r: recovery, ...(code === 'STATE_CONFLICT' ? { v: 9 } : {}) });
  }
  next = { ok: true, stateVersion: -1, ops: [], replayed: false };
  assert.equal((await event(pay())).status, 500, 'an invalid version from an adapter is a server error');
  next = { ok: true, stateVersion: 1, ops: [{ op: 'set', zoneId: 'ghost', state: { text: 'x' } }], replayed: false };
  assert.equal((await event(pay())).status, 500, 'an op on a zone the view lacks is a server error');
});

test('event endpoint: replayed flag, navigation, token re-issue in its last third, sign-in and sign-out cookies', async () => {
  next = { ok: true, stateVersion: 5, ops: [], replayed: true, navigate: 'pub' };
  const r = await event(pay());
  assert.deepEqual(r.json, [5, [], { n: 'pub', r: 1 }]);
  // Re-issued only when less than a third of the lifetime is left.
  const young = await event(pay(), { token: tokenFor(SESSIONS.alice, 'acct', clock - 500_000) });
  assert.equal(young.json.length, 2, 'two thirds left: no new token');
  const old = await event(pay(), { token: tokenFor(SESSIONS.alice, 'acct', clock - 700_000) });
  assert.equal(typeof old.json[2]?.t, 'string', 'under a third left: a new token');
  assert.equal(verifyViewToken(keys, old.json[2].t, { viewId: 'acct', buildId: 'build-acct', sessionBinding: sessionBinding(SESSIONS.alice.id), now: clock }).ok, true);
  signedIn = [];
  next = { ok: true, stateVersion: 1, ops: [], replayed: false, signIn: { userId: 'u-new', roles: ['user'] }, setCookies: ['extra=1'] };
  const s = await event(pay());
  assert.deepEqual(s.headers.getSetCookie(), ['extra=1', 'sid=new; Path=/; HttpOnly']);
  assert.deepEqual(signedIn, [{ previous: SESSIONS.alice, principal: { userId: 'u-new', roles: ['user'] } }]);
  ended = [];
  next = { ok: true, stateVersion: 1, ops: [], replayed: false, endSession: true };
  const e = await event(pay());
  assert.deepEqual(e.headers.getSetCookie(), ['sid=; Max-Age=0']);
  assert.deepEqual(ended, [SESSIONS.alice]);
});

/** A form token from the static view's state, then a sign-in event with it. */
let address = 0;
// 0.6.0: the token before the input. The input of an event is read against the manifest of the build that is
// running; a request whose token does not verify is answered about its token, as it would be with a well-formed
// input, and never about its input. What did not change is pinned beside it: a token that verifies and a bad input,
// no token, and a value that is not a token.
const BAD_INPUTS = [
  ['an event id that is not one', [PROTOCOL_VERSION, 'acct', 0, 'bad', 3, ['10']], '$[3]', '$[3]'],
  ['a state version that is not one', [PROTOCOL_VERSION, 'acct', 0, EID, 'x', ['10']], '$[4]', '$[4]'],
  ['no such event', [PROTOCOL_VERSION, 'acct', 9, EID, 3, ['10']], '$[2]', '$[2]'],
  ['an element missing', [PROTOCOL_VERSION, 'acct', 0, EID, 3], '$', '$'],
  ['an input missing', [PROTOCOL_VERSION, 'acct', 0, EID, 3, []], '$[5]', 'Avt'],
  ['an input over its length', [PROTOCOL_VERSION, 'acct', 0, EID, 3, ['x'.repeat(17)]], '$[5][0]', 'Avt'],
  ['a parameter the event does not take', [PROTOCOL_VERSION, 'acct', 0, EID, 3, ['10'], 'k1'], '$[6]', 'Avt'],
];
const refusal = (r) => ({ status: r.status, ...r.json });
const invalid = (path) => ({ status: 400, e: 'VALIDATION', m: `Mensaje inválido (${path}).`, r: 'none' });
/** How many HMACs the process computes while `run` runs (the view and form tokens are the gateway's only HMAC). */
async function macsDuring(run) {
  const real = crypto.createHmac;
  let n = 0;
  crypto.createHmac = (...args) => {
    n += 1;
    return real(...args);
  };
  syncBuiltinESMExports();
  try {
    await run();
  } finally {
    crypto.createHmac = real;
    syncBuiltinESMExports();
  }
  return n;
}

test('event endpoint: a token that verifies and a bad input is the input\'s refusal, with its place (unchanged)', async () => {
  const before = calls.length;
  for (const [name, body, path] of BAD_INPUTS) assert.deepEqual(refusal(await event(body)), invalid(path), name);
  // An anonymous session that holds a token of a private view: the input's refusal too, as before.
  assert.deepEqual(refusal(await event(BAD_INPUTS[4][1], { who: 'anon' })), invalid('$[5]'));
  assert.equal(calls.length, before, 'no refused request reached an adapter');
});

test('event endpoint: no token, or a value that is not a token, is refused as before and no key is used (unchanged)', async () => {
  const before = calls.length;
  // No header, an empty one, too short, a character outside the token alphabet, over the length.
  const notTokens = [null, '', 'v2.g1.short', 'not a token at all!', 'x'.repeat(1025)];
  for (const token of notTokens) {
    const send = (body) => event(body, { token: 'unused', headers: { Avt: token } });
    assert.deepEqual(refusal(await send(pay())), invalid('Avt'), `a well-formed input with ${JSON.stringify(token?.slice(0, 20))}`);
    for (const [name, body, , path] of BAD_INPUTS) assert.deepEqual(refusal(await send(body)), invalid(path), `${name} with ${JSON.stringify(token?.slice(0, 20))}`);
    assert.equal(await macsDuring(async () => {
      await send(pay());
      for (const [, body] of BAD_INPUTS) await send(body);
    }), 0, `no HMAC for ${JSON.stringify(token?.slice(0, 20))}`);
  }
  assert.equal(calls.length, before);
});

test('event endpoint: a token that does not verify is the token\'s refusal whatever the input is; an anonymous session on a private view is told so first', async () => {
  const before = calls.length;
  const good = tokenFor(SESSIONS.alice, 'acct');
  const stale = { status: 403, e: 'TOKEN_INVALID', m: 'Token de vista inválido.', r: 'refresh' };
  const expired = { status: 401, e: 'TOKEN_EXPIRED', m: 'La vista caducó. Vuelve a cargarla.', r: 'refresh' };
  const cases = [
    ['of the token alphabet, not a view token', 'x'.repeat(20), stale, 0],
    ['a form token', `f1.g1.${'A'.repeat(22)}.aaaa.zzzz.${'B'.repeat(22)}`, stale, 0],
    ['an unknown key id', good.replace('v2.g1.', 'v2.g9.'), stale, 0],
    ['a forged MAC', `${good.slice(0, -1)}${good.endsWith('A') ? 'B' : 'A'}`, stale, 1],
    ['of another build', mintViewToken(keys, { viewId: 'acct', buildId: 'build-older', sessionBinding: sessionBinding(SESSIONS.alice.id), issuedAt: clock, expiresAt: clock + 900_000 }), stale, 1],
    ['of another view', tokenFor(SESSIONS.alice, 'pub'), stale, 1],
    ['of another session', tokenFor(SESSIONS.anon, 'acct'), stale, 1],
    ['expired', tokenFor(SESSIONS.alice, 'acct', clock - 900_000), expired, 1],
  ];
  for (const [name, token, answer, macs] of cases) {
    assert.deepEqual(refusal(await event(pay(), { token })), answer, `${name}: a well-formed input`);
    for (const [input, body] of BAD_INPUTS) {
      let r;
      assert.equal(await macsDuring(async () => {
        r = await event(body, { token });
      }), macs, `${name}, ${input}: at most the one HMAC of its check`);
      assert.deepEqual(refusal(r), answer, `${name}: ${input}`);
      assert.equal(r.headers.get('cache-control'), 'no-store');
    }
  }
  // The anonymous session on a private view: UNAUTHENTICATED with a well-formed input, so with a bad one too.
  const unauthenticated = { status: 401, e: 'UNAUTHENTICATED', m: 'Sesión no válida.', r: 'none' };
  const notHis = tokenFor(SESSIONS.alice, 'acct');
  assert.deepEqual(refusal(await event(pay(), { who: 'anon', token: notHis })), unauthenticated);
  for (const [input, body] of BAD_INPUTS) assert.deepEqual(refusal(await event(body, { who: 'anon', token: notHis })), unauthenticated, input);
  assert.equal(calls.length, before, 'no refused request reached an adapter');
});

test('static form: a form token that does not verify is the token\'s refusal whatever the input is; one that verifies and a bad input is the input\'s refusal and spends nothing', async () => {
  process.env.LUXEL_TRUST_PROXY = '127.0.0.1,::1';
  const short = [PROTOCOL_VERSION, 'login', 0, 0, ['a']];
  const stale = { status: 403, e: 'TOKEN_INVALID', m: 'Token de formulario inválido.', r: 'refresh' };
  const forged = `f1.g1.${'A'.repeat(22)}.aaaa.zzzz.${'B'.repeat(22)}`;
  for (const [name, token] of [['a forged form token', forged], ['a view token', tokenFor(SESSIONS.alice, 'login')], ['of the token alphabet', 'x'.repeat(20)]]) {
    assert.deepEqual(refusal(await staticLogin({ token })), stale, `${name}: a well-formed input`);
    assert.deepEqual(refusal(await staticLogin({ token, body: short })), stale, `${name}: an input missing`);
  }
  // Unchanged: a token that verifies, and no token.
  const token = (await call('/_luxel/view/login', { headers: meta })).json.viewToken;
  assert.deepEqual(refusal(await staticLogin({ token, body: short })), invalid('$[4]'));
  assert.deepEqual(refusal(await staticLogin({ token, body: short })), invalid('$[4]'), 'the refused form did not spend the token');
  for (const none of [null, '', 'f1.short']) {
    assert.deepEqual(refusal(await staticLogin({ token: 'unused', headers: { Avt: none } })), invalid('Avt'));
    assert.deepEqual(refusal(await staticLogin({ token: 'unused', headers: { Avt: none }, body: short })), invalid('Avt'));
    assert.equal(await macsDuring(() => staticLogin({ token: 'unused', headers: { Avt: none }, body: short })), 0);
  }
  assert.equal((await staticLogin({ token, username: 'kept' })).status, 200, 'the same token, a well-formed input: accepted once');
  assert.deepEqual(refusal(await staticLogin({ token, username: 'kept' })), stale, 'and spent');
  // Expired, with a bad input: the form is told it expired.
  const old = (await call('/_luxel/view/login', { headers: meta })).json.viewToken;
  clock += 121_000;
  assert.deepEqual(refusal(await staticLogin({ token: old, body: short })), { status: 401, e: 'TOKEN_EXPIRED', m: 'El formulario caducó. Vuelve a intentarlo.', r: 'refresh' });
});

async function staticLogin({ username = 'demo', password = 'pw', headers = {}, token, body } = {}) {
  const from = `198.51.100.${(address++ % 250) + 1}`;
  const t = token ?? (await call('/_luxel/view/login', { headers: meta })).json.viewToken;
  return call('/_luxel/event', {
    method: 'POST',
    headers: { ...meta, Origin: origin, 'Content-Type': 'application/json', Avt: t, 'X-Forwarded-For': from, ...headers },
    body: JSON.stringify(body ?? [PROTOCOL_VERSION, 'login', 0, 0, [username, password]]),
  });
}

test('static form: Fetch Metadata and Origin both required, versions, the legacy header, the grammar', async () => {
  process.env.LUXEL_TRUST_PROXY = '127.0.0.1,::1';
  const cases = [
    ['no Fetch Metadata', { headers: { 'Sec-Fetch-Site': null, 'Sec-Fetch-Mode': null, 'Sec-Fetch-Dest': null } }, 403, /navegador actual \(Fetch Metadata\)/],
    ['same-site', { headers: { 'Sec-Fetch-Site': 'same-site' } }, 403, /Origen no permitido/],
    ['no Origin', { headers: { Origin: null } }, 403, /Origen no permitido/],
    ['another version', { body: ['0.8.1', 'login', 0, 0, ['a', 'b']] }, 400, /no soportada/],
    ['the legacy header', { headers: { 'X-Luxel-View': 'x' } }, 400, /obsoleta/],
    ['an event id on the read', { body: [PROTOCOL_VERSION, 'login', 0, EID, 0, ['a', 'b']] }, 400, /Mensaje inválido/],
    ['a forged token', { token: `f1.g1.${'A'.repeat(22)}.aaaa.zzzz.${'B'.repeat(22)}` }, 403, /Token de formulario inválido/],
  ];
  for (const [name, opts, status, message] of cases) {
    const r = await staticLogin(opts);
    assert.equal(r.status, status, `${name}: ${r.text}`);
    assert.match(r.json.m, message, name);
  }
  const expiredToken = (await call('/_luxel/view/login', { headers: meta })).json.viewToken;
  clock += 121_000;
  const expired = await staticLogin({ token: expiredToken });
  assert.equal(expired.status, 401);
  assert.equal(expired.json.e, 'TOKEN_EXPIRED');
});

test('static form: a token once; signs in through the framework with no session of its own', async () => {
  calls.length = 0;
  signedIn = [];
  const token = (await call('/_luxel/view/login', { headers: meta })).json.viewToken;
  next = { ok: true, stateVersion: 0, ops: [], replayed: false, signIn: { userId: 'u-demo' } };
  const first = await staticLogin({ token, username: 'once' });
  assert.equal(first.status, 200, first.text);
  assert.deepEqual(first.headers.getSetCookie(), ['sid=new; Path=/; HttpOnly']);
  // 2026-12-08 RT3B-1-R2: adapters get a copy
  assert.deepEqual(calls[0].session, STATIC_SESSION, 'no cookie: the handler sees the static session');
  assert.deepEqual(calls[0].event, { event: 'session.login', stateVersion: 0, payload: { username: 'once', password: 'pw' } });
  assert.deepEqual(signedIn[0], { previous: null, principal: { userId: 'u-demo' } }, 'no session to drop');
  const again = await staticLogin({ token, username: 'twice' });
  assert.equal(again.status, 403);
  assert.equal(again.json.e, 'TOKEN_INVALID');
  // A cookie the request carries is passed on, so that signing in drops it.
  const carried = await staticLogin({ headers: { Cookie: 'sid=alice' }, username: 'carried' });
  assert.equal(carried.status, 200);
  // 2026-12-08 RT3B-1-R2: adapters get a copy
  assert.deepEqual(calls.at(-1).session, SESSIONS.alice);
});

test('static form: per-address and per-account limits; accountLimit handler and delay', async () => {
  // Per account: 3 attempts for "victim" from 3 addresses, the 4th from a 4th address is refused.
  for (let i = 0; i < 3; i += 1) assert.equal((await staticLogin({ username: 'Victim ' })).status, 200);
  const locked = await staticLogin({ username: 'victim' });
  assert.equal(locked.status, 429, 'the account is trimmed and lower-cased');
  assert.equal(locked.json.e, 'RATE_LIMITED');
  assert.ok(Number(locked.headers.get('retry-after')) >= 1);
  // Per address: one address, 3 accounts, the 4th refused.
  const same = { 'X-Forwarded-For': '203.0.113.77' };
  for (const u of ['p1', 'p2', 'p3']) assert.equal((await staticLogin({ username: u, headers: same })).status, 200);
  assert.equal((await staticLogin({ username: 'p4', headers: same })).status, 429);
  // handler: the attempt goes on, marked throttled.
  accountLimit = 'handler';
  calls.length = 0;
  const told = await staticLogin({ username: 'victim' });
  assert.equal(told.status, 200);
  assert.equal(calls[0].event.throttled, true);
  const fresh = await staticLogin({ username: 'unlimited' });
  assert.equal(fresh.status, 200);
  assert.equal(calls[1].event.throttled, undefined, 'only a spent account is throttled');
  // delay: the attempt waits for the next slot, then goes on.
  accountLimit = 'delay';
  for (let i = 0; i < 3; i += 1) await staticLogin({ username: 'slow' });
  const started = Date.now();
  const waited = await staticLogin({ username: 'slow' });
  assert.equal(waited.status, 200, waited.text);
  assert.ok(Date.now() - started >= 500, 'it waited');
  accountLimit = 'refuse';
  delete process.env.LUXEL_TRUST_PROXY;
});

test('logout: POST only, Fetch Metadata and Origin, a session, its CSRF token; 204 clears the cookie and the cache', async () => {
  const logout = (headers = {}, method = 'POST') => call('/_luxel/logout', { method, headers: { ...meta, Origin: origin, Cookie: 'sid=alice', 'X-CSRF-Token': SESSIONS.alice.csrfToken, ...headers } });
  const refusals = [
    ['GET', () => logout({}, 'GET'), 405, { e: 'VALIDATION', m: 'Método no permitido.', r: 'none' }],
    ['cross-site', () => logout({ 'Sec-Fetch-Site': 'cross-site' }), 403, { e: 'FORBIDDEN', m: 'Origen no permitido.', r: 'none' }],
    ['no Origin', () => logout({ Origin: null }), 403, { e: 'FORBIDDEN', m: 'Origen no permitido.', r: 'none' }],
    ['another Origin', () => logout({ Origin: 'https://evil.example' }), 403, { e: 'FORBIDDEN', m: 'Origen no permitido.', r: 'none' }],
    ['no session', () => logout({ Cookie: null }), 401, { e: 'UNAUTHENTICATED', m: 'Sesión no válida.', r: 'none' }],
    ['no CSRF', () => logout({ 'X-CSRF-Token': null }), 403, { e: 'FORBIDDEN', m: 'Token CSRF ausente o inválido.', r: 'none' }],
    ['a wrong CSRF', () => logout({ 'X-CSRF-Token': 'csrf-alice-012345678X' }), 403, { e: 'FORBIDDEN', m: 'Token CSRF ausente o inválido.', r: 'none' }],
    ["another session's CSRF", () => logout({ 'X-CSRF-Token': SESSIONS.anon.csrfToken }), 403, { e: 'FORBIDDEN', m: 'Token CSRF ausente o inválido.', r: 'none' }],
  ];
  ended = [];
  for (const [name, run, status, body] of refusals) {
    const r = await run();
    assert.equal(r.status, status, `${name}: ${r.text}`);
    assert.deepEqual(r.json, body, name);
    assert.equal(r.headers.get('cache-control'), 'no-store', name);
  }
  assert.equal((await logout({}, 'GET')).headers.get('allow'), 'POST');
  assert.equal(ended.length, 0, 'no refused logout ended a session');
  const ok = await logout();
  assert.equal(ok.status, 204);
  assert.equal(ok.text, '');
  assert.equal(ok.headers.get('set-cookie'), 'sid=; Max-Age=0');
  assert.equal(ok.headers.get('clear-site-data'), '"cache"');
  assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.deepEqual(ended.map((s) => s.userId), ['u-alice'], 'the session that asked, once');
  // A browser that sends no Fetch Metadata: Origin and the CSRF token decide.
  assert.equal((await logout({ 'Sec-Fetch-Site': null, 'Sec-Fetch-Mode': null, 'Sec-Fetch-Dest': null })).status, 204);
  // Without endSession the endpoint does not exist; the rate limit applies before any check.
  const logs = [];
  const bare = createGateway({ views: [adapter('acct')], manifests: (id) => MANIFESTS[id], resolveSession: () => SESSIONS.alice, viewKeys: keys, rateLimiter: createRateLimiter({ capacity: 1, refillPerSecond: 0.5 }), logger: (...a) => logs.push(a), now: () => clock });
  const limitedEnd = createGateway({ views: [adapter('acct')], manifests: (id) => MANIFESTS[id], resolveSession: () => SESSIONS.alice, endSession: async () => 'sid=; Max-Age=0', viewKeys: keys, rateLimiter: createRateLimiter({ capacity: 1, refillPerSecond: 0.5 }), logger: (...a) => logs.push(a), now: () => clock });
  for (const [g, check] of [
    [bare, async (o) => {
      const r = await callAt(o, '/_luxel/logout');
      assert.equal(r.status, 404);
      assert.deepEqual(r.json, { e: 'NOT_FOUND', m: 'No encontrado.', r: 'none' });
    }],
    [limitedEnd, async (o) => {
      assert.equal((await callAt(o, '/_luxel/logout')).status, 204);
      const r = await callAt(o, '/_luxel/logout');
      assert.equal(r.status, 429);
      assert.equal(r.headers.get('retry-after'), '2');
      assert.deepEqual({ ...r.json, w: 0 }, { e: 'RATE_LIMITED', m: 'Demasiadas solicitudes.', r: 'retry', w: 0 });
      const line = logs.find(([, msg]) => msg === 'luxel.logout');
      assert.ok(line, 'the logout is logged');
      assert.equal(line[2].status, 204);
      assert.ok(!JSON.stringify(line).includes(SESSIONS.alice.id), 'never the session id');
    }],
  ]) {
    const s = createServer((req, res) => g.handle(req, res));
    await new Promise((d) => s.listen(0, '127.0.0.1', d));
    try {
      await check(`http://127.0.0.1:${s.address().port}`);
    } finally {
      s.closeAllConnections();
      s.close();
    }
  }
});

/** A logout request against another gateway, with the headers a browser sends. */
function callAt(o, path) {
  const url = new URL(`${o}${path}`);
  return new Promise((resolve, reject) => {
    const r = request({ host: url.hostname, port: url.port, path: url.pathname, method: 'POST', headers: { ...meta, Origin: o, 'X-CSRF-Token': SESSIONS.alice.csrfToken } }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {}
        resolve({ status: res.statusCode, json, headers: new Headers(Object.entries(res.headers).map(([k, v]) => [k, String(v)])) });
      });
    });
    r.on('error', reject);
    r.end();
  });
}
