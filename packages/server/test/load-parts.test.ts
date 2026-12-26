// ADR-073 (0.4.0): a load may give a pending value as a function. Which pass of the load calls it (decision 4),
// what a document gets instead, the reserved read "the load again" and its authorization (the load's), the
// refusals of decision 1, and the same shape in a read (decision 2).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadAgain, type StaticManifest } from '@luxel-framework/protocol';
import { type CollectionLeaf, type CompleteOrPending, createAdapterFactory, createMemoryEventStore, defineEvent, defineLoad, eventRef, type MoneyLeaf, type OptionsLeaf, type TextLeaf, viewRef } from '../src/index.js';

interface Board {
  state: {
    'grid.rows': CollectionLeaf<'id', { label: 'text' }>;
    'grid.summary': TextLeaf;
    'grid.total': MoneyLeaf;
    'grid.kinds': OptionsLeaf;
  };
  messages: { done: [] };
  events: {
    'grid.page': { inputs: Record<string, never>; param: false; read: true };
    'grid.save': { inputs: Record<string, never>; param: false };
  };
}
const events = { page: eventRef<Board, 'grid.page'>('board', 'grid.page'), save: eventRef<Board, 'grid.save'>('board', 'grid.save') };
const manifest: StaticManifest = {
  vsa: '0.9.0',
  type: 'StaticManifest',
  manifestVersion: '1.0.0',
  viewId: 'board',
  title: 'Board',
  requires: [{ name: 'zone.text', version: '^1.0.0' }],
  optional: [],
  trustDomain: 'self',
  dataClass: 'internal',
  zones: [
    { zoneId: 'rows', kind: 'collection', collection: { itemKind: 'text', maxItems: 5 } },
    { zoneId: 'summary', kind: 'text' },
    { zoneId: 'summary2', kind: 'text' },
    { zoneId: 'total', kind: 'money' },
    { zoneId: 'kind', kind: 'input', label: 'Kind', input: { inputType: 'select', maxLength: 32, required: false, maxOptions: 5 } },
    { zoneId: 'next', kind: 'action', label: 'Next', action: { event: 'grid.page', statusZone: 'note' } },
    { zoneId: 'save', kind: 'action', label: 'Save', action: { event: 'grid.save', statusZone: 'note' } },
    { zoneId: 'note', kind: 'status' },
    ...loadAgain().zones,
  ],
  events: [
    { event: 'grid.page', fields: [], read: true },
    { event: 'grid.save', fields: [] },
    ...loadAgain().events,
  ],
  texts: ['Done'],
};
const contract = {
  board: {
    subject: 'none' as const,
    lockScope: 'user' as const,
    zones: {
      rows: { kind: 'collection', bind: 'grid.rows', itemKey: 'id', itemText: 'label' },
      summary: { kind: 'text', bind: 'grid.summary' },
      summary2: { kind: 'text', bind: 'grid.summary' },
      total: { kind: 'money', bind: 'grid.total' },
      kind: { kind: 'input', options: 'grid.kinds' },
    },
    events: {
      'grid.page': { fields: [], policy: { roles: ['customer'], effect: 'read' as const } },
      'grid.save': { fields: [], policy: { target: 'own' as const, roles: ['customer'] } },
    },
    messages: { done: 0 },
  },
};
const SESSION = { id: 's1', userId: 'u1', csrfToken: 'c'.repeat(43), roles: ['customer'] };
type Values = CompleteOrPending<Board>;

/** A source that counts its calls and settles when told. */
function source<T>(value: T) {
  const calls: number[] = [];
  const fn = () => {
    calls.push(calls.length);
    return Promise.resolve(value);
  };
  return { fn, calls };
}

function setup(values: (signal: AbortSignal) => Values, options: { lock?: boolean; load?: { roles: string[] } | null; isStatic?: boolean; save?: Parameters<typeof defineEvent<Board, 'grid.save'>>[1] } = {}) {
  let loads = 0;
  const factory = createAdapterFactory({
    contract: { board: { ...contract.board, ...(options.load !== undefined ? { load: options.load } : {}) } },
    definitions: [
      defineLoad(viewRef<Board>('board'), async (ctx) => {
        loads += 1;
        return ctx.snapshot(7, values(ctx.signal));
      }),
      defineEvent(events.page, async (_input, ctx) => ctx.set('grid.summary', () => 'from a read')),
      defineEvent(events.save, options.save ?? (async (_input, ctx) => ctx.success('done')), options.lock === false ? {} : { lock: async () => 7 }),
    ],
    store: createMemoryEventStore(),
    manifest: () => manifest,
    formatMoney: (cents) => `$${(cents / 100).toFixed(2)}`,
    scopes: {},
    defaultLang: 'en',
    ...(options.isStatic ? { isStatic: () => true, isPublic: () => true } : {}),
  });
  return { adapter: factory.adapters[0] as (typeof factory.adapters)[number], loads: () => loads };
}
const again = () => ({ event: 'luxel.load', stateVersion: 0, payload: {} });

test('ADR-073 decision 4, the document: a pending value is not called; its zones are empty, unmarked and listed', async () => {
  const summary = source('3 of 40');
  const total = source(1234);
  const rows = source([{ id: 'r1', label: 'One' }]);
  const { adapter } = setup(() => ({ 'grid.rows': rows.fn, 'grid.summary': summary.fn, 'grid.total': total.fn }));
  const state = await adapter.load(SESSION, { hold: true });
  assert.deepEqual([summary.calls.length, total.calls.length, rows.calls.length], [0, 0, 0], 'nothing was called');
  assert.deepEqual(state.zones, { rows: { items: [] }, summary: { text: '' }, summary2: { text: '' }, total: { text: '' } }, 'the empty value, no status');
  assert.deepEqual(state.pending, [['rows'], ['summary', 'summary2'], ['total']]);
  assert.equal(state.stateVersion, 7);
});

test('ADR-073 decision 4: a caller that says nothing gets a whole answer; each function is called once and awaited', async () => {
  const summary = source('3 of 40');
  const total = source(1234);
  const { adapter } = setup(() => ({ 'grid.rows': [{ id: 'r1', label: 'One' }], 'grid.summary': summary.fn, 'grid.total': total.fn }));
  const state = await adapter.load(SESSION);
  assert.deepEqual([summary.calls.length, total.calls.length], [1, 1]);
  assert.deepEqual(state.zones, { rows: { items: [{ key: 'r1', text: 'One' }] }, summary: { text: '3 of 40' }, summary2: { text: '3 of 40' }, total: { text: '$12.34' } });
  assert.ok(!('pending' in state), 'a whole answer lists nothing as pending');
});

test('ADR-073: a load without a function answers exactly as before, in every pass', async () => {
  const { adapter } = setup(() => ({ 'grid.rows': [], 'grid.summary': 'now', 'grid.total': 5 }));
  const whole = await adapter.load(SESSION);
  const held = await adapter.load(SESSION, { hold: true, max: 8 });
  assert.deepEqual(held, whole);
  assert.deepEqual(Object.keys(whole).sort(), ['stateVersion', 'zones']);
});

test('ADR-073 decision 4, the version of a write: the load runs and no pending value is called', async () => {
  const summary = source('later');
  const { adapter, loads } = setup(() => ({ 'grid.rows': [], 'grid.summary': summary.fn, 'grid.total': 1 }), { lock: false });
  const before = loads();
  const result = await adapter.handleEvent(SESSION, { event: 'grid.save', eventId: 'e'.repeat(22), stateVersion: 7, payload: {} });
  assert.ok(result.ok, JSON.stringify(result));
  assert.ok(loads() > before, 'the write ran the load for the version');
  assert.equal(summary.calls.length, 0);
});

test('ADR-073 decision 4, the state after an insert: only the collection being counted is called', async () => {
  const summary = source('later');
  const rows = source([{ id: 'r1', label: 'One' }, { id: 'r2', label: 'Two' }]);
  const { adapter } = setup(() => ({ 'grid.rows': rows.fn, 'grid.summary': summary.fn, 'grid.total': 1 }), {
    save: async (_input, ctx) => ctx.insert('grid.rows', 'r2', { label: 'Two' }, 'r1'),
  });
  const result = await adapter.handleEvent(SESSION, { event: 'grid.save', eventId: 'f'.repeat(22), stateVersion: 7, payload: {} });
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(rows.calls.length, 1, 'the counted collection, once');
  assert.equal(summary.calls.length, 0, 'no other pending value');
});

test('ADR-073 decision 7, the load again: line 1 is the settled state with the load\'s version, each pending value a late part', async () => {
  let give: (value: string) => void = () => undefined;
  const summary = new Promise<string>((resolve) => {
    give = resolve;
  });
  let calls = 0;
  const total = source(1234);
  const { adapter } = setup(() => ({
    'grid.rows': [{ id: 'r1', label: 'One' }],
    'grid.summary': () => {
      calls += 1;
      return summary;
    },
    'grid.total': total.fn,
  }));
  const result = await adapter.handleEvent(SESSION, again());
  assert.ok(result.ok, JSON.stringify(result));
  if (!result.ok) return;
  assert.equal(result.stateVersion, 7, 'the version of the load, not the one the request carried');
  assert.deepEqual(result.ops, [{ op: 'set', zoneId: 'rows', state: { items: [{ key: 'r1', text: 'One' }] } }], 'the settled state; no op for a pending zone, none for the reserved status zone');
  assert.deepEqual(result.late?.map((part) => part.zones), [['summary', 'summary2'], ['total']]);
  assert.deepEqual(await result.late?.[1]?.ops, [{ op: 'set', zoneId: 'total', state: { text: '$12.34' } }]);
  give('3 of 40');
  assert.deepEqual(await result.late?.[0]?.ops, [
    { op: 'set', zoneId: 'summary', state: { text: '3 of 40' } },
    { op: 'set', zoneId: 'summary2', state: { text: '3 of 40' } },
  ]);
  assert.deepEqual([calls, total.calls.length], [1, 1], 'each function once');
});

test('ADR-073 decision 7: a zone that may be pending and that the load no longer gives is cleared; a load without pending values has no late part', async () => {
  const { adapter } = setup(() => ({ 'grid.rows': [], 'grid.total': 1 }));
  const result = await adapter.handleEvent(SESSION, again());
  assert.ok(result.ok && !('late' in result));
  if (!result.ok) return;
  assert.deepEqual(result.ops, [
    { op: 'set', zoneId: 'rows', state: { items: [] } },
    { op: 'set', zoneId: 'total', state: { text: '$0.01' } },
    { op: 'clear', zoneId: 'summary' },
    { op: 'clear', zoneId: 'summary2' },
  ]);
});

test('ADR-073 decision 7 (G4): the load again is allowed exactly when the load is', async () => {
  const cases = [
    { load: undefined, session: SESSION, allowed: true },
    { load: undefined, session: { ...SESSION, userId: null as unknown as string }, allowed: false, code: 'UNAUTHENTICATED' },
    { load: { roles: ['customer'] }, session: SESSION, allowed: true },
    { load: { roles: ['admin'] }, session: SESSION, allowed: false, code: 'FORBIDDEN' },
    { load: { roles: ['admin'] }, session: { ...SESSION, roles: ['admin'] }, allowed: true },
    { load: null, session: SESSION, allowed: false, code: 'FORBIDDEN' },
  ];
  for (const { load, session, allowed, code } of cases) {
    const summary = source('later');
    const { adapter } = setup(() => ({ 'grid.rows': [], 'grid.summary': summary.fn }), load === undefined ? {} : { load });
    const page = await adapter.load(session, { hold: true }).then(() => true, () => false);
    const result = await adapter.handleEvent(session, again());
    assert.equal(page, allowed, `the page for ${JSON.stringify(load)}`);
    assert.equal(result.ok, allowed, `the load again for ${JSON.stringify(load)}: the same answer as the page`);
    if (!result.ok) assert.equal(result.code, code);
    if (!allowed) assert.equal(summary.calls.length, 0, 'a refused session calls nothing');
    assert.equal(adapter.mayLoad?.(session), allowed);
  }
});

test('ADR-073 decision 7: the load again carries nothing: an event id is refused, and so is a static view', async () => {
  const summary = source('later');
  const { adapter } = setup(() => ({ 'grid.rows': [], 'grid.summary': summary.fn }));
  const withId = await adapter.handleEvent(SESSION, { ...again(), eventId: 'e'.repeat(22) });
  assert.ok(!withId.ok && withId.code === 'VALIDATION');
  const fixed = setup(() => ({ 'grid.rows': [], 'grid.summary': 'fixed' }), { isStatic: true });
  const refused = await fixed.adapter.handleEvent(SESSION, again());
  assert.ok(!refused.ok && refused.code === 'VALIDATION');
  assert.equal(summary.calls.length, 0);
});

test('ADR-073 decision 1: a pending value is refused, before anything is called, in a static view, for a zone with no empty state, and over the limit', async () => {
  const summary = source('later');
  const kinds = source([{ key: 'a', label: 'A' }]);
  const fixed = setup(() => ({ 'grid.rows': [], 'grid.summary': summary.fn }), { isStatic: true });
  await assert.rejects(fixed.adapter.load(SESSION), /is static: its load cannot give/);
  const options = setup(() => ({ 'grid.rows': [], 'grid.kinds': kinds.fn as never }));
  for (const given of [undefined, { hold: true }]) await assert.rejects(options.adapter.load(SESSION, given), /cannot be pending/);
  const many = setup(() => ({ 'grid.rows': source([]).fn, 'grid.summary': summary.fn, 'grid.total': source(1).fn }));
  for (const given of [{ max: 2 }, { hold: true, max: 2 }]) await assert.rejects(many.adapter.load(SESSION, given), /more than 2 pending values/);
  assert.deepEqual((await many.adapter.load(SESSION, { hold: true, max: 3 })).pending?.length, 3);
  assert.deepEqual([summary.calls.length, kinds.calls.length], [0, 0], 'a refused load, and a held one, call nothing');
});

test('ADR-073 decision 1: a promise in a load stays refused (it would already be running in every pass)', async () => {
  const { adapter } = setup(() => ({ 'grid.rows': [], 'grid.summary': Promise.resolve('running') as never }));
  await assert.rejects(adapter.load(SESSION));
  await assert.rejects(adapter.load(SESSION, { hold: true }));
});

test('ADR-073 decision 3: a load has ctx.signal; a whole answer that passes its limit fails and aborts it', async () => {
  let seen: AbortSignal | undefined;
  const { adapter } = setup((signal) => {
    seen = signal;
    return { 'grid.rows': [], 'grid.summary': () => new Promise<string>(() => undefined) };
  });
  await assert.rejects(adapter.load(SESSION, { withinMs: 20 }), /did not settle in 20 ms/);
  assert.equal(seen?.aborted, true, 'the source is told to stop');
  await adapter.load(SESSION, { hold: true });
  assert.equal(seen?.aborted, false, 'a pass that calls nothing never aborts it');
  const gone = new AbortController();
  const result = await adapter.handleEvent(SESSION, { ...again(), signal: gone.signal });
  assert.ok(result.ok && result.late?.length === 1);
  assert.equal(seen?.aborted, false);
  gone.abort();
  assert.equal(seen?.aborted, true, 'the load again: the signal of its answer');
});

test('ADR-073: a function that throws, or whose promise fails, fails a whole load and one late part; it is never an unhandled rejection', async () => {
  const boom = () => {
    throw new Error('source down');
  };
  const { adapter } = setup(() => ({ 'grid.rows': [], 'grid.summary': boom, 'grid.total': () => Promise.reject(new Error('slow source down')) }));
  await assert.rejects(adapter.load(SESSION), /source down/);
  const result = await adapter.handleEvent(SESSION, again());
  assert.ok(result.ok && result.late?.length === 2);
  if (!result.ok) return;
  await assert.rejects(result.late?.[0]?.ops as Promise<unknown>, /source down/);
  await assert.rejects(result.late?.[1]?.ops as Promise<unknown>, /slow source down/);
  // Held: nothing is called, so nothing fails.
  assert.deepEqual((await adapter.load(SESSION, { hold: true })).pending?.length, 2);
  await new Promise((resolve) => setImmediate(resolve));
});

test('ADR-073 decision 2: a read accepts the same shape; the function is called once; a write refuses it and never calls it', async () => {
  let calls = 0;
  const { adapter } = setup(() => ({ 'grid.rows': [] }), {
    save: async (_input, ctx) =>
      ctx.set('grid.summary', () => {
        calls += 1;
        return 'never';
      }),
  });
  const read = await adapter.handleEvent(SESSION, { event: 'grid.page', stateVersion: 7, payload: {} });
  assert.ok(read.ok && read.late?.length === 1);
  if (!read.ok) return;
  assert.deepEqual(await read.late?.[0]?.ops, [
    { op: 'set', zoneId: 'summary', state: { text: 'from a read' } },
    { op: 'set', zoneId: 'summary2', state: { text: 'from a read' } },
  ]);
  await assert.rejects(adapter.handleEvent(SESSION, { event: 'grid.save', eventId: 'g'.repeat(22), stateVersion: 7, payload: {} }), /only in a read event/);
  assert.equal(calls, 0);
});

/** Runs `work` and gives the rejections nobody handled while it ran and for a few turns after it. */
async function unhandledDuring(work: () => Promise<void>): Promise<unknown[]> {
  const seen: unknown[] = [];
  const listener = (reason: unknown) => void seen.push(reason);
  process.on('unhandledRejection', listener);
  try {
    await work();
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setTimeout(resolve, 40));
  } finally {
    process.off('unhandledRejection', listener);
  }
  return seen;
}

test('ADR-073 amendment 2 (F1): a settled value that is refused fails the load before any function is called; no rejection is left without a handler, in every pass', async () => {
  const failing = () => {
    const calls: number[] = [];
    return { calls, fn: () => (calls.push(1), Promise.reject(new Error('source down'))) };
  };
  // The function comes first and the refused settled value after it: the order that left a promise unhandled.
  const bad = (fn: () => Promise<never>) => ({ 'grid.summary': fn, 'grid.rows': 42 }) as unknown as Values;
  for (const [name, run] of [
    ['whole (a state read, `?whole`, LUXEL_PARTS=0, a budget with no room)', (adapter) => adapter.load(SESSION)],
    ['whole with a limit', (adapter) => adapter.load(SESSION, { withinMs: 1000 })],
    ['the document', (adapter) => adapter.load(SESSION, { hold: true })],
    ['the load again', (adapter) => adapter.handleEvent(SESSION, again())],
  ] as [string, (adapter: ReturnType<typeof setup>['adapter']) => Promise<unknown>][]) {
    const source = failing();
    const { adapter } = setup(() => bad(source.fn));
    const unhandled = await unhandledDuring(async () => {
      await assert.rejects(run(adapter), (error: Error) => !/source down/.test(error.message), name);
    });
    assert.deepEqual(unhandled, [], name);
    assert.equal(source.calls.length, 0, `${name}: nothing was started`);
  }
  // The state after an insert (the counted pass), in a plain write and in a mixed one.
  const source = failing();
  const { adapter } = setup(() => ({ 'grid.rows': source.fn, 'grid.total': 'not an amount' }) as unknown as Values, { save: async (_input, ctx) => ctx.insert('grid.rows', 'r2', { label: 'Two' }, 'r1') });
  const unhandled = await unhandledDuring(async () => {
    await assert.rejects(adapter.handleEvent(SESSION, { event: 'grid.save', eventId: 'a'.repeat(22), stateVersion: 7, payload: {} }), (error: Error) => !/source down/.test(error.message));
  });
  assert.deepEqual(unhandled, []);
  assert.equal(source.calls.length, 0);
});

test('ADR-073 amendment 2 (F1): a whole answer whose limit wins leaves no rejection without a handler when the values fail later', async () => {
  const { adapter } = setup(() => ({
    'grid.rows': [],
    'grid.summary': () => new Promise<string>((_, reject) => setTimeout(() => reject(new Error('late failure')), 30)),
    'grid.total': () => new Promise<number>((_, reject) => setTimeout(() => reject(new Error('later failure')), 35)),
  }));
  const unhandled = await unhandledDuring(async () => {
    await assert.rejects(adapter.load(SESSION, { withinMs: 5 }), /did not settle in 5 ms/);
  });
  assert.deepEqual(unhandled, []);
  // Two values that fail together: one fails the load, the other is not left unhandled.
  const both = setup(() => ({ 'grid.rows': [], 'grid.summary': () => Promise.reject(new Error('one')), 'grid.total': () => Promise.reject(new Error('two')) }));
  assert.deepEqual(await unhandledDuring(async () => void (await assert.rejects(both.adapter.load(SESSION), /one|two/))), []);
});

test('ADR-073 amendment 2 (F2): the state after an insert waits for the counted collection at most the caller\'s limit; the write fails, the signal aborts, one call per insert', async () => {
  let seen: AbortSignal | undefined;
  const calls: number[] = [];
  const { adapter } = setup(
    (signal) => {
      seen = signal;
      return { 'grid.rows': () => (calls.push(1), new Promise<never>(() => undefined)), 'grid.total': 1 };
    },
    { save: async (_input, ctx) => ctx.insert('grid.rows', 'r2', { label: 'Two' }, 'r1') },
  );
  const insert = (id: string) => adapter.handleEvent(SESSION, { event: 'grid.save', eventId: id.repeat(22), stateVersion: 7, payload: {}, withinMs: 20 });
  const started = Date.now();
  await assert.rejects(insert('b'), /did not settle in 20 ms/);
  assert.ok(Date.now() - started < 2000, 'bounded');
  assert.equal(seen?.aborted, true, 'the source is told to stop');
  assert.equal(calls.length, 1, 'called once for the insert');
  await assert.rejects(insert('c'), /did not settle in 20 ms/);
  assert.equal(calls.length, 2, 'and once for the next one');
});

test('ADR-073 (F6): the load again examines the load\'s settled state for the session\'s credential, in the adapter (control: a clean load answers)', async () => {
  const session = { ...SESSION, id: 'session-id-0123456789abcdef' };
  const leaking = setup(() => ({ 'grid.rows': [], 'grid.summary': `echo ${session.id}`, 'grid.total': () => 5 }));
  await assert.rejects(leaking.adapter.handleEvent(session, again()), /held a credential/);
  const clean = setup(() => ({ 'grid.rows': [], 'grid.summary': 'nothing of the session', 'grid.total': () => 5 }));
  const result = await clean.adapter.handleEvent(session, again());
  assert.ok(result.ok && result.late?.length === 1);
});
