// PENTEST-1 P4, owner decision (c), with PostgreSQL: the version check of a write is atomic with the write to the state
// that version represents, under the lock scope the view declares (ADR-068). The review's blocker: with the scope
// implied per (view, user), two DIFFERENT users writing the same shared row at version 5 took different advisory
// locks, both read 5, both passed and both wrote (a lost update). With `lockScope: 'view'` they take the same lock: one
// is applied, the other is STATE_CONFLICT. Control: with `lockScope: 'user'` two users never wait for each other.
//
// Through the lab's PostgreSQL event store (examples/shared/server/vsa/event-store.mjs, READ COMMITTED). The handler
// holds its transaction open between its read and its write. Needs a PostgreSQL: DATABASE_URL (default: the lab's,
// 127.0.0.1:54329). The test uses a schema of its own, dropped at the end.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { createAdapterFactory, defineEvent, defineLoad, eventRef, viewRef } from '@luxel-framework/server';
import { createPgEventStore } from '../../examples/shared/server/vsa/event-store.mjs';
import pg from '../../examples/node_modules/pg/lib/index.js';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const newId = () => randomBytes(16).toString('base64url');
const session = (userId) => ({ id: `s-${userId}`, userId, csrfToken: 'c', roles: ['user'] });

/** A schema with one row per key; `row(userId)` says which row a user's view shows and writes. */
async function setup(rows) {
  const schema = `p4c_${randomBytes(4).toString('hex')}`;
  const admin = new pg.Client({ connectionString: DATABASE_URL });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.query(
    `CREATE TABLE ${schema}.counter (id text PRIMARY KEY, n int NOT NULL, version bigint NOT NULL);
     CREATE TABLE ${schema}.luxel_event_idempotency (user_id text NOT NULL, idempotency_key text NOT NULL, request_hash text NOT NULL, result jsonb, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id, idempotency_key))`,
  );
  for (const id of rows) await admin.query(`INSERT INTO ${schema}.counter VALUES ($1, 0, 5)`, [id]);
  const store = createPgEventStore({ connectionString: DATABASE_URL, schema, poolSize: 6, views: { counter: { idempotencyTable: 'luxel_event_idempotency' } } });
  return {
    schema,
    admin,
    store,
    read: async (id) => {
      const r = (await admin.query(`SELECT n, version FROM ${schema}.counter WHERE id = $1`, [id])).rows[0];
      return { n: Number(r.n), version: Number(r.version) };
    },
    close: async () => {
      await store.close();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    },
  };
}

function counterAdapter(store, lockScope, row, pause = 0.3) {
  const factory = createAdapterFactory({
    contract: { counter: { subject: 'none', zones: {}, lockScope, events: { 'counter.bump': { fields: [], policy: { target: 'own', roles: ['user'] } } } } },
    store,
    manifest: () => ({ viewId: 'counter', zones: [], events: [{ event: 'counter.bump', fields: [] }] }),
    formatMoney: String,
    definitions: [
      defineLoad(viewRef('counter'), async (ctx) => {
        const { rows } = await ctx.tx.query('SELECT version FROM counter WHERE id = $1', [row(ctx.session.userId)]);
        return ctx.snapshot(Number(rows[0].version), {});
      }),
      // A read, a pause with the transaction open, a write computed from the read (a lost update without the check).
      defineEvent(eventRef('counter', 'counter.bump'), async (_input, ctx) => {
        const id = row(ctx.session.userId);
        const { rows } = await ctx.tx.query('SELECT n FROM counter WHERE id = $1', [id]);
        await ctx.tx.query('SELECT pg_sleep($1)', [pause]);
        const updated = await ctx.tx.query('UPDATE counter SET n = $2, version = version + 1 WHERE id = $1 RETURNING version', [id, Number(rows[0].n) + 1]);
        return ctx.version(Number(updated.rows[0].version));
      }),
    ],
  });
  const adapter = factory.adapters[0];
  return (userId, stateVersion = 5) => adapter.handleEvent(session(userId), { event: 'counter.bump', eventId: newId(), stateVersion, payload: {} });
}

test('P4 (c, PostgreSQL) view-wide scope: two DIFFERENT users writing the SAME shared row at version 5 at once: one applied, one STATE_CONFLICT carrying 6; the row changed once', async () => {
  const db = await setup(['shared']);
  try {
    const bump = counterAdapter(db.store, 'view', () => 'shared');
    const [a, b] = await Promise.all([bump('u1'), bump('u2')]);
    const ok = [a, b].filter((r) => r.ok);
    const conflicts = [a, b].filter((r) => !r.ok && r.code === 'STATE_CONFLICT');
    assert.equal(ok.length, 1, `one applied: ${JSON.stringify([a, b])}`);
    assert.equal(conflicts.length, 1, `one STATE_CONFLICT: ${JSON.stringify([a, b])}`);
    assert.equal(conflicts[0].stateVersion, 6, 'the conflict carries the version the first write left');
    assert.equal(conflicts[0].recovery, 'refresh');
    assert.deepEqual(await db.read('shared'), { n: 1, version: 6 }, 'the row changed once');
    // Control: at the version it was given back, the other user's write is applied.
    const again = await bump('u2', 6);
    assert.ok(again.ok && again.stateVersion === 7, JSON.stringify(again));
    assert.deepEqual(await db.read('shared'), { n: 2, version: 7 });
  } finally {
    await db.close();
  }
});

test('P4 (c, PostgreSQL) per-user scope: two users, each on their own row, write at once and neither waits for the other; one user twice at one version: one applied, one STATE_CONFLICT', async () => {
  const db = await setup(['u1', 'u2']);
  try {
    // u1's write holds its transaction (and its scope lock) open for 1.5 s; u2's must not wait for it.
    const slow = counterAdapter(db.store, 'user', (userId) => userId, 1.5);
    const fast = counterAdapter(db.store, 'user', (userId) => userId, 0);
    const started = Date.now();
    const first = slow('u1');
    await new Promise((resolve) => setTimeout(resolve, 200));
    const other = await fast('u2');
    const otherMs = Date.now() - started;
    assert.ok(other.ok, JSON.stringify(other));
    assert.ok(otherMs < 1400, `u2 did not wait for u1's lock (${otherMs} ms)`);
    assert.ok((await first).ok);
    const bump = counterAdapter(db.store, 'user', (userId) => userId);
    const [c, d] = await Promise.all([bump('u1', 6), bump('u1', 6)]);
    assert.equal([c, d].filter((r) => r.ok).length, 1, JSON.stringify([c, d]));
    assert.equal([c, d].filter((r) => !r.ok && r.code === 'STATE_CONFLICT').length, 1, JSON.stringify([c, d]));
    assert.deepEqual(await db.read('u1'), { n: 2, version: 7 });
    assert.deepEqual(await db.read('u2'), { n: 1, version: 6 });
  } finally {
    await db.close();
  }
});

// Blind review of option (c), findings 1-3 (fixes: equal version only; READ COMMITTED chosen and verified; the check's
// load runs in a savepoint rolled back).
test('P4 (c, PostgreSQL) a FUTURE version: two users at 6 on a shared row at 5 (view scope) are both STATE_CONFLICT carrying 5 and nothing changes; one write at 6 too; control: at 5 it is applied', async () => {
  const db = await setup(['shared']);
  try {
    const bump = counterAdapter(db.store, 'view', () => 'shared');
    const both = await Promise.all([bump('u1', 6), bump('u2', 6)]);
    for (const r of both) assert.ok(!r.ok && r.code === 'STATE_CONFLICT' && r.stateVersion === 5 && r.recovery === 'refresh', JSON.stringify(both));
    assert.deepEqual(await db.read('shared'), { n: 0, version: 5 }, 'nothing changed');
    const single = await bump('u1', 9);
    assert.ok(!single.ok && single.code === 'STATE_CONFLICT' && single.stateVersion === 5, JSON.stringify(single));
    assert.ok((await bump('u1', 5)).ok);
    assert.deepEqual(await db.read('shared'), { n: 1, version: 6 });
  } finally {
    await db.close();
  }
});

/** A database of its own whose connections default to REPEATABLE READ, with an append-only log as the version source. */
async function repeatableReadDb() {
  const name = `p4rr_${randomBytes(4).toString('hex')}`;
  const admin = new pg.Client({ connectionString: DATABASE_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.query(`ALTER DATABASE ${name} SET default_transaction_isolation = 'repeatable read'`);
  const url = new URL(DATABASE_URL);
  url.pathname = `/${name}`;
  const own = new pg.Client({ connectionString: url.href });
  await own.connect();
  await own.query(
    `CREATE TABLE log (id serial PRIMARY KEY, version bigint NOT NULL, by text NOT NULL); INSERT INTO log (version, by) VALUES (5, 'seed');
     CREATE TABLE luxel_event_idempotency (user_id text NOT NULL, idempotency_key text NOT NULL, request_hash text NOT NULL, result jsonb, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id, idempotency_key))`,
  );
  const store = createPgEventStore({ connectionString: url.href, poolSize: 6, views: { log: { idempotencyTable: 'luxel_event_idempotency' } } });
  return {
    store,
    own,
    rows: async () => (await own.query('SELECT version, by FROM log WHERE by <> $1 ORDER BY id', ['seed'])).rows.map((r) => `${r.by}@${r.version}`),
    close: async () => {
      await store.close();
      await own.end();
      await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.end();
    },
  };
}

test('P4 (c, PostgreSQL) a connection that defaults to REPEATABLE READ: two users at one version of an append-only log (view scope): one applied, one STATE_CONFLICT; the store refuses to lock in a REPEATABLE READ transaction', async () => {
  const db = await repeatableReadDb();
  try {
    const factory = createAdapterFactory({
      contract: { log: { subject: 'none', zones: {}, lockScope: 'view', events: { 'log.append': { fields: [], policy: { target: 'own', roles: ['user'] } } } } },
      store: db.store,
      manifest: () => ({ viewId: 'log', zones: [], events: [{ event: 'log.append', fields: [] }] }),
      formatMoney: String,
      definitions: [
        defineLoad(viewRef('log'), async (ctx) => ctx.snapshot(Number((await ctx.tx.query('SELECT version FROM log ORDER BY id DESC LIMIT 1')).rows[0].version), {})),
        // Each write appends a row of its own: no row is updated twice, so only the version check can stop the second.
        defineEvent(eventRef('log', 'log.append'), async (_input, ctx) => {
          const { rows } = await ctx.tx.query('SELECT version FROM log ORDER BY id DESC LIMIT 1');
          await ctx.tx.query('SELECT pg_sleep(0.3)');
          await ctx.tx.query('INSERT INTO log (version, by) VALUES ($1, $2)', [Number(rows[0].version) + 1, ctx.session.userId]);
          return ctx.version(Number(rows[0].version) + 1);
        }),
      ],
    });
    const append = (userId) => factory.adapters[0].handleEvent(session(userId), { event: 'log.append', eventId: newId(), stateVersion: 5, payload: {} });
    const both = await Promise.all([append('u1'), append('u2')]);
    assert.equal(both.filter((r) => r.ok).length, 1, JSON.stringify(both));
    assert.equal(both.filter((r) => !r.ok && r.code === 'STATE_CONFLICT' && r.stateVersion === 6).length, 1, JSON.stringify(both));
    assert.equal((await db.rows()).length, 1, `one row appended: ${await db.rows()}`);
    await db.own.query('BEGIN');
    await assert.rejects(db.store.lockScope(db.own, { kind: 'view', viewId: 'log' }), /READ COMMITTED/);
    await db.own.query('ROLLBACK');
  } finally {
    await db.close();
  }
});

test('P4 (c, PostgreSQL) the check does not commit what the load wrote: a load that inserts an audit row fails the write in the READ ONLY check, stale or not: no audit row, no sequence value, the counter unchanged', async () => {
  const db = await setup(['shared']);
  try {
    await db.admin.query(`CREATE TABLE ${db.schema}.audit (id serial PRIMARY KEY, at text NOT NULL)`);
    const factory = createAdapterFactory({
      contract: { counter: { subject: 'none', zones: {}, lockScope: 'view', events: { 'counter.bump': { fields: [], policy: { target: 'own', roles: ['user'] } } } } },
      store: db.store,
      manifest: () => ({ viewId: 'counter', zones: [], events: [{ event: 'counter.bump', fields: [] }] }),
      formatMoney: String,
      definitions: [
        defineLoad(viewRef('counter'), async (ctx) => {
          await ctx.tx.query('INSERT INTO audit (at) VALUES ($1)', ['load']);
          return ctx.snapshot(Number((await ctx.tx.query('SELECT version FROM counter WHERE id = $1', ['shared'])).rows[0].version), {});
        }),
        defineEvent(eventRef('counter', 'counter.bump'), async (_input, ctx) => ctx.version(Number((await ctx.tx.query('UPDATE counter SET n = n + 1, version = version + 1 WHERE id = $1 RETURNING version', ['shared'])).rows[0].version))),
      ],
    });
    const bump = (stateVersion) => factory.adapters[0].handleEvent(session('u1'), { event: 'counter.bump', eventId: newId(), stateVersion, payload: {} });
    for (const version of [4, 5]) await assert.rejects(bump(version), /read-only transaction/);
    const { rows } = await db.admin.query(`SELECT (SELECT count(*)::int FROM ${db.schema}.audit) AS n, last_value::int AS last, is_called AS used FROM ${db.schema}.audit_id_seq`);
    assert.deepEqual([rows[0], (await db.read('shared')).version], [{ n: 0, last: 1, used: false }, 5]);
  } finally {
    await db.close();
  }
});
