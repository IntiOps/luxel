// Sprint 11 (H-MUTATION, second pass): what the final mutation run left untested in @luxel-framework/server's
// authorization and event paths. The version lock at its exact boundaries (not-newer, a lock that
// returns a number), the request hash of a write including its parameter, a row's shape (key type,
// key grammar, a rows field without columns, a value that is not a list), what scope and lock
// functions receive, ids that need no scope (empty, local), the load's own checks (version,
// undefined values, the options a select needs), a contract event without a definition, a handler
// that returns neither changes nor a rejection, the version an answer carries, and every result
// compared whole, so no stray key slips through.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createAdapterFactory, createMemoryEventStore, defineEvent, defineLoad, eventRef, viewRef } from '../../../packages/server/dist/src/index.js';

const manifest = { viewId: 'v', zones: [{ zoneId: 'out', kind: 'text' }, { zoneId: 'status', kind: 'status' }, { zoneId: 'items', kind: 'collection' }, { zoneId: 'go', kind: 'action', action: { event: 'v.none', statusZone: 'status' } }], events: [] };
const alice = { id: 's-a', userId: 'u-a', csrfToken: 'c', roles: ['user'] };
const aliceOpaqueId = createHash('sha256').update(`luxel.session-id.v1\0${alice.id}`).digest('base64url');
const anon = { id: 's-n', userId: null, csrfToken: 'c' };
const EN = { unsupported: 'This view does not handle that event.', forbidden: 'Action not allowed.', invalid: 'Check the data you entered.', mismatch: 'This event id was already used for another request.', conflict: 'The view changed. Reload its state.' };
const refused = (code, text) => ({ ok: false, code, message: EN[text], recovery: 'none' });

/** View "v": events { name: { policy, fields?, param?, handler?, options?, undefinedHandler? } }. */
function factory(events, { scopes, store = createMemoryEventStore(), isPublic = () => false, isStatic, load, zones, omitIsPublic = false } = {}) {
  const contract = {
    v: {
      subject: 'none',
      lockScope: 'user',
      zones: zones ?? { out: { bind: 'v.out', kind: 'text' }, status: { kind: 'status' } },
      events: Object.fromEntries(Object.entries(events).map(([name, e]) => [name, { fields: e.fields ?? [], ...(e.param ? { param: { collection: 'items' } } : {}), policy: e.policy && { ...e.policy, ...(e.policy.effect === 'read' ? {} : { target: 'own' }) } }])),
      messages: {},
    },
  };
  const runs = [];
  const definitions = [
    defineLoad(viewRef('v'), load ?? (async (ctx) => ctx.snapshot(version, { 'v.out': 'loaded' }))),
    ...Object.entries(events)
      .filter(([, e]) => !e.undefinedHandler)
      .map(([name, e]) =>
        defineEvent(
          eventRef('v', name),
          async (input, ctx) => {
            runs.push({ name, input, ctx });
            version += 1;
            return e.handler ? e.handler(input, ctx) : ctx.set('v.out', 'ok').version(2);
          },
          e.options ?? {},
        ),
      ),
  ];
  const f = createAdapterFactory({ contract, definitions, store, formatMoney: String, scopes, manifest: () => manifest, ...(omitIsPublic ? {} : { isPublic }), ...(isStatic ? { isStatic } : {}) });
  return { adapter: f.adapters[0], runs, store };
}
let counter = 0;
const nextId = () => `evt-${String(++counter).padStart(16, '0')}`;
// P4 (ADR-068 decision 19): the fixture's version is raised by every handler that runs; a retry of an event id repeats its request.
let version = 1;
const pages = new WeakMap();
const send = (a, session, event, payload = {}, extra = {}) => {
  const sent = pages.get(a) ?? pages.set(a, new Map()).get(a);
  const id = `${session.userId}|${extra.eventId}`;
  if (!extra.eventId || !sent.has(id)) sent.set(id, version);
  return a.handleEvent(session, { event, eventId: extra.eventId ?? nextId(), stateVersion: sent.get(id), payload, ...extra });
};

test('version lock "not-newer": equal to the current or to the highest issued is fine, one past either side conflicts', async () => {
  const locks = [];
  const lock = async (ctx) => {
    locks.push(ctx);
    return { version: 3, max: 7 };
  };
  const numberLock = async () => 3;
  const { adapter } = factory({
    'v.nn': { policy: { roles: ['user'] }, options: { lock, compare: 'not-newer' }, handler: (_i, ctx) => ctx.set('v.out', 'x') },
    'v.num': { policy: { roles: ['user'] }, options: { lock: numberLock, compare: 'not-newer' }, handler: (_i, ctx) => ctx.set('v.out', 'x') },
  });
  const at = (event, seen) => adapter.handleEvent(alice, { event, eventId: nextId(), stateVersion: seen, payload: {} });
  assert.equal((await at('v.nn', 3)).ok, true, 'seen = current');
  assert.equal((await at('v.nn', 7)).ok, true, 'seen = highest issued');
  assert.deepEqual(await at('v.nn', 2), { ...refused('STATE_CONFLICT', 'conflict'), recovery: 'refresh', stateVersion: 3 });
  assert.equal((await at('v.nn', 8)).code, 'STATE_CONFLICT', 'seen above the highest issued');
  // A lock that returns a number: that number is both the current and the highest version.
  assert.equal((await at('v.num', 3)).ok, true);
  assert.equal((await at('v.num', 4)).code, 'STATE_CONFLICT', 'a number lock has no later versions');
  // What the lock receives.
  assert.deepEqual({ ...locks[0], tx: typeof locks[0].tx }, { session: { id: aliceOpaqueId, userId: 'u-a' }, tx: 'object', param: undefined, input: {}, seen: 3 });
});

test('the version an answer carries: the last one the handler set; else the re-locked one after a write; a read keeps the seen one', async () => {
  let lockCalls = 0;
  const lock = async () => {
    lockCalls += 1;
    return 4;
  };
  const { adapter } = factory({
    'v.two': { policy: { roles: ['user'] }, options: { lock }, handler: (_i, ctx) => ctx.set('v.out', 'x').version(5).version(6) },
    'v.read': { policy: { roles: ['user'], effect: 'read' }, options: { lock }, handler: (_i, ctx) => ctx.set('v.out', 'r') },
  });
  const r = await adapter.handleEvent(alice, { event: 'v.two', eventId: nextId(), stateVersion: 4, payload: {} });
  assert.equal(r.stateVersion, 6, 'the last version set');
  assert.equal(lockCalls, 1, 'a handler that set a version: locked once, not re-locked');
  lockCalls = 0;
  const read = await adapter.handleEvent(alice, { event: 'v.read', stateVersion: 9, payload: {} });
  assert.equal(read.stateVersion, 9, 'a read keeps the version the person saw');
  assert.equal(lockCalls, 0, 'a read takes no lock');
});

test('a write\'s request hash includes its parameter: the same id with another parameter is a mismatch', async () => {
  const { adapter, runs } = factory({ 'v.item': { policy: { roles: ['user'], refs: { param: 'local' } }, param: true } });
  const id = nextId();
  assert.equal((await send(adapter, alice, 'v.item', {}, { eventId: id, param: 'k1' })).replayed, false);
  assert.equal((await send(adapter, alice, 'v.item', {}, { eventId: id, param: 'k1' })).replayed, true);
  assert.deepEqual(await send(adapter, alice, 'v.item', {}, { eventId: id, param: 'k2' }), refused('IDEMPOTENCY_MISMATCH', 'mismatch'));
  assert.equal(runs.length, 1);
});

test('rows: each row a list with a string key of the item grammar; a rows field without columns; the handler gets keyed rows', async () => {
  const lines = { name: 'lines', type: 'rows', columns: [{ name: 'note' }] };
  const keys = { name: 'keys', type: 'rows' };
  const { adapter, runs } = factory({ 'v.rows': { policy: { roles: ['user'] }, fields: [lines] }, 'v.keys': { policy: { roles: ['user'] }, fields: [keys] } });
  for (const [bad, why] of [
    ['r1', 'a string, not a list of rows'],
    [[[12, 'x']], 'a numeric key'],
    [[['Bad Key', 'x']], 'a key outside the item grammar'],
    [[['r1', 'x'], ['r1', 'y']], 'a repeated key'],
  ]) assert.deepEqual(await send(adapter, alice, 'v.rows', { lines: bad }), refused('VALIDATION', 'invalid'), why);
  assert.equal((await send(adapter, alice, 'v.rows', { lines: [['r1', 'a'], ['r2', 'b']] })).ok, true);
  assert.deepEqual(runs.at(-1).input, { lines: [{ key: 'r1', note: 'a' }, { key: 'r2', note: 'b' }] });
  assert.equal((await send(adapter, alice, 'v.keys', { keys: [['k1'], ['k2']] })).ok, true, 'rows of keys only');
  assert.deepEqual(runs.at(-1).input, { keys: [{ key: 'k1' }, { key: 'k2' }] });
  assert.deepEqual(await send(adapter, alice, 'v.keys', { keys: [['k1', 'extra']] }), refused('VALIDATION', 'invalid'));
});

test('scopes: the scope function gets the session; empty and local ids are not asked about; a parameter-less event asks nothing', async () => {
  const asked = [];
  const scopes = {
    doc: async (_tx, session, ids) => {
      asked.push({ session, ids: [...ids] });
      return ids.filter((id) => id === 'mine');
    },
  };
  const { adapter } = factory(
    {
      'v.pick': { policy: { roles: ['user'], refs: { doc: 'doc', note: 'local' } }, fields: [{ name: 'doc', input: 'select' }, { name: 'note' }] },
      'v.noparam': { policy: { roles: ['user'], refs: { param: 'doc' } } },
    },
    { scopes },
  );
  assert.equal((await send(adapter, alice, 'v.pick', { doc: 'mine', note: 'free text' })).ok, true);
  assert.deepEqual(asked, [{ session: { id: aliceOpaqueId, userId: 'u-a', roles: ['user'] }, ids: ['mine'] }], 'the session, and only the doc id');
  asked.length = 0;
  assert.equal((await send(adapter, alice, 'v.pick', { doc: '', note: 'x' })).ok, true, 'no selection: nothing to check');
  assert.deepEqual(asked, []);
  assert.equal((await send(adapter, alice, 'v.noparam')).ok, true);
  assert.deepEqual(asked, [], 'no parameter: no id');
  const roleless = { ...alice, roles: undefined };
  const { adapter: open } = factory({ 'v.pick': { policy: { public: true, refs: { doc: 'doc', note: 'local' } }, fields: [{ name: 'doc', input: 'select' }, { name: 'note' }] } }, { scopes });
  await send(open, roleless, 'v.pick', { doc: 'mine', note: 'x' });
  assert.deepEqual(asked, [{ session: { id: aliceOpaqueId, userId: 'u-a' }, ids: ['mine'] }], 'no roles key when the session has none');
});

test('refusals, rejections and answers are whole: no stray keys', async () => {
  const { adapter } = factory({
    'v.rej': { policy: { roles: ['user'] }, handler: (_i, ctx) => ctx.reject('INSUFFICIENT_FUNDS', 'Not enough') },
    'v.plain': { policy: { roles: ['user'] }, handler: (_i, ctx) => ctx.set('v.out', 'done').version(3) },
    'v.nav': { policy: { roles: ['user'] }, handler: (_i, ctx) => ctx.navigate('w').version(3) },
    'v.none': { policy: { roles: ['user'] }, handler: (_i, ctx) => ctx.version(3) },
    'v.ghost': { policy: { roles: ['user'] }, undefinedHandler: true },
  });
  assert.deepEqual(await send(adapter, alice, 'v.rej'), { ok: false, code: 'INSUFFICIENT_FUNDS', message: 'Not enough', recovery: 'none' });
  assert.deepEqual(await send(adapter, alice, 'v.plain'), { ok: true, stateVersion: version, ops: [{ op: 'set', zoneId: 'out', state: { text: 'done' } }], replayed: false });
  assert.deepEqual(await send(adapter, alice, 'v.nav'), { ok: true, stateVersion: version, ops: [], replayed: false, navigate: 'w' });
  assert.deepEqual(await send(adapter, alice, 'v.none'), { ok: true, stateVersion: version, ops: [{ op: 'clear', zoneId: 'status' }], replayed: false }, 'no change: the status zones are cleared');
  assert.deepEqual(await send(adapter, alice, 'v.ghost'), refused('VALIDATION', 'unsupported'), 'in the contract, never defined');
  assert.deepEqual(await adapter.handleEvent(alice, { event: 'v.plain', stateVersion: 1, payload: {} }), refused('VALIDATION', 'invalid'), 'a write without an event id');
});

test('a handler that returns neither changes nor a rejection is a server error, with its name', async () => {
  const { adapter } = factory({ 'v.bad': { policy: { roles: ['user'] }, handler: () => ({}) } });
  await assert.rejects(send(adapter, alice, 'v.bad'), { message: 'defineEvent v/v.bad: the handler must return ctx changes or ctx.reject()' });
});

test('loads: the version, undefined values skipped, a non-static load sees its session, and the options a select needs', async () => {
  for (const version of [-1, 1.5]) {
    const { adapter } = factory({}, { load: async (ctx) => ctx.snapshot(version, { 'v.out': 'x' }) });
    await assert.rejects(adapter.load(alice), { message: 'view v: a version is a non-negative safe integer' });
  }
  const skip = factory({}, { load: async (ctx) => ctx.snapshot(2, { 'v.out': undefined }) });
  assert.deepEqual(await skip.adapter.load(alice), { stateVersion: 2, zones: {} });
  const own = factory({}, { isPublic: () => true, load: async (ctx) => ctx.snapshot(0, { 'v.out': `user ${ctx.session.userId ?? 'none'}` }) });
  assert.deepEqual((await own.adapter.load(alice)).zones, { out: { text: 'user u-a' } }, 'a view that is not static reads its session');
  const zones = { out: { bind: 'v.out', kind: 'text' }, items: { kind: 'collection', row: { options: 'v.opts' } } };
  const missing = factory({}, { zones, load: async (ctx) => ctx.snapshot(1, {}) });
  await assert.rejects(missing.adapter.load(alice), { message: 'view v: the load must give ctx.snapshot(…, …, { "v.opts": options }) for the selects of "items"' });
  const given = factory({}, { zones, load: async (ctx) => ctx.snapshot(1, {}, { 'v.opts': [{ key: 'a', label: 'Alpha' }] }) });
  assert.deepEqual(await given.adapter.load(alice), { stateVersion: 1, zones: {}, fill: { items: { options: [{ key: 'a', text: 'Alpha' }] } } });
  // Without isPublic, an anonymous load is refused for what it is.
  const bare = factory({}, { omitIsPublic: true });
  await assert.rejects(bare.adapter.load(anon), { message: 'view v needs a signed-in session' });
});

test('rows that are not a list, a cell failing its column rule, and an authorize refusal: whole, generic answers', async () => {
  const lines = { name: 'lines', type: 'rows', columns: [{ name: 'doc', input: 'select' }] };
  const { adapter, runs } = factory({
    'v.rows': { policy: { roles: ['user'] }, fields: [lines] },
    'v.auth': { policy: { roles: ['user'] }, options: { authorize: () => false } },
  });
  for (const bad of [42, { 0: ['r1', 'a'] }, null]) assert.deepEqual(await send(adapter, alice, 'v.rows', { lines: bad }), refused('VALIDATION', 'invalid'), JSON.stringify(bad));
  assert.deepEqual(await send(adapter, alice, 'v.rows', { lines: [['r1', 'Not A Key']] }), refused('VALIDATION', 'invalid'), 'a select cell outside the key grammar');
  assert.deepEqual(await send(adapter, alice, 'v.auth'), refused('FORBIDDEN', 'forbidden'));
  assert.equal(runs.length, 0);
});
