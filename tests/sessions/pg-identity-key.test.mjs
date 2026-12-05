// Sprint 13.5, S1 review round 1 (ADR-065): gateway identity with the bundled PostgreSQL session store.
// The store keeps the principal's `identityKey` (the binding of a session to the token's subject) in an
// `identity_key` column, added by its migration to a table created before the column existed.
//
// Needs a PostgreSQL: DATABASE_URL (default: the lab's, 127.0.0.1:54329). Each run uses tables of its own,
// dropped at the end.
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { after, before, test } from 'node:test';
// The identity gate is internal to luxel-host (not a public export): its built module is imported directly.
import { createGatewayIdentity, parseIdentityConfig } from '../../packages/gateway/dist/src/identity.js';
import { createPgSessionStore } from '@luxel-framework/postgres';
import pg from '../../examples/node_modules/pg/lib/index.js';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const suffix = randomBytes(4).toString('hex');
const FRESH = `luxel_session_idk_${suffix}`;
const OLD = `luxel_session_old_${suffix}`;
let pool;

before(async () => {
  pool = new pg.Pool({ connectionString: DATABASE_URL, max: 4 });
  // A table in the shape the store created before Sprint 13.5 (no identity_key), with one live row.
  await pool.query(`CREATE TABLE ${OLD} (id_hash text PRIMARY KEY, user_id text, roles text[], display_name text, created_at bigint NOT NULL, expires_at bigint NOT NULL)`);
  await pool.query(`INSERT INTO ${OLD} VALUES ('old-row', 'u-old', '{user}', 'Old', $1, $2)`, [Date.now(), Date.now() + 60_000]);
});
after(async () => {
  for (const table of [FRESH, OLD]) {
    await pool?.query(`DROP TABLE IF EXISTS ${table}`);
    // S1l/S1m: what the store's migration adds next to its table.
    await pool?.query(`DROP TABLE IF EXISTS ${table}_revocation`);
    await pool?.query(`DROP SEQUENCE IF EXISTS ${table}_rseq`);
  }
  await pool?.end();
});

test('review M7: the PostgreSQL store keeps principal.identityKey (a new table, and an existing table migrated in place); a principal without one stays without one', async () => {
  for (const table of [FRESH, OLD]) {
    const store = createPgSessionStore({ pool, table });
    const bound = await store.rotate(null, { userId: 'u-1', roles: ['user'], displayName: 'One', identityKey: 'k'.repeat(43) });
    assert.deepEqual((await store.resolve(bound.id))?.principal, { userId: 'u-1', roles: ['user'], displayName: 'One', identityKey: 'k'.repeat(43) }, table);
    const plain = await store.rotate(null, { userId: 'u-2' });
    assert.deepEqual((await store.resolve(plain.id))?.principal, { userId: 'u-2' }, `${table}: no identityKey given, none returned`);
  }
  const { rows } = await pool.query(`SELECT user_id, identity_key FROM ${OLD} WHERE id_hash = 'old-row'`);
  assert.deepEqual(rows, [{ user_id: 'u-old', identity_key: null }], 'the row written before the migration is kept, with no binding');
});

test('review M7: gateway identity over the PostgreSQL store opens a bound session (no 503) and refuses another subject with its cookie', async () => {
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const ISS = 'https://sso.example.test/realms/acme';
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const now = Date.now();
  const token = (sub) => {
    const input = `${b64({ alg: 'RS256', kid: 'rsa-1' })}.${b64({ iss: ISS, sub, aud: 'account', exp: Math.floor(now / 1000) + 300 })}`;
    return `${input}.${sign('sha256', Buffer.from(input), rsa.privateKey).toString('base64url')}`;
  };
  const keys = [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa-1' }];
  const logs = [];
  const identity = createGatewayIdentity({
    config: parseIdentityConfig({ mode: 'gateway-jwt', issuer: ISS, audience: 'account', jwksUrl: 'https://sso.example.test/jwks' }, { production: false }),
    store: createPgSessionStore({ pool, table: FRESH }),
    principal: (claims) => ({ userId: `u:${claims.sub}` }),
    logger: (...line) => logs.push(line),
    fetch: async () => new Response(JSON.stringify({ keys }), { status: 200 }),
  });
  const request = (headers) => ({ headers, rawHeaders: [], socket: { remoteAddress: '127.0.0.1' } });
  const opened = await identity.gate(request({ authorization: `Bearer ${token('alice')}` }));
  assert.ok(opened.ok && opened.session?.userId === 'u:alice', JSON.stringify({ opened, logs }));
  const cookie = opened.setCookie.split(';')[0];
  // S1u (ADR-065 §24): the session is provisional until the response gate confirms it; no other request resolves it
  // before. The gate is not in this test: the confirmation is asked here, as the gate asks it.
  const before = await identity.gate(request({ authorization: `Bearer ${token('alice')}`, cookie }), { establish: false });
  assert.ok(before.ok && before.session === null, 'an unconfirmed session is no session for another request');
  assert.equal(await opened.open.confirm(), 'confirmed');
  const kept = await identity.gate(request({ authorization: `Bearer ${token('alice')}`, cookie }));
  assert.ok(kept.ok && kept.session?.id === opened.session.id, 'the same subject keeps the session');
  const crossed = await identity.gate(request({ authorization: `Bearer ${token('bob')}`, cookie }));
  assert.ok(!crossed.ok && crossed.status === 401, 'another subject is refused');
  assert.ok(!logs.some((l) => l[1] === 'luxel.identity.store'), 'no store failure');
});

// Sprint 13.5, S1 review S1l (ADR-065 §17): a revocation that overlaps an open on PostgreSQL. A revocation in progress
// (its transaction holds the user's counter row) makes a conditional open wait, then refuses it; an open committed
// before the revocation is deleted by it.
test('S1l: an open conditional on the revocation counter waits for a revocation in progress and is then refused; one committed first is deleted by the revocation', async () => {
  const { SessionRevokedError } = await import('@luxel-framework/gateway');
  const table = `luxel_session_rev_${suffix}`;
  const store = createPgSessionStore({ pool, table });
  try {
    const epoch = await store.revocationEpoch('u-race');
    // A revocation in progress: the raise is done and the row held, the DELETE done, not committed yet.
    const revoker = await pool.connect();
    await revoker.query('BEGIN');
    await revoker.query(`UPDATE ${table}_revocation SET epoch = epoch + 1 WHERE user_id = $1`, ['u-race']);
    await revoker.query(`DELETE FROM ${table} WHERE user_id = $1`, ['u-race']);
    let settled = false;
    const opening = store.rotate(null, { userId: 'u-race' }, { revocationEpoch: epoch }).finally(() => (settled = true));
    // Harness (r3, item 6): the open's refusal is expected to reject this promise as soon as the COMMIT below lands in
    // the database, and its reply can be read before the COMMIT's own reply: `opening` was then rejected with no
    // handler yet, which node:test reports as a failure of this test (the SessionRevokedError, then a
    // PromiseRejectionHandledWarning when assert.rejects attached). A handler from the start; assert.rejects below
    // still checks the same promise.
    opening.catch(() => {});
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(settled, false, 'the open waits for the revocation');
    await revoker.query('COMMIT');
    revoker.release();
    await assert.rejects(opening, (error) => error instanceof SessionRevokedError || error?.name === 'SessionRevokedError');
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM ${table} WHERE user_id = $1`, ['u-race']);
    assert.equal(rows[0].n, 0, 'nothing was inserted');
    // Control: an open with the current counter is committed; a revocation then deletes it.
    const current = await store.revocationEpoch('u-race');
    const opened = await store.rotate(null, { userId: 'u-race' }, { revocationEpoch: current });
    assert.ok(await store.resolve(opened.id), 'control: opened');
    assert.equal(await store.revokeUser('u-race'), 1);
    assert.equal(await store.resolve(opened.id), null, 'deleted by the revocation');
  } finally {
    await pool.query(`DROP TABLE IF EXISTS ${table}`);
    await pool.query(`DROP TABLE IF EXISTS ${table}_revocation`);
    await pool.query(`DROP SEQUENCE IF EXISTS ${table}_rseq`);
  }
});

// Sprint 13.5, S1 review S1m (ADR-065 §18): an id abandoned before its open lands refuses that open (a tombstone row
// in the session table: the primary key serializes them); counters come from one sequence and an idle counter of a
// user with no session is removed by purgeExpired (an open that read it is then refused).
test('S1m: an abandoned id refuses a late open; an abandon after the open ends it; an idle counter is removed and its value never returns', async () => {
  const { newSessionId } = await import('@luxel-framework/gateway');
  const table = `luxel_session_tomb_${suffix}`;
  let clock = Date.now();
  const store = createPgSessionStore({ pool, table, now: () => clock });
  try {
    const epoch = await store.revocationEpoch('u-tomb');
    const id = newSessionId();
    await store.abandon(id);
    await assert.rejects(store.rotate(null, { userId: 'u-tomb' }, { id, revocationEpoch: epoch }), /abandoned/);
    assert.equal(await store.resolve(id), null);
    const opened = await store.rotate(null, { userId: 'u-tomb' }, { id: newSessionId(), revocationEpoch: epoch });
    assert.ok(await store.resolve(opened.id), 'control: another id opens');
    await store.abandon(opened.id);
    assert.equal(await store.resolve(opened.id), null, 'ended by the abandon');
    const idle = await store.revocationEpoch('u-idle');
    clock += 600_001;
    await store.purgeExpired();
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM ${table}_revocation WHERE user_id = $1`, ['u-idle']);
    assert.equal(rows[0].n, 0, 'the idle counter is removed');
    await assert.rejects(store.rotate(null, { userId: 'u-idle' }, { revocationEpoch: idle }), (e) => e?.name === 'SessionRevokedError');
    assert.notEqual(await store.revocationEpoch('u-idle'), idle, 'a new value');
  } finally {
    await pool.query(`DROP TABLE IF EXISTS ${table}`);
    await pool.query(`DROP TABLE IF EXISTS ${table}_revocation`);
    await pool.query(`DROP SEQUENCE IF EXISTS ${table}_rseq`);
  }
});

// Sprint 13.5, S1 review S1p (ADR-065 §21): an event's session check inside its transaction, with the session row
// locked (resolveLocked: SELECT … FOR SHARE on the event's own client). A revocation (revokeUser's DELETE) or a close
// (logout's DELETE, abandon's UPDATE) waits for the event's commit; a lock taken after a revocation committed sees the
// row gone. Two real transactions.
test('S1p: resolveLocked holds the session row for the event transaction: a revocation waits for its commit; after a committed revocation the lock sees no session', async () => {
  const table = `luxel_session_lock_${suffix}`;
  const store = createPgSessionStore({ pool, table });
  const outcome = (promise, ms) => Promise.race([promise.then(() => 'done'), new Promise((done) => setTimeout(() => done('waiting'), ms))]);
  try {
    // 1. The event's transaction locks first: the revocation waits until it commits.
    const opened = await store.rotate(null, { userId: 'u-lock', identityKey: 'k'.repeat(43) });
    const event = await pool.connect();
    try {
      await event.query('BEGIN');
      const seen = await store.resolveLocked(event, opened.id);
      assert.equal(seen?.principal?.userId, 'u-lock', 'live inside the transaction');
      const revoking = store.revokeUser('u-lock');
      assert.equal(await outcome(revoking, 400), 'waiting', 'the revocation waits for the event transaction');
      await event.query('COMMIT');
      assert.equal(await outcome(revoking, 5000), 'done', 'then it completes');
    } finally {
      event.release();
    }
    assert.equal(await store.resolve(opened.id), null, 'revoked');
    // 2. A revocation in progress (not committed): the lock waits, then sees the row gone.
    const second = await store.rotate(null, { userId: 'u-lock2', identityKey: 'q'.repeat(43) });
    const revoker = await pool.connect();
    const event2 = await pool.connect();
    try {
      await revoker.query('BEGIN');
      await revoker.query(`DELETE FROM ${table} WHERE user_id = $1`, ['u-lock2']);
      await event2.query('BEGIN');
      const locking = store.resolveLocked(event2, second.id);
      assert.equal(await outcome(locking, 400), 'waiting', 'the lock waits for the revocation');
      await revoker.query('COMMIT');
      assert.equal(await locking, null, 'then sees no session: the event is refused');
      await event2.query('ROLLBACK');
    } finally {
      revoker.release();
      event2.release();
    }
    // Control: a live session without any close is read inside a transaction.
    const third = await store.rotate(null, { userId: 'u-lock3', identityKey: 'z'.repeat(43) });
    const event3 = await pool.connect();
    try {
      await event3.query('BEGIN');
      assert.equal((await store.resolveLocked(event3, third.id))?.principal?.userId, 'u-lock3');
      await event3.query('COMMIT');
    } finally {
      event3.release();
    }
  } finally {
    await pool.query(`DROP TABLE IF EXISTS ${table}`);
    await pool.query(`DROP TABLE IF EXISTS ${table}_revocation`);
    await pool.query(`DROP SEQUENCE IF EXISTS ${table}_rseq`);
  }
});

// Sprint 13.5, S1 blind review S1q. Real PostgreSQL:
//   - ADR-067 (finding 3): the lab's event store calls `beforeCommit` after its own writes (the stored result) and
//     right before COMMIT, on the event's client; a throw rolls everything back; a revocation that arrives while the
//     check holds the session row (FOR SHARE) waits for the commit;
//   - finding 4: with the session read inside the event's transaction, a token that expired while the handler ran
//     answers false without closing anything through another connection (no self-deadlock); the close runs after
//     the rollback;
//   - finding 5: a read event's READ ONLY handle: the check reads without a lock (FOR SHARE is refused there).
const letters = suffix.replace(/[0-9]/g, (d) => 'ghijklmnop'[Number(d)]);
const raceOutcome = (promise, ms) => Promise.race([promise.then(() => 'done', () => 'failed'), new Promise((done) => setTimeout(() => done('waiting'), ms))]);

test('S1q (ADR-067): the lab event store calls beforeCommit after the stored result and right before COMMIT; a throw rolls back the business write and the key; a revocation waits for the commit', async () => {
  const { createPgEventStore } = await import('../../examples/shared/server/vsa/event-store.mjs');
  const idem = `luxel_sq_idem_${letters}`;
  const business = `luxel_sq_biz_${letters}`;
  const sessions = `luxel_session_sq_${suffix}`;
  const sessionStore = createPgSessionStore({ pool, table: sessions });
  await pool.query(`CREATE TABLE ${idem} (user_id text NOT NULL, idempotency_key text NOT NULL, request_hash text NOT NULL, result jsonb, PRIMARY KEY (user_id, idempotency_key))`);
  await pool.query(`CREATE TABLE ${business} (id text PRIMARY KEY)`);
  const events = createPgEventStore({ connectionString: DATABASE_URL, poolSize: 2, views: { v: { idempotencyTable: idem } } });
  try {
    const work = (id) => async (tx) => {
      await tx.query(`INSERT INTO ${business} VALUES ($1)`, [id]);
      return { ok: true, changes: [], version: 1 };
    };
    // 1. The order: the stored result is there when beforeCommit runs (same client), then COMMIT.
    let storedAtCheck = null;
    const ok = await events.write({ viewId: 'v', userId: 'u1', eventId: 'e1', requestHash: 'h1' }, work('b1'), {
      beforeCommit: async (tx) => {
        storedAtCheck = (await tx.query(`SELECT result FROM ${idem} WHERE user_id = 'u1' AND idempotency_key = 'e1'`)).rows[0]?.result ?? null;
      },
    });
    assert.equal(ok.kind, 'done');
    assert.deepEqual(storedAtCheck, { ok: true, changes: [], version: 1 }, 'the store wrote its result before the check');
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM ${business} WHERE id = 'b1'`)).rows[0].n, 1, 'committed');
    // 2. A throw in beforeCommit: nothing of the event stays.
    await assert.rejects(events.write({ viewId: 'v', userId: 'u1', eventId: 'e2', requestHash: 'h2' }, work('b2'), { beforeCommit: async () => { throw new Error('revoked'); } }), /revoked/);
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM ${business} WHERE id = 'b2'`)).rows[0].n, 0, 'the business write rolled back');
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM ${idem} WHERE idempotency_key = 'e2'`)).rows[0].n, 0, 'the key rolled back');
    // 3. The check locks the session row on the event's client: a revocation waits for the event's COMMIT.
    const opened = await sessionStore.rotate(null, { userId: 'u-sq', identityKey: 's'.repeat(43) });
    let revoking = null;
    let whileHeld = null;
    await events.write({ viewId: 'v', userId: 'u1', eventId: 'e3', requestHash: 'h3' }, work('b3'), {
      beforeCommit: async (tx) => {
        assert.ok(await sessionStore.resolveLocked(tx, opened.id), 'live at the commit');
        revoking = sessionStore.revokeUser('u-sq');
        whileHeld = await raceOutcome(revoking, 400);
      },
    });
    assert.equal(whileHeld, 'waiting', 'the revocation waited for the commit');
    assert.equal(await raceOutcome(revoking, 5000), 'done');
    assert.equal(await sessionStore.resolve(opened.id), null);
  } finally {
    await events.close();
    for (const table of [idem, business, sessions]) await pool.query(`DROP TABLE IF EXISTS ${table}`);
    await pool.query(`DROP TABLE IF EXISTS ${sessions}_revocation`);
    await pool.query(`DROP SEQUENCE IF EXISTS ${sessions}_rseq`);
  }
});

/** A gateway identity over a PostgreSQL session store that reads sessions inside event transactions. */
async function lockedIdentity(table, clock) {
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const ISS = 'https://sso.example.test/realms/sq';
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const token = (exp) => {
    const input = `${b64({ alg: 'RS256', kid: 'rsa-1' })}.${b64({ iss: ISS, sub: 'dana', aud: 'account', exp })}`;
    return `${input}.${sign('sha256', Buffer.from(input), rsa.privateKey).toString('base64url')}`;
  };
  const store = createPgSessionStore({ pool, table });
  const identity = createGatewayIdentity({
    config: parseIdentityConfig({ mode: 'gateway-jwt', issuer: ISS, audience: 'account', jwksUrl: 'https://sso.example.test/jwks', clockSkewSeconds: 0, jwksCacheSeconds: 3600 }, { production: false }),
    store,
    principal: (claims) => ({ userId: `u:${claims.sub}` }),
    logger: () => {},
    now: () => clock.now,
    fetch: async () => new Response(JSON.stringify({ keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa-1' }] }), { status: 200 }),
    resolveLocked: (tx, id, options) => store.resolveLocked(tx, id, options),
  });
  const request = (headers) => ({ headers, rawHeaders: [], socket: { remoteAddress: '127.0.0.1' } });
  const t = token(Math.floor(clock.now / 1000) + 60);
  const opened = await identity.gate(request({ authorization: `Bearer ${t}` }));
  assert.ok(opened.ok && opened.session, JSON.stringify(opened));
  // S1u (ADR-065 §24): confirmed, as the response gate does before it delivers the session; an event never acts
  // with an unconfirmed one.
  assert.equal(await opened.open.confirm(), 'confirmed');
  return { store, identity, session: opened.session, req: request({ authorization: `Bearer ${t}`, cookie: opened.setCookie.split(';')[0] }) };
}

test('S1q finding 4: a token that expires while the handler runs, with the session read inside the event transaction: false without a self-deadlock; the close runs after the rollback', async () => {
  const table = `luxel_session_sqd_${suffix}`;
  const clock = { now: Date.now() };
  try {
    const { store, identity, session, req } = await lockedIdentity(table, clock);
    const event = await pool.connect();
    try {
      await event.query('BEGIN');
      assert.equal(await identity.live(req, session, event), true, 'live before the handler (the row is now locked FOR SHARE)');
      clock.now += 2 * 60_000; // the token expires while the handler runs
      const final = identity.live(req, session, event);
      assert.equal(await raceOutcome(final, 3000), 'done', 'the final check returns (no wait on its own lock)');
      assert.equal(await final, false, 'and refuses');
      await event.query('ROLLBACK');
    } finally {
      event.release();
    }
    assert.ok(await store.resolve(session.id), 'nothing was closed inside the transaction');
    // The gateway's check before the write, outside the transaction: the session ends.
    assert.equal(await raceOutcome(identity.live(req, session), 3000), 'done');
    assert.equal(await store.resolve(session.id), null, 'closed after the rollback');
  } finally {
    await pool.query(`DROP TABLE IF EXISTS ${table}`);
    await pool.query(`DROP TABLE IF EXISTS ${table}_revocation`);
    await pool.query(`DROP SEQUENCE IF EXISTS ${table}_rseq`);
  }
});

test('S1q finding 5: a read event\'s check on a READ ONLY transaction reads the session without a lock; control: the locking read is refused there', async () => {
  const table = `luxel_session_sqr_${suffix}`;
  const clock = { now: Date.now() };
  try {
    const { store, identity, session, req } = await lockedIdentity(table, clock);
    const reader = await pool.connect();
    try {
      await reader.query('BEGIN READ ONLY');
      assert.equal(await identity.live(req, session, reader, { readOnly: true }), true, 'live, read without a lock');
      await reader.query('COMMIT');
      await reader.query('BEGIN READ ONLY');
      await assert.rejects(store.resolveLocked(reader, session.id), /read-only transaction/, 'control: FOR SHARE is refused in a READ ONLY transaction');
      await reader.query('ROLLBACK');
    } finally {
      reader.release();
    }
  } finally {
    await pool.query(`DROP TABLE IF EXISTS ${table}`);
    await pool.query(`DROP TABLE IF EXISTS ${table}_revocation`);
    await pool.query(`DROP SEQUENCE IF EXISTS ${table}_rseq`);
  }
});

// Sprint 13.5, S1 consolidation (ADR-065 §24, M-OPEN): a session opened with a deadline (`pendingUntil`) is
// PROVISIONAL: live until the deadline, gone after it without any call; `confirm` removes the deadline (repeatable);
// an abandoned or expired one is never confirmed; the purge removes an expired provisional row and keeps a tombstone
// (its `pending_until` is cleared by the abandon); `resolveLocked` sees the same sessions as `resolve`.
test('S24: a provisional session ends by itself at its deadline; confirm removes the deadline; abandon and purge', async () => {
  const { newSessionId } = await import('@luxel-framework/gateway');
  const table = `luxel_session_prov_${suffix}`;
  let clock = Date.now();
  const store = createPgSessionStore({ pool, table, now: () => clock });
  try {
    const epoch = await store.revocationEpoch('u-prov');
    // Live until the deadline, then gone.
    const a = newSessionId();
    await store.rotate(null, { userId: 'u-prov' }, { id: a, revocationEpoch: epoch, pendingUntil: clock + 30_000 });
    // S1u: only the request that opened it reads a provisional session; an ordinary read and an event's do not.
    assert.equal((await store.resolve(a, { provisional: true }))?.principal?.userId, 'u-prov', 'live while provisional, for the request that opened it');
    assert.equal(await store.resolve(a), null, 'an ordinary read does not return a provisional session');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      assert.equal(await store.resolveLocked(client, a, { lock: true }), null, 'resolveLocked never sees an unconfirmed session');
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    clock += 30_000;
    assert.equal(await store.resolve(a, { provisional: true }), null, 'gone at its deadline, without any call');
    assert.equal(await store.resolve(a), null);
    assert.equal(await store.confirm(a), false, 'and it cannot be confirmed any more');
    const late = await pool.connect();
    try {
      await late.query('BEGIN');
      assert.equal(await store.resolveLocked(late, a, { lock: true }), null, 'resolveLocked does not see it either');
      await late.query('ROLLBACK');
    } finally {
      late.release();
    }
    // Confirmed: an ordinary session.
    const b = newSessionId();
    await store.createAnonymous({ id: b, pendingUntil: clock + 30_000 });
    assert.equal(await store.confirm(b), true);
    assert.equal(await store.confirm(b), true, 'confirmed stays confirmed (a retry whose first answer was lost)');
    clock += 60_000;
    assert.ok(await store.resolve(b), 'a confirmed session outlives the deadline');
    // Abandoned: never confirmed, and its tombstone survives the purge of expired provisional rows.
    const c = newSessionId();
    await store.createAnonymous({ id: c, pendingUntil: clock + 30_000 });
    await store.abandon(c);
    assert.equal(await store.resolve(c), null);
    assert.equal(await store.confirm(c), false, 'an abandoned session is not confirmed');
    const d = newSessionId();
    await store.createAnonymous({ id: d, pendingUntil: clock + 30_000 });
    clock += 30_001;
    await store.purgeExpired();
    const { rows } = await pool.query(`SELECT id_hash, abandoned, pending_until FROM ${table} ORDER BY abandoned`);
    assert.equal(rows.filter((row) => row.pending_until !== null).length, 0, 'no provisional row is left after its deadline');
    assert.equal(rows.filter((row) => row.abandoned).length, 1, 'the tombstone is kept');
    await assert.rejects(store.createAnonymous({ id: c }), /abandoned/, 'and still refuses a late open of its id');
    await assert.rejects(store.createAnonymous({ id: newSessionId(), pendingUntil: Number.NaN }), /deadline/, 'an invalid deadline is refused');
  } finally {
    await pool.query(`DROP TABLE IF EXISTS ${table}`);
    await pool.query(`DROP TABLE IF EXISTS ${table}_revocation`);
    await pool.query(`DROP SEQUENCE IF EXISTS ${table}_rseq`);
  }
});

test('S1t: abandon ends a CONFIRMED session (one statement: the row becomes a tombstone); the open path\'s end() of a confirmed session is acknowledged by it; a confirmation that arrives later is refused', async () => {
  const { newSessionId } = await import('@luxel-framework/gateway');
  // The open path is internal to luxel-host (not a public export): its built module is imported directly.
  const { createSessionOpener } = await import('../../packages/gateway/dist/src/session-open.js');
  const table = `luxel_session_s1t_${suffix}`;
  const store = createPgSessionStore({ pool, table });
  try {
    // The store: a session confirmed (its deadline cleared, as after a delivered response), then abandoned.
    const a = newSessionId();
    const epoch = await store.revocationEpoch('u-s1t');
    await store.rotate(null, { userId: 'u-s1t' }, { id: a, revocationEpoch: epoch, pendingUntil: Date.now() + 30_000 });
    assert.equal(await store.confirm(a), true);
    const confirmed = await pool.query(`SELECT pending_until, abandoned FROM ${table}`);
    assert.deepEqual(confirmed.rows.map((row) => [row.pending_until, row.abandoned]), [[null, false]], 'control: confirmed (no deadline) and not a tombstone');
    assert.equal((await store.resolve(a))?.principal?.userId, 'u-s1t', 'control: live');
    await store.abandon(a);
    assert.equal(await store.resolve(a), null, 'not live after the abandon');
    assert.equal(await store.confirm(a), false, 'a confirmation that arrives after it does not bring it back');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      assert.equal(await store.resolveLocked(client, a, { lock: true }), null, 'an event transaction does not see it either');
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    const ended = await pool.query(`SELECT user_id, pending_until, abandoned FROM ${table}`);
    assert.deepEqual(ended.rows.map((row) => [row.user_id, row.pending_until, row.abandoned]), [[null, null, true]], 'the row is a tombstone: no user, no deadline');
    await assert.rejects(store.rotate(null, { userId: 'u-s1t' }, { id: a, revocationEpoch: epoch }), /abandoned/, 'its id cannot be opened again');

    // The open path over this store, as the response gate uses it (S1u: confirmed before anything is written, then
    // refused by the check after it): confirmed, then ended.
    const opener = createSessionOpener({ lifetimeMs: 30_000, marginMs: 0 });
    const open = opener.begin({ abandon: (id) => store.abandon(id), confirm: (id) => store.confirm(id) });
    await store.createAnonymous({ id: open.id, pendingUntil: open.deadline });
    assert.equal(await open.confirm(), 'confirmed', 'control: confirmed');
    assert.ok(await store.resolve(open.id), 'control: live');
    assert.equal(await open.close('late'), 'asked', 'control: close does nothing to a session whose confirmation was asked');
    assert.ok(await store.resolve(open.id), 'control: still live after close');
    assert.equal(await open.end('credential-after-confirmation'), 'acknowledged');
    assert.equal(await store.resolve(open.id), null, 'the confirmed session is ended in PostgreSQL');
    assert.equal(await store.confirm(open.id), false);
  } finally {
    await pool.query(`DROP TABLE IF EXISTS ${table}`);
    await pool.query(`DROP TABLE IF EXISTS ${table}_revocation`);
    await pool.query(`DROP SEQUENCE IF EXISTS ${table}_rseq`);
  }
});

// Sprint 13.5, S1 round 21 (S1u) and the owner's seventh decision set (ADR-065 §13 and §24, M-OPEN): a provisional
// session is resolved by the request that opened it and by no other, on every node of the same table; the
// confirmation makes it an ordinary session for all of them. NOT RUN in the environment that wrote it (no PostgreSQL).
test('S1u: a provisional session is read only with { provisional: true } (its own request); an ordinary read and an event transaction on any node do not see it until confirm; after its deadline nobody does, and it cannot be confirmed', async () => {
  const { newSessionId } = await import('@luxel-framework/gateway');
  const table = `luxel_session_s1u_${suffix}`;
  let clock = Date.now();
  // Two nodes on one table: the one that opens the session, and another one.
  const opening = createPgSessionStore({ pool, table, now: () => clock });
  const other = createPgSessionStore({ pool, table, now: () => clock });
  const locked = async (store, id) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const seen = await store.resolveLocked(client, id, { lock: true });
      await client.query('ROLLBACK');
      return seen;
    } finally {
      client.release();
    }
  };
  try {
    const epoch = await opening.revocationEpoch('u-s1u');
    const id = newSessionId();
    await opening.rotate(null, { userId: 'u-s1u', identityKey: 'k'.repeat(43) }, { id, revocationEpoch: epoch, pendingUntil: clock + 30_000 });
    assert.equal((await opening.resolve(id, { provisional: true }))?.principal?.userId, 'u-s1u', 'the request that opened it reads it');
    for (const [name, store] of [['the opening node', opening], ['another node', other]]) {
      assert.equal(await store.resolve(id), null, `${name}: an ordinary read does not return it`);
      assert.equal(await store.resolve(id, {}), null, `${name}: nor one with empty options`);
      assert.equal(await store.resolve(id, { provisional: false }), null, `${name}: nor one that says so`);
      assert.equal(await locked(store, id), null, `${name}: an event transaction does not see it`);
    }
    // Confirmed: an ordinary session on every node.
    assert.equal(await opening.confirm(id), true);
    for (const [name, store] of [['the opening node', opening], ['another node', other]]) {
      assert.equal((await store.resolve(id))?.principal?.userId, 'u-s1u', `${name}: confirmed, an ordinary read returns it`);
      assert.equal((await store.resolve(id, { provisional: true }))?.principal?.userId, 'u-s1u', `${name}: and so does its own request's`);
      assert.equal((await locked(store, id))?.principal?.userId, 'u-s1u', `${name}: and an event transaction`);
    }
    // A revocation ends a provisional session too, and a later confirmation does not bring it back.
    const revoked = newSessionId();
    await opening.rotate(null, { userId: 'u-s1u' }, { id: revoked, revocationEpoch: await opening.revocationEpoch('u-s1u'), pendingUntil: clock + 30_000 });
    assert.ok((await other.revokeUser('u-s1u')) >= 2, 'the revocation removes the confirmed and the provisional session');
    assert.equal(await opening.resolve(revoked, { provisional: true }), null);
    assert.equal(await opening.confirm(revoked), false, 'nothing to confirm after the revocation');
    assert.equal(await opening.resolve(id), null);
    // Past its deadline: gone for everyone, and not confirmable.
    const late = newSessionId();
    await opening.createAnonymous({ id: late, pendingUntil: clock + 30_000 });
    clock += 30_000;
    assert.equal(await opening.resolve(late, { provisional: true }), null, 'gone at its deadline for its own request too');
    assert.equal(await other.confirm(late), false, 'and it cannot be confirmed any more');
    assert.equal(await other.resolve(late), null);
  } finally {
    await pool.query(`DROP TABLE IF EXISTS ${table}`);
    await pool.query(`DROP TABLE IF EXISTS ${table}_revocation`);
    await pool.query(`DROP SEQUENCE IF EXISTS ${table}_rseq`);
  }
});
