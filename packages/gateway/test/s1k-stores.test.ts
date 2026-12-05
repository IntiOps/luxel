// Sprint 13.5, S1 review S1k (ADR-065 §16): what the identity gate needs from a session store.
//   - an open under an id the caller chose before the call (so an open whose answer is lost can be closed);
//   - a per-user revocation counter, raised when revokeUser starts and when it ends.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDelegatedSessionStore, createMemorySessionStore, httpSessionDelegate, newSessionId, type SessionDelegate } from '../src/session-store.js';

test('S1k: the memory store opens under the chosen id, refuses an invalid or open one, and counts revocations; control: no id, a new one', async () => {
  const store = createMemorySessionStore({ map: new Map() });
  const chosen = newSessionId();
  const opened = await store.rotate(null, { userId: 'u1' }, { id: chosen });
  assert.equal(opened.id, chosen);
  assert.ok(await store.resolve(chosen));
  await assert.rejects(store.rotate(null, { userId: 'u1' }, { id: chosen }), /already open/);
  await assert.rejects(store.createAnonymous({ id: 'not-a-session-id' }), /invalid session id/);
  const visitor = newSessionId();
  assert.equal((await store.createAnonymous({ id: visitor })).id, visitor);
  const plain = await store.createAnonymous();
  assert.notEqual(plain.id, visitor, 'control: without an id the store makes one');
  // S1m (ADR-065 §18): values come from one sequence (never given twice), not from 0.
  const before = await store.revocationEpoch?.('u1');
  const other = await store.revocationEpoch?.('u2');
  assert.equal(await store.revokeUser('u1'), 1);
  // S1l (ADR-065 §17): raised once, in the same atomic step as the deletes.
  const raised = await store.revocationEpoch?.('u1');
  assert.notEqual(raised, before, 'raised by the revocation');
  assert.equal(await store.revocationEpoch?.('u2'), other, 'control: another user');
});

test('S1k: the delegated store opens under the chosen id and passes the counter through only when the delegate has one', async () => {
  const keys: string[] = [];
  const delegate: SessionDelegate = {
    open: async (key) => void keys.push(key),
    validate: async () => null,
    revoke: async () => {},
    revokeUser: async () => 0,
    purge: async () => 0,
  };
  const without = createDelegatedSessionStore(delegate);
  assert.equal(without.revocationEpoch, undefined, 'no counter without the delegate\'s');
  const chosen = newSessionId();
  assert.equal((await without.rotate(null, { userId: 'u1' }, { id: chosen })).id, chosen);
  await assert.rejects(without.rotate(null, { userId: 'u1' }, { id: 'short' }), /invalid session id/);
  const withEpoch = createDelegatedSessionStore({ ...delegate, revocationEpoch: async () => 7 });
  assert.equal(await withEpoch.revocationEpoch?.('u1'), 7);
});

test('S1k: the HTTP delegate reads { epoch } and fails on anything else', async () => {
  let answer: unknown = { epoch: 3 };
  const fetch = (async () => new Response(JSON.stringify(answer), { status: 200 })) as typeof globalThis.fetch;
  const delegate = httpSessionDelegate({ url: 'http://127.0.0.1:9/sessions', secret: 's'.repeat(32), fetch });
  assert.equal(await delegate.revocationEpoch?.('u1'), 3);
  for (const bad of [{}, { epoch: -1 }, { epoch: 1.5 }, { epoch: '3' }, null]) {
    answer = bad;
    await assert.rejects((delegate.revocationEpoch as (u: string) => Promise<number>)('u1'), /no epoch/, JSON.stringify(bad));
  }
});
