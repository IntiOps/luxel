// ADR-075 (graded containment, first delivery), the exact values of `packages/gateway/src/containment.ts`: what the
// whole-file mutation run of the group `containment` left alive after `containment.test.mjs` (158 of 683 mutants on
// 2026-12-25). Each test names what it pins: the formats an operator's value must have, the messages a command
// prints, the memory list's clock and audit, rule 9 row by row, and the poll's lines (severity, event, age and how
// often they repeat). In process, no host, no port: safe in the mutation kill set.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyEntries,
  CONTAINMENT_ENTRY_ID,
  CONTAINMENT_EVENT,
  CONTAINMENT_LABEL,
  CONTAINMENT_NODE_ID,
  CONTAINMENT_VIEW,
  ContainmentUninitializedError,
  containedBy,
  containmentByProblem,
  containmentTargetProblem,
  createControlPoll,
  createMemoryContainmentList,
  NO_CONTAINMENT,
  newContainmentEntryId,
  newContainmentNodeId,
} from '../../../packages/gateway/dist/src/containment.js';

const E1 = 'c-0123456789ab';
const E2 = 'c-ba9876543210';
const E3 = 'c-00000000000c';
const NODE = 'n-0123456789ab';
const DIGEST = 'd'.repeat(64);
const BY = { actor: 'ops-1' };
const DAY = 86_400_000;
// What a build declares, asked the way the host asks it (`Object.hasOwn` on its views, a set of events per view).
// Views are named `undefined` and `null`, and an event `undefined`, on purpose: a missing value must never be read
// as that name.
const VIEWS = { acct: {}, other: {}, undefined: {}, null: {} };
const EVENTS = new Map([
  ['acct', new Set(['acct.pay', 'acct.look', 'undefined'])],
  ['undefined', new Set(['acct.pay'])],
]);
const declared = { hasView: (view) => Object.hasOwn(VIEWS, view), hasEvent: (view, event) => EVENTS.get(view)?.has(event) === true };
const row = (id, level, view, event, extra = {}) => ({ id, level, view: view ?? null, event: event ?? null, change: 1, at: 1, expiresAt: null, expired: false, ...extra });
const settle = () => new Promise((done) => setTimeout(done, 5));

test('formats: an entry id, a node id, a view, an event and a label are matched whole', () => {
  assert.equal(CONTAINMENT_ENTRY_ID.test(E1), true);
  for (const bad of [`${E1}0`, `x${E1}`, 'c-0123456789aX', 'c-0123456789a']) assert.equal(CONTAINMENT_ENTRY_ID.test(bad), false, bad);
  assert.equal(CONTAINMENT_NODE_ID.test(NODE), true);
  for (const bad of [`${NODE}0`, `x${NODE}`, 'n-0', 'n-zzzzzzzzzzzz', 'n-0123456789a']) assert.equal(CONTAINMENT_NODE_ID.test(bad), false, bad);
  for (const good of ['acct', 'a', 'secure-transfer', `a${'b'.repeat(62)}`]) assert.equal(CONTAINMENT_VIEW.test(good), true, good);
  for (const bad of ['acct!', '!acct', 'Acct', '', `a${'b'.repeat(63)}`, 'acct\n']) assert.equal(CONTAINMENT_VIEW.test(bad), false, JSON.stringify(bad));
  for (const good of ['acct', 'acct.pay', 'a.b.c.d.e', 'form.submit-all']) assert.equal(CONTAINMENT_EVENT.test(good), true, good);
  for (const bad of ['!acct.pay', 'acct.pay!', 'a.b.c.d.e.f', 'acct.', '.pay', 'Acct.pay', '']) assert.equal(CONTAINMENT_EVENT.test(bad), false, JSON.stringify(bad));
  for (const good of ['x', 'ops-1 (on call)', 'a'.repeat(64)]) assert.equal(CONTAINMENT_LABEL.test(good), true, good);
  for (const bad of ['', 'a'.repeat(65), 'ok\n', '\nok', 'tab\there', 'ñ']) assert.equal(CONTAINMENT_LABEL.test(bad), false, JSON.stringify(bad));
});

test('ids: an entry id and a node id are random and have their format', () => {
  const entries = new Set(Array.from({ length: 8 }, () => newContainmentEntryId()));
  const nodes = new Set(Array.from({ length: 8 }, () => newContainmentNodeId()));
  assert.equal(entries.size, 8);
  assert.equal(nodes.size, 8);
  for (const id of entries) assert.match(id, CONTAINMENT_ENTRY_ID);
  for (const id of nodes) assert.match(id, CONTAINMENT_NODE_ID);
});

test('what a command may ask: each refusal with its message, each limit at its exact value', () => {
  const problem = containmentTargetProblem;
  assert.equal(problem({ level: 'read-only' }), null);
  assert.equal(problem({ level: 'view', view: 'acct' }), null);
  assert.equal(problem({ level: 'event', view: 'acct', event: 'acct.pay' }), null);
  assert.equal(problem({ level: 'user', view: 'acct' }), 'the level is one of read-only, event, view');
  assert.equal(problem({ level: 'read-only', view: 'acct' }), 'read-only takes no target');
  assert.equal(problem({ level: 'read-only', event: 'acct.pay' }), 'read-only takes no target');
  assert.equal(problem({ level: 'view' }), 'a view id is lowercase letters, digits and dashes');
  assert.equal(problem({ level: 'event', event: 'acct.pay' }), 'a view id is lowercase letters, digits and dashes');
  assert.equal(problem({ level: 'event', view: 'acct' }), 'an event name is lowercase words joined by dots (form.submit)');
  assert.equal(problem({ level: 'view', view: 'acct', event: 'acct.pay' }), 'a view entry takes no event');
  // A3.9: a field that is not text is refused, though its text would pass the grammar.
  assert.equal(problem({ level: 'view', view: ['acct'] }), 'a view id is lowercase letters, digits and dashes');
  assert.equal(problem({ level: 'event', view: ['acct'], event: 'acct.pay' }), 'a view id is lowercase letters, digits and dashes');
  assert.equal(problem({ level: 'event', view: 'acct', event: ['acct.pay'] }), 'an event name is lowercase words joined by dots (form.submit)');
  assert.equal(problem({ level: 'event', view: 'acct', event: { toString: () => 'acct.pay' } }), 'an event name is lowercase words joined by dots (form.submit)');
  assert.equal(problem({ level: 'view', view: 'acct', event: null }), 'a view entry takes no event');
  assert.equal(problem({ level: 'read-only', view: null }), 'read-only takes no target');
  const duration = 'a duration is between one second and thirty days';
  assert.equal(problem({ level: 'read-only', forMs: 1000 }), null);
  assert.equal(problem({ level: 'read-only', forMs: 30 * DAY }), null);
  assert.equal(problem({ level: 'read-only', forMs: 999 }), duration);
  assert.equal(problem({ level: 'read-only', forMs: 30 * DAY + 1 }), duration);
  assert.equal(problem({ level: 'read-only', forMs: 1500.5 }), duration);
  assert.equal(problem({ level: 'read-only', forMs: Number.NaN }), duration);

  const actor = 'an actor label is 1 to 64 printable ASCII characters';
  assert.equal(containmentByProblem({ actor: 'ops-1' }), null);
  assert.equal(containmentByProblem({ actor: 'ops-1', ref: 'INC-7' }), null);
  assert.equal(containmentByProblem(undefined), actor, 'no label at all is a refusal, not a crash');
  assert.equal(containmentByProblem({}), actor);
  assert.equal(containmentByProblem({ actor: 7 }), actor);
  assert.equal(containmentByProblem({ actor: '' }), actor);
  assert.equal(containmentByProblem({ actor: 'ops-1', ref: '' }), 'a reference is 1 to 64 printable ASCII characters');
  assert.equal(containmentByProblem({ actor: 'ops-1', ref: 'two\nlines' }), 'a reference is 1 to 64 printable ASCII characters');
});

test('the memory list: what each change reports, the audit, an identical entry, a refused label', async () => {
  const clock = { t: 5_000 };
  const list = createMemoryContainmentList({ now: () => clock.t });
  assert.equal(list.kind, 'memory');
  assert.equal(list.shared, false);
  assert.equal(await list.writable(), true, 'the process owns this list: the honest answer is "writable"');
  assert.equal(await createMemoryContainmentList({ writable: false }).writable(), false);
  assert.deepEqual(await list.init(), []);

  const readOnly = await list.contain({ level: 'read-only' }, BY);
  assert.deepEqual(readOnly, { entry: readOnly.entry, action: 'contain', level: 'read-only', target: '', change: 1, at: 5_000, expiresAt: null, active: 1 });
  const pay = await list.contain({ level: 'event', view: 'acct', event: 'acct.pay' }, { actor: 'ops-1', ref: 'INC-7' });
  assert.deepEqual(pay, { entry: pay.entry, action: 'contain', level: 'event', target: 'acct acct.pay', change: 2, at: 5_000, expiresAt: null, active: 2 });
  const close = await list.contain({ level: 'event', view: 'acct', event: 'acct.close' }, BY);
  assert.equal(close?.target, 'acct acct.close', 'another event of the same view is another entry');
  const view = await list.contain({ level: 'view', view: 'acct' }, BY);
  assert.deepEqual({ target: view.target, active: view.active, change: view.change }, { target: 'acct', active: 4, change: 4 });
  assert.equal(await list.contain({ level: 'view', view: 'acct' }, BY), null, 'an identical active entry changes nothing');
  assert.deepEqual(
    list.log.map((r) => [r.change, r.action, r.level, r.view, r.event, r.role, r.actor, r.ref]),
    [
      [1, 'contain', 'read-only', null, null, 'memory', 'ops-1', null],
      [2, 'contain', 'event', 'acct', 'acct.pay', 'memory', 'ops-1', 'INC-7'],
      [3, 'contain', 'event', 'acct', 'acct.close', 'memory', 'ops-1', null],
      [4, 'contain', 'view', 'acct', null, 'memory', 'ops-1', null],
    ],
  );

  await assert.rejects(list.contain({ level: 'view', view: 'other' }, { actor: '' }), { message: 'an actor label is 1 to 64 printable ASCII characters' });
  await assert.rejects(list.release('all', { actor: '' }), { message: 'an actor label is 1 to 64 printable ASCII characters' });
  assert.equal((await list.read()).entries.length, 4, 'a refused command changed nothing');
  clock.t = 6_000;
  assert.deepEqual(await list.release(pay.entry, BY), [{ entry: pay.entry, action: 'release', level: 'event', target: 'acct acct.pay', change: 5, at: 6_000, expiresAt: null, active: 3 }]);
  assert.deepEqual(await list.release(pay.entry, BY), []);
  const last = list.log.at(-1);
  assert.deepEqual([last.change, last.action, last.entry, last.role, last.actor, last.ref], [5, 'release', pay.entry, 'memory', 'ops-1', null]);
});

test('the memory list: an entry ends when the clock reaches its time, not before; expiry is audited as `expire`, never as a release', async () => {
  const clock = { t: 10_000 };
  const list = createMemoryContainmentList({ now: () => clock.t });
  const kept = await list.contain({ level: 'read-only' }, BY);
  const a = await list.contain({ level: 'view', view: 'acct', forMs: 1_000 }, BY);
  assert.deepEqual({ expiresAt: a.expiresAt, active: a.active }, { expiresAt: 11_000, active: 2 }, 'an entry with a time left is active');
  const b = await list.contain({ level: 'view', view: 'other', forMs: 1_000 }, BY);
  clock.t = 10_400;
  const during = new Map((await list.read()).entries.map((e) => [e.id, { expired: e.expired, leftMs: e.leftMs }]));
  assert.deepEqual(during.get(kept.entry), { expired: false, leftMs: null }, 'an entry without a duration never expires and has no time left to show');
  assert.deepEqual(during.get(a.entry), { expired: false, leftMs: 600 });
  clock.t = 10_999;
  assert.deepEqual(await list.sweep(), [], 'one millisecond before: nothing ends');
  assert.equal((await list.read()).entries.length, 3);
  clock.t = 11_000;
  assert.deepEqual((await list.read()).entries.filter((e) => e.expired).map((e) => [e.id, e.leftMs]), [[a.entry, 0], [b.entry, 0]], 'at its time an entry is expired');
  assert.deepEqual(await list.sweep(), [
    { entry: a.entry, action: 'expire', level: 'view', target: 'acct', change: 4, at: 11_000, expiresAt: 11_000, active: 1 },
    { entry: b.entry, action: 'expire', level: 'view', target: 'other', change: 5, at: 11_000, expiresAt: 11_000, active: 1 },
  ]);

  // The next command writes the `expire` row itself: the same target can be contained again...
  clock.t = 20_000;
  const c = await list.contain({ level: 'view', view: 'acct', forMs: 1_000 }, BY);
  clock.t = 22_000;
  const d = await list.contain({ level: 'view', view: 'acct' }, BY);
  assert.notEqual(d, null, 'an expired entry does not stand in the way of a new one');
  assert.deepEqual(list.log.filter((r) => r.entry === c.entry).map((r) => r.action), ['contain', 'expire']);
  // ...and a release of everything releases what is active, not what already ended.
  clock.t = 30_000;
  const e = await list.contain({ level: 'view', view: 'other', forMs: 1_000 }, BY);
  clock.t = 32_000;
  const released = await list.release('all', BY);
  assert.deepEqual(released.map((r) => [r.entry, r.action]), [[kept.entry, 'release'], [d.entry, 'release']]);
  assert.deepEqual(list.log.filter((r) => r.entry === e.entry).map((r) => r.action), ['contain', 'expire']);
});

test('the memory list: a confirmation is kept with its age; a node that stopped in order no longer counts as seen', async () => {
  const clock = { t: 50_000 };
  const list = createMemoryContainmentList({ now: () => clock.t });
  await list.ack({ node: NODE, build: 'dddddddddddd', change: 3, unknown: 1 });
  clock.t = 50_500;
  assert.deepEqual(await list.acks(), [{ node: NODE, build: 'dddddddddddd', change: 3, unknown: 1, ageMs: 500 }]);
  await list.ack({ node: 'n-00000000000b', build: 'dddddddddddd', change: 3, unknown: 0, stopped: true });
  const stopped = (await list.acks()).find((r) => r.node === 'n-00000000000b');
  assert.equal(stopped.ageMs, DAY, 'older than any window in which a node counts as seen');
});

test('no containment: the empty snapshot refuses nothing and is frozen', () => {
  assert.equal(NO_CONTAINMENT.readOnly, null);
  assert.equal(NO_CONTAINMENT.staleWrites, false);
  assert.equal(NO_CONTAINMENT.views.size, 0);
  assert.equal(NO_CONTAINMENT.events.size, 0);
  assert.equal(Object.isFrozen(NO_CONTAINMENT), true);
  assert.equal(containedBy(NO_CONTAINMENT, 'acct', undefined, 'acct.pay', true), null);
  assert.equal(containedBy(NO_CONTAINMENT, 'acct', 'other', undefined, false), null);
});

test('the question a request asks: a missing event or contract view is never read as the name `undefined`', () => {
  const { snapshot, applied } = applyEntries(
    { change: 3, entries: [row(E1, 'event', 'acct', 'undefined'), row(E2, 'event', 'undefined', 'acct.pay'), row(E3, 'view', 'undefined')] },
    declared,
  );
  assert.equal(applied.size, 3, 'the three entries are valid and applied');
  assert.deepEqual(containedBy(snapshot, 'acct', undefined, 'undefined', false), { reason: 'contained-event', entry: E1 });
  assert.equal(containedBy(snapshot, 'acct', undefined, undefined, false), null, 'a state load or a page names no event');
  assert.equal(containedBy(snapshot, 'acct', undefined, 'acct.pay', false), null, 'a view that is no surface has no contract view');
  assert.equal(containedBy(snapshot, 'other', undefined, undefined, false), null);
  assert.deepEqual(containedBy(snapshot, 'other', 'undefined', 'acct.pay', false), { reason: 'contained-view', entry: E3 });
});

test('rule 9, row by row: what is not a list is unreadable with its message; a malformed row makes the read unreadable, with its message (A3.9)', () => {
  assert.equal(applyEntries({ change: 0, entries: [] }, declared).snapshot.staleWrites, false, 'no ceiling unless the poll says so');
  assert.equal(applyEntries({ change: 0, entries: [] }, declared, true).snapshot.staleWrites, true);
  const callable = Object.assign(() => {}, { change: 0, entries: [] });
  for (const bad of [null, undefined, 'text', 5, callable, {}, { change: 0, entries: {} }, { change: 0, entries: 'x' }, { change: '1', entries: [] }, { change: 1.5, entries: [] }, { change: -1, entries: [] }, { entries: [] }]) {
    assert.throws(() => applyEntries(bad, declared), { message: 'containment: the list did not parse' }, JSON.stringify(bad) ?? String(bad));
  }
  const many = Array.from({ length: 257 }, (_, i) => row(`c-${String(i).padStart(12, '0')}`, 'view', 'acct'));
  assert.throws(() => applyEntries({ change: 1, entries: many }, declared), { message: 'containment: the list holds more entries than the cap' });
  const ended = Array.from({ length: 10 }, (_, i) => row(`c-${String(i).padStart(11, '0')}e`, 'view', 'acct', null, { expired: true }));
  assert.equal(applyEntries({ change: 1, entries: [...ended, ...many.slice(0, 256)] }, declared).applied.size, 256, 'entries the store says ended do not count toward the cap');

  const counted = (entries) => {
    const r = applyEntries({ change: 1, entries }, declared);
    return { readOnly: r.snapshot.readOnly, views: r.snapshot.views.size, events: r.snapshot.events.size, applied: r.applied.size, expired: r.expired.size, level: r.unknownLevel, target: r.unknownTarget };
  };
  const nothing = { readOnly: null, views: 0, events: 0, applied: 0, expired: 0 };
  // Not malformed: a level this node does not know (whatever its target), and a well-formed target the build does not declare.
  assert.deepEqual(counted([row(E1, 'user', 5, ['x'])]), { ...nothing, level: 1, target: 0 });
  assert.deepEqual(counted([row(E1, 'view', 'elsewhere')]), { ...nothing, level: 0, target: 1 });
  assert.deepEqual(counted([row(E1, 'event', 'acct', 'acct.elsewhere')]), { ...nothing, level: 0, target: 1 });
  assert.deepEqual(counted([row(E1, 'view', 'acct', null, { expired: true })]), { ...nothing, expired: 1, level: 0, target: 0 }, 'an ended row is not applied and not counted as unknown');
  assert.deepEqual(counted([{ id: E1, level: 'read-only' }]), { ...nothing, readOnly: E1, applied: 1, level: 0, target: 0 }, 'a target field that is missing is absent, like null');
  // Malformed (A3.9): the read is unreadable, with one message, whatever else the read holds.
  const malformed = { message: 'containment: a row of the list is malformed' };
  const good = row(E2, 'event', 'acct', 'acct.pay');
  const bad = [
    [row([E1], 'read-only'), 'an id that is not a string is no id'],
    [row('nope', 'view', 'acct', null, { expired: true }), 'an ended row without a valid id'],
    [row(E1, 7), 'a level that is not text'],
    [row(E1, 'view', ['acct']), 'a view that is not a string, though the build declares its text'],
    [row(E1, 'view', 'acct', 0), 'an event that is neither text nor null on a view entry (the first delivery read it as absent)'],
    [row(E1, 'read-only', 5), 'a view that is neither text nor null on a read-only entry'],
    [row(E1, 'read-only', null, 'acct.pay'), 'read-only with an event'],
    [row(E1, 'read-only', 'acct'), 'read-only with a view'],
    [row(E1, 'view', 'acct', 'acct.pay'), 'a view entry with an event'],
    [row(E1, 'view'), 'a view entry without a view, though the build declares a view named `null`'],
    [row(E1, 'event', 'acct'), 'an event entry without an event, though the build declares an event named `undefined`'],
    [row(E1, 'event', null, 'acct.pay'), 'an event entry without a view'],
    [row(E1, 'view', 'Acct'), 'a view outside the grammar'],
    [row(E1, 'event', 'acct', 'acct pay'), 'an event outside the grammar'],
    [row(E1, 'event', 'acct', 0), 'an event that is a number'],
    [null, 'a row that is null'],
    ['c-0123456789ab', 'a row that is text'],
    [[E1, 'read-only'], 'a row that is an array'],
  ];
  for (const [entry, name] of bad) {
    assert.throws(() => applyEntries({ change: 1, entries: [entry] }, declared), malformed, name);
    assert.throws(() => applyEntries({ change: 1, entries: [good, entry] }, declared), malformed, `${name}, after a valid row`);
  }
});

test('rule 9: the first entry of a target is the one a refusal names; each applied entry keeps its level', () => {
  const two = applyEntries({ change: 6, entries: [row(E1, 'view', 'acct'), row(E2, 'view', 'acct')] }, declared);
  assert.equal(two.snapshot.views.get('acct'), E1);
  assert.deepEqual([...two.applied], [[E1, 'view'], [E2, 'view']]);
  const events = applyEntries({ change: 6, entries: [row(E1, 'event', 'acct', 'acct.pay'), row(E2, 'event', 'acct', 'acct.pay')] }, declared);
  assert.deepEqual(containedBy(events.snapshot, 'acct', undefined, 'acct.pay', false), { reason: 'contained-event', entry: E1 });
  assert.deepEqual([...events.applied], [[E1, 'event'], [E2, 'event']]);
  const readOnly = applyEntries({ change: 6, entries: [row(E1, 'read-only'), row(E2, 'read-only')] }, declared);
  assert.equal(readOnly.snapshot.readOnly, E1);
  assert.deepEqual([...readOnly.applied], [[E1, 'read-only'], [E2, 'read-only']]);
});

/** Two lists a test controls, and a poll on a clock that starts far from zero (an age is a difference, never a sum). */
function setup(options = {}) {
  const state = { revocations: [], entries: [], change: 0, failContainment: false, failAck: false, acks: [], listArgs: [] };
  const revocations = {
    kind: 'memory',
    shared: false,
    list(...args) {
      state.listArgs.push(args.length);
      return Promise.resolve(state.revocations);
    },
    revoke: async () => {},
  };
  const containment = {
    kind: 'memory',
    shared: false,
    read: () => (state.failContainment ? Promise.reject(new Error('down')) : Promise.resolve({ change: state.change, entries: [...state.entries] })),
    contain: async () => null,
    release: async () => [],
    ack: async (ack) => {
      if (state.failAck) throw new Error('no grant');
      state.acks.push(ack);
    },
  };
  const said = [];
  const clock = { t: 1_000_000 };
  const lists = options.containment === null ? { revocations } : { revocations, containment: options.containment ?? containment };
  const poll = createControlPoll({ ...lists, digest: DIGEST, declared, staleMaxMs: options.staleMaxMs ?? 300_000, log: (severity, event, fields) => said.push({ severity, event, fields }), now: () => clock.t, node: NODE });
  return { state, said, clock, poll };
}
const line = (severity, event, fields) => ({ severity, event, fields });

test('rule 8, the lines: unreadable is a warning said at the first failure and once a minute; the ceiling an error said at the ceiling and once a minute; ages are exact', async () => {
  const { state, said, clock, poll } = setup();
  await poll.first();
  state.failContainment = true;
  const T0 = clock.t;
  await poll.tick();
  assert.deepEqual(said, [line('warn', 'luxel.control.list', { reason: 'list-unreadable', list: 'containment', staleMs: 0 })]);
  for (const at of [10_000, 59_999]) {
    clock.t = T0 + at;
    await poll.tick();
    assert.equal(said.length, 1, `nothing more is said ${at} ms later`);
  }
  clock.t = T0 + 60_000;
  await poll.tick();
  assert.deepEqual(said.slice(1), [line('warn', 'luxel.control.list', { reason: 'list-unreadable', list: 'containment', staleMs: 60_000 })]);
  assert.equal(poll.snapshot().staleWrites, false, 'before the ceiling no write is refused for it');
  clock.t = T0 + 299_999;
  await poll.tick();
  assert.equal(said.some((l) => l.fields.reason === 'list-stale-ceiling'), false, 'and the ceiling line is not said before the ceiling');
  said.length = 0;
  clock.t = T0 + 300_000;
  await poll.tick();
  assert.deepEqual(said, [line('error', 'luxel.control.list', { reason: 'list-stale-ceiling', list: 'containment', staleMs: 300_000 })]);
  assert.equal(poll.snapshot().staleWrites, true);
  for (const at of [310_000, 359_999]) {
    clock.t = T0 + at;
    await poll.tick();
  }
  assert.equal(said.filter((l) => l.fields.reason === 'list-stale-ceiling').length, 1, 'the ceiling line is not repeated within a minute');
  clock.t = T0 + 360_000;
  await poll.tick();
  assert.deepEqual(said.filter((l) => l.fields.reason === 'list-stale-ceiling').map((l) => l.fields.staleMs), [300_000, 360_000]);
  said.length = 0;
  state.failContainment = false;
  clock.t = T0 + 361_000;
  await poll.tick();
  assert.deepEqual(said, [line('info', 'luxel.control.list', { reason: 'list-readable', list: 'containment', staleMs: 361_000 })]);
  assert.equal(poll.snapshot().staleWrites, false);
  assert.equal(poll.controls(), 'ok');
});

test('rule 8, a ceiling of 0 is no ceiling: however long a list is unreadable, no ceiling line and no refused write', async () => {
  const { state, said, clock, poll } = setup({ staleMaxMs: 0 });
  await poll.first();
  state.failContainment = true;
  for (const after of [0, 60_000, 36_000_000]) {
    clock.t = 1_000_000 + after;
    await poll.tick();
  }
  assert.equal(poll.controls(), 'stale');
  assert.equal(said.some((l) => l.fields.reason === 'list-stale-ceiling'), false);
  assert.equal(poll.snapshot().staleWrites, false);
  assert.equal(containedBy(poll.snapshot(), 'acct', undefined, 'acct.pay', true), null);
});

test('the build revocation list: asked with no argument; a revoked digest is one error line; something that is not a list is unreadable, never "revoked"', async () => {
  const { state, said, poll } = setup({ containment: null });
  assert.deepEqual(await poll.first(), { revoked: false });
  await poll.tick();
  assert.deepEqual(state.listArgs, [0, 0], 'the list is called as its own method with no argument, at the first read and at a tick');
  // A text that contains the digest is not a list of digests.
  state.revocations = `["${DIGEST}"]`;
  await poll.tick();
  assert.equal(poll.revoked(), false);
  assert.equal(poll.controls(), 'stale');
  assert.deepEqual(said, [line('warn', 'luxel.control.list', { reason: 'list-unreadable', list: 'revocations', staleMs: 0 })]);
  const starting = setup({ containment: null });
  starting.state.revocations = DIGEST;
  await assert.rejects(starting.poll.first(), { message: 'revocations: the list did not parse' });
  said.length = 0;
  state.revocations = ['e'.repeat(64), DIGEST];
  await poll.tick();
  await poll.tick();
  assert.equal(poll.revoked(), true);
  assert.deepEqual(said.filter((l) => l.event === 'luxel.revoked'), [line('error', 'luxel.revoked', { build: DIGEST.slice(0, 12) })]);
});

test('A3.2 the storage question: the memory list answers true; the poll asks it as the list\'s own method, with no argument, after the revocation list and before the list is read; `false` is its own error and the list is not read', async () => {
  assert.equal(await createMemoryContainmentList().initialized(), true);
  let ctx;
  const seen = [];
  const answers = { initialized: false };
  const own = {
    kind: 'memory',
    shared: false,
    initialized(...args) {
      seen.push({ step: 'initialized', args: args.length, self: this === own, revocationsRead: ctx.state.listArgs.length });
      return Promise.resolve(answers.initialized);
    },
    read() {
      seen.push({ step: 'read' });
      return Promise.resolve({ change: 0, entries: [] });
    },
    contain: async () => null,
    release: async () => [],
  };
  ctx = setup({ containment: own });
  await assert.rejects(ctx.poll.first(), (error) => {
    assert.ok(error instanceof ContainmentUninitializedError);
    assert.equal(error.message, 'containment: the storage of the list does not exist (luxel contain --init)');
    return true;
  });
  assert.deepEqual(seen, [{ step: 'initialized', args: 0, self: true, revocationsRead: 1 }], 'asked once, after the revocation list; the containment list is not read');
  seen.length = 0;
  answers.initialized = true;
  ctx = setup({ containment: own });
  assert.deepEqual(await ctx.poll.first(), { revoked: false });
  assert.deepEqual(seen.map((s) => s.step), ['initialized', 'read']);
});

test('the containment lines: applied, released, expired and unknown rows, each a warning of `luxel.containment` with its count and nothing else', async () => {
  const { state, said, poll } = setup();
  state.entries = [row(E1, 'view', 'acct'), row(E2, 'event', 'acct', 'acct.pay')];
  state.change = 2;
  await poll.first();
  assert.deepEqual(said, [
    line('warn', 'luxel.containment', { reason: 'containment-applied', entry: E1, control: 'view', active: 2 }),
    line('warn', 'luxel.containment', { reason: 'containment-applied', entry: E2, control: 'event', active: 2 }),
  ]);
  said.length = 0;
  state.entries = [row(E2, 'event', 'acct', 'acct.pay', { expired: true })];
  await poll.tick();
  assert.deepEqual(said, [
    line('warn', 'luxel.containment', { reason: 'containment-released', entry: E1, control: 'view', active: 0 }),
    line('warn', 'luxel.containment', { reason: 'containment-expired', entry: E2, control: 'event', active: 0 }),
  ]);
  said.length = 0;
  state.entries = [row('c-000000000001', 'user')];
  await poll.tick();
  assert.deepEqual(said, [line('warn', 'luxel.containment', { reason: 'unknown-level', count: 1 })], 'no line about targets when every target is known');
  said.length = 0;
  state.entries = [row('c-000000000002', 'view', 'not-in-this-build')];
  await poll.tick();
  assert.deepEqual(said, [line('warn', 'luxel.containment', { reason: 'unknown-target', count: 1 })], 'no line about levels when every level is known');
  await poll.tick();
  assert.equal(said.length, 1, 'said once while the count is the same');
});

test('confirmations: what a node states, before any read and after one; a failure is one warning a minute and never more than that', async () => {
  const fresh = setup();
  fresh.poll.confirm();
  await settle();
  assert.deepEqual(fresh.state.acks, [{ node: NODE, build: DIGEST.slice(0, 12), change: 0, unknown: 0 }], 'a node that has read nothing confirms change 0 and nothing unknown');

  const { state, said, clock, poll } = setup();
  state.entries = [row('c-000000000001', 'user'), row('c-000000000002', 'sessions'), row('c-000000000003', 'view', 'not-in-this-build')];
  state.change = 7;
  await poll.first();
  poll.confirm();
  await settle();
  assert.deepEqual(state.acks, [{ node: NODE, build: DIGEST.slice(0, 12), change: 7, unknown: 3 }]);
  await poll.tick();
  await settle();
  assert.equal(state.acks.length, 2, 'one confirmation per good read of the containment list, not one per list read');
  await poll.leave();
  assert.deepEqual(state.acks[2], { node: NODE, build: DIGEST.slice(0, 12), change: 7, unknown: 3, stopped: true });

  said.length = 0;
  state.failAck = true;
  const T0 = clock.t;
  const failed = line('warn', 'luxel.control.list', { reason: 'ack-failed', list: 'containment' });
  for (const [at, lines] of [[0, 1], [1_000, 1], [59_999, 1], [60_000, 2]]) {
    clock.t = T0 + at;
    poll.confirm();
    await settle();
    assert.deepEqual(said, Array.from({ length: lines }, () => failed), `${at} ms after the first failure`);
  }
  // A confirmation that gets through ends the silence: the next failure is said at once.
  state.failAck = false;
  clock.t = T0 + 61_000;
  poll.confirm();
  await settle();
  state.failAck = true;
  clock.t = T0 + 62_000;
  poll.confirm();
  await settle();
  assert.equal(said.length, 3);
});

test('confirmations are optional and bounded: no list or a list that takes none is silence; a stop does not wait for a store that hangs', async () => {
  const none = setup({ containment: null });
  none.poll.confirm();
  await settle();
  await none.poll.leave();
  assert.deepEqual(none.said, []);

  const deaf = setup({ containment: { kind: 'memory', shared: false, read: async () => ({ change: 0, entries: [] }), contain: async () => null, release: async () => [] } });
  await deaf.poll.first();
  deaf.poll.confirm();
  await settle();
  await deaf.poll.leave();
  assert.deepEqual(deaf.said, []);

  const hung = setup({ containment: { kind: 'memory', shared: false, read: async () => ({ change: 0, entries: [] }), contain: async () => null, release: async () => [], ack: () => new Promise(() => {}) } });
  await hung.poll.first();
  let timer;
  const outcome = await Promise.race([
    hung.poll.leave().then(() => 'left'),
    new Promise((done) => {
      timer = setTimeout(() => done('still waiting'), 4_000);
    }),
  ]);
  clearTimeout(timer);
  assert.equal(outcome, 'left');
});
