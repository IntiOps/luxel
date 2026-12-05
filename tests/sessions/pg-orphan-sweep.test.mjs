// Sprint 12.6, item E6 (GAPS: "the confirmed orphan session"; ADR-065 §24, M-OPEN), the PostgreSQL store: a session
// opened for a request under gateway-jwt (provisional, with a delivery deadline) that the store confirmed but that was
// never read after that confirmation (its id was delivered to nobody: luxel-host reads it once more after confirm
// before the head of the response that delivers it) is deleted by purgeExpired `unusedMs` after its delivery deadline
// (30 minutes by default), instead of staying until its ordinary expiry. A delivered session (read after its
// confirmation) is never deleted by that sweep, also while its cookie has not come back, nor is a session opened
// without a deadline, nor an abandoned id's tombstone (it must outlive every open that could still land). The read that
// clears the mark and the sweep are atomic: a read never returns a session the sweep deleted. The memory store:
// packages/gateway/test/session-orphan-sweep.test.ts.
//
// Needs a PostgreSQL: DATABASE_URL (default: the lab's, 127.0.0.1:54329). Each run uses tables of its own, dropped at
// the end.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, test } from 'node:test';
import { hashSessionId, newSessionId } from '@luxel-framework/gateway';
import { createPgSessionStore } from '@luxel-framework/postgres';
import pg from '../../examples/node_modules/pg/lib/index.js';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const suffix = randomBytes(4).toString('hex');
const TABLES = [`luxel_session_e6a_${suffix}`, `luxel_session_e6b_${suffix}`, `luxel_session_e6c_${suffix}`, `luxel_session_e6d_${suffix}`];
const DELIVERY_MS = 30_000;
const DEFAULT_UNUSED_MS = 30 * 60_000;
let pool;

before(() => {
  pool = new pg.Pool({ connectionString: DATABASE_URL, max: 4 });
});
after(async () => {
  for (const table of TABLES) {
    await pool?.query(`DROP TABLE IF EXISTS ${table}`);
    await pool?.query(`DROP TABLE IF EXISTS ${table}_revocation`);
    await pool?.query(`DROP SEQUENCE IF EXISTS ${table}_rseq`);
  }
  await pool?.end();
});

const has = async (table, id) => (await pool.query(`SELECT 1 FROM ${table} WHERE id_hash = $1`, [hashSessionId(id)])).rowCount === 1;

test('E6 (postgres): a confirmed session never read after its confirmation is deleted by purgeExpired 30 minutes after its delivery deadline; controls: a delivered one (also while its cookie has not come back), an ordinary one and a tombstone stay', async () => {
  const table = TABLES[0];
  const clock = { now: 7_000_000 };
  const store = createPgSessionStore({ pool, table, now: () => clock.now });
  const orphan = newSessionId();
  const delivered = newSessionId();
  const idle = newSessionId();
  const abandoned = newSessionId();
  for (const id of [orphan, delivered, idle, abandoned]) {
    await store.rotate(null, { userId: `u-${id.slice(0, 4)}` }, { id, pendingUntil: clock.now + DELIVERY_MS });
    // The request that opened it reads it (its own read, before the confirmation) and the store confirms it.
    assert.ok(await store.resolve(id, { provisional: true }));
    assert.equal(await store.confirm(id), true);
  }
  // The check after confirm (luxel-host's read before the head that delivers the cookie), for the delivered sessions;
  // the orphan's request was refused before it. The delivered session's cookie comes back with a later request
  // (another node of the same table); the idle one's has not come back yet.
  for (const id of [delivered, idle, abandoned]) assert.ok(await store.resolve(id, { provisional: true }));
  const other = createPgSessionStore({ pool, table, now: () => clock.now });
  assert.ok(await other.resolve(delivered));
  // An abandoned id is a tombstone kept for the longest lifetime (8 hours): never swept early.
  await store.abandon(abandoned);
  const ordinary = (await store.rotate(null, { userId: 'u-plain' })).id;
  const deadline = clock.now + DELIVERY_MS;
  clock.now = deadline + DEFAULT_UNUSED_MS - 1;
  await store.purgeExpired();
  assert.ok(await has(table, orphan), 'not swept before the bound');
  clock.now = deadline + DEFAULT_UNUSED_MS;
  assert.equal(await store.purgeExpired(), 1, 'only the unused confirmed session is swept at the bound');
  assert.equal(await has(table, orphan), false, 'its row is gone');
  assert.equal(await store.resolve(orphan), null);
  assert.equal((await store.resolve(delivered))?.principal?.userId, `u-${delivered.slice(0, 4)}`, 'control: a used session is not swept');
  assert.ok(await has(table, idle), 'control: a delivered session whose cookie has not come back yet is not swept');
  clock.now = deadline + 7 * 3_600_000;
  assert.equal(await store.purgeExpired(), 0, 'nor hours later, before its ordinary expiry (8 hours)');
  assert.equal((await store.resolve(idle))?.principal?.userId, `u-${idle.slice(0, 4)}`, 'and its first return request is served');
  assert.ok(await store.resolve(ordinary), 'control: a session opened without a delivery deadline is not swept');
  assert.ok(await has(table, abandoned), 'control: the tombstone of an abandoned id is kept');
  await assert.rejects(store.createAnonymous({ id: abandoned }), /abandoned/, 'and still refuses an open under that id');
});

test('E6 (postgres): the bound is the store option unusedMs; a table created before the column is migrated in place', async () => {
  const table = TABLES[1];
  // A table in the shape the store created before E6 (every column up to pending_until), with one live row.
  await pool.query(`CREATE TABLE ${table} (id_hash text PRIMARY KEY, user_id text, roles text[], display_name text, created_at bigint NOT NULL, expires_at bigint NOT NULL, identity_key text, abandoned boolean NOT NULL DEFAULT false, pending_until bigint)`);
  const clock = { now: 8_000_000 };
  await pool.query(`INSERT INTO ${table} (id_hash, user_id, created_at, expires_at) VALUES ('old-row', 'u-old', $1, $2)`, [clock.now, clock.now + 3_600_000]);
  const store = createPgSessionStore({ pool, table, now: () => clock.now, unusedMs: 60_000 });
  const orphan = newSessionId();
  await store.createAnonymous({ id: orphan, pendingUntil: clock.now + DELIVERY_MS });
  assert.equal(await store.confirm(orphan), true);
  clock.now += DELIVERY_MS + 60_000;
  assert.equal(await store.purgeExpired(), 1);
  assert.equal(await has(table, orphan), false, 'swept at its delivery deadline plus unusedMs');
  const { rows } = await pool.query(`SELECT user_id FROM ${table} WHERE id_hash = 'old-row'`);
  assert.deepEqual(rows, [{ user_id: 'u-old' }], 'the row written before the migration is kept');
  assert.throws(() => createPgSessionStore({ pool, table, unusedMs: -1 }), /unusedMs/);
});

/**
 * The pool, with `between(sql)` awaited after each statement of the store's (the statement has committed) and before
 * its answer is given back: what another node does in that gap.
 */
const paused = (between) => ({
  connect: () => pool.connect(),
  query: async (text, values) => {
    const result = await pool.query(text, values);
    await between(text.replace(/\s+/g, ' ').trim());
    return result;
  },
});

/** A session opened for a request and confirmed, not read since: the first read after the confirmation is next. */
async function confirmedUnread(store, clock) {
  const id = newSessionId();
  await store.rotate(null, { userId: `u-${id.slice(0, 4)}` }, { id, pendingUntil: clock.now + DELIVERY_MS });
  assert.equal(await store.confirm(id), true);
  return id;
}

test('E6 (postgres): the first read after the confirmation and the sweep are atomic: a sweep that lands between that read\'s SELECT and its answer wins (the read answers null, the row is gone); one that lands after the read cleared the mark loses (the session is returned and kept); the check after confirm and a later request alike', async () => {
  const table = TABLES[2];
  const clock = { now: 9_000_000 };
  const bound = clock.now + DELIVERY_MS + DEFAULT_UNUSED_MS;
  await createPgSessionStore({ pool, table, now: () => clock.now }).purgeExpired();
  const sweeper = createPgSessionStore({ pool, table, now: () => clock.now });
  for (const read of [{ provisional: true }, undefined]) {
    const name = read ? 'the check after confirm' : 'a later request';
    // The sweep wins: it runs right after the read's first SELECT found the row live and still marked.
    let hook = null;
    const store = createPgSessionStore({ pool: paused(async (sql) => hook?.(sql)), table, now: () => clock.now });
    const swept = await confirmedUnread(store, clock);
    let ran = 0;
    hook = async (sql) => {
      if (!sql.startsWith('SELECT * FROM') || ran++ > 0) return;
      assert.equal(await sweeper.purgeExpired(bound), 1, `${name}: the sweep deleted the row the read had selected`);
    };
    assert.equal(await store.resolve(swept, read), null, `${name}: a session the sweep deleted is not returned`);
    hook = null;
    assert.equal(ran >= 1, true, `${name}: control: the sweep ran inside the read`);
    assert.equal(await has(table, swept), false, `${name}: its row is gone`);
    // The read wins: the sweep runs right after the read's last statement (the mark is cleared by then).
    const kept = await confirmedUnread(store, clock);
    let last = null;
    hook = async (sql) => {
      last = sql;
    };
    const record = await store.resolve(kept, read);
    hook = null;
    assert.ok(record, `${name}: the session is returned`);
    assert.match(last, /^UPDATE /, `${name}: control: its last statement cleared the mark`);
    assert.equal(await sweeper.purgeExpired(bound), 0, `${name}: the sweep after it deletes nothing`);
    assert.ok(await has(table, kept), `${name}: and the session it returned is kept`);
  }
});

test('E6 (postgres): the first read after the confirmation, raced against the sweep (no pause): whatever wins, a session returned is a session kept, and a session swept is not returned', async () => {
  const table = TABLES[3];
  const clock = { now: 10_000_000 };
  const bound = clock.now + DELIVERY_MS + DEFAULT_UNUSED_MS;
  const store = createPgSessionStore({ pool, table, now: () => clock.now });
  const sweeper = createPgSessionStore({ pool, table, now: () => clock.now });
  const outcomes = { returned: 0, swept: 0 };
  for (let round = 0; round < 40; round++) {
    const id = await confirmedUnread(store, clock);
    const [record] = await Promise.all([store.resolve(id, round % 2 === 0 ? { provisional: true } : undefined), sweeper.purgeExpired(bound)]);
    const present = await has(table, id);
    assert.equal(record !== null, present, `round ${round}: returned (${record !== null}) exactly when kept (${present})`);
    outcomes[present ? 'returned' : 'swept'] += 1;
  }
  assert.equal(outcomes.returned + outcomes.swept, 40);
});
