// PENTEST-1 P4, second blind review, on 6235d32c (ADR-068 decisions 19 to 21): two writes at one version were both
// applied when the view's load kept its version; a store without discardEffects started; the load after the handler
// could fail an applied write. PostgreSQL through the lab's store: DATABASE_URL, a schema of its own.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { createAdapterFactory, createMemoryEventStore, defineEvent, defineLoad, eventRef, viewRef } from '@luxel-framework/server';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { createPgEventStore } from '../../examples/shared/server/vsa/event-store.mjs';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const newId = () => randomBytes(16).toString('base64url');
const session = (userId) => ({ id: `s-${userId}`, userId, csrfToken: 'c'.repeat(43), roles: ['user'] });

/** A counter its users share: `bump(userId, version)` is its write without `lock`; `bump.set` declares `lock`, if given. */
function counter(store, load, handler, { lockScope = 'view', ...extra } = {}, lock) {
  const names = ['counter.bump', ...(lock ? ['counter.set'] : [])];
  const { adapters } = createAdapterFactory({
    contract: { counter: { subject: 'none', zones: {}, lockScope, events: Object.fromEntries(names.map((name) => [name, { fields: [], policy: { target: 'own', roles: ['user'] } }])) } },
    store,
    manifest: () => ({ viewId: 'counter', zones: [], events: names.map((event) => ({ event, fields: [] })) }),
    formatMoney: String,
    definitions: [defineLoad(viewRef('counter'), load), ...names.map((name) => defineEvent(eventRef('counter', name), handler, name === 'counter.set' ? { lock } : {}))],
    ...extra,
  });
  const send = (event) => (userId, stateVersion, eventId = newId()) => adapters[0].handleEvent(session(userId), { event, eventId, stateVersion, payload: {} });
  return Object.assign(send('counter.bump'), { set: send('counter.set'), version: async (userId) => (await adapters[0].load(session(userId))).stateVersion });
}

function memoryCounterStore(data) {
  return createMemoryEventStore({ snapshot: () => {
    const before = { ...data };
    return () => Object.assign(data, before);
  } });
}
/** Two users write at once at `version`: [how many were applied, the version each STATE_CONFLICT carries]. */
const both = async (bump, version) => {
  const answers = await Promise.all([bump('u1', version), bump('u2', version)]);
  return [answers.filter((a) => a.ok).length, ...answers.filter((a) => a.code === 'STATE_CONFLICT' && a.recovery === 'refresh').map((a) => a.stateVersion)];
};

test('P4 r2 blocker (memory store): two users write a shared counter at once at the version its load keeps (plain state; snapshot(0); a handler claiming a version): one applied, one STATE_CONFLICT at the moved version', async () => {
  for (const [load, extra, claim] of [[async () => ({})], [async (ctx) => ctx.snapshot(0, {})], [async (ctx) => ctx.snapshot(0, {}), {}, 9]]) {
    const data = { n: 0 };
    const handler = async (_input, ctx) => {
      const seen = data.n;
      await new Promise((resolve) => setTimeout(resolve, 20));
      data.n = seen + 1;
      return claim ? ctx.version(claim) : ctx;
    };
    const bump = counter(createMemoryEventStore(), load, handler, extra);
    assert.deepEqual([await both(bump, 0), data.n, await bump.version('u2')], [[1, 1], 1, 1], 'one applied, one refused at 1, the version a reload gets');
    const next = await bump('u2', 1);
    assert.ok(next.ok && next.stateVersion === 2, JSON.stringify(next));
    assert.deepEqual([await both(bump, 1), data.n], [[0, 2, 2], 2], 'the version that write used takes no other');
  }
  // Control: a load that moves its own version further keeps it.
  const data = { version: 7 };
  const bump = counter(createMemoryEventStore(), async (ctx) => ctx.snapshot(data.version, {}), async (_input, ctx) => {
    data.version += 5;
    return ctx;
  });
  assert.equal((await bump('u1', 7)).stateVersion, 12);
  assert.deepEqual(await both(bump, 12), [1, 17]);
});

test('P4: a moved view refuses a write that would exceed the safe version range', async () => {
  const max = Number.MAX_SAFE_INTEGER;
  const store = createMemoryEventStore();
  let writes = 0;
  const bump = counter(store, async (ctx) => ctx.snapshot(max - 1, {}), async (_input, ctx) => {
    writes += 1;
    return ctx;
  });

  const eventId = newId();
  const last = await bump('u1', max - 1, eventId);
  assert.equal(last.ok, true);
  assert.equal(last.stateVersion, max);
  assert.equal(await bump.version('u2'), max);

  const refused = await bump('u2', max);
  assert.deepEqual([refused.ok, refused.code, refused.recovery], [false, 'VALIDATION', 'none']);
  assert.equal(await bump.version('u1'), max);
  const replay = await bump('u1', max - 1, eventId);
  assert.deepEqual([replay.ok, replay.stateVersion, replay.replayed], [true, max, true]);
  const stale = await bump('u2', max - 1);
  assert.deepEqual([stale.code, stale.stateVersion], ['STATE_CONFLICT', max]);
  assert.equal(writes, 1);
});

test('P4: a moved view still loads if an earlier release recorded a write at the maximum safe version', async () => {
  const max = Number.MAX_SAFE_INTEGER;
  const store = createMemoryEventStore();
  await store.appliedVersion(null, { kind: 'view', viewId: 'counter' }, max);
  const bump = counter(store, async (ctx) => ctx.snapshot(max, {}), async () => assert.fail('handler ran at the maximum version'));

  assert.equal(await bump.version('u1'), max);
  const refused = await bump('u1', max);
  assert.deepEqual([refused.ok, refused.code], [false, 'VALIDATION']);
  assert.equal(await bump.version('u2'), max);
});

test('P4 r2 blocker (mixed view): if the load returns to an already applied version, writes by both users are refused before the handler', async () => {
  const data = { n: 0, version: 5 };
  const count = async (_input, ctx) => {
    data.n += 1;
    data.version += 1;
    return ctx;
  };
  const bump = counter(memoryCounterStore(data), async (ctx) => ctx.snapshot(data.version, {}), count, {}, async () => data.version);
  assert.ok((await bump('u1', 5)).ok);
  data.version = 5;
  const again = await Promise.allSettled([bump('u1', 5), bump('u2', 5)]);
  assert.deepEqual([again.map((a) => a.reason?.code), data.n, await bump.version('u2')], [['LUXEL-S049', 'LUXEL-S049'], 1, 5]);
  assert.match(again[0].reason.message, /^LUXEL-S049 \(version-not-advanced\): view "counter" loaded version 5, which must advance above 5\. /);
  assert.equal((await bump.set('u1', 4)).code, 'STATE_CONFLICT');
  await assert.rejects(bump.set('u1', 5), { code: 'LUXEL-S049' });
  data.version = 6;
  assert.deepEqual([(await bump('u2', 6)).ok, (await bump('u1', 5)).code, data.n], [true, 'STATE_CONFLICT', 2]);
});

test('P4 r2 blocker (PostgreSQL, the lab store): two users write one shared row at once at the version its load keeps: one applied, one STATE_CONFLICT at the moved version; the row changed once', async () => {
  const schema = `p4v_${randomBytes(4).toString('hex')}`;
  const db = new pg.Client({ connectionString: DATABASE_URL, options: `-c search_path=${schema}` });
  await db.connect();
  await db.query(
    `CREATE SCHEMA ${schema}; CREATE TABLE counter (n int NOT NULL, version bigint NOT NULL); INSERT INTO counter VALUES (0, 5);
     CREATE TABLE luxel_event_idempotency (user_id text NOT NULL, idempotency_key text NOT NULL, request_hash text NOT NULL, result jsonb, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id, idempotency_key))`,
  );
  const store = createPgEventStore({ connectionString: DATABASE_URL, schema, poolSize: 6, views: { counter: { idempotencyTable: 'luxel_event_idempotency' } } });
  try {
    const bump = counter(
      store,
      async (ctx) => ctx.snapshot(Number((await ctx.tx.query('SELECT version FROM counter')).rows[0].version), {}),
      // A read, a pause, a write computed from the read; the row's version stays 5.
      async (_input, ctx) => {
        const { rows } = await ctx.tx.query('SELECT n FROM counter');
        await ctx.tx.query('SELECT pg_sleep(0.3)');
        await ctx.tx.query('UPDATE counter SET n = $1', [rows[0].n + 1]);
        return ctx;
      },
    );
    const n = async () => (await db.query('SELECT n FROM counter')).rows[0].n;
    assert.deepEqual([await both(bump, 5), await n(), await bump.version('u2')], [[1, 6], 1, 6], 'one applied, one refused at 6, the version a reload gets');
    assert.deepEqual([await both(bump, 5), await n()], [[0, 6, 6], 1], 'the used version takes no write');
    assert.deepEqual([await both(bump, 6), await n()], [[1, 7], 2]);
  } finally {
    await store.close();
    await db.query(`DROP SCHEMA ${schema} CASCADE`).finally(() => db.end());
  }
});

test('P4 r2 major (discardEffects required): a transactional store holding a scope without discardEffects, or appliedVersion, is refused at creation, LUXEL-S047 naming it; lost after start, in the write; with both, no load commits anything', async () => {
  // A store with a transaction: what a work writes through `tx` is committed when its write ends.
  const memory = createMemoryEventStore();
  const committed = [];
  const write = async (_scope, work) => {
    const tx = [];
    const result = await work(tx);
    committed.push(...tx);
    return { kind: 'done', result, replayed: false };
  };
  const discardEffects = async (tx, work) => {
    const kept = tx.length;
    try {
      return await work(tx);
    } finally {
      tx.length = kept;
    }
  };
  const bare = { lockScopes: memory.lockScopes, lockScope: memory.lockScope, appliedVersion: memory.appliedVersion, read: (_scope, work) => work([]), write };
  const make = (store) => counter(store, async (ctx) => (ctx.tx.push('audit'), ctx.snapshot(5, {})), async (_input, ctx) => (ctx.tx.push('row'), ctx));
  // Before: `bare` started, and its stale write was a 409 that committed 'audit'.
  const refused = await Promise.resolve().then(() => make(bare)('u1', 4)).catch((error) => error);
  assert.deepEqual([refused.code, refused.capability, committed], ['LUXEL-S047', 'discardEffects', []], JSON.stringify(refused));
  assert.throws(() => make({ ...bare, discardEffects, appliedVersion: undefined }), (error) => error.code === 'LUXEL-S047' && error.capability === 'appliedVersion');
  const store = { ...bare, discardEffects };
  const bump = make(store);
  delete store.discardEffects;
  await assert.rejects(bump('u1', 4), (error) => error.code === 'LUXEL-S047' && error.capability === 'discardEffects');
  store.discardEffects = discardEffects;
  assert.deepEqual([(await bump('u1', 4)).code, committed], ['STATE_CONFLICT', []], 'a stale refusal commits nothing');
  assert.deepEqual([(await bump('u1', 5)).ok, committed], [true, ['row']], 'an applied write commits nothing of its two loads');
});

test('P4 r2 major (the load after the handler, memory store): a load that throws once the handler changed the state does not fail the applied write: ok, kept under its event id, a retry a replay', async () => {
  const store = createMemoryEventStore();
  const data = { n: 0 };
  const load = async (ctx) => {
    if (data.n > 0) throw new Error('the load fails now');
    return ctx.snapshot(7, {});
  };
  const bump = counter(store, load, async (_input, ctx) => {
    data.n += 1;
    return ctx;
  });
  const eventId = newId();
  const first = await bump('u1', 7, eventId);
  assert.ok(first.ok && first.stateVersion === 8, JSON.stringify(first));
  assert.equal(store.claims.size, 1, 'the applied result is kept under the event id');
  const again = await bump('u1', 7, eventId);
  assert.deepEqual([again.ok, again.stateVersion, data.n], [true, 8, 1], 'the retry is a replay: the handler ran once');
});

// Fourth blind review, on a2a3a5fb (ADR-068 decisions 22 to 26).
/** The lab's store on a schema of its own, with `sql` run in it: `run(db, store)`. */
async function withDb(sql, run) {
  const schema = `p4w_${randomBytes(4).toString('hex')}`;
  const db = new pg.Client({ connectionString: DATABASE_URL, options: `-c search_path=${schema}` });
  await db.connect();
  await db.query(`CREATE SCHEMA ${schema}; ${sql}; CREATE TABLE luxel_event_idempotency (user_id text NOT NULL, idempotency_key text NOT NULL, request_hash text NOT NULL, result jsonb, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id, idempotency_key))`);
  const store = createPgEventStore({ connectionString: DATABASE_URL, schema, poolSize: 6, views: { counter: { idempotencyTable: 'luxel_event_idempotency' } } });
  try {
    await run(db, store);
  } finally {
    await store.close();
    await db.query(`DROP SCHEMA ${schema} CASCADE`).finally(() => db.end());
  }
}

test('P4 r4 blocker 1 (a store whose reads are not queued): a write applied while a page load holds its data: no old data under the new version; the page\'s write is STATE_CONFLICT', async () => {
  const data = { n: 0 };
  let between;
  let shown;
  const load = async () => {
    const n = data.n;
    await between?.();
    shown = n;
    return {};
  };
  const add = async (_input, ctx) => {
    data.n += 1;
    return ctx;
  };
  const bump = counter({ ...createMemoryEventStore(), read: (_scope, work) => work(null) }, load, add);
  between = async () => {
    between = undefined;
    assert.ok((await bump('u1', 0)).ok);
  };
  const version = await bump.version('u2');
  assert.deepEqual([shown, (await bump('u2', version)).code, data.n], [0, 'STATE_CONFLICT', 1], `the page showed n = 0 at version ${version}`);
});

test('P4 r4 blocker 1 and major 3 (PostgreSQL, the lab store): the same, the write committing while the load\'s statement runs; a static view keeps its load\'s version after an applied write', async () => {
  await withDb('CREATE TABLE counter (n int NOT NULL, version bigint NOT NULL); INSERT INTO counter VALUES (0, 5)', async (db, store) => {
    let pause = 0;
    let shown;
    const load = async (ctx) => {
      const { rows } = await ctx.tx.query('SELECT n, version, pg_sleep($1) FROM counter', [pause]);
      shown = rows[0].n;
      return ctx.snapshot(Number(rows[0].version), {});
    };
    const add = async (_input, ctx) => (await ctx.tx.query('UPDATE counter SET n = n + 1'), ctx);
    const bump = counter(store, load, add);
    assert.equal(await bump.version('u1'), 5);
    pause = 0.6;
    const page = bump.version('u2');
    await new Promise((resolve) => setTimeout(resolve, 200));
    pause = 0;
    assert.ok((await bump('u1', 5)).ok);
    const [version, n] = [await page, shown];
    assert.deepEqual([n, (await bump('u2', version)).code, (await db.query('SELECT n FROM counter')).rows[0].n], [0, 'STATE_CONFLICT', 1], `the page showed n = 0 at version ${version}`);
    const fixed = counter(store, load, add, { isStatic: () => true });
    assert.deepEqual([(await fixed('u1', 5)).stateVersion, await fixed.version('u2')], [5, 5]);
  });
});

test('P4 r4 blocker 2 (mixed view): an already applied version is refused in either write order if the load returns to it', async () => {
  const data = { n: 0, version: 5 };
  const add = async (_input, ctx) => {
    data.n += 1;
    data.version += 1;
    return ctx;
  };
  const bump = counter(memoryCounterStore(data), async (ctx) => ctx.snapshot(data.version, {}), add, {}, async () => data.version);
  assert.ok((await bump('u1', 5)).ok);
  data.version = 5;
  await assert.rejects(bump.set('u2', 5), { code: 'LUXEL-S049' });
  data.version = 6;
  assert.ok((await bump.set('u2', 6)).ok);
  data.version = 6;
  await assert.rejects(bump('u1', 6), { code: 'LUXEL-S049' });
  assert.equal(data.n, 2);
});

test('P4 M2 (memory store): a mixed-view write that fails to advance the load version leaves its event id free', async () => {
  const data = { version: 5 };
  const store = memoryCounterStore(data);
  const scope = { kind: 'view', viewId: 'counter' };
  let advances = false;
  let calls = 0;
  const bump = counter(store, async (ctx) => ctx.snapshot(data.version, {}), async (_input, ctx) => {
    calls += 1;
    if (advances) data.version += 1;
    return ctx.version(ctx.seen + 10);
  }, {}, async () => data.version);

  for (const [refuse, retry, seen, lastApplied] of [[bump, bump.set, 5, undefined], [bump.set, bump, 6, 5]]) {
    const eventId = newId();
    advances = false;
    await assert.rejects(refuse('u1', seen, eventId), { code: 'LUXEL-S049' });
    assert.equal(await bump.version('u1'), seen);
    assert.equal(store.claims.size, seen - 5);
    assert.equal(await store.read({ viewId: scope.viewId, userId: 'u1' }, (tx) => store.appliedVersion(tx, scope)), lastApplied);

    advances = true;
    const answer = await retry('u1', seen, eventId);
    assert.deepEqual([answer.ok, answer.stateVersion, answer.replayed], [true, seen + 1, false]);
  }
  assert.equal(calls, 4, 'each refusal and each retry reached its handler');
});

test('P4 M2 r2 (memory store): a mixed-view write rolls back its counter and version and a fresh write can use the previous version', async (t) => {
  for (const locked of [false, true]) {
    await t.test(locked ? 'locked write lowers the version' : 'unlocked write keeps the version', async () => {
      const data = { n: 0, version: 5 };
      const store = memoryCounterStore(data);
      let delta = 1;
      let calls = 0;
      const bump = counter(store, async (ctx) => ctx.snapshot(data.version, {}), async (_input, ctx) => {
        calls += 1;
        data.n += 1;
        data.version += delta;
        return ctx;
      }, {}, async () => data.version);
      assert.equal((await bump('u1', 5)).stateVersion, 6);
      const beforeClaims = [...store.claims];
      const lastApplied = () => store.read({ viewId: 'counter', userId: 'u1' }, (tx) => store.appliedVersion(tx, { kind: 'view', viewId: 'counter' }));
      const refused = locked ? bump.set : bump;
      delta = locked ? -1 : 0;
      await assert.rejects(refused('u1', 6), { code: 'LUXEL-S049' });
      assert.deepEqual(data, { n: 1, version: 6 });
      assert.equal(await bump.version('u2'), 6);
      assert.equal(await lastApplied(), 5);
      assert.deepEqual([...store.claims], beforeClaims);

      delta = 1;
      const next = await bump('u2', 6);
      assert.deepEqual([next.ok, next.stateVersion, next.replayed], [true, 7, false]);
      assert.deepEqual(data, { n: 2, version: 7 });
      assert.equal(await lastApplied(), 6);
      assert.equal(calls, 3);
    });
  }
});

test('P4 M2 r2 (memory store): a mixed view requires an application state snapshot', () => {
  assert.throws(
    () => counter(createMemoryEventStore(), async (ctx) => ctx.snapshot(5, {}), (_input, ctx) => ctx, {}, async () => 5),
    (error) => error.code === 'LUXEL-S047' && error.capability === 'rollsBackOnThrow',
  );
});

test('P4 M2 r3 (forwarding memory store): a mixed view refuses to start without rollback', () => {
  const memory = createMemoryEventStore();
  const store = { ...memory, write: memory.write.bind(memory) };
  const data = { n: 0, version: 5 };
  assert.throws(
    () => counter(store, async (ctx) => ctx.snapshot(data.version, {}), (_input, ctx) => {
      data.n += 1;
      data.version += ctx.seen === 5 ? 1 : -1;
      return ctx;
    }, {}, async () => data.version),
    { code: 'LUXEL-S047', capability: 'rollsBackOnThrow' },
  );
});

test('P4 M2 r3 (forwarding memory store): a callback throw leaves the version and event ID usable', async () => {
  const data = { n: 0, version: 5 };
  const memory = memoryCounterStore(data);
  const store = { ...memory, write: memory.write.bind(memory) };
  let delta = 1;
  const bump = counter(store, async (ctx) => ctx.snapshot(data.version, {}), (_input, ctx) => {
    data.n += 1;
    data.version += delta;
    return ctx;
  }, {}, async () => data.version);
  assert.equal((await bump('u1', 5)).stateVersion, 6);

  delta = -1;
  const eventId = newId();
  await assert.rejects(bump('u1', 6, eventId), { code: 'LUXEL-S049' });
  assert.deepEqual(data, { n: 1, version: 6 });

  delta = 1;
  const retried = await bump('u1', 6, eventId);
  assert.deepEqual([retried.ok, retried.stateVersion, retried.replayed, data.n], [true, 7, false, 2]);

  delete store.rollsBackOnThrow;
  await assert.rejects(bump('u1', 7), { code: 'LUXEL-S047', capability: 'rollsBackOnThrow' });
  assert.deepEqual(data, { n: 2, version: 7 });
  assert.equal(memory.claims.size, 2);
});

test('P4 M2 r3 (PostgreSQL store): mixed views require the store to declare rollback at startup', () => {
  const store = createPgEventStore({ connectionString: DATABASE_URL, views: { counter: { idempotencyTable: 'luxel_event_idempotency' } } });
  const make = (eventStore) => counter(eventStore, async (ctx) => ctx.snapshot(5, {}), (_input, ctx) => ctx, {}, async () => 5);
  assert.throws(() => make({ ...store, rollsBackOnThrow: undefined }), { code: 'LUXEL-S047', capability: 'rollsBackOnThrow' });
  assert.doesNotThrow(() => make(store));
});

test('P4 M2 (PostgreSQL): either mixed-view write rolls back its rows and releases its event id if the load version fails to advance', async () => {
  await withDb('CREATE TABLE counter (n int NOT NULL, version bigint NOT NULL); INSERT INTO counter VALUES (0, 5)', async (db, store) => {
    const loadVersion = async (tx) => (await tx.query('SELECT version::int AS version FROM counter')).rows[0].version;
    let delta = 0;
    const bump = counter(store, async (ctx) => ctx.snapshot(await loadVersion(ctx.tx), {}), async (_input, ctx) => {
      await ctx.tx.query('UPDATE counter SET n = n + 1, version = version + $1', [delta]);
      return ctx;
    }, {}, async ({ tx }) => (await tx.query('SELECT version::int AS version FROM counter FOR UPDATE')).rows[0].version);
    const row = async () => (await db.query('SELECT n, version::int AS version FROM counter')).rows[0];
    const applied = async () => (await db.query('SELECT version::int AS version FROM luxel_scope_applied')).rows;
    const claims = async () => (await db.query('SELECT idempotency_key FROM luxel_event_idempotency')).rows.map((claim) => claim.idempotency_key).sort();
    const accepted = [];

    for (const [refuse, retry, seen, nonRaisingDelta] of [[bump, bump.set, 5, 0], [bump.set, bump, 6, -1]]) {
      const eventId = newId();
      delta = nonRaisingDelta;
      await assert.rejects(refuse('u1', seen, eventId), { code: 'LUXEL-S049' });
      assert.deepEqual(await row(), { n: accepted.length, version: seen });
      assert.deepEqual(await applied(), seen === 5 ? [] : [{ version: 5 }]);
      assert.deepEqual(await claims(), accepted);

      delta = 1;
      const answer = await retry('u1', seen, eventId);
      accepted.push(eventId);
      assert.deepEqual([answer.ok, answer.stateVersion, answer.replayed], [true, seen + 1, false]);
      assert.deepEqual(await row(), { n: accepted.length, version: seen + 1 });
      assert.deepEqual(await applied(), [{ version: seen }]);
      assert.deepEqual(await claims(), [...accepted].sort());
    }
  });
});

test('P4 r4 major 3 (a static view, memory store): an applied write does not move its version: the same in the answer, a reload and a new factory on that store (a restart)', async () => {
  const store = createMemoryEventStore();
  const make = () => counter(store, async () => ({}), async (_input, ctx) => ctx, { isStatic: () => true });
  const bump = make();
  assert.deepEqual([(await bump('u1', 0)).stateVersion, await bump.version('u1'), await make().version('u2'), (await bump('u2', 0)).ok], [0, 0, 0, true]);
});

test('P4 r4 major 4 (a handler that sets ctx.version(9) in a view the framework moves): the answer carries the version the next write is compared with, and that write is applied', async () => {
  const bump = counter(createMemoryEventStore(), async (ctx) => ctx.snapshot(0, {}), async (_input, ctx) => ctx.version(9));
  const first = await bump('u1', 0);
  assert.deepEqual([first.stateVersion, await bump.version('u1'), (await bump('u1', first.stateVersion)).ok], [1, 1, true]);
});

test('P4 r4 major 5 (PostgreSQL, the lab store): a load that inserts an audit row with a serial id: the check runs READ ONLY, so the write fails and a stale one leaves no row and no sequence value', async () => {
  await withDb('CREATE TABLE audit (id serial PRIMARY KEY)', async (db, store) => {
    const bump = counter(store, async (ctx) => (await ctx.tx.query('INSERT INTO audit DEFAULT VALUES'), ctx.snapshot(5, {})), async (_input, ctx) => ctx);
    await assert.rejects(bump('u1', 4), /read-only transaction/);
    const { rows } = await db.query('SELECT (SELECT count(*)::int FROM audit) AS n, last_value::int AS last, is_called AS used FROM audit_id_seq');
    assert.deepEqual(rows[0], { n: 0, last: 1, used: false });
  });
});
