// ADR-072 (0.3.0): a read handler may give `ctx.set(path, value)` a value that is still pending (a native
// promise). The adapter takes such values out of the handler's change list in the SAME single pass that reads it,
// hands them over as late parts (the zones they fill, a promise of their `set` ops, built with the conversion of a
// settled value), gives the handler a signal, and refuses them where they cannot be: a write, a path also changed,
// a zone that is not a text, an amount or a collection.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StaticManifest } from '@luxel-framework/protocol';
import { type CollectionLeaf, createAdapterFactory, createMemoryEventStore, defineEvent, defineLoad, eventRef, type MoneyLeaf, type OptionsLeaf, type TextLeaf, viewRef } from '../src/index.js';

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
  ],
  events: [
    { event: 'grid.page', fields: [], read: true },
    { event: 'grid.save', fields: [] },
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
type Handler = Parameters<typeof defineEvent<Board, 'grid.page'>>[1];

function setup(page: Handler, save?: Parameters<typeof defineEvent<Board, 'grid.save'>>[1]) {
  const factory = createAdapterFactory({
    contract,
    definitions: [
      defineLoad(viewRef<Board>('board'), async (ctx) => ctx.snapshot(3, { 'grid.rows': [], 'grid.summary': '', 'grid.total': 0 })),
      defineEvent(events.page, page),
      defineEvent(events.save, save ?? (async (_input, ctx) => ctx.success('done')), { lock: async () => 3 }),
    ],
    store: createMemoryEventStore(),
    manifest: () => manifest,
    formatMoney: (cents) => `$${(cents / 100).toFixed(2)}`,
    scopes: {},
    defaultLang: 'en',
  });
  return factory.adapters[0] as (typeof factory.adapters)[number];
}
const read = (signal?: AbortSignal) => ({ event: 'grid.page', stateVersion: 3, payload: {}, ...(signal ? { signal } : {}) });
const tick = () => new Promise((resolve) => setImmediate(resolve));

test('ADR-072 server: a pending value leaves the answer and becomes a late part with the ops of a settled value', async () => {
  let give: (value: string) => void = () => undefined;
  const summary = new Promise<string>((resolve) => {
    give = resolve;
  });
  const adapter = setup(async (_input, ctx) => ctx.set('grid.rows', [{ id: 'r1', label: 'One' }]).set('grid.summary', summary).set('grid.total', Promise.resolve(1234)).version(9));
  const result = await adapter.handleEvent(SESSION, read());
  assert.ok(result.ok);
  if (!result.ok) return;
  assert.equal(result.stateVersion, 9);
  assert.deepEqual(result.ops.filter((op) => op.op === 'set'), [{ op: 'set', zoneId: 'rows', state: { items: [{ key: 'r1', text: 'One' }] } }], 'the settled part only: the answer did not wait');
  assert.deepEqual(result.late?.map((part) => part.zones), [['summary', 'summary2'], ['total']], 'each part names every zone bound to its path');
  assert.deepEqual(await result.late?.[1]?.ops, [{ op: 'set', zoneId: 'total', state: { text: '$12.34' } }], 'the same conversion as a settled value (the amount is formatted)');
  give('3 of 40');
  assert.deepEqual(await result.late?.[0]?.ops, [
    { op: 'set', zoneId: 'summary', state: { text: '3 of 40' } },
    { op: 'set', zoneId: 'summary2', state: { text: '3 of 40' } },
  ]);
});

test('ADR-072 server: no pending value, no late field: the answer is what 0.2.3 gives', async () => {
  const adapter = setup(async (_input, ctx) => ctx.set('grid.summary', 'now'));
  const result = await adapter.handleEvent(SESSION, read());
  assert.ok(result.ok && !('late' in result));
});

test('ADR-072 server: the change list is read ONCE (defect (b) of the prototype): each entry and each of its properties', async () => {
  const reads = new Map<string, number>();
  const counted = <T extends object>(target: T, name: string): T =>
    new Proxy(target, {
      getOwnPropertyDescriptor(t, key) {
        const label = `${name}.${String(key)}`;
        reads.set(label, (reads.get(label) ?? 0) + 1);
        return Reflect.getOwnPropertyDescriptor(t, key);
      },
    });
  const adapter = setup(async (_input, ctx) => {
    const built = ctx.set('grid.rows', []).set('grid.summary', Promise.resolve('later')) as unknown as Record<symbol, unknown[]>;
    const key = Object.getOwnPropertySymbols(built).find((symbol) => symbol.description === 'luxel.changes') as symbol;
    const list = built[key] as object[];
    built[key] = list.map((entry, index) => counted(entry, `change${index}`));
    return built as never;
  });
  const result = await adapter.handleEvent(SESSION, read());
  assert.ok(result.ok && result.late?.length === 1);
  for (const [label, count] of reads) assert.equal(count, 1, `${label} was read ${count} times`);
  assert.ok(reads.has('change1.value') && reads.has('change1.path') && reads.has('change0.kind'));
});

test('ADR-072 server: only a native promise is pending; a thenable is never called and is refused as data', async () => {
  let called = 0;
  const thenable = {
    // biome-ignore lint/suspicious/noThenProperty: the case is a thenable that is not a native promise.
    then: () => {
      called += 1;
    },
  };
  const adapter = setup(async (_input, ctx) => ctx.set('grid.summary', thenable as never));
  await assert.rejects(adapter.handleEvent(SESSION, read()), /invalid event output|must be a string/);
  assert.equal(called, 0);
  let got = 0;
  const accessor = Object.defineProperty({}, 'then', { get: () => (got += 1) });
  await assert.rejects(setup(async (_input, ctx) => ctx.set('grid.summary', accessor as never)).handleEvent(SESSION, read()), /invalid event output|must be a string/);
  assert.equal(got, 0, 'no accessor of the value is invoked to decide');
  // A native promise that carries its own `then`: the intrinsic one is used, the handler's is never called.
  const own = Object.assign(Promise.resolve('later'), {
    // biome-ignore lint/suspicious/noThenProperty: the case is a promise with an own then.
    then: () => {
      called += 1;
    },
  });
  const result = await setup(async (_input, ctx) => ctx.set('grid.summary', own as never)).handleEvent(SESSION, read());
  assert.ok(result.ok && result.late?.length === 1);
  if (result.ok) assert.deepEqual(await result.late?.[0]?.ops, [{ op: 'set', zoneId: 'summary', state: { text: 'later' } }, { op: 'set', zoneId: 'summary2', state: { text: 'later' } }]);
  assert.equal(called, 0);
});

test('ADR-072 server: a pending value in a write is refused; nothing is committed and nothing is stored', async () => {
  const unhandled: unknown[] = [];
  const listener = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', listener);
  const adapter = setup(
    async (_input, ctx) => ctx.set('grid.summary', 'x'),
    async (_input, ctx) => ctx.set('grid.summary', Promise.reject(new Error('late failure')) as never),
  );
  await assert.rejects(adapter.handleEvent(SESSION, { event: 'grid.save', eventId: 'event-0000000000000001', stateVersion: 3, payload: {} }), /a pending value is allowed only in a read/);
  // The same event id runs again: nothing was stored for it.
  await assert.rejects(adapter.handleEvent(SESSION, { event: 'grid.save', eventId: 'event-0000000000000001', stateVersion: 3, payload: {} }), /a pending value is allowed only in a read/);
  await tick();
  await tick();
  process.off('unhandledRejection', listener);
  assert.deepEqual(unhandled, [], 'the refused value was consumed: its failure is not an unhandled rejection');
});

test('ADR-072 server: a path pending twice, pending and also changed, or bound to another kind of zone, is refused', async () => {
  const cases: Handler[] = [
    async (_input, ctx) => ctx.set('grid.summary', Promise.resolve('a')).set('grid.summary', Promise.resolve('b')),
    async (_input, ctx) => ctx.set('grid.summary', 'now').set('grid.summary', Promise.resolve('later')),
    async (_input, ctx) => ctx.set('grid.rows', Promise.resolve([])).item('grid.rows', 'r1', { label: 'x' }),
    async (_input, ctx) => ctx.set('grid.kinds', Promise.resolve([{ key: 'k', label: 'K' }])),
    async (_input, ctx) => ctx.set('grid.total', Promise.resolve(1)).signIn({ userId: 'u-mallory' }),
  ];
  for (const [index, handler] of cases.entries()) await assert.rejects(setup(handler).handleEvent(SESSION, read()), /invalid event output|sign/i, `case ${index}`);
});

test('ADR-072 server: a part whose value fails, or fails its conversion, rejects its ops and nothing else; no unhandled rejection', async () => {
  const unhandled: unknown[] = [];
  const listener = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', listener);
  const adapter = setup(async (_input, ctx) =>
    ctx
      .set('grid.summary', Promise.reject(new Error('source down')))
      .set('grid.total', Promise.resolve('not a number' as never))
      .set('grid.rows', Promise.resolve([{ id: 'not a key!', label: 'x' }])),
  );
  const result = await adapter.handleEvent(SESSION, read());
  assert.ok(result.ok && result.late?.length === 3);
  if (!result.ok || !result.late) return;
  // Nobody awaits them for a while (a client that left): still handled.
  await tick();
  await tick();
  assert.deepEqual(unhandled, []);
  for (const part of result.late) await assert.rejects(part.ops);
  process.off('unhandledRejection', listener);
});

test('ADR-072 server: a read handler has ctx.signal (the gateway\'s, or one that never aborts); a write has none', async () => {
  const seen: (AbortSignal | undefined)[] = [];
  const adapter = setup(
    async (_input, ctx) => {
      seen.push(ctx.signal);
      return ctx.set('grid.summary', 'x');
    },
    async (_input, ctx) => {
      seen.push((ctx as unknown as { signal?: AbortSignal }).signal);
      return ctx.success('done');
    },
  );
  const controller = new AbortController();
  await adapter.handleEvent(SESSION, read(controller.signal));
  await adapter.handleEvent(SESSION, read());
  await adapter.handleEvent(SESSION, { event: 'grid.save', eventId: 'event-0000000000000002', stateVersion: 3, payload: {} });
  assert.ok(seen[0] instanceof AbortSignal && !seen[0].aborted);
  controller.abort();
  assert.equal(seen[0]?.aborted, true, 'it follows the caller\'s signal');
  assert.ok(seen[1] instanceof AbortSignal && !seen[1].aborted);
  assert.equal(seen[2], undefined);
});

test('ADR-072 server (review 5): a pending value where none is allowed (an item\'s fields, inside a value) is refused and consumed', async () => {
  const unhandled: unknown[] = [];
  const listener = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', listener);
  const cases: Handler[] = [
    async (_input, ctx) => ctx.item('grid.rows', 'r1', { label: Promise.reject(new Error('nested failure')) as never }),
    async (_input, ctx) => ctx.set('grid.rows', [{ id: 'r1', label: Promise.reject(new Error('nested failure')) as never }]),
    async (_input, ctx) => ctx.set('grid.kinds', Promise.reject(new Error('wrong kind failure')) as never),
    async (_input, ctx) => ctx.set('grid.summary', Promise.reject(new Error('twice failure'))).set('grid.summary', Promise.reject(new Error('twice failure'))),
  ];
  for (const [index, handler] of cases.entries()) await assert.rejects(setup(handler).handleEvent(SESSION, read()), /invalid event output/, `case ${index}`);
  await tick();
  await tick();
  process.off('unhandledRejection', listener);
  assert.deepEqual(unhandled, []);
});

test('ADR-072 server (review 6): when the store runs a read\'s handler again, the earlier run\'s signal aborts', async () => {
  const signals: AbortSignal[] = [];
  const inner = createMemoryEventStore();
  let again = true;
  const store = new Proxy(inner, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (key !== 'read' || typeof value !== 'function') return value;
      const read = value as (...args: unknown[]) => Promise<unknown>;
      return async (...args: unknown[]) => {
        if (again) {
          again = false;
          await read.apply(target, args);
        }
        return read.apply(target, args);
      };
    },
  });
  const factory = createAdapterFactory({
    contract,
    definitions: [
      defineLoad(viewRef<Board>('board'), async (ctx) => ctx.snapshot(3, { 'grid.rows': [], 'grid.summary': '', 'grid.total': 0 })),
      defineEvent(events.page, async (_input, ctx) => {
        signals.push(ctx.signal);
        return ctx.set('grid.summary', Promise.resolve('x'));
      }),
      defineEvent(events.save, async (_input, ctx) => ctx.success('done'), { lock: async () => 3 }),
    ],
    store,
    manifest: () => manifest,
    formatMoney: (cents) => String(cents),
    scopes: {},
    defaultLang: 'en',
  });
  const result = await (factory.adapters[0] as (typeof factory.adapters)[number]).handleEvent(SESSION, read());
  assert.ok(result.ok);
  assert.equal(signals.length, 2, 'the handler ran twice');
  assert.equal(signals[0]?.aborted, true, 'the abandoned run is told to stop');
  assert.equal(signals[1]?.aborted, false);
});
