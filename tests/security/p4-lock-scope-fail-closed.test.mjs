// PENTEST-1 P4, review fix (fail closed). A write without `lock` is compared with the view's version under the event
// store's scope lock (`EventStore.lockScope`, ADR-068). The blind review found that `lockScope` was optional and
// called with `?.`: on a store without it the check ran unprotected, so two concurrent writes at one version could
// both pass it (a lost update). Now a store without `lockScope` cannot serve a write without `lock` on a view that is
// not static: the adapter factory refuses it (LUXEL-S047, so the host does not start), and the write itself refuses
// inside its transaction, before its handler, should the store lose it later.
//
// Controls: the same store serves events that declare `lock`, reads, and static views; the shipped memory store
// (whose writes run one at a time) keeps working.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { startFailure, startHost } from '@luxel-framework/gateway';
import { createAdapterFactory, createMemoryEventStore, defineEvent, defineLoad, EventStoreCapabilityError, eventRef, viewRef } from '@luxel-framework/server';
import { templateApp } from '../helpers/template-app.mjs';

const SESSION = { id: 's1', userId: 'u1', csrfToken: 'c'.repeat(43), roles: ['user'] };
const newId = () => randomBytes(16).toString('base64url');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A store with the claim/transaction contract but NO lockScope, whose writes run concurrently (as a database's do). */
function concurrentStore() {
  const claims = new Map();
  return {
    claims,
    callsBeforeCommit: true,
    read: (_scope, work) => work(null),
    write: async (scope, work, options) => {
      const id = `${scope.viewId}|${scope.userId}|${scope.eventId}`;
      const known = claims.get(id);
      if (known) return known.hash === scope.requestHash ? { kind: 'done', result: known.result, replayed: true } : { kind: 'mismatch' };
      const result = await work(null);
      if (options?.beforeCommit) await options.beforeCommit(null);
      claims.set(id, { hash: scope.requestHash, result });
      return { kind: 'done', result, replayed: false };
    },
  };
}

/** A counter view: `bump` writes (with `lock` when `locked`), `look` reads. The handler reads, pauses, then writes. */
function counterFactory(store, { locked = false, isStatic } = {}) {
  const data = { n: 0, version: 5, runs: 0 };
  const contract = {
    counter: { subject: 'none',
      zones: {},
      lockScope: 'user',
      events: {
        'counter.bump': { fields: [], policy: { target: 'own', roles: ['user'] } },
        'counter.look': { fields: [], policy: { roles: ['user'], effect: 'read' } },
      },
    },
  };
  const bump = async (_input, ctx) => {
    data.runs += 1;
    const seen = data.n;
    await pause(30);
    data.n = seen + 1;
    data.version += 1;
    return ctx.version(data.version);
  };
  const make = () =>
    createAdapterFactory({
      contract,
      store,
      manifest: () => ({ viewId: 'counter', zones: [], events: [{ event: 'counter.bump', fields: [] }, { event: 'counter.look', fields: [], read: true }] }),
      formatMoney: String,
      ...(isStatic ? { isStatic } : {}),
      definitions: [
        defineLoad(viewRef('counter'), async (ctx) => ctx.snapshot(data.version, {})),
        defineEvent(eventRef('counter', 'counter.bump'), bump, locked ? { lock: async () => data.version } : {}),
        defineEvent(eventRef('counter', 'counter.look'), async (_input, ctx) => ctx),
      ],
    });
  return { data, make };
}
const bumpAt = (stateVersion, eventId = newId()) => ({ event: 'counter.bump', eventId, stateVersion, payload: {} });

test('P4 fail closed (adapter factory): a store without lockScope is refused with LUXEL-S047 (the capability named), no handler run, also with `lock` on the event and on a static view; control: the same store holding the scope works', async () => {
  const store = concurrentStore();
  const { data, make } = counterFactory(store);
  let thrown;
  try {
    const adapter = make().adapters[0];
    // What the old code allowed: two concurrent writes at one version, both applied (a lost update).
    thrown = await Promise.all([adapter.handleEvent(SESSION, bumpAt(5)), adapter.handleEvent(SESSION, bumpAt(5))]);
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown instanceof EventStoreCapabilityError, `refused at creation, not run: ${JSON.stringify(thrown)}; state ${JSON.stringify(data)}`);
  assert.equal(thrown.code, 'LUXEL-S047');
  assert.equal(thrown.capability, 'lockScope');
  assert.match(thrown.message, /^LUXEL-S047 \(event-store-no-lock-scope\): view "counter" declares lockScope "user", and the event store cannot hold it .*lockScope\(tx, scope\)/);
  assert.equal(data.runs, 0, 'no handler ran');
  assert.deepEqual({ n: data.n, version: data.version }, { n: 0, version: 5 }, 'nothing changed');
  assert.equal(store.claims.size, 0, 'nothing stored');

  // ADR-068 decision (c): an event's `lock` runs inside the declared scope, so the same store is refused with `lock`
  // too, and on a static view (no write path skips the check).
  assert.throws(() => counterFactory(concurrentStore(), { locked: true }).make(), (error) => error.code === 'LUXEL-S047');
  assert.throws(() => counterFactory(concurrentStore(), { isStatic: () => true }).make(), (error) => error.code === 'LUXEL-S047');
  // Control: the same store holding the scope: the factory builds and the event keeps its own comparison.
  const lockedApp = counterFactory({ ...concurrentStore(), lockScopes: ['user'], lockScope: async () => {}, discardEffects: (tx, work) => work(tx), appliedVersion: async () => undefined }, { locked: true });
  const adapter = lockedApp.make().adapters[0];
  const stale = await adapter.handleEvent(SESSION, bumpAt(4));
  assert.ok(!stale.ok && stale.code === 'STATE_CONFLICT' && stale.stateVersion === 5, JSON.stringify(stale));
  const applied = await adapter.handleEvent(SESSION, bumpAt(5));
  assert.ok(applied.ok && applied.stateVersion === 6, JSON.stringify(applied));
  const read = await adapter.handleEvent(SESSION, { event: 'counter.look', stateVersion: 0, payload: {} });
  assert.ok(read.ok, `control: a read is served: ${JSON.stringify(read)}`);
  assert.equal(lockedApp.data.n, 1);
});

test('P4 fail closed (at the write): a store that loses lockScope after the adapters were made refuses the write with LUXEL-S047 before its handler; nothing is stored or changed', async () => {
  const memory = createMemoryEventStore();
  const store = { ...memory };
  const { data, make } = counterFactory(store);
  const adapter = make().adapters[0];
  delete store.lockScope;
  await assert.rejects(adapter.handleEvent(SESSION, bumpAt(5)), (error) => error instanceof EventStoreCapabilityError && error.code === 'LUXEL-S047' && /view "counter" declares lockScope "user"/.test(error.message));
  assert.equal(data.runs, 0, 'the handler did not run');
  assert.deepEqual({ n: data.n, version: data.version }, { n: 0, version: 5 }, 'nothing changed');
  assert.equal(memory.claims.size, 0, 'no answer kept under the event id');
});

test('P4 control (memory store): createMemoryEventStore has lockScope (a no-op) because its writes run one at a time; concurrent writes at one version: one applied, one STATE_CONFLICT', async () => {
  const memory = createMemoryEventStore();
  assert.equal(typeof memory.lockScope, 'function');
  // One at a time: two works started together never overlap.
  let inside = 0;
  let overlap = false;
  const work = async () => {
    inside += 1;
    if (inside > 1) overlap = true;
    await pause(20);
    inside -= 1;
    return { ok: true, changes: [], version: 1 };
  };
  await Promise.all([memory.write({ viewId: 'v', userId: 'u', eventId: 'a', requestHash: 'h' }, work), memory.write({ viewId: 'v', userId: 'u', eventId: 'b', requestHash: 'h' }, work)]);
  assert.equal(overlap, false, 'the memory store runs its writes one at a time');
  const { data, make } = counterFactory(memory);
  const adapter = make().adapters[0];
  const [a, b] = await Promise.all([adapter.handleEvent(SESSION, bumpAt(5)), adapter.handleEvent(SESSION, bumpAt(5))]);
  assert.equal([a, b].filter((r) => r.ok).length, 1, JSON.stringify([a, b]));
  assert.equal([a, b].filter((r) => !r.ok && r.code === 'STATE_CONFLICT').length, 1, JSON.stringify([a, b]));
  assert.equal(data.n, 1);
});

/* ── The host: the create-luxel template (add and remove are writes without `lock`) ── */

const ENV = { LUXEL_GATEWAY_LOG: process.env.LUXEL_GATEWAY_LOG, LUXEL_VIEW_KEYS: process.env.LUXEL_VIEW_KEYS };
let app;
const hosts = [];
before(() => {
  process.env.LUXEL_GATEWAY_LOG = '0';
  process.env.LUXEL_VIEW_KEYS = `p4f:${Buffer.alloc(32, 45).toString('base64')}`;
  app = templateApp();
});
after(async () => {
  for (const host of hosts) await host.close();
  app?.remove();
  for (const [k, v] of Object.entries(ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

test('P4 fail closed (host): the template with an event store without lockScope does not start (LUXEL-S047, printed as its code); control: with the shipped memory store it starts', async () => {
  const config = join(app.dir, 'luxel.config.json');
  writeFileSync(
    join(app.dir, 'server', 'bindings-nolock.mjs'),
    "export * from './bindings.mjs';\nimport { eventStore as shipped } from './bindings.mjs';\nexport const eventStore = { callsBeforeCommit: true, read: (s, w, o) => shipped.read(s, w, o), write: (s, w, o) => shipped.write(s, w, o) };\n",
  );
  const nolock = join(app.dir, 'luxel.nolock.json');
  writeFileSync(nolock, JSON.stringify({ ...JSON.parse(readFileSync(config, 'utf8')), bindings: 'server/bindings-nolock.mjs' }));
  let failure;
  try {
    hosts.push(await startHost(nolock, 0, '127.0.0.1'));
  } catch (error) {
    failure = error;
  }
  assert.ok(failure, 'the host did not start');
  assert.equal(failure.code, 'LUXEL-S047', String(failure));
  assert.equal(startFailure(failure), 'LUXEL-S047 (event-store-no-lock-scope); see docs/guide/reference/start-up-codes.md', 'luxel-host prints only the coded refusal');
  // Control: the same app with its own bindings (createMemoryEventStore) starts.
  const host = await startHost(config, 0, '127.0.0.1');
  hosts.push(host);
  assert.ok(host.port > 0);
});

test('P4 fail closed (the lab): the lab\'s delegating eventStore passes the PostgreSQL store\'s lockScope on (the advisory lock in the write\'s transaction), so its guideSubmit (a write without `lock`) keeps the scope lock', async () => {
  const saved = process.env.DATABASE_URL;
  // The lab's store is made on first use and connects only for read/write; lockScope uses the given transaction.
  process.env.DATABASE_URL ??= 'postgres://unused@127.0.0.1:9/unused';
  try {
    const { eventStore } = await import('../../examples/shared/server/vsa/bindings.mjs');
    assert.equal(typeof eventStore.lockScope, 'function', 'the lab passes lockScope on');
    assert.deepEqual(eventStore.lockScopes, ['view', 'user'], 'and the scopes its PostgreSQL store holds');
    const queries = [];
    let iso = 'read committed';
    const tx = {
      query: async (sql, params) => {
        queries.push([/pg_advisory_xact_lock\(\$1, hashtext\(\$2\)\)/.test(sql) && /transaction_isolation/.test(sql), params]);
        return { rows: [{ iso }] };
      },
    };
    await eventStore.lockScope(tx, { kind: 'user', viewId: 'guide', userId: 'usr-1001' });
    await eventStore.lockScope(tx, { kind: 'view', viewId: 'agencies' });
    // The advisory lock and the isolation check, in one statement (ADR-068 decision 17).
    assert.deepEqual(queries, [
      [true, [823020, 'guide|usr-1001']],
      [true, [823021, 'agencies']],
    ]);
    iso = 'repeatable read';
    await assert.rejects(eventStore.lockScope(tx, { kind: 'view', viewId: 'agencies' }), /READ COMMITTED/, 'any other isolation is refused');
    await assert.rejects(eventStore.lockScope(tx, { viewId: 'guide', userId: 'usr-1001' }), /unknown scope kind/, 'a key without its kind is refused');
  } finally {
    if (saved === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = saved;
  }
});
