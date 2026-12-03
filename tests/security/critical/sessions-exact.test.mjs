// Sprint 11 (H-MUTATION, second pass): the memory session store's bounds, what the final mutation
// run left untested. Every expired row is purged before anything is evicted (the count left for
// purgeExpired shows it), at the anonymous cap and at the total cap; a sign-in never takes an
// anonymous session's room while the store has room; rows passed in at start-up are counted by
// what they are, whatever their order; a cookie part without "=" does not stop the search; the
// store says what it is; the HTTP delegate refuses a session whose principal is missing.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemorySessionStore, hashSessionId, httpSessionDelegate, newSessionId, readSessionCookie, SESSION_COOKIE } from '../../../packages/gateway/dist/src/session-store.js';

test('at the anonymous cap, every expired row is purged first (not only the oldest)', async () => {
  let t = 0;
  const store = createMemorySessionStore({ now: () => t, maxSessions: 100, maxAnonymousSessions: 2, lifetimes: { anonymousMs: 10 } });
  try {
    assert.equal(store.kind, 'memory');
    await store.createAnonymous();
    await store.createAnonymous();
    t = 10;
    const fresh = await store.createAnonymous();
    assert.equal(await store.purgeExpired(), 0, 'both expired rows went at the cap, nothing left to purge');
    assert.ok(await store.resolve(fresh.id));
  } finally {
    await store.close();
  }
});

test('at the total cap, every expired row is purged first', async () => {
  let t = 0;
  const store = createMemorySessionStore({ now: () => t, maxSessions: 2, lifetimes: { authenticatedMs: 10 } });
  try {
    await store.rotate(null, { userId: 'a' });
    await store.rotate(null, { userId: 'b' });
    t = 10;
    const c = await store.rotate(null, { userId: 'c' });
    assert.equal(await store.purgeExpired(), 0, 'both expired rows went at the cap');
    assert.ok(await store.resolve(c.id));
  } finally {
    await store.close();
  }
});

test('a sign-in never takes an anonymous session\'s room while the store has room', async () => {
  const store = createMemorySessionStore({ now: () => 0, maxSessions: 10, maxAnonymousSessions: 1 });
  try {
    const visitor = await store.createAnonymous();
    const user = await store.rotate(null, { userId: 'u' });
    assert.ok(await store.resolve(visitor.id), 'the anonymous cap is for anonymous sessions only');
    assert.ok(await store.resolve(user.id));
  } finally {
    await store.close();
  }
});

test('rows passed in at start-up: a signed-in row stays signed-in whatever its place in the map', async () => {
  const map = new Map([
    ['h-user', { principal: { userId: 'kept' }, createdAt: 0, expiresAt: 1e12 }],
    ['h-anon', { principal: null, createdAt: 0, expiresAt: 1e12 }],
  ]);
  const store = createMemorySessionStore({ now: () => 0, maxSessions: 10, maxAnonymousSessions: 1, map });
  try {
    await store.createAnonymous();
    await store.createAnonymous();
    assert.equal(map.has('h-user'), true, 'an anonymous visit never evicts a signed-in row');
    assert.equal(map.has('h-anon'), false);
  } finally {
    await store.close();
  }
});

test('the session cookie: a part without "=" does not stop the search', () => {
  const id = newSessionId();
  assert.equal(readSessionCookie(`${SESSION_COOKIE}x; ${SESSION_COOKIE}=${id}`), id);
  assert.equal(readSessionCookie(`${SESSION_COOKIE.slice(0, -1)}; ${SESSION_COOKIE}=${id}`), id);
  assert.equal(readSessionCookie(`=${id}; ${SESSION_COOKIE}=${id}`), id);
  assert.equal(hashSessionId(id).length > 0, true);
});

test('HTTP delegate: a session without a principal field is refused, not a crash', async () => {
  const answer = (body) => async () => new Response(JSON.stringify(body), { status: 200 });
  const at = (body) => httpSessionDelegate({ url: 'https://backend.example', secret: 's'.repeat(32), fetch: answer(body) });
  assert.equal(await at({ createdAt: 1, expiresAt: 2 }).validate('k'), null, 'principal missing');
  assert.deepEqual(await at({ principal: null, createdAt: 1, expiresAt: 2 }).validate('k'), { principal: null, createdAt: 1, expiresAt: 2 });
});

test('below the caps, opening a session purges nothing (the scan of every row runs only at a cap)', async () => {
  let t = 0;
  const store = createMemorySessionStore({ now: () => t, maxSessions: 100, maxAnonymousSessions: 50, lifetimes: { anonymousMs: 10, authenticatedMs: 10 } });
  try {
    await store.createAnonymous();
    await store.rotate(null, { userId: 'u' });
    t = 10;
    await store.createAnonymous();
    await store.rotate(null, { userId: 'v' });
    assert.equal(await store.purgeExpired(), 2, 'both expired rows were still there');
  } finally {
    await store.close();
  }
});
