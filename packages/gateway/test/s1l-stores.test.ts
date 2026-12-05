// Sprint 13.5, S1 review S1l (ADR-065 §17): the open is conditional on the user's revocation counter, atomically
// with any revocation; a refused open throws SessionRevokedError and inserts nothing.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDelegatedSessionStore, createMemorySessionStore, httpSessionDelegate, newSessionId, type SessionDelegate, SessionRevokedError } from '../src/session-store.js';

test('S1l: the memory store opens only under the current counter; a stale one is refused with nothing opened; control: the current one opens', async () => {
  const map = new Map();
  const store = createMemorySessionStore({ map });
  const epoch = await (store.revocationEpoch as (u: string) => Promise<number>)('u1');
  await store.revokeUser('u1');
  const chosen = newSessionId();
  await assert.rejects(store.rotate(null, { userId: 'u1' }, { id: chosen, revocationEpoch: epoch }), SessionRevokedError);
  assert.equal(await store.resolve(chosen), null, 'nothing opened');
  const current = await (store.revocationEpoch as (u: string) => Promise<number>)('u1');
  assert.ok(await store.rotate(null, { userId: 'u1' }, { revocationEpoch: current }), 'control');
});

test('S1l: the delegated store passes the condition to open; the HTTP delegate maps a 409 to SessionRevokedError and sends revocationEpoch', async () => {
  const conditions: unknown[] = [];
  const delegate: SessionDelegate = {
    open: async (_key, _session, condition) => void conditions.push(condition),
    validate: async () => null,
    revoke: async () => {},
    revokeUser: async () => 0,
    purge: async () => 0,
  };
  const store = createDelegatedSessionStore(delegate);
  await store.rotate(null, { userId: 'u1' }, { revocationEpoch: 4 });
  await store.rotate(null, { userId: 'u1' });
  assert.deepEqual(conditions, [{ revocationEpoch: 4 }, undefined]);

  const bodies: unknown[] = [];
  let status = 409;
  const fetch = (async (_url: string, init: { body: string }) => {
    bodies.push(JSON.parse(init.body));
    return new Response(status === 200 ? '{}' : '', { status });
  }) as unknown as typeof globalThis.fetch;
  const http = httpSessionDelegate({ url: 'http://127.0.0.1:9/sessions', secret: 's'.repeat(32), fetch });
  const session = { principal: { userId: 'u1' }, createdAt: 1, expiresAt: 2 };
  await assert.rejects(http.open('k', session, { revocationEpoch: 3 }), SessionRevokedError);
  assert.equal((bodies[0] as { revocationEpoch?: number }).revocationEpoch, 3);
  status = 500;
  await assert.rejects(http.open('k', session), /answered HTTP 500/, 'control: another status is a plain failure');
  status = 200;
  await http.open('k', session);
  assert.equal('revocationEpoch' in (bodies[2] as object), false, 'no condition, none sent');
});
