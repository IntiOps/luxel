// Sprint 11 (H-MUTATION): the framework's authorization in @luxel-framework/server, in process and exactly:
// deny by default, public events, roles, object scopes (param, inputs, row columns, LOCAL), the
// generic answer for another scope, input kinds, authorize hooks, reads (no claim, read-only, no
// event id) and writes (claim, replay, mismatch, version lock), throttled sign-ins, static loads.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAdapterFactory, createMemoryEventStore, defineEvent, defineLoad, eventRef, viewRef } from '../../../packages/server/dist/src/index.js';

const EID = 'UYxlmyqh64e3Hycwz5NSjA';
const zoneDecl = (zoneId, kind = 'text') => ({ zoneId, kind });
const manifest = { viewId: 'v', zones: [zoneDecl('out'), zoneDecl('status', 'status'), zoneDecl('items', 'collection')], events: [] };
const alice = { id: 's-a', userId: 'u-a', csrfToken: 'c', roles: ['user'] };
const admin = { id: 's-b', userId: 'u-b', csrfToken: 'c', roles: ['admin'] };
const anon = { id: 's-n', userId: null, csrfToken: 'c' };

/** A factory for view "v" with the given events: { name: { policy, fields?, param?, handler?, options? } }. */
function factory(events, { scopes, store = createMemoryEventStore(), isPublic, isStatic, load } = {}) {
  const contract = {
    v: {
      subject: 'none',
      lockScope: 'user',
      zones: { out: { bind: 'v.out', kind: 'text' }, status: { kind: 'status' } },
      events: Object.fromEntries(Object.entries(events).map(([name, e]) => [name, { fields: e.fields ?? [], ...(e.param ? { param: { collection: 'items' } } : {}), policy: e.policy && { ...e.policy, ...(e.policy.effect === 'read' ? {} : { target: 'own' }) } }])),
      messages: {},
    },
  };
  const runs = [];
  const definitions = [
    defineLoad(viewRef('v'), load ?? (async (ctx) => ctx.snapshot(version, { 'v.out': 'loaded' }))),
    ...Object.entries(events).map(([name, e]) =>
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
  const f = createAdapterFactory({ contract, definitions, store, formatMoney: String, scopes, manifest: () => manifest, isPublic: isPublic ?? (() => false), ...(isStatic ? { isStatic } : {}) });
  return { adapter: f.adapters[0], runs, store };
}
let counter = 0;
/** Each call its own event id unless one is given (a write's id is claimed once per user). */
// P4 (ADR-068 decision 19): the fixture's version is raised by every handler that runs; a retry of an event id repeats its request.
let version = 1;
const pages = new WeakMap();
const send = (a, session, event, payload = {}, extra = {}) => {
  const sent = pages.get(a) ?? pages.set(a, new Map()).get(a);
  const id = `${session.userId}|${extra.eventId}`;
  if (!extra.eventId || !sent.has(id)) sent.set(id, version);
  return a.handleEvent(session, { event, eventId: extra.eventId ?? `evt-${String(++counter).padStart(16, '0')}`, stateVersion: sent.get(id), payload, ...extra });
};

test('deny by default: no policy, no roles, the wrong role, no user', async () => {
  const { adapter, runs } = factory({ 'v.none': { policy: null }, 'v.empty': { policy: {} }, 'v.admin': { policy: { roles: ['admin'] } }, 'v.user': { policy: { roles: ['user'] } }, 'v.open': { policy: { public: true } } });
  for (const [who, event, code] of [[alice, 'v.none', 'FORBIDDEN'], [alice, 'v.empty', 'FORBIDDEN'], [alice, 'v.admin', 'FORBIDDEN'], [anon, 'v.user', 'UNAUTHENTICATED'], [{ ...alice, roles: undefined }, 'v.user', 'FORBIDDEN']]) {
    const r = await send(adapter, who, event);
    assert.equal(r.ok, false, `${who.userId} ${event}`);
    assert.equal(r.code, code, `${who.userId} ${event}`);
    assert.equal(r.recovery, 'none');
  }
  assert.equal(runs.length, 0, 'no handler ran');
  assert.equal((await send(adapter, alice, 'v.user')).ok, true);
  assert.equal((await send(adapter, admin, 'v.admin')).ok, true);
  assert.equal((await send(adapter, anon, 'v.open')).ok, true, 'a public event takes an anonymous session');
  assert.equal((await send(adapter, alice, 'v.ghost')).code, 'VALIDATION', 'an event the view does not define');
});

test('a public view lets an anonymous session reach role checks; roles still apply', async () => {
  const { adapter } = factory({ 'v.user': { policy: { roles: ['user'] } } }, { isPublic: () => true });
  assert.equal((await send(adapter, anon, 'v.user')).code, 'FORBIDDEN');
});

test('inputs: count, parameter, kinds (integer bounds, date, select), rows', async () => {
  const fields = [
    { name: 'n', input: 'integer', min: 1, max: 10, required: true },
    { name: 'd', input: 'date' },
    { name: 's', input: 'select' },
    { name: 't' },
  ];
  const { adapter } = factory({ 'v.form': { policy: { roles: ['user'] }, fields }, 'v.item': { policy: { roles: ['user'], refs: { param: 'local' } }, param: true } });
  const ok = { n: '5', d: '2026-12-01', s: 'opt-1', t: 'free' };
  assert.equal((await send(adapter, alice, 'v.form', ok)).ok, true);
  for (const [bad, why] of [
    [{ ...ok, n: '' }, 'required'],
    [{ ...ok, n: '0' }, 'below min'],
    [{ ...ok, n: '11' }, 'above max'],
    [{ ...ok, n: '1.5' }, 'not an integer'],
    [{ ...ok, d: '2026-02-30' }, 'no such date'],
    [{ ...ok, s: 'Opt 1' }, 'not a key'],
    [{ n: '5', d: '', s: '' }, 'a missing input'],
    [{ ...ok, extra: 'x' }, 'an extra input'],
  ]) assert.equal((await send(adapter, alice, 'v.form', bad)).code, 'VALIDATION', why);
  assert.equal((await send(adapter, alice, 'v.form', { ...ok, d: '', s: '', t: '' })).ok, true, 'optional inputs may be empty');
  assert.equal((await send(adapter, alice, 'v.item', {}, { param: 'k1' })).ok, true);
  assert.equal((await send(adapter, alice, 'v.item', {})).code, 'VALIDATION', 'a parameter is required');
  assert.equal((await send(adapter, alice, 'v.form', ok, { param: 'k1' })).code, 'VALIDATION', 'no parameter allowed');
});

test('object scopes: every id the event carries, by kind; another scope answers like a missing id', async () => {
  const seen = [];
  const scopes = {
    doc: async (_tx, session, ids) => {
      seen.push({ kind: 'doc', user: session.userId, ids: [...ids] });
      return ids.filter((id) => id.startsWith(`${session.userId}-`));
    },
    tag: async (_tx, session, ids) => {
      seen.push({ kind: 'tag', ids: [...ids] });
      return ids.filter((id) => id !== 'forbidden');
    },
  };
  const rows = { name: 'lines', type: 'rows', columns: [{ name: 'doc', input: 'select' }, { name: 'note' }] };
  const { adapter, runs } = factory(
    {
      'v.open': { policy: { roles: ['user'], refs: { param: 'doc' } }, param: true },
      'v.tagged': { policy: { roles: ['user'], refs: { tag: 'tag', note: 'local' } }, fields: [{ name: 'tag', input: 'select' }, { name: 'note' }] },
      'v.rows': { policy: { roles: ['user'], refs: { 'lines.doc': 'doc' } }, fields: [rows] },
    },
    { scopes },
  );
  assert.equal((await send(adapter, alice, 'v.open', {}, { param: 'u-a-1' })).ok, true);
  const other = await send(adapter, alice, 'v.open', {}, { param: 'u-b-1' });
  const missing = await send(adapter, alice, 'v.open', {}, { param: 'zz' });
  assert.deepEqual(other, missing, 'another scope and a missing id get the same answer');
  assert.equal(other.code, 'VALIDATION');
  assert.equal(runs.filter((r) => r.name === 'v.open').length, 1, 'the handler never runs out of scope');
  assert.equal((await send(adapter, alice, 'v.tagged', { tag: 'ok-tag', note: 'whatever' })).ok, true);
  assert.equal((await send(adapter, alice, 'v.tagged', { tag: 'forbidden', note: 'x' })).code, 'VALIDATION');
  assert.ok(seen.every((s) => !(s.ids ?? []).includes('whatever')), 'a LOCAL input is not checked');
  assert.equal((await send(adapter, alice, 'v.tagged', { tag: '', note: 'x' })).ok, true, 'an empty id names nothing');
  const goodRows = [['r1', 'u-a-1', 'n'], ['r2', 'u-a-2', 'n']];
  assert.equal((await send(adapter, alice, 'v.rows', { lines: goodRows })).ok, true);
  const badRows = [['r1', 'u-a-1', 'n'], ['r2', 'u-b-9', 'n']];
  assert.equal((await send(adapter, alice, 'v.rows', { lines: badRows })).code, 'VALIDATION', 'one row of another scope fails the whole event');
  const asked = seen.findLast((s) => s.kind === 'doc');
  assert.deepEqual(asked, { kind: 'doc', user: 'u-a', ids: ['u-a-1', 'u-b-9'] }, 'the scope function gets every id at once, with the session');
  assert.equal((await send(adapter, alice, 'v.rows', { lines: 'nope' })).code, 'VALIDATION');
  assert.equal((await send(adapter, alice, 'v.rows', { lines: [['r1', 'Not A Key', 'n']] })).code, 'VALIDATION', 'a row cell is checked by its kind');
});

test('authorize hook: called with the session and parameter; false is FORBIDDEN', async () => {
  const asked = [];
  const { adapter, runs } = factory({
    'v.go': {
      policy: { roles: ['user'] },
      param: true,
      options: {
        authorize: ({ session, param }) => {
          asked.push({ userId: session.userId, roles: session.roles, param });
          return param === 'mine';
        },
      },
    },
  });
  assert.equal((await send(adapter, alice, 'v.go', {}, { param: 'mine' })).ok, true);
  assert.equal((await send(adapter, alice, 'v.go', {}, { param: 'yours' })).code, 'FORBIDDEN');
  assert.deepEqual(asked, [{ userId: 'u-a', roles: ['user'], param: 'mine' }, { userId: 'u-a', roles: ['user'], param: 'yours' }]);
  assert.equal(runs.length, 1);
});

test('writes: claimed once with the request; a replay is the stored answer, another request a mismatch', async () => {
  const { adapter, runs, store } = factory({ 'v.pay': { policy: { roles: ['user'] }, fields: [{ name: 'amount' }] } });
  const first = await send(adapter, alice, 'v.pay', { amount: '1' }, { eventId: EID });
  assert.equal(first.ok, true);
  assert.equal(first.replayed, false);
  const again = await send(adapter, alice, 'v.pay', { amount: '1' }, { eventId: EID });
  assert.equal(again.replayed, true);
  assert.deepEqual({ ...again, replayed: false }, first, 'the stored answer');
  assert.equal(runs.length, 1, 'one effect');
  const other = await send(adapter, alice, 'v.pay', { amount: '2' }, { eventId: EID });
  assert.deepEqual(other, { ok: false, code: 'IDEMPOTENCY_MISMATCH', message: other.message, recovery: 'none' });
  assert.equal(store.claims.size, 1);
  // Another user may use the same event id: claims are per user.
  assert.equal((await send(adapter, { ...admin, roles: ['user'] }, 'v.pay', { amount: '2' }, { eventId: EID })).replayed, false);
  // A write without an event id never runs.
  const noId = await adapter.handleEvent(alice, { event: 'v.pay', stateVersion: 1, payload: { amount: '9' } });
  assert.equal(noId.code, 'VALIDATION');
  assert.equal(runs.length, 2);
  assert.equal(runs[0].ctx.eventId, EID, 'a write handler sees its event id');
});

test('reads: no claim, a read-only store call, no event id in the context', async () => {
  const base = createMemoryEventStore();
  const reads = [];
  const store = { ...base, read: (scope, work, options) => {
    reads.push({ scope, options });
    return base.read(scope, work, options);
  } };
  const { adapter, runs } = factory({ 'v.look': { policy: { roles: ['user'], effect: 'read' } } }, { store });
  const r1 = await send(adapter, alice, 'v.look');
  const r2 = await send(adapter, alice, 'v.look');
  assert.equal(r1.ok && r2.ok, true);
  assert.equal(r2.replayed, false, 'a read is never "replayed"');
  assert.equal(runs.length, 2, 'it runs every time');
  assert.equal(base.claims.size, 0, 'nothing claimed');
  assert.deepEqual(reads.map((r) => r.options), [{ readOnly: true }, { readOnly: true }]);
  assert.deepEqual(reads[0].scope, { viewId: 'v', userId: 'u-a' });
  assert.equal('eventId' in runs[0].ctx, false, 'a read handler has no event id');
  assert.equal((await adapter.handleEvent(alice, { event: 'v.look', stateVersion: 1, payload: {} })).ok, true, 'a read needs no event id');
});

test('version lock: equal by default, not-newer when declared, and the version after the answer', async () => {
  let current = 1;
  const lock = async () => ({ version: current, max: 7 });
  const { adapter } = factory({
    'v.eq': { policy: { roles: ['user'] }, options: { lock }, handler: (_i, ctx) => ctx.set('v.out', 'x') },
    'v.nn': { policy: { roles: ['user'] }, options: { lock, compare: 'not-newer' }, handler: (_i, ctx) => ctx.set('v.out', 'x') },
  });
  const at = (event, seen, eventId) => adapter.handleEvent(alice, { event, eventId, stateVersion: seen, payload: {} });
  const ok = await at('v.eq', 1, 'a'.repeat(22));
  assert.equal(ok.ok, true);
  assert.equal(ok.stateVersion, 1, 'without a version of its own, the re-locked version');
  current = 2;
  const stale = await at('v.eq', 1, 'b'.repeat(22));
  assert.deepEqual({ ...stale, message: '' }, { ok: false, code: 'STATE_CONFLICT', message: '', recovery: 'refresh', stateVersion: 2 });
  assert.equal((await at('v.eq', 3, 'c'.repeat(22))).code, 'STATE_CONFLICT', 'a version above the current one is a conflict too');
  assert.equal((await at('v.nn', 5, 'd'.repeat(22))).ok, true, 'not-newer: a page at a later version of the same set is fine');
  assert.equal((await at('v.nn', 1, 'e'.repeat(22))).code, 'STATE_CONFLICT', 'not-newer: an older page conflicts');
  assert.equal((await at('v.nn', 8, 'f'.repeat(22))).code, 'STATE_CONFLICT', 'not-newer: above the highest version ever issued');
});

test('sign-in: the throttled flag reaches the handler; signIn and signOut become framework results', async () => {
  const { adapter, runs } = factory({
    'v.in': { policy: { public: true, effect: 'read' }, handler: (_i, ctx) => ctx.signIn({ userId: 'u-x', roles: ['user'] }) },
    'v.out': { policy: { roles: ['user'], effect: 'read' }, handler: (_i, ctx) => ctx.signOut() },
  });
  const r = await adapter.handleEvent(anon, { event: 'v.in', stateVersion: 0, payload: {}, throttled: true });
  assert.equal(runs[0].ctx.throttled, true);
  assert.deepEqual(r.signIn, { userId: 'u-x', roles: ['user'] });
  await adapter.handleEvent(anon, { event: 'v.in', stateVersion: 0, payload: {} });
  assert.equal(runs[1].ctx.throttled, undefined, 'only when the gateway says so');
  const out = await adapter.handleEvent(alice, { event: 'v.out', stateVersion: 0, payload: {} });
  assert.equal(out.endSession, true);
});

test('loads: a private view needs a user; a static view\'s load has no session', async () => {
  const { adapter } = factory({});
  await assert.rejects(adapter.load(anon), /needs a signed-in session/);
  assert.deepEqual((await adapter.load(alice)).zones, { out: { text: 'loaded' } });
  let reached = false;
  const st = factory({}, { isPublic: () => true, isStatic: () => true, load: async (ctx) => {
    reached = true;
    return ctx.snapshot(0, { 'v.out': String(ctx.session.userId) });
  } });
  await assert.rejects(st.adapter.load(anon), /is static: its load runs once, for everyone, and has no session/);
  assert.ok(reached);
  const fine = factory({}, { isPublic: () => true, isStatic: () => true, load: async (ctx) => ctx.snapshot(0, { 'v.out': 'same for all' }) });
  assert.deepEqual((await fine.adapter.load(anon)).zones, { out: { text: 'same for all' } });
});

test('refusals are exact (code, generic message, recovery) and integer bounds are inclusive', async () => {
  const EN = { unsupported: 'This view does not handle that event.', forbidden: 'Action not allowed.', invalid: 'Check the data you entered.', mismatch: 'This event id was already used for another request.', conflict: 'The view changed. Reload its state.' };
  const refused = (code, text, recovery = 'none') => ({ ok: false, code, message: EN[text], recovery });
  const rows = { name: 'lines', type: 'rows', columns: [{ name: 'doc', input: 'select' }] };
  const scopes = { doc: async (_tx, _s, ids) => ids.filter((id) => id === 'mine') };
  let current = 1;
  const { adapter } = factory(
    {
      'v.user': { policy: { roles: ['user'] }, fields: [{ name: 'n', input: 'integer', min: 1, max: 10, required: true }] },
      'v.item': { policy: { roles: ['user'], refs: { param: 'doc' } }, param: true },
      'v.rows': { policy: { roles: ['user'], refs: { 'lines.doc': 'doc' } }, fields: [rows] },
      'v.pay': { policy: { roles: ['user'] }, fields: [{ name: 'a' }] },
      'v.lock': { policy: { roles: ['user'] }, options: { lock: async () => current }, handler: (_i, ctx) => ctx.set('v.out', 'x') },
    },
    { scopes, store: createMemoryEventStore({ snapshot: () => {
      const before = version;
      return () => { version = before; };
    } }) },
  );
  assert.deepEqual(await send(adapter, alice, 'v.ghost'), refused('VALIDATION', 'unsupported'));
  assert.deepEqual(await send(adapter, anon, 'v.user', { n: '1' }), refused('UNAUTHENTICATED', 'forbidden'));
  assert.deepEqual(await send(adapter, admin, 'v.user', { n: '1' }), refused('FORBIDDEN', 'forbidden'));
  assert.deepEqual(await send(adapter, alice, 'v.user', { n: '0' }), refused('VALIDATION', 'invalid'));
  assert.deepEqual(await send(adapter, alice, 'v.user', { n: '11' }), refused('VALIDATION', 'invalid'));
  assert.deepEqual(await send(adapter, alice, 'v.user', { n: '1', x: '1' }), refused('VALIDATION', 'unsupported'), 'an input the event does not declare');
  assert.deepEqual(await send(adapter, alice, 'v.user', { n: 1 }), refused('VALIDATION', 'invalid'), 'a value that is not text');
  assert.deepEqual(await send(adapter, alice, 'v.user', { n: '1' }, { param: 'k' }), refused('VALIDATION', 'unsupported'), 'a parameter it does not take');
  assert.deepEqual(await send(adapter, alice, 'v.item', {}), refused('VALIDATION', 'unsupported'), 'a missing parameter');
  for (const n of ['1', '10']) assert.equal((await send(adapter, alice, 'v.user', { n })).ok, true, `bound ${n} is allowed`);
  const outOfScope = await send(adapter, alice, 'v.item', {}, { param: 'theirs' });
  assert.equal(outOfScope.ok, false);
  assert.equal(outOfScope.recovery, 'none');
  assert.ok([EN.invalid, EN.forbidden].includes(outOfScope.message), 'a generic message, never which rule');
  assert.deepEqual(await send(adapter, alice, 'v.rows', { lines: 'nope' }), refused('VALIDATION', 'invalid'));
  assert.deepEqual(await send(adapter, alice, 'v.rows', { lines: [['r1']] }), refused('VALIDATION', 'invalid'), 'a row without its cells');
  assert.deepEqual(await send(adapter, alice, 'v.rows', { lines: [['r1', 'mine', 'extra']] }), refused('VALIDATION', 'invalid'), 'a row with an extra cell');
  assert.deepEqual(await send(adapter, alice, 'v.rows', { lines: [['Not A Key', 'mine']] }), refused('VALIDATION', 'invalid'), 'a row key outside the grammar');
  assert.deepEqual(await send(adapter, alice, 'v.rows', { lines: [['r1', 'mine'], ['r1', 'mine']] }), refused('VALIDATION', 'invalid'), 'a repeated row key');
  assert.deepEqual(await send(adapter, alice, 'v.rows', { lines: ['r1'] }), refused('VALIDATION', 'invalid'), 'a row that is not a list');
  assert.equal((await send(adapter, alice, 'v.rows', { lines: [['r1', 'mine'], ['r2', 'mine']] })).ok, true);
  await send(adapter, alice, 'v.pay', { a: '1' }, { eventId: EID });
  assert.deepEqual(await send(adapter, alice, 'v.pay', { a: '2' }, { eventId: EID }), refused('IDEMPOTENCY_MISMATCH', 'mismatch'));
  current = version;
  assert.deepEqual(await send(adapter, alice, 'v.lock', {}, { stateVersion: current - 1 }), { ...refused('STATE_CONFLICT', 'conflict', 'refresh'), stateVersion: current });
  assert.equal((await send(adapter, alice, 'v.lock', {}, { stateVersion: current })).ok, true);
});
