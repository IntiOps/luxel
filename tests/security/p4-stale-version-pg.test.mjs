// PENTEST-1 P4 with PostgreSQL: the version check of a write without `lock` is atomic with the write. Two concurrent
// writes of one user at one version, through the lab's PostgreSQL event store (examples/shared/server/vsa/event-store.mjs,
// READ COMMITTED): one is applied, the other is STATE_CONFLICT and changes nothing. The handler holds its transaction
// open between its read and its write, so without the store's scope lock both would read the same version, both
// would pass the check and both would write.
//
// Needs a PostgreSQL: DATABASE_URL (default: the lab's, 127.0.0.1:54329). The test uses a schema of its own, dropped
// at the end.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { createAdapterFactory, defineEvent, defineLoad, eventRef, viewRef } from '@luxel-framework/server';
import { createPgEventStore } from '../../examples/shared/server/vsa/event-store.mjs';
import pg from '../../examples/node_modules/pg/lib/index.js';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const newId = () => randomBytes(16).toString('base64url');

test('P4 (PostgreSQL): two concurrent writes without `lock` at one version: one applied, one STATE_CONFLICT; the row changed once; control: another user is not held back', async () => {
  const schema = `p4_${randomBytes(4).toString('hex')}`;
  const admin = new pg.Client({ connectionString: DATABASE_URL });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.query(
    `CREATE TABLE ${schema}.counter (user_id text PRIMARY KEY, n int NOT NULL, version bigint NOT NULL);
     INSERT INTO ${schema}.counter VALUES ('u1', 0, 5), ('u2', 0, 5);
     CREATE TABLE ${schema}.luxel_event_idempotency (user_id text NOT NULL, idempotency_key text NOT NULL, request_hash text NOT NULL, result jsonb, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id, idempotency_key))`,
  );
  const store = createPgEventStore({ connectionString: DATABASE_URL, schema, poolSize: 6, views: { counter: { idempotencyTable: 'luxel_event_idempotency' } } });
  const contract = { counter: { subject: 'none', zones: {}, lockScope: 'user', events: { 'counter.bump': { fields: [], policy: { target: 'own', roles: ['user'] } } } } };
  const factory = createAdapterFactory({
    contract,
    store,
    manifest: () => ({ viewId: 'counter', zones: [], events: [{ event: 'counter.bump', fields: [] }] }),
    formatMoney: String,
    definitions: [
      defineLoad(viewRef('counter'), async (ctx) => {
        const { rows } = await ctx.tx.query('SELECT version FROM counter WHERE user_id = $1', [ctx.session.userId]);
        return ctx.snapshot(Number(rows[0].version), {});
      }),
      // A read, a pause with the transaction open, a write computed from the read (a lost update without the check).
      defineEvent(eventRef('counter', 'counter.bump'), async (_input, ctx) => {
        const { rows } = await ctx.tx.query('SELECT n FROM counter WHERE user_id = $1', [ctx.session.userId]);
        await ctx.tx.query('SELECT pg_sleep(0.3)');
        const updated = await ctx.tx.query('UPDATE counter SET n = $2, version = version + 1 WHERE user_id = $1 RETURNING version', [ctx.session.userId, Number(rows[0].n) + 1]);
        return ctx.version(Number(updated.rows[0].version));
      }),
    ],
  });
  const adapter = factory.adapters[0];
  const session = (userId) => ({ id: `s-${userId}`, userId, csrfToken: 'c', roles: ['user'] });
  const bump = (userId) => adapter.handleEvent(session(userId), { event: 'counter.bump', eventId: newId(), stateVersion: 5, payload: {} });
  try {
    const [a, b] = await Promise.all([bump('u1'), bump('u1')]);
    const ok = [a, b].filter((r) => r.ok);
    const conflicts = [a, b].filter((r) => !r.ok && r.code === 'STATE_CONFLICT');
    const row = (await admin.query(`SELECT n, version FROM ${schema}.counter WHERE user_id = 'u1'`)).rows[0];
    assert.equal(ok.length, 1, `one applied: ${JSON.stringify([a, b])}`);
    assert.equal(conflicts.length, 1, `one STATE_CONFLICT: ${JSON.stringify([a, b])}`);
    assert.equal(conflicts[0].stateVersion, 6, 'the conflict carries the version the first write left');
    assert.deepEqual({ n: Number(row.n), version: Number(row.version) }, { n: 1, version: 6 }, 'the row changed once');
    // Control: the scope lock is per view and user: a second user at the same version is applied, beside a first.
    const [c, d] = await Promise.all([bump('u1'), bump('u2')]);
    assert.ok(!c.ok && c.code === 'STATE_CONFLICT', 'u1 is still at 6: its version 5 is stale');
    assert.ok(d.ok, `u2 at its own current version is applied: ${JSON.stringify(d)}`);
  } finally {
    await store.close();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
});
