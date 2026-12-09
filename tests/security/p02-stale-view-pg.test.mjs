// Two PostgreSQL connections under READ COMMITTED. The independent selection writer does not
// take the view lock, so only the selection row lock and the precommit check protect the write.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { createPgEventStore } from '../../examples/shared/server/vsa/event-store.mjs';
import { createAdapterFactory, defineEvent, defineLoad, eventRef, viewRef } from '@luxel-framework/server';

const connectionString = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const refused = { ok: false, code: 'STALE_VIEW', message: 'This page is out of date. Reload the page.', recovery: 'none' };
const event = () => ({ event: 'mark', stateVersion: 1, eventId: randomBytes(16).toString('base64url'), payload: {}, param: 'alpha' });

async function setup(t, duringWrite, lockSelection = true) {
  const schema = `p02_${randomBytes(6).toString('hex')}`;
  const writer = new pg.Client({ connectionString, statement_timeout: 5000 });
  await writer.connect();
  // 2026-12-08: two connections: the store's schema setup holds one under its advisory lock and runs DDL on another (poolSize 1 deadlocks).
  const store = createPgEventStore({ connectionString, schema, poolSize: 2, views: { detail: { idempotencyTable: 'luxel_claims' } } });
  t.after(async () => {
    await store.close();
    try { await writer.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); }
    finally { await writer.end(); }
  });
  await writer.query(`
    CREATE SCHEMA ${schema};
    SET search_path TO ${schema};
    CREATE TABLE selection (owner text PRIMARY KEY, id text NOT NULL);
    INSERT INTO selection VALUES ('u', 'alpha');
    CREATE TABLE records (id text PRIMARY KEY, marks int NOT NULL, version bigint NOT NULL);
    INSERT INTO records VALUES ('alpha', 0, 1), ('bravo', 0, 1);
    CREATE TABLE luxel_claims (
      user_id text NOT NULL, idempotency_key text NOT NULL, request_hash text NOT NULL,
      result jsonb, created_at timestamptz DEFAULT now(), PRIMARY KEY (user_id, idempotency_key)
    )`);
  const select = (id) => writer.query("UPDATE selection SET id = $1 WHERE owner = 'u'", [id]);
  const inspect = async () => ({
    selection: (await writer.query("SELECT id FROM selection WHERE owner = 'u'")).rows[0].id,
    marks: (await writer.query('SELECT marks FROM records ORDER BY id')).rows.map(({ marks }) => marks),
    claims: Number((await writer.query('SELECT count(*) FROM luxel_claims')).rows[0].count),
  });
  let handled = 0;
  const [adapter] = createAdapterFactory({
    store, formatMoney: String,
    contract: { detail: {
      subject: { kind: 'record' }, lockScope: 'user', zones: {},
      events: { mark: { fields: [], param: { collection: 'rows' }, policy: { roles: ['user'], target: 'subject', refs: { param: 'record' } } } },
    } },
    scopes: { record: async (_tx, _session, ids) => ids.filter((id) => ['alpha', 'bravo'].includes(id)) },
    manifest: () => ({ viewId: 'detail', zones: [], events: [{ event: 'mark', fields: [] }] }),
    definitions: [
      { kind: 'subject', view: 'detail', resource: 'record', resolve: async ({ tx, session }) => {
        const { rows } = await tx.query(`SELECT id FROM selection WHERE owner = $1${lockSelection ? ' FOR UPDATE' : ''}`, [session.userId]);
        return rows[0]?.id ?? null;
      } },
      defineLoad(viewRef('detail'), async (ctx) => {
        const { rows } = await ctx.tx.query('SELECT max(version) AS version FROM records');
        return ctx.snapshot(Number(rows[0].version), {});
      }),
      defineEvent(eventRef('detail', 'mark'), async (_input, ctx) => {
        handled += 1;
        const result = await ctx.tx.query('UPDATE records SET marks = marks + 1, version = version + 1 WHERE id = $1 RETURNING version', [ctx.target ?? ctx.param]);
        await duringWrite?.({ tx: ctx.tx, writer, select });
        return ctx.version(Number(result.rows[0].version));
      }),
    ],
  }).adapters;
  return {
    select, inspect, handled: () => handled,
    send: (request = event()) => adapter.handleEvent({ id: 's', userId: 'u', roles: ['user'], csrfToken: 'c' }, request),
  };
}

test('T3 PostgreSQL: selection committed before the resolver takes the row lock refuses before the handler', async (t) => {
  const app = await setup(t);
  await app.select('bravo');
  const answer = await app.send();
  assert.deepEqual(answer, refused);
  assert.equal(app.handled(), 0);
  assert.deepEqual(await app.inspect(), { selection: 'bravo', marks: [0, 0], claims: 1 });
});

test('T3 PostgreSQL: the resolver holds the selection lock through the application mutation', async (t) => {
  const app = await setup(t, async ({ writer }) => {
    await assert.rejects(writer.query("SELECT id FROM selection WHERE owner = 'u' FOR UPDATE NOWAIT"), { code: '55P03' });
  });
  const answer = await app.send();
  assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.deepEqual(await app.inspect(), { selection: 'alpha', marks: [1, 0], claims: 1 });
});

test('T3 PostgreSQL: a change after the check rolls back effects and the event claim; exact retry is rechecked', async (t) => {
  let first = true;
  // Exercise the second line with a deliberately non-locking resolver. The other connection can
  // move the selection while the event has an uncommitted update to a different row.
  const app = await setup(t, async ({ select }) => {
    if (first) {
      first = false;
      await select('bravo');
    }
  }, false);
  const request = event();
  assert.deepEqual(await app.send(request), refused);
  assert.deepEqual(await app.inspect(), { selection: 'bravo', marks: [0, 0], claims: 0 });
  await app.select('alpha');
  const retry = await app.send(request);
  assert.equal(retry.ok, true, JSON.stringify(retry));
  assert.equal(retry.replayed, false);
  assert.deepEqual(await app.inspect(), { selection: 'alpha', marks: [1, 0], claims: 1 });
});
