import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import type { StaticManifest } from '@luxel-framework/protocol';
import { type CollectionLeaf, createAdapterFactory, createMemoryEventStore, defineEvent, defineLoad, eventRef, type EventStore, intlFormatters, type MoneyLeaf, type OptionsLeaf, type TextLeaf, viewRef } from '../src/index.js';

// Sprint 7: the wallet's version is its own resource version (a column of the "row"), read with
// the state in one go and locked by the events that change it.
interface Wallet {
  state: {
    'account.balance': MoneyLeaf;
    'account.note': TextLeaf;
    'panel.items': CollectionLeaf<'id', { label: 'text' }>;
    'cart.lines': CollectionLeaf<'id', { product: 'value'; qty: 'value'; amount: 'money'; state: readonly ['ok', 'low'] }>;
    'cart.products': OptionsLeaf;
  };
  messages: { paid: [string, string]; done: []; 'lines.one': [string]; 'lines.other': [string] };
  events: {
    'wallet.pay': { inputs: { amount: string }; param: false };
    'wallet.pick': { inputs: Record<string, never>; param: true };
    'cart.change': { inputs: { lines: ReadonlyArray<{ readonly key: string; readonly product: string; readonly qty: string }> }; param: true };
  };
}

const events = {
  pay: eventRef<Wallet, 'wallet.pay'>('wallet', 'wallet.pay'),
  pick: eventRef<Wallet, 'wallet.pick'>('wallet', 'wallet.pick'),
  change: eventRef<Wallet, 'cart.change'>('wallet', 'cart.change'),
};
const views = { wallet: viewRef<Wallet>('wallet') };

const manifest: StaticManifest = {
  vsa: '0.7.0',
  type: 'StaticManifest',
  manifestVersion: '1.0.0',
  viewId: 'wallet',
  title: 'Wallet',
  requires: [{ name: 'zone.text', version: '^1.0.0' }],
  optional: [],
  trustDomain: 'self',
  dataClass: 'confidential',
  zones: [
    { zoneId: 'balance', kind: 'money', label: 'Saldo' },
    { zoneId: 'amount', kind: 'input', label: 'Monto', input: { inputType: 'money', maxLength: 16, required: true } },
    { zoneId: 'go', kind: 'action', label: 'Pagar', action: { event: 'wallet.pay', statusZone: 'result' } },
    { zoneId: 'result', kind: 'status' },
    { zoneId: 'items', kind: 'collection', collection: { itemKind: 'action', maxItems: 5, action: { event: 'wallet.pick', statusZone: 'result' } } },
    {
      zoneId: 'lines',
      kind: 'collection',
      collection: {
        itemKind: 'row',
        maxItems: 5,
        row: {
          texts: 1,
          inputs: [
            { inputType: 'select', maxLength: 32, required: true, maxOptions: 5 },
            { inputType: 'integer', maxLength: 4, required: true, min: 1, max: 99 },
          ],
          numbers: [],
          enums: [{ attr: 'class', values: ['ok', 'low'] }],
          actions: [],
          change: { event: 'cart.change', statusZone: 'result' },
        },
      },
    },
  ],
  events: [
    { event: 'wallet.pay', fields: [{ name: 'amount', type: 'text' }] },
    { event: 'wallet.pick', fields: [], param: { type: 'key', collection: 'items' } },
    { event: 'cart.change', fields: [{ name: 'lines', type: 'rows' }], param: { type: 'key', collection: 'lines' } },
  ],
  texts: ['Pagado {0} a {1}', 'Hecho', '{0} línea', '{0} líneas'],
};

const rows = { texts: [{ field: 'amount', format: 'money' as const }], values: ['product', 'qty'], numbers: [], enums: [{ field: 'state', values: ['ok', 'low'] }], options: 'cart.products' };
const contract = {
  wallet: {
    subject: 'none' as const,
    lockScope: 'user' as const,
    zones: {
      balance: { kind: 'money', bind: 'account.balance' },
      items: { kind: 'collection', bind: 'panel.items', itemKey: 'id', itemText: 'label' },
      lines: { kind: 'collection', bind: 'cart.lines', itemKey: 'id', row: rows },
    },
    events: {
      'wallet.pay': { fields: [{ name: 'amount', type: 'text' as const, input: 'decimal', maxLength: 16, required: true }], policy: { target: 'own' as const, roles: ['customer'] } },
      'wallet.pick': { fields: [], param: { collection: 'items' }, policy: { target: 'own' as const, roles: ['customer'], refs: { param: 'item' } } },
      'cart.change': {
        fields: [{ name: 'lines', type: 'rows' as const, columns: [{ name: 'product', input: 'select', maxLength: 32, required: true }, { name: 'qty', input: 'integer', maxLength: 4, required: true, min: 1, max: 99 }] }],
        param: { collection: 'lines' },
        policy: { roles: ['customer'], effect: 'read' as const, refs: { param: 'local', 'lines.product': 'product' } },
      },
    },
    messages: { paid: 0, done: 1, 'lines.one': 2, 'lines.other': 3 },
  },
};

function setup(options: { authorize?: () => boolean; policy?: object | null; manifestOf?: () => StaticManifest | undefined } = {}) {
  let balance = 10_000;
  let version = 7;
  const store = createMemoryEventStore({ snapshot: () => {
    const previousBalance = balance;
    const previousVersion = version;
    return () => {
      balance = previousBalance;
      version = previousVersion;
    };
  } });
  let runs = 0;
  const definitions = [
    defineLoad(views.wallet, async (ctx) =>
      ctx.snapshot(version, { 'account.balance': balance, 'panel.items': [{ id: 'a1', label: ctx.message('done') }], 'cart.lines': [{ id: 'l1', product: 'p1', qty: '2', amount: 500, state: 'ok' }] }, { 'cart.products': [{ key: 'p1', label: 'Diario' }] }),
    ),
    defineEvent(
      events.pay,
      async ({ amount }, ctx) => {
        runs += 1;
        const cents = Number(amount) * 100;
        if (!Number.isSafeInteger(cents) || cents <= 0) return ctx.reject('VALIDATION', 'Monto inválido.');
        if (cents > balance) return ctx.reject('INSUFFICIENT_FUNDS', 'Sin saldo.');
        balance -= cents;
        version += 1; // the business write moves the resource's own version
        return ctx.set('account.balance', balance).success('paid', amount, 'Ana');
      },
      { ...(options.authorize ? { authorize: options.authorize } : {}), lock: async () => version },
    ),
    defineEvent(events.pick, async (_input, ctx) => {
      version += 1;
      return ctx.item('panel.items', ctx.param, { label: ctx.message('paid', ctx.param, 'x') });
    }),
    defineEvent(events.change, async ({ lines }, ctx) =>
      ctx.item('cart.lines', ctx.param, { product: lines[0]?.product ?? '', qty: lines[0]?.qty ?? '', amount: 250 * Number(lines[0]?.qty ?? 0), state: 'low' }).success('paid', ctx.plural('lines', lines.length, String(lines.length)).message, 'x'),
    ),
  ];
  const withPolicy = options.policy === undefined ? contract : { wallet: { ...contract.wallet, events: { ...contract.wallet.events, 'wallet.pay': { ...contract.wallet.events['wallet.pay'], policy: options.policy } } } };
  const factory = createAdapterFactory({
    contract: withPolicy as typeof contract,
    definitions,
    store,
    manifest: options.manifestOf ?? (() => manifest),
    formatMoney: (c) => `$${(c / 100).toFixed(2)}`,
    scopes: { item: async (_tx, _s, ids) => ids.filter((id) => id === 'a1'), product: async (_tx, _s, ids) => ids.filter((id) => id.startsWith('p')) },
    // Sprint 10: the framework's default refusals follow the view's language; this contract is the
    // lab's (Spanish).
    defaultLang: 'es-PE',
  });
  const adapter = factory.adapters[0] as (typeof factory.adapters)[number];
  return { store, adapter, factory, runs: () => runs, balance: () => balance, version: () => version };
}

const SESSION = { id: 's1', userId: 'u1', csrfToken: 'c'.repeat(43), roles: ['customer'] };
const pay = (eventId: string, stateVersion: number, amount = '1') => ({ event: 'wallet.pay', eventId, stateVersion, payload: { amount } });

test('defineLoad: one snapshot gives the state and its version; state paths become zone states; fill data apart', async () => {
  const { adapter } = setup();
  const loaded = await adapter.load(SESSION);
  assert.equal(loaded.stateVersion, 7, 'the resource version read with the state');
  assert.deepEqual(loaded.zones['balance'], { text: '$100.00' });
  assert.deepEqual(loaded.zones['items'], { items: [{ key: 'a1', text: 'Hecho' }] });
  assert.deepEqual(loaded.zones['lines'], { items: [{ key: 'l1', text: ['$5.00'], values: ['p1', '2'], enums: [0] }] });
  assert.deepEqual(loaded.fill, { lines: { options: [{ key: 'p1', text: 'Diario' }] } });
});

test('defineEvent: changes by path → zone ops; the answer carries the locked resource version after the write', async () => {
  const { adapter } = setup();
  const result = await adapter.handleEvent(SESSION, pay('event-0000000000000001', 7, '2'));
  assert.ok(result.ok);
  if (!result.ok) return;
  assert.equal(result.stateVersion, 8);
  assert.deepEqual(result.ops, [
    { op: 'set', zoneId: 'balance', state: { text: '$98.00' } },
    { op: 'set', zoneId: 'result', state: { status: 'success', text: [0, '2', 'Ana'] } },
  ]);
});

test('createAdapterFactory: an event resolves a manifest made available after adapter construction', async () => {
  let available: StaticManifest | undefined;
  const { adapter } = setup({ manifestOf: () => available });
  available = manifest;

  const result = await adapter.handleEvent(SESSION, pay('event-0000000000000001', 7, '2'));
  assert.ok(result.ok);
  assert.equal(result.stateVersion, 8);
});

test('defineEvent: idempotency — a duplicate event id gets the stored answer and runs nothing again; another request with it is a mismatch', async () => {
  const { adapter, runs, balance } = setup();
  const first = await adapter.handleEvent(SESSION, pay('event-0000000000000002', 7, '3'));
  const again = await adapter.handleEvent(SESSION, pay('event-0000000000000002', 7, '3'));
  assert.ok(first.ok && again.ok && again.replayed && !first.replayed);
  assert.deepEqual(again.ok && again.ops, first.ok && first.ops);
  assert.equal(runs(), 1, 'the handler ran once');
  assert.equal(balance(), 9_700);
  const other = await adapter.handleEvent(SESSION, pay('event-0000000000000002', 7, '4'));
  assert.ok(!other.ok && other.code === 'IDEMPOTENCY_MISMATCH');
});

test('defineEvent: resource versions — an event against a version older than the locked one is a conflict and runs nothing', async () => {
  const { adapter, runs } = setup();
  await adapter.handleEvent(SESSION, pay('event-0000000000000003', 7));
  const stale = await adapter.handleEvent(SESSION, pay('event-0000000000000004', 7));
  assert.ok(!stale.ok && stale.code === 'STATE_CONFLICT' && stale.recovery === 'refresh' && stale.stateVersion === 8);
  assert.equal(runs(), 1);
});

test('defineEvent: a refusal is stored like an answer', async () => {
  const { adapter, runs, version } = setup();
  const refused = await adapter.handleEvent(SESSION, pay('event-0000000000000005', 7, '999'));
  assert.ok(!refused.ok && refused.code === 'INSUFFICIENT_FUNDS');
  const replay = await adapter.handleEvent(SESSION, pay('event-0000000000000005', 7, '999'));
  assert.ok(!replay.ok && replay.code === 'INSUFFICIENT_FUNDS');
  assert.equal(runs(), 1);
  assert.equal(version(), 7);
});

test('authorization, deny by default: unknown event, anonymous, wrong param shape, missing role, no policy, authorize hook', async () => {
  const { adapter } = setup({ authorize: () => false });
  const unknown = await adapter.handleEvent(SESSION, { event: 'wallet.drain', eventId: 'event-0000000000000006', stateVersion: 0, payload: {} });
  assert.ok(!unknown.ok && unknown.code === 'VALIDATION');
  const anonymous = await adapter.handleEvent({ ...SESSION, userId: null }, pay('event-0000000000000007', 7));
  assert.ok(!anonymous.ok && anonymous.code === 'UNAUTHENTICATED');
  const param = await adapter.handleEvent(SESSION, { ...pay('event-0000000000000008', 7), param: 'a1' });
  assert.ok(!param.ok && param.code === 'VALIDATION');
  const role = await adapter.handleEvent({ ...SESSION, roles: ['reader'] }, pay('event-0000000000000013', 7));
  assert.ok(!role.ok && role.code === 'FORBIDDEN', 'a role the policy does not name');
  const forbidden = await adapter.handleEvent(SESSION, pay('event-0000000000000009', 7));
  assert.ok(!forbidden.ok && forbidden.code === 'FORBIDDEN', 'the hook refuses more');
  const none = setup({ policy: null });
  const nopolicy = await none.adapter.handleEvent(SESSION, pay('event-0000000000000014', 7));
  assert.ok(!nopolicy.ok && nopolicy.code === 'FORBIDDEN' && none.runs() === 0, 'an event without a policy is denied');
});

test('object authorization: an id outside the session\'s scope is refused with the same answer as an unknown one', async () => {
  const { adapter } = setup();
  const ok = await adapter.handleEvent(SESSION, { event: 'wallet.pick', eventId: 'event-0000000000000010', stateVersion: 7, payload: {}, param: 'a1' });
  assert.ok(ok.ok);
  assert.deepEqual(ok.ok && ok.ops, [
    { op: 'item', zoneId: 'items', key: 'a1', state: { text: [0, 'a1', 'x'] } },
    { op: 'clear', zoneId: 'result' },
  ]);
  const other = await adapter.handleEvent(SESSION, { event: 'wallet.pick', eventId: 'event-0000000000000015', stateVersion: ok.stateVersion, payload: {}, param: 'b9' });
  assert.ok(!other.ok && other.code === 'VALIDATION' && other.message === 'Revisa los datos ingresados.');
  const row = await adapter.handleEvent(SESSION, { event: 'cart.change', eventId: 'event-0000000000000016', stateVersion: 7, payload: { lines: [['l1', 'x9', '2']] }, param: 'l1' });
  assert.ok(!row.ok && row.code === 'VALIDATION', 'a select column of a row is scoped too');
});

test('a standalone event must use the same item key grammar as the gateway', async () => {
  const { adapter, store } = setup();
  const pick = { event: 'wallet.pick', eventId: 'event-0000000000000010', stateVersion: 7, payload: {} };
  const denied = await adapter.handleEvent(SESSION, { ...pick, param: 'a<' });
  assert.ok(!denied.ok && denied.code === 'VALIDATION' && denied.recovery === 'none');
  assert.equal(store.claims.size, 0);
  assert.equal((await adapter.handleEvent(SESSION, { ...pick, param: 'a1' })).ok, true);
});

test('a read event: inputs re-validated by kind, rows as keyed objects, no claim, version unchanged, plural chosen by the server', async () => {
  const { adapter, store } = setup();
  const bad = await adapter.handleEvent(SESSION, { event: 'cart.change', eventId: 'event-0000000000000017', stateVersion: 7, payload: { lines: [['l1', 'p1', '0']] }, param: 'l1' });
  assert.ok(!bad.ok && bad.code === 'VALIDATION' && bad.message === 'Revisa los datos ingresados.', 'an integer below min');
  const result = await adapter.handleEvent(SESSION, { event: 'cart.change', eventId: 'event-0000000000000018', stateVersion: 7, payload: { lines: [['l1', 'p1', '3']] }, param: 'l1' });
  assert.ok(result.ok);
  if (!result.ok) return;
  assert.equal(result.stateVersion, 7, 'a read moves no version');
  assert.deepEqual(result.ops[0], { op: 'item', zoneId: 'lines', key: 'l1', state: { text: ['$7.50'], values: ['p1', '3'], enums: [1] } });
  assert.deepEqual(result.ops[1], { op: 'set', zoneId: 'result', state: { status: 'success', text: [0, 'lines.one', 'x'] } });
  assert.equal(store.claims.size, 0, 'nothing stored for a read');
});

test('a surface runs its contract view\'s handlers and store scope, with its own zone bindings', async () => {
  const { factory, adapter } = setup();
  const surfaceManifest = { ...manifest, viewId: 'wallet-surface', zones: manifest.zones.map((z) => (z.zoneId === 'balance' ? { ...z, zoneId: 'money' } : z)) };
  const surface = factory.surface({ viewId: 'wallet-surface', contractView: 'wallet', zones: { money: { kind: 'money', bind: 'account.balance' } }, manifest: surfaceManifest });
  const result = await surface.handleEvent(SESSION, pay('event-0000000000000011', 7, '1'));
  assert.ok(result.ok);
  assert.deepEqual(result.ok && result.ops[0], { op: 'set', zoneId: 'money', state: { text: '$99.00' } });
  const stale = await adapter.handleEvent(SESSION, pay('event-0000000000000012', 7));
  assert.ok(!stale.ok && stale.code === 'STATE_CONFLICT', 'the view sees the resource version the surface moved');
});

test('createAdapterFactory refuses definitions outside the compiled contract, and refs without a scope function', () => {
  const store = createMemoryEventStore();
  assert.throws(() => createAdapterFactory({ contract, store, manifest: () => manifest, formatMoney: String, scopes: { item: async () => [], product: async () => [] }, definitions: [defineEvent(eventRef<Wallet, 'wallet.pay'>('ghost', 'wallet.pay'), async (_i, ctx) => ctx.reject('VALIDATION', 'x'))] }), /not in the compiled contract/);
  assert.throws(() => createAdapterFactory({ contract, store, manifest: () => manifest, formatMoney: String, definitions: [] }), /no scope function for resource kind "item"/);
});

test('intlFormatters: money from integer cents (no float), dates and quantities by language', () => {
  const es = intlFormatters('es-PE', 'PEN');
  const en = intlFormatters('en-US', 'USD');
  assert.equal(en.money(123456), '$1,234.56');
  assert.equal(en.money(-5), '-$0.05');
  assert.equal(en.date('2026-11-30'), 'Nov 30, 2026');
  assert.match(es.date('2026-11-30'), /30 nov\.? 2026/);
  assert.equal(en.quantity(1234.5), '1,234.5');
  assert.throws(() => en.date('2026-02-30x'));
});

test('Sprint 11 (red team observation): an anonymous session reaches the store under a hash, never its id', async () => {
  const inner = createMemoryEventStore();
  const scopes: string[] = [];
  const store = {
    ...inner,
    read: ((scope, fn, opts) => {
      scopes.push(scope.userId);
      return inner.read(scope, fn, opts);
    }) as typeof inner.read,
  };
  const factory = createAdapterFactory({
    contract,
    definitions: [defineLoad(views.wallet, async (ctx) => ctx.snapshot(1, { 'account.balance': 0, 'panel.items': [], 'cart.lines': [] }, { 'cart.products': [] }))],
    store,
    manifest: () => manifest,
    formatMoney: (c) => `$${(c / 100).toFixed(2)}`,
    scopes: { item: async () => [], product: async () => [] },
    isPublic: () => true,
    defaultLang: 'es-PE',
  });
  const adapter = factory.adapters[0] as (typeof factory.adapters)[number];
  await adapter.load({ id: 'raw-anonymous-session-id', userId: null, csrfToken: 'c'.repeat(43), roles: [] });
  assert.equal(scopes.length, 1);
  assert.match(scopes[0] as string, /^anonymous:[A-Za-z0-9_-]{22}$/);
  assert.ok(!(scopes[0] as string).includes('raw-anonymous-session-id'));
});

test("D7: a handler's session carries the display name the sign-in gave, and none when there is none", async () => {
  const seen: unknown[] = [];
  const factory = createAdapterFactory({
    contract,
    definitions: [
      defineLoad(views.wallet, async (ctx) => {
        seen.push(ctx.session);
        return ctx.snapshot(1, { 'account.balance': 0, 'panel.items': [], 'cart.lines': [] }, { 'cart.products': [] });
      }),
    ],
    store: createMemoryEventStore(),
    manifest: () => manifest,
    formatMoney: (c) => String(c),
    scopes: { item: async () => [], product: async () => [] },
    isPublic: () => true,
    defaultLang: 'es-PE',
  });
  const adapter = factory.adapters[0] as (typeof factory.adapters)[number];
  await adapter.load({ id: 's1', userId: 'u1', csrfToken: 'c'.repeat(43), roles: ['user'], displayName: 'Valeria Quispe' });
  await adapter.load({ id: 's2', userId: 'u2', csrfToken: 'c'.repeat(43), roles: ['user'] });
  const derivedId = (id: string) => createHash('sha256').update(`luxel.session-id.v1\0${id}`).digest('base64url');
  assert.deepEqual(seen, [
    { id: derivedId('s1'), userId: 'u1', roles: ['user'], displayName: 'Valeria Quispe' },
    { id: derivedId('s2'), userId: 'u2', roles: ['user'] },
  ]);
});

test('S1 review round 2: an event whose sessionLive answers false is UNAUTHENTICATED, its handler never runs and nothing is stored under its id', async () => {
  const { adapter, runs, balance, store } = setup();
  let asked = 0;
  const closed = { ...pay('event-0000000000000031', 7, '2'), sessionLive: async () => {
      asked += 1;
      return false;
    },
  };
  const refused = await adapter.handleEvent(SESSION, closed);
  assert.equal(asked, 1, 'asked once, inside the transaction');
  assert.ok(!refused.ok && refused.code === 'UNAUTHENTICATED');
  assert.equal(runs(), 0, 'the handler did not run');
  assert.equal(balance(), 10_000);
  assert.equal([...store.claims.keys()].some((k) => k.includes('event-0000000000000031')), false, 'no stored answer under the id');
  // Control: the same id with a live session runs once (nothing was stored by the refusal).
  const live = await adapter.handleEvent(SESSION, { ...pay('event-0000000000000031', 7, '2'), sessionLive: async () => true });
  assert.ok(live.ok && !live.replayed);
  assert.equal(runs(), 1);
});

test('S1 review round 4: with noSignIn (gateway identity), a handler that writes and signs in fails inside its transaction: nothing is stored', async () => {
  // A store that says whether a transaction committed or rolled back (a database rolls back a write when the
  // work throws: the business write below is made through the transaction it gives).
  const inner = createMemoryEventStore();
  const outcomes: string[] = [];
  const written: string[] = [];
  const store = {
    ...inner,
    rollsBackOnThrow: true,
    read: inner.read.bind(inner),
    async write(scope: Parameters<typeof inner.write>[0], work: Parameters<typeof inner.write>[1]) {
      const pending: string[] = [];
      try {
        const outcome = await inner.write(scope, (tx) => work(Object.assign(Object.create(null), { tx, pending }) as unknown as null));
        written.push(...pending);
        outcomes.push('commit');
        return outcome;
      } catch (error) {
        outcomes.push('rollback');
        throw error;
      }
    },
  };
  let balance = 10_000;
  const factory = createAdapterFactory({
    contract,
    definitions: [
      defineLoad(views.wallet, async (ctx) => {
        const pending = (ctx.tx as { pending: string[] } | null)?.pending;
        return ctx.snapshot(pending?.length || written.length ? 8 : 7, { 'account.balance': balance, 'panel.items': [], 'cart.lines': [] }, { 'cart.products': [] });
      }),
      defineEvent(
        events.pay,
        async (_input, ctx) => {
          (ctx.tx as unknown as { pending: string[] }).pending.push('debit 100'); // a business write in the transaction
          return ctx.set('account.balance', balance).signIn({ userId: 'u-signed' });
        },
        { lock: async () => 7 },
      ),
      defineEvent(events.pick, async (_input, ctx) => ctx.item('panel.items', ctx.param, { label: ctx.message('done') })),
      defineEvent(events.change, async (_input, ctx) => ctx.item('cart.lines', ctx.param, { product: '', qty: '', amount: 0, state: 'ok' })),
    ],
    store,
    manifest: () => manifest,
    formatMoney: String,
    scopes: { item: async (_tx, _s, ids) => ids, product: async (_tx, _s, ids) => ids },
    defaultLang: 'es-PE',
  });
  const adapter = factory.adapters[0] as (typeof factory.adapters)[number];
  await assert.rejects(adapter.handleEvent(SESSION, { ...pay('event-0000000000000041', 7, '1'), noSignIn: true }), /ctx\.signIn is not available/);
  assert.equal([...inner.claims.keys()].some((k) => k.includes('event-0000000000000041')), false, 'nothing stored under the id');
  assert.deepEqual(outcomes, ['rollback'], 'the transaction rolled back');
  assert.deepEqual(written, [], 'the business write was not committed');
  // Control: without noSignIn the same handler signs in.
  const signed = await adapter.handleEvent(SESSION, pay('event-0000000000000042', 7, '1'));
  assert.ok(signed.ok && signed.signIn?.userId === 'u-signed');
  assert.deepEqual(outcomes, ['rollback', 'commit']);
  assert.deepEqual(written, ['debit 100'], 'control: committed without noSignIn');
});

test('S1 review round 7: a refusal reached before the handler (a version conflict) is not stored when sessionLive answers false at the end of the transaction', async () => {
  const { adapter, store } = setup();
  const refused = await adapter.handleEvent(SESSION, { ...pay('event-0000000000000051', 3, '1'), sessionLive: async () => false });
  assert.ok(!refused.ok && refused.code === 'UNAUTHENTICATED', JSON.stringify(refused));
  assert.equal([...store.claims.keys()].some((k) => k.includes('event-0000000000000051')), false, 'nothing stored under the id');
  // Control: a live session gets the conflict (and it is stored, as any answer).
  const conflict = await adapter.handleEvent(SESSION, { ...pay('event-0000000000000052', 3, '1'), sessionLive: async () => true });
  assert.ok(!conflict.ok && conflict.code === 'STATE_CONFLICT');
});

test('S1 review round 8: a replayed event is not answered from the store when sessionLive answers false', async () => {
  const { adapter } = setup();
  const first = await adapter.handleEvent(SESSION, { ...pay('event-0000000000000061', 7, '1'), sessionLive: async () => true });
  assert.ok(first.ok && !first.replayed);
  const replay = await adapter.handleEvent(SESSION, { ...pay('event-0000000000000061', 7, '1'), sessionLive: async () => false });
  assert.ok(!replay.ok && replay.code === 'UNAUTHENTICATED', JSON.stringify(replay));
  const control = await adapter.handleEvent(SESSION, { ...pay('event-0000000000000061', 7, '1'), sessionLive: async () => true });
  assert.ok(control.ok && control.replayed, 'control: replayed for a live session');
});

test("Sprint 13.5 (ADR-065, the pilot's needs): a handler's session carries the request's verified identity (subject, email, raw token, claims), not enumerable; none without it", async () => {
  const seen: { identity?: unknown; json: string }[] = [];
  const factory = createAdapterFactory({
    contract,
    definitions: [
      defineLoad(views.wallet, async (ctx) => {
        seen.push({ identity: ctx.session.identity, json: JSON.stringify(ctx.session) });
        return ctx.snapshot(1, { 'account.balance': 0, 'panel.items': [], 'cart.lines': [] }, { 'cart.products': [] });
      }),
    ],
    store: createMemoryEventStore(),
    manifest: () => manifest,
    formatMoney: (c) => String(c),
    scopes: { item: async () => [], product: async () => [] },
    isPublic: () => true,
    defaultLang: 'es-PE',
  });
  const adapter = factory.adapters[0] as (typeof factory.adapters)[number];
  const identity = Object.freeze({ subject: 'kc-sub-1', email: 'ada@example.test', token: 'header.payload.signature', claims: Object.freeze({ sub: 'kc-sub-1', locale: 'es', groups: ['ops'] }) });
  const withIdentity = { id: 's1', userId: 'u1', csrfToken: 'c'.repeat(43), roles: ['user'] };
  Object.defineProperty(withIdentity, 'identity', { value: identity, enumerable: false });
  await adapter.load(withIdentity);
  await adapter.load({ id: 's2', userId: 'u2', csrfToken: 'c'.repeat(43), roles: ['user'] });
  assert.equal(seen[0]?.identity, identity, 'the same identity the gateway gave');
  assert.ok(!(seen[0]?.json ?? '').includes('header.payload.signature'), 'a serialized session never carries the token');
  assert.equal(seen[1]?.identity, undefined, 'no identity without a token');
});

test('S1m (ADR-065 §18): an event result holding the request token is not stored (the transaction rolls back) and fails; control: a result without it is stored and replayed', async () => {
  const token = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJrYy1hZGEiLCJleHAiOjQwMDAwMDAwMDB9.c2lnbmF0dXJlLW9mLXRoZS1nYXRld2F5LXRva2Vu';
  // These handlers leave application state unchanged.
  const inner = createMemoryEventStore({ snapshot: () => () => {} });
  const outcomes: string[] = [];
  const store = {
    ...inner,
    read: inner.read.bind(inner),
    async write(scope: Parameters<typeof inner.write>[0], work: Parameters<typeof inner.write>[1]) {
      try {
        const outcome = await inner.write(scope, work);
        outcomes.push('commit');
        return outcome;
      } catch (error) {
        outcomes.push('rollback');
        throw error;
      }
    },
  };
  let leak = true;
  const factory = createAdapterFactory({
    contract,
    definitions: [
      defineLoad(views.wallet, async (ctx) => ctx.snapshot(7, { 'account.balance': 0, 'panel.items': [], 'cart.lines': [] }, { 'cart.products': [] })),
      // A handler that rejects with a message quoting the session's token (the S1l echo case).
      defineEvent(events.pay, async (_input, ctx) => ctx.reject('VALIDATION', leak ? `your token is ${ctx.session.identity?.token}` : 'plain refusal'), { lock: async () => 7 }),
      defineEvent(events.pick, async (_input, ctx) => ctx.item('panel.items', ctx.param, { label: ctx.message('done') })),
      defineEvent(events.change, async (_input, ctx) => ctx.item('cart.lines', ctx.param, { product: '', qty: '', amount: 0, state: 'ok' })),
    ],
    store,
    manifest: () => manifest,
    formatMoney: String,
    scopes: { item: async (_tx, _s, ids) => ids, product: async (_tx, _s, ids) => ids },
    defaultLang: 'es-PE',
  });
  const adapter = factory.adapters[0] as (typeof factory.adapters)[number];
  const session = { ...SESSION };
  Object.defineProperty(session, 'identity', { value: Object.freeze({ subject: 'kc-ada', token, claims: Object.freeze({}) }), enumerable: false });
  await assert.rejects(adapter.handleEvent(session, pay('event-0000000000000071', 7, '1')), /held a credential/);
  assert.deepEqual(outcomes, ['rollback'], 'rolled back: nothing kept');
  assert.equal([...inner.claims.keys()].some((k) => k.includes('event-0000000000000071')), false, 'nothing stored under the id');
  leak = false;
  const plain = await adapter.handleEvent(session, pay('event-0000000000000072', 7, '1'));
  assert.ok(!plain.ok && plain.message === 'plain refusal', 'control: answered');
  const again = await adapter.handleEvent(session, pay('event-0000000000000072', 7, '1'));
  assert.ok(!again.ok && again.message === 'plain refusal', 'control: replayed');
});

test('H1: event results with public JWT segments commit and results with the token or signature roll back', async (t) => {
  const header = 'eyJhbGciOiJSUzI1NiIsImtpZCI6InJzYS0xIn0';
  const payload = 'eyJzdWIiOiJhZGEifQ';
  const signature = 'YWRhLXNpZ25hdHVyZS0wMTIzNDU2Nzg5YWI';
  const token = `${header}.${payload}.${signature}`;
  const session = { ...SESSION, identity: { subject: 'ada', token, claims: { sub: 'ada' } } };
  let shared = 'initial';
  let echo = 'plain update';
  let runs = 0;
  const store = createMemoryEventStore({ snapshot: () => {
    const before = shared;
    return () => { shared = before; };
  } });
  const [adapter] = createAdapterFactory({
    contract: { wallet: { ...contract.wallet, lockScope: 'view', events: { 'wallet.pay': contract.wallet.events['wallet.pay'] } } },
    definitions: [
      defineLoad(views.wallet, async (ctx) => ctx.snapshot(7, { 'account.balance': 0, 'panel.items': [], 'cart.lines': [] }, { 'cart.products': [] })),
      defineEvent(events.pay, async (_input, ctx) => {
        runs += 1;
        shared = echo;
        return ctx.success('paid', echo, 'test');
      }, { lock: async () => 7 }),
    ],
    store,
    manifest: () => manifest,
    formatMoney: String,
  }).adapters;
  assert.ok(adapter);

  const write = (n: number) => adapter.handleEvent(session, pay(`h1-event-000000000000${n}`, 7));
  assert.equal((await write(0)).ok, true, 'control: a plain write succeeds');
  assert.equal(shared, echo, 'control: the write commits');
  for (const [n, name, part] of [[1, 'header', header], [2, 'payload', payload]] as const) {
    await t.test(`${name} commits`, async () => {
      echo = part;
      const result = await write(n);
      assert.ok(result.ok);
      assert.deepEqual(result.ops, [{ op: 'set', zoneId: 'result', state: { status: 'success', text: [0, part, 'test'] } }]);
      assert.equal(shared, part);
    });
  }
  for (const [n, name, part] of [[3, 'whole token', token], [4, 'signature', signature]] as const) {
    await t.test(`${name} rolls back`, async () => {
      const before = { shared, claims: store.claims.size, runs };
      echo = part;
      await assert.rejects(write(n), /held a credential/);
      assert.equal(runs, before.runs + 1, 'the handler attempted the write');
      assert.equal(shared, before.shared, 'no new value in shared state');
      assert.equal(store.claims.size, before.claims, 'no new event result in the store');
    });
  }
});

test('S1m (ADR-065 §18): a stored result holding anything JWT-shaped is not given back on replay (a renewed token shares nothing with it); control: a clean stored result is', async () => {
  const stored = { ok: false as const, code: 'VALIDATION', message: 'kept: eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJvbGQifQ.b2xkLXNpZ25hdHVyZQ' };
  let answer: typeof stored | { ok: false; code: string; message: string } = stored;
  // The store only replays results, so application state stays unchanged.
  const inner = createMemoryEventStore({ snapshot: () => () => {} });
  const store = { ...inner, read: inner.read.bind(inner), write: async () => ({ kind: 'done', result: answer, replayed: true }) as unknown as Awaited<ReturnType<typeof inner.write>> };
  const factory = createAdapterFactory({
    contract,
    definitions: [
      defineLoad(views.wallet, async (ctx) => ctx.snapshot(7, { 'account.balance': 0, 'panel.items': [], 'cart.lines': [] }, { 'cart.products': [] })),
      defineEvent(events.pay, async (_input, ctx) => ctx.reject('VALIDATION', 'never runs'), { lock: async () => 7 }),
      defineEvent(events.pick, async (_input, ctx) => ctx.item('panel.items', ctx.param, { label: ctx.message('done') })),
      defineEvent(events.change, async (_input, ctx) => ctx.item('cart.lines', ctx.param, { product: '', qty: '', amount: 0, state: 'ok' })),
    ],
    store,
    manifest: () => manifest,
    formatMoney: String,
    scopes: { item: async (_tx, _s, ids) => ids, product: async (_tx, _s, ids) => ids },
    defaultLang: 'es-PE',
  });
  const adapter = factory.adapters[0] as (typeof factory.adapters)[number];
  const renewed = { ...SESSION };
  Object.defineProperty(renewed, 'identity', { value: Object.freeze({ subject: 'kc-ada', token: 'eyJraWQiOiJyc2EtMiJ9.eyJzdWIiOiJuZXcifQ.bmV3LXNpZ25hdHVyZS0wMTIzNDU2Nzg5', claims: Object.freeze({}) }), enumerable: false });
  await assert.rejects(adapter.handleEvent(renewed, pay('event-0000000000000081', 7, '1')), /stored event result held a credential/);
  answer = { ok: false, code: 'VALIDATION', message: 'kept, clean' };
  const clean = await adapter.handleEvent(renewed, pay('event-0000000000000081', 7, '1'));
  assert.ok(!clean.ok && clean.message === 'kept, clean', 'control');
});

test('S1n (ADR-065 §19): without gateway identity an event showing a sample JWT is unchanged: answered, stored and replayed; a stored JWT-shaped result is given back; control: with identity it is refused', async () => {
  const sample = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzYW1wbGUifQ.c2FtcGxlLXNpZ25hdHVyZS1mb3ItZG9jcw';
  // These handlers leave application state unchanged.
  const memory = () => createMemoryEventStore({ snapshot: () => () => {} });
  const build = (store: Parameters<typeof createAdapterFactory>[0]['store']) =>
    createAdapterFactory({
      contract,
      definitions: [
        defineLoad(views.wallet, async (ctx) => ctx.snapshot(7, { 'account.balance': 0, 'panel.items': [], 'cart.lines': [] }, { 'cart.products': [] })),
        // An ordinary app (a JWT tutorial, a debugger) that shows a sample token in its message.
        defineEvent(events.pay, async (_input, ctx) => ctx.reject('VALIDATION', `example: ${sample}`), { lock: async () => 7 }),
        defineEvent(events.pick, async (_input, ctx) => ctx.item('panel.items', ctx.param, { label: ctx.message('done') })),
        defineEvent(events.change, async (_input, ctx) => ctx.item('cart.lines', ctx.param, { product: '', qty: '', amount: 0, state: 'ok' })),
      ],
      store,
      manifest: () => manifest,
      formatMoney: String,
      scopes: { item: async (_tx, _s, ids) => ids, product: async (_tx, _s, ids) => ids },
      defaultLang: 'es-PE',
    }).adapters[0] as ReturnType<typeof createAdapterFactory>['adapters'][number];
  const adapter = build(memory());
  const plain = { ...SESSION };
  const first = await adapter.handleEvent(plain, pay('event-0000000000000091', 7, '1'));
  assert.ok(!first.ok && first.message === `example: ${sample}`, 'answered unchanged');
  const again = await adapter.handleEvent(plain, pay('event-0000000000000091', 7, '1'));
  assert.ok(!again.ok && again.message === `example: ${sample}`, 'replayed unchanged');
  // A stored result holding a JWT-shaped text, replayed without gateway identity: given back.
  const inner = memory();
  const storedResult = { ok: false as const, code: 'VALIDATION', message: `example: ${sample}` };
  const replaying = build({ ...inner, read: inner.read.bind(inner), write: async () => ({ kind: 'done', result: storedResult, replayed: true }) as unknown as Awaited<ReturnType<typeof inner.write>> });
  const back = await replaying.handleEvent(plain, pay('event-0000000000000092', 7, '1'));
  assert.ok(!back.ok && back.message === `example: ${sample}`, 'the stored result is given back');
  // Control: the same app with gateway identity refuses it (S1m).
  const withIdentity = { ...SESSION };
  Object.defineProperty(withIdentity, 'identity', { value: Object.freeze({ subject: 'kc-ada', token: 'eyJraWQiOiJyc2EtMyJ9.eyJzdWIiOiJhZGEifQ.YWRhLXNpZ25hdHVyZS0wMTIzNDU2Nzg5YWI', claims: Object.freeze({}) }), enumerable: false });
  await assert.rejects(build(memory()).handleEvent(withIdentity, pay('event-0000000000000093', 7, '1')), /held a credential/);
});

// Sprint 13.5, S1 blind review S1q (ADR-067): a store that declares `callsBeforeCommit` gets the last session check as
// `options.beforeCommit`, which it calls after its own writes (the stored result) and immediately before COMMIT; a
// store that does not declare it keeps the check as the work's last step. A read event's check is told `readOnly`.
type SteppedTx = { version: number };
function steppedStore(mode: 'calls' | 'declares-only' | 'plain') {
  const steps: string[] = [];
  const claims = new Map<string, unknown>();
  let version = 7;
  const store: EventStore<SteppedTx> = {
    ...(mode === 'plain' ? {} : { callsBeforeCommit: true }),
    rollsBackOnThrow: true,
    // P4 fix (ADR-068, fail closed): a write without lock needs the scope lock; a no-op here, as each test sends one
    // write at a time.
    lockScopes: ['view', 'user'] as const,
    lockScope: async () => {},
    discardEffects: (tx, work) => work({ ...tx }),
    appliedVersion: async () => undefined,
    read: (_scope, work) => work({ version }),
    async write(scope, work, options) {
      const tx = { version };
      steps.push('begin');
      try {
        const result = await work(tx);
        steps.push('stored');
        if (mode === 'calls' && options?.beforeCommit) await options.beforeCommit(tx);
        steps.push('commit');
        version = tx.version;
        claims.set(scope.eventId, result);
        return { kind: 'done' as const, result, replayed: false };
      } catch (error) {
        steps.push('rollback');
        throw error;
      }
    },
  };
  return { steps, claims, store };
}
function steppedAdapter(store: EventStore<SteppedTx>) {
  const factory = createAdapterFactory({
    contract,
    definitions: [
      defineLoad<Wallet, SteppedTx>(views.wallet, async (ctx) => ctx.snapshot(ctx.tx.version, { 'account.balance': 100, 'panel.items': [], 'cart.lines': [{ id: 'l1', product: 'p1', qty: '2', amount: 500, state: 'ok' }] }, { 'cart.products': [] })),
      defineEvent<Wallet, 'wallet.pay', SteppedTx>(events.pay, async (_input, ctx) => {
        ctx.tx.version += 1;
        return ctx.set('account.balance', 90);
      }, { lock: async ({ tx }) => tx.version }),
      defineEvent(events.pick, async (_input, ctx) => ctx.item('panel.items', ctx.param, { label: ctx.message('done') })),
      defineEvent(events.change, async (_input, ctx) => ctx.item('cart.lines', ctx.param, { product: 'p1', qty: '3', amount: 750, state: 'ok' })),
    ],
    store,
    manifest: () => manifest,
    formatMoney: String,
    scopes: { item: async (_tx, _s, ids) => ids, product: async (_tx, _s, ids) => ids },
    defaultLang: 'es-PE',
  });
  return factory.adapters[0] as (typeof factory.adapters)[number];
}

test('S1q (ADR-067): with a store that calls beforeCommit, the last session check runs after the stored result and right before COMMIT; revoked there: rolled back, nothing stored, UNAUTHENTICATED; control: committed', async () => {
  const { steps, claims, store } = steppedStore('calls');
  const adapter = steppedAdapter(store);
  let answer = true;
  const sessionLive = async () => {
    steps.push('check');
    return answer;
  };
  const ok = await adapter.handleEvent(SESSION, { ...pay('event-0000000000000091', 7, '1'), sessionLive });
  assert.ok(ok.ok, JSON.stringify(ok));
  assert.deepEqual(steps, ['begin', 'check', 'stored', 'check', 'commit'], 'the last check is between the stored result and COMMIT');
  steps.length = 0;
  let calls = 0;
  const revokedAtCommit = async () => {
    calls += 1;
    steps.push('check');
    return calls === 1; // live before the handler, revoked by the commit
  };
  const refused = await adapter.handleEvent(SESSION, { ...pay('event-0000000000000092', ok.stateVersion, '1'), sessionLive: revokedAtCommit });
  assert.ok(!refused.ok && refused.code === 'UNAUTHENTICATED', JSON.stringify(refused));
  assert.deepEqual(steps, ['begin', 'check', 'stored', 'check', 'rollback']);
  assert.equal(claims.has('event-0000000000000092'), false, 'nothing committed');
  answer = true;
});

test('S1q (ADR-067): a store that declares callsBeforeCommit but commits without calling it fails the event (500); a store that does not declare it keeps the old order without a session check (S1r: refused with one)', async () => {
  const declared = steppedStore('declares-only');
  await assert.rejects(steppedAdapter(declared.store).handleEvent(SESSION, { ...pay('event-0000000000000093', 7, '1'), sessionLive: async () => true }), /declares callsBeforeCommit but committed without calling beforeCommit/);
  const plain = steppedStore('plain');
  const ok = await steppedAdapter(plain.store).handleEvent(SESSION, pay('event-0000000000000094', 7, '1'));
  assert.ok(ok.ok);
  assert.deepEqual(plain.steps, ['begin', 'stored', 'commit'], 'control: unchanged for a store without the hook (no gateway identity)');
});

test('S1q (finding 5): a read event\'s session checks are told readOnly (no locking read on a READ ONLY handle); a write event\'s are not', async () => {
  const { store } = steppedStore('calls');
  const adapter = steppedAdapter(store);
  const seen: boolean[] = [];
  const sessionLive = async (_tx?: unknown, options?: { readOnly?: boolean }) => {
    seen.push(options?.readOnly === true);
    return true;
  };
  const read = await adapter.handleEvent(SESSION, { event: 'cart.change', eventId: 'event-0000000000000095', stateVersion: 7, payload: { lines: [['l1', 'p1', '3']] }, param: 'l1', sessionLive });
  assert.ok(read.ok, JSON.stringify(read));
  assert.ok(seen.length >= 1 && seen.every((x) => x === true), `read: ${JSON.stringify(seen)}`);
  seen.length = 0;
  const write = await adapter.handleEvent(SESSION, { ...pay('event-0000000000000096', 7, '1'), sessionLive });
  assert.ok(write.ok);
  assert.ok(seen.length >= 1 && seen.every((x) => !x), `write: ${JSON.stringify(seen)}`);
});

// Sprint 13.5, S1 blind review S1r (ADR-065 §23, ADR-067): with gateway identity (an event carrying a session check)
// a write needs an event store that declares callsBeforeCommit; without that check (no gateway identity) or for a read
// event, any store is used as before.
test('S1r (ADR-067): a write event with a session check on a store that does not declare callsBeforeCommit is refused before anything runs; controls: no session check, and a read event', async () => {
  const plain = steppedStore('plain');
  const adapter = steppedAdapter(plain.store);
  await assert.rejects(adapter.handleEvent(SESSION, { ...pay('event-0000000000000097', 7, '1'), sessionLive: async () => true }), /declares callsBeforeCommit/);
  assert.deepEqual(plain.steps, [], 'nothing ran');
  const ungated = await adapter.handleEvent(SESSION, pay('event-0000000000000098', 7, '1'));
  assert.ok(ungated.ok, 'control: no gateway identity, any store');
  const read = await adapter.handleEvent(SESSION, { event: 'cart.change', eventId: 'event-0000000000000099', stateVersion: 7, payload: { lines: [['l1', 'p1', '3']] }, param: 'l1', sessionLive: async () => true });
  assert.ok(read.ok, `control: a read commits nothing (${JSON.stringify(read)})`);
});
