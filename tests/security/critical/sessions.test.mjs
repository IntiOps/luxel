// Sprint 11 (H-MUTATION): the session store's checks, exactly, in process: the CSRF comparison, the
// cookie parser and writer, the memory store's lifetimes and eviction (RT-2: anonymous sessions never
// evict a signed-in one), expiry, rotation and logout, the delegated store and the HTTP delegate's
// validation of what the app's backend answers.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clearedSessionCookie,
  createDelegatedSessionStore,
  createMemorySessionStore,
  csrfFor,
  csrfMatches,
  DEFAULT_LIFETIMES,
  hashSessionId,
  httpSessionDelegate,
  newSessionId,
  readSessionCookie,
  SESSION_COOKIE,
  sessionSetCookie,
  storeSessions,
} from '../../../packages/gateway/dist/src/session-store.js';

const MIN = 60_000;

test('lifetimes: 30 minutes anonymous, 8 hours signed in, frozen', () => {
  assert.deepEqual({ ...DEFAULT_LIFETIMES }, { anonymousMs: 30 * MIN, authenticatedMs: 8 * 60 * MIN });
  assert.ok(Object.isFrozen(DEFAULT_LIFETIMES));
});

test('csrfMatches: only the exact token of the session', () => {
  const record = { csrfToken: csrfFor(newSessionId()) };
  assert.equal(csrfMatches(record, record.csrfToken), true);
  for (const bad of [undefined, null, 42, '', `${record.csrfToken}x`, record.csrfToken.slice(1), `${record.csrfToken[0] === 'x' ? 'y' : 'x'}${record.csrfToken.slice(1)}`, csrfFor(newSessionId())]) assert.equal(csrfMatches(record, bad), false, String(bad));
  assert.equal(csrfMatches({ csrfToken: '' }, ''), false, 'an empty token never matches, even an empty one');
});

test('readSessionCookie: the named cookie only, trimmed, a well-formed id only', () => {
  const id = newSessionId();
  assert.equal(readSessionCookie(undefined), null);
  assert.equal(readSessionCookie(''), null);
  assert.equal(readSessionCookie(`${SESSION_COOKIE}=${id}`), id);
  assert.equal(readSessionCookie(`a=1;  ${SESSION_COOKIE} =  ${id}  ; b=2`), id, 'spaces around name and value');
  assert.equal(readSessionCookie(`x${SESSION_COOKIE}=${id}`), null, 'another cookie whose name ends like it');
  assert.equal(readSessionCookie(`${SESSION_COOKIE}x=${id}`), null);
  assert.equal(readSessionCookie(`${SESSION_COOKIE}`), null, 'no value');
  assert.equal(readSessionCookie(`junk; ${SESSION_COOKIE}=${id}`), id, 'a part without "=" is skipped');
  assert.equal(readSessionCookie(`${SESSION_COOKIE}=not-an-id`), null);
  assert.equal(readSessionCookie(`${SESSION_COOKIE}=${id}x`), null);
  assert.equal(readSessionCookie(`${SESSION_COOKIE}=bad; ${SESSION_COOKIE}=${id}`), null, 'the first one decides');
  assert.equal(readSessionCookie(`other=${id}`, 'other'), id, 'a configured name');
});

test('sessionSetCookie: Max-Age in whole seconds left, never negative; the cleared cookie', () => {
  const id = newSessionId();
  assert.equal(sessionSetCookie({ id, expiresAt: 10_999 }, 1_000), `${SESSION_COOKIE}=${id}; Path=/; Max-Age=9; HttpOnly; Secure; SameSite=Strict`);
  assert.match(sessionSetCookie({ id, expiresAt: 1_000 }, 5_000), /Max-Age=0;/);
  assert.match(sessionSetCookie({ id, expiresAt: 3_601_000 }, 1_000), /Max-Age=3600;/);
  assert.equal(clearedSessionCookie(), `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`);
});

test('memory store: lifetimes, expiry at the instant, rotation, logout, revocation, ids hashed', async () => {
  let t = 1_000_000;
  const map = new Map();
  const store = createMemorySessionStore({ now: () => t, map });
  try {
    const anon = await store.createAnonymous();
    assert.equal(anon.principal, null);
    assert.equal(anon.expiresAt - anon.createdAt, 30 * MIN);
    assert.equal(anon.csrfToken, csrfFor(anon.id));
    assert.ok(map.has(hashSessionId(anon.id)) && !map.has(anon.id), 'kept under the hash only');
    const user = await store.rotate(anon.id, { userId: 'u1', roles: ['a'], displayName: 'Ana' });
    assert.equal(user.expiresAt - user.createdAt, 8 * 60 * MIN);
    assert.equal(await store.resolve(anon.id), null, 'rotation drops the previous session');
    assert.deepEqual((await store.resolve(user.id)).principal, { userId: 'u1', roles: ['a'], displayName: 'Ana' });
    assert.ok(Object.isFrozen((await store.resolve(user.id)).principal));
    const u2 = await store.rotate('not-an-id', { userId: 'u2' });
    assert.equal(u2.principal.userId, 'u2', 'a malformed previous id is ignored');
    assert.equal(await store.resolve('not-an-id'), null);
    t = user.expiresAt - 1;
    assert.ok(await store.resolve(user.id), 'alive until its expiry');
    t = user.expiresAt;
    assert.equal(await store.resolve(user.id), null, 'expired at the instant');
    assert.equal(map.has(hashSessionId(user.id)), false, 'and dropped');
    t = 2_000_000;
    const a = await store.rotate(null, { userId: 'u3' });
    const b = await store.rotate(null, { userId: 'u3' });
    await store.logout(a.id);
    assert.equal(await store.resolve(a.id), null);
    await store.logout('not-an-id');
    assert.equal(await store.revokeUser('u3'), 1);
    assert.equal(await store.resolve(b.id), null);
    const c = await store.createAnonymous();
    assert.equal(await store.purgeExpired(c.expiresAt - 1), 0);
    assert.equal(await store.purgeExpired(c.expiresAt), 1, 'the anonymous one (30 min) first');
    assert.equal(await store.purgeExpired(u2.expiresAt - 1), 0);
    assert.equal(await store.purgeExpired(u2.expiresAt), 1, 'then u2 (8 h)');
    assert.equal(map.size, 0);
  } finally {
    await store.close();
  }
});

test('memory store (RT-2): anonymous sessions have their own cap, evict only each other, and a signed-in one is evicted only by a sign-in', async () => {
  let t = 0;
  const store = createMemorySessionStore({ now: () => t, maxSessions: 4 });
  try {
    // maxAnonymousSessions defaults to half of maxSessions (2).
    const a1 = await store.createAnonymous();
    t += 1;
    const a2 = await store.createAnonymous();
    t += 1;
    const a3 = await store.createAnonymous();
    assert.equal(await store.resolve(a1.id), null, 'the oldest anonymous session made room');
    assert.ok(await store.resolve(a2.id));
    assert.ok(await store.resolve(a3.id));
    const u1 = await store.rotate(null, { userId: 'u1' });
    const u2 = await store.rotate(null, { userId: 'u2' });
    // Full (4): a sign-in takes the room of the oldest anonymous session, never a signed-in one.
    const u3 = await store.rotate(null, { userId: 'u3' });
    assert.equal(await store.resolve(a2.id), null);
    assert.ok(await store.resolve(a3.id));
    for (const u of [u1, u2, u3]) assert.ok(await store.resolve(u.id));
    // An anonymous flood never evicts a signed-in session.
    for (let i = 0; i < 20; i += 1) await store.createAnonymous();
    for (const u of [u1, u2, u3]) assert.ok(await store.resolve(u.id), 'signed-in sessions survive');
    // With no anonymous session left to take, a sign-in evicts the oldest session.
    const u4 = await store.rotate(null, { userId: 'u4' });
    const u5 = await store.rotate(null, { userId: 'u5' });
    assert.equal(await store.resolve(u1.id), null, 'the oldest signed-in session, by another sign-in');
    for (const u of [u2, u3, u4, u5]) assert.ok(await store.resolve(u.id));
  } finally {
    await store.close();
  }
  // Expired sessions are purged before anything valid is evicted.
  t = 0;
  const purging = createMemorySessionStore({ now: () => t, maxSessions: 2, maxAnonymousSessions: 1, lifetimes: { anonymousMs: 10 } });
  try {
    const first = await purging.rotate(null, { userId: 'p1' });
    const old = await purging.createAnonymous();
    t = 10;
    const fresh = await purging.createAnonymous();
    assert.ok(await purging.resolve(fresh.id));
    assert.equal(await purging.resolve(old.id), null);
    t = 11;
    const second = await purging.rotate(null, { userId: 'p2' });
    assert.ok(await purging.resolve(first.id), 'the expired anonymous row was purged, the signed-in one kept');
    assert.ok(await purging.resolve(second.id));
  } finally {
    await purging.close();
  }
  // maxAnonymousSessions never exceeds maxSessions; an explicit value is honoured.
  const capped = createMemorySessionStore({ now: () => 0, maxSessions: 3, maxAnonymousSessions: 10 });
  try {
    const ids = [];
    for (let i = 0; i < 4; i += 1) ids.push((await capped.createAnonymous()).id);
    assert.equal(await capped.resolve(ids[0]), null);
    for (const id of ids.slice(1)) assert.ok(await capped.resolve(id));
  } finally {
    await capped.close();
  }
  const explicit = createMemorySessionStore({ now: () => 0, maxSessions: 10, maxAnonymousSessions: 1 });
  try {
    const x = await explicit.createAnonymous();
    const y = await explicit.createAnonymous();
    assert.equal(await explicit.resolve(x.id), null);
    assert.ok(await explicit.resolve(y.id));
  } finally {
    await explicit.close();
  }
  // Rows passed in at start-up: the anonymous ones are counted (and evicted) as anonymous.
  const map = new Map([
    ['h-anon', { principal: null, createdAt: 0, expiresAt: 1e12 }],
    ['h-user', { principal: { userId: 'kept' }, createdAt: 0, expiresAt: 1e12 }],
  ]);
  const preloaded = createMemorySessionStore({ now: () => 0, maxSessions: 4, maxAnonymousSessions: 1, map });
  try {
    await preloaded.createAnonymous();
    assert.equal(map.has('h-anon'), false, 'the preloaded anonymous row made room');
    assert.equal(map.has('h-user'), true);
  } finally {
    await preloaded.close();
  }
});

test('the default capacity is 50 000 sessions', async () => {
  const map = new Map();
  for (let i = 0; i < 50_000; i += 1) map.set(`h${i}`, { principal: { userId: `u${i}` }, createdAt: 0, expiresAt: 1e12 });
  const store = createMemorySessionStore({ now: () => 0, map });
  try {
    await store.rotate(null, { userId: 'new' });
    assert.equal(map.size, 50_000);
    assert.equal(map.has('h0'), false, 'the oldest made room at 50 000');
  } finally {
    await store.close();
  }
});

test('delegated store: the backend decides, the expiry is checked here too, ids travel hashed', async () => {
  let t = 1_000;
  const calls = [];
  const kept = new Map();
  const delegate = {
    open: async (key, s) => {
      calls.push(['open', key]);
      kept.set(key, s);
    },
    validate: async (key) => kept.get(key) ?? null,
    revoke: async (key) => {
      calls.push(['revoke', key]);
      kept.delete(key);
    },
    revokeUser: async () => 7,
    purge: async (now) => now,
  };
  const store = createDelegatedSessionStore(delegate, { now: () => t });
  assert.equal(store.kind, 'delegated');
  assert.equal(store.shared, true);
  assert.equal(createDelegatedSessionStore(delegate, { shared: false }).shared, false);
  const anon = await store.createAnonymous();
  assert.equal(anon.expiresAt - anon.createdAt, 30 * MIN);
  assert.deepEqual(calls[0], ['open', hashSessionId(anon.id)]);
  const user = await store.rotate(anon.id, { userId: 'u' });
  assert.equal(user.expiresAt - user.createdAt, 8 * 60 * MIN);
  assert.deepEqual(calls[1], ['revoke', hashSessionId(anon.id)]);
  await store.rotate('not-an-id', { userId: 'v' });
  assert.equal(calls.filter((c) => c[0] === 'revoke').length, 1, 'a malformed previous id revokes nothing');
  assert.ok(await store.resolve(user.id));
  assert.equal(await store.resolve('not-an-id'), null);
  t = user.expiresAt;
  assert.equal(await store.resolve(user.id), null, 'a backend that forgets the expiry is not trusted');
  await store.logout(user.id);
  await store.logout('not-an-id');
  assert.equal(calls.filter((c) => c[0] === 'revoke').length, 2);
  assert.equal(await store.revokeUser('u'), 7);
  assert.equal(await store.purgeExpired(), t);
  assert.equal(await store.purgeExpired(5), 5);
});

test('HTTP delegate: http(s) only, a secret of 32+ characters, the bearer header, the status only, what the backend answers validated', async () => {
  const secret = 's'.repeat(32);
  assert.throws(() => httpSessionDelegate({ url: 'ftp://x', secret }), /url must be http\(s\)/);
  assert.throws(() => httpSessionDelegate({ url: 'file:///x', secret }), /url must be http\(s\)/);
  assert.throws(() => httpSessionDelegate({ url: 'xhttp://x', secret }), /url must be http\(s\)/);
  assert.throws(() => httpSessionDelegate({ url: 'http://x', secret: 's'.repeat(31) }), /at least 32 characters/);
  assert.doesNotThrow(() => httpSessionDelegate({ url: 'https://x', secret }));
  const seen = [];
  let answer = { status: 200, body: '' };
  const fake = async (url, init) => {
    seen.push({ url, init });
    return { ok: answer.status < 400, status: answer.status, text: async () => answer.body };
  };
  const d = httpSessionDelegate({ url: 'http://backend/internal/sessions/', secret, fetch: fake });
  await d.open('k1', { principal: null, createdAt: 1, expiresAt: 2 });
  assert.equal(seen[0].url, 'http://backend/internal/sessions/open', 'one slash, the operation appended');
  assert.equal(seen[0].init.method, 'POST');
  assert.deepEqual(seen[0].init.headers, { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` });
  assert.deepEqual(JSON.parse(seen[0].init.body), { key: 'k1', principal: null, createdAt: 1, expiresAt: 2 });
  answer = { status: 503, body: 'secret detail from the backend' };
  await assert.rejects(d.revoke('k1'), (e) => e.message === 'session delegate: revoke answered HTTP 503');
  const validate = async (body) => {
    answer = { status: 200, body: typeof body === 'string' ? body : JSON.stringify(body) };
    return d.validate('k');
  };
  assert.equal(await validate(''), null);
  assert.equal(await validate(null), null);
  assert.equal(await validate({ principal: null, createdAt: 1 }), null, 'no expiry');
  assert.equal(await validate({ principal: null, expiresAt: 2 }), null, 'no creation time');
  assert.equal(await validate({ principal: null, createdAt: '1', expiresAt: 2 }), null);
  assert.deepEqual(await validate({ principal: null, createdAt: 1, expiresAt: 2, extra: 'dropped' }), { principal: null, createdAt: 1, expiresAt: 2 });
  assert.deepEqual(await validate({ principal: { userId: 'u', roles: ['a', 'b'] }, createdAt: 1, expiresAt: 2 }), { principal: { userId: 'u', roles: ['a', 'b'] }, createdAt: 1, expiresAt: 2 });
  assert.deepEqual(await validate({ principal: { userId: 'u' }, createdAt: 1, expiresAt: 2 }), { principal: { userId: 'u' }, createdAt: 1, expiresAt: 2 });
  for (const principal of [{}, { userId: 5 }, { userId: 'u', roles: 'admin' }, { userId: 'u', roles: ['a', 5] }, { userId: 'u', roles: [5] }, 'u']) assert.equal(await validate({ principal, createdAt: 1, expiresAt: 2 }), null, JSON.stringify(principal));
  answer = { status: 200, body: JSON.stringify({ count: 3 }) };
  assert.equal(await d.revokeUser('u'), 3);
  assert.equal(seen.at(-1).url, 'http://backend/internal/sessions/revoke-user');
  assert.deepEqual(JSON.parse(seen.at(-1).init.body), { userId: 'u' });
  answer = { status: 200, body: JSON.stringify({ count: 'many' }) };
  assert.equal(await d.purge(9), 0, 'a count that is not a number is 0');
  assert.deepEqual(JSON.parse(seen.at(-1).init.body), { now: 9 });
  answer = { status: 200, body: '' };
  assert.equal(await d.revokeUser('u'), 0);
});

test('storeSessions: the cookie name, the session the gateway sees, login and logout cookies', async () => {
  let t = 0;
  const store = createMemorySessionStore({ now: () => t });
  try {
    const s = storeSessions(store, { now: () => t });
    const started = await s.startSession();
    assert.equal(started.session.userId, null);
    assert.equal(started.session.csrfToken, csrfFor(started.session.id));
    assert.equal(started.setCookie, sessionSetCookie({ id: started.session.id, expiresAt: 30 * MIN }, 0));
    assert.deepEqual(await s.resolveSession(`${SESSION_COOKIE}=${started.session.id}`), { id: started.session.id, userId: null, csrfToken: csrfFor(started.session.id) });
    const { record, setCookie } = await s.login(started.session.id, { userId: 'u', roles: ['r'], displayName: 'U' });
    assert.equal(setCookie, sessionSetCookie(record, 0));
    assert.equal(await s.resolveSession(`${SESSION_COOKIE}=${started.session.id}`), null);
    assert.deepEqual(await s.resolveSession(`${SESSION_COOKIE}=${record.id}`), { id: record.id, userId: 'u', csrfToken: csrfFor(record.id), roles: ['r'], displayName: 'U' });
    const plain = await s.login(null, { userId: 'p' });
    assert.deepEqual(await s.resolveSession(`${SESSION_COOKIE}=${plain.record.id}`), { id: plain.record.id, userId: 'p', csrfToken: csrfFor(plain.record.id) }, 'no roles or name when there are none');
    assert.equal(await s.resolveSession(undefined), null);
    assert.equal(await s.logout(record.id), clearedSessionCookie());
    assert.equal(await s.resolveSession(`${SESSION_COOKIE}=${record.id}`), null);
    const named = storeSessions(store, { cookie: 'other' });
    const n = await named.startSession();
    assert.match(n.setCookie, /^other=/);
    assert.ok(await named.resolveSession(`other=${n.session.id}`));
    assert.equal(await named.resolveSession(`${SESSION_COOKIE}=${n.session.id}`), null);
    t = 5_000;
    assert.match((await s.startSession()).setCookie, /Max-Age=1800;/, 'the clock option is used');
  } finally {
    await store.close();
  }
});
