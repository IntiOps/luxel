import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StaticManifest } from '@luxel-framework/protocol';
import { type CollectionLeaf, createAdapterFactory, createMemoryEventStore, defineEvent, defineLoad, eventRef, intlFormatters, type MoneyLeaf, type OptionsLeaf, type TextLeaf, viewRef } from '../src/index.js';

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
    zones: {
      balance: { kind: 'money', bind: 'account.balance' },
      items: { kind: 'collection', bind: 'panel.items', itemKey: 'id', itemText: 'label' },
      lines: { kind: 'collection', bind: 'cart.lines', itemKey: 'id', row: rows },
    },
    events: {
      'wallet.pay': { fields: [{ name: 'amount', type: 'text' as const, input: 'decimal', maxLength: 16, required: true }], policy: { roles: ['customer'] } },
      'wallet.pick': { fields: [], param: { collection: 'items' }, policy: { roles: ['customer'], refs: { param: 'item' } } },
      'cart.change': {
        fields: [{ name: 'lines', type: 'rows' as const, columns: [{ name: 'product', input: 'select', maxLength: 32, required: true }, { name: 'qty', input: 'integer', maxLength: 4, required: true, min: 1, max: 99 }] }],
        param: { collection: 'lines' },
        policy: { roles: ['customer'], effect: 'read' as const, refs: { param: 'local', 'lines.product': 'product' } },
      },
    },
    messages: { paid: 0, done: 1, 'lines.one': 2, 'lines.other': 3 },
  },
};

function setup(options: { authorize?: () => boolean; policy?: object | null } = {}) {
  const store = createMemoryEventStore();
  let balance = 10_000;
  let version = 7;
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
    defineEvent(events.pick, async (_input, ctx) => ctx.item('panel.items', ctx.param, { label: ctx.message('paid', ctx.param, 'x') })),
    defineEvent(events.change, async ({ lines }, ctx) =>
      ctx.item('cart.lines', ctx.param, { product: lines[0]?.product ?? '', qty: lines[0]?.qty ?? '', amount: 250 * Number(lines[0]?.qty ?? 0), state: 'low' }).success('paid', ctx.plural('lines', lines.length, String(lines.length)).message, 'x'),
    ),
  ];
  const withPolicy = options.policy === undefined ? contract : { wallet: { ...contract.wallet, events: { ...contract.wallet.events, 'wallet.pay': { ...contract.wallet.events['wallet.pay'], policy: options.policy } } } };
  const factory = createAdapterFactory({
    contract: withPolicy as typeof contract,
    definitions,
    store,
    manifest: () => manifest,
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
  const other = await adapter.handleEvent(SESSION, { event: 'wallet.pick', eventId: 'event-0000000000000015', stateVersion: 7, payload: {}, param: 'b9' });
  assert.ok(!other.ok && other.code === 'VALIDATION' && other.message === 'Revisa los datos ingresados.');
  const row = await adapter.handleEvent(SESSION, { event: 'cart.change', eventId: 'event-0000000000000016', stateVersion: 7, payload: { lines: [['l1', 'x9', '2']] }, param: 'l1' });
  assert.ok(!row.ok && row.code === 'VALIDATION', 'a select column of a row is scoped too');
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
  assert.deepEqual(seen, [
    { id: 's1', userId: 'u1', roles: ['user'], displayName: 'Valeria Quispe' },
    { id: 's2', userId: 'u2', roles: ['user'] },
  ]);
});
