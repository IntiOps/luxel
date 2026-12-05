// Stage S1-A (r7 review round 3): the adversarial set's liveness oracle asks the STORE, never what the host asked of
// it. identity-kit's `live`/`usable`/`liveOf`/`liveAmong` (startMemorySessionBackend, startPgSessionBackend) are what
// every adv-s1-* assertion of "the session ended" or "the session stays" rests on (assertEndedByDeadline included).
//
// Negative control: a store that IGNORES expiry (its own clock frozen, so a provisional session outlives its
// deadline in real time). The oracle must report that session live after its deadline; an oracle that inferred
// expiry from the deadline the host gave would call it gone while the store still resolves it.
// Positive control: the same opens on a store whose clock runs: gone at the deadline; confirmed: usable.
// The PostgreSQL half needs DATABASE_URL (default: the lab's, 127.0.0.1:54329), like the rest of the adv set.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hashSessionId } from '@luxel-framework/gateway';
import { startMemorySessionBackend, startPgSessionBackend } from './hosts/identity-kit.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const DEADLINE_MS = 80;

/** What assertEndedByDeadline does (adv-s1-*): wait past the host's deadline, then ask the oracle. */
async function endedByDeadline(backend, key) {
  const until = await backend.pendingUntil(key);
  if (until !== null && until > Date.now()) await sleep(until - Date.now() + 60);
  return (await backend.live(key)) === false;
}

/** A provisional open through the instrumented store (as luxel-host opens one for a request), and its key. */
async function provisionalOpen(backend, principal = null) {
  const pendingUntil = Date.now() + DEADLINE_MS;
  const record = principal
    ? await backend.store.rotate(null, principal, { pendingUntil, revocationEpoch: await backend.store.revocationEpoch(principal.userId) })
    : await backend.store.createAnonymous({ pendingUntil });
  return { record, key: hashSessionId(record.id) };
}

for (const [name, start] of [
  ['memory', (options) => startMemorySessionBackend(options)],
  ['postgres', (options) => startPgSessionBackend(options)],
]) {
  test(`[S1-A oracle] ${name}: a store that ignores expiry is seen live after the deadline (negative control)`, async () => {
    const frozen = Date.now();
    const backend = await start({ now: () => frozen });
    try {
      const { record, key } = await provisionalOpen(backend);
      assert.equal(await backend.live(key), true, 'live before the deadline');
      assert.equal(await backend.usable(key), false, 'a provisional session is not usable by another request');
      await sleep(DEADLINE_MS + 60);
      // The store still resolves it: the oracle must say so (the guarantee assertEndedByDeadline states).
      assert.notEqual(await backend.store.resolve(record.id, { provisional: true }), null, 'precondition: the store ignores the deadline');
      assert.equal(await backend.live(key), true, 'the oracle reports gone a session the store still resolves');
      assert.equal(await endedByDeadline(backend, key), false, 'assertEndedByDeadline would pass on a surviving session');
      // A signed-in open, by user: liveOf and liveAmong ask the store too.
      const signed = await provisionalOpen(backend, { userId: 'oracle-user' });
      await sleep(DEADLINE_MS + 60);
      assert.deepEqual(await backend.liveOf('oracle-user'), [signed.key], 'liveOf hides a session the store still resolves');
      assert.deepEqual(await backend.liveAmong([key, signed.key]), [key, signed.key], 'liveAmong hides a session the store still resolves');
    } finally {
      await backend.close();
    }
  });

  test(`[S1-A oracle] ${name}: control: a store whose clock runs ends the provisional session at its deadline; confirmed, it is usable`, async () => {
    const backend = await start({});
    try {
      const gone = await provisionalOpen(backend);
      assert.equal(await backend.live(gone.key), true, 'live before the deadline');
      assert.equal(await endedByDeadline(backend, gone.key), true, 'still live after its deadline');
      assert.equal(await backend.usable(gone.key), false, 'usable after its deadline');
      const kept = await provisionalOpen(backend, { userId: 'oracle-kept' });
      assert.equal(await backend.store.confirm(kept.record.id), true, 'confirmed');
      assert.equal(await backend.pendingUntil(kept.key), null, 'no deadline once confirmed');
      assert.equal(await backend.usable(kept.key), true, 'a confirmed session is usable');
      await sleep(DEADLINE_MS + 60);
      assert.equal(await backend.live(kept.key), true, 'a confirmed session outlives the deadline it was opened with');
      await backend.revokeUser('oracle-kept');
      assert.equal(await backend.live(kept.key), false, 'live after its user was revoked');
      assert.deepEqual(await backend.liveOf('oracle-kept'), [], 'liveOf after its user was revoked');
    } finally {
      await backend.close();
    }
  });
}

test('[S1-A oracle] memory: a row whose id the kit never saw is not judged silently', async () => {
  const backend = await startMemorySessionBackend({});
  try {
    const { key } = await provisionalOpen(backend);
    const row = backend.rows.get(key);
    backend.rows.set('f'.repeat(64), { ...row });
    await assert.rejects(backend.live('f'.repeat(64)), /whose id the kit never saw/);
    assert.equal(await backend.live('0'.repeat(64)), false, 'no row: not live');
  } finally {
    await backend.close();
  }
});
