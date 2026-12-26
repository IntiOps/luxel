// D2, D3 (Sprint 12.3, docs/criteria-12.3.md; ADR-061): mistakes in a screen file are TypeScript
// errors, from the screen's own declaration (nothing generated is needed to see them). Each case is
// a mistake; the line after its `@ts-expect-error` must be an error. tests/conformance/
// screen-types.test.mjs checks that every case errors on its own line and that the controls compile.
//
// The five cases the criterion names: T1 a wrong path, T2 a value of the wrong type, T3 an unknown
// event, T4 a missing field, T5 a handler returning another screen's state.
import { allow, type CompleteOrPending, type ScreenBuilder, anyone, collection, input, local, money, plural, ref, screen, status, text } from '@luxel-framework/server/screen';
import { Action, Collection, Field, Text, View } from '@luxel-framework/ui';

const USER = ['user'];

const orders = screen({
  state: {
    filter: text(),
    total: money(),
    rows: collection({ key: 'id', fields: { customer: text(), amount: money(), state: status(['open', 'paid']) } }),
  },
  messages: {
    saved: 'Order {0} saved.',
    none: 'No orders.',
    count: plural({ one: '{0} order', other: '{0} orders' }),
  },
});

const account = screen({
  state: { balance: money(), owner: text(), rows: collection({ key: 'id', fields: { customer: text(), amount: money(), state: status(['open', 'paid']) } }) },
  messages: { low: 'Balance too low.' },
});

// Control: a correct screen compiles, with no annotation and no cast.
export const control = orders.define({
  load: orders.load(allow(USER), async (ctx) => ctx.snapshot(1, { filter: '', total: 0, rows: [{ id: 'o1', customer: 'Ana', amount: 1250, state: 'open' }] })),
  events: {
    save: orders.event({ policy: allow(USER), inputs: { customer: input({ maxLength: 60 }) }, param: ref('order') }, async ({ customer }, ctx) => {
      const user: string = ctx.session.userId;
      const id: string = ctx.eventId;
      return ctx.item(ctx.state.rows, ctx.param, { customer }).update({ total: 1250 }).success(ctx.message.saved(`${user}${id}`));
    }),
    search: orders.event({ policy: allow(USER, { effect: 'read' }), inputs: { filter: input() } }, async ({ filter }, ctx) => ctx.update({ filter, rows: [] })),
    // ADR-072: a read may give a value that is still pending, in any call of the chain, and has a signal.
    recount: orders.event({ policy: allow(USER, { effect: 'read' }) }, async (_input, ctx) => {
      const stopped: boolean = ctx.signal.aborted;
      return ctx.update({ rows: [] }).update({ filter: Promise.resolve(stopped ? 'a' : 'b'), total: Promise.resolve(1250) });
    }),
    page: orders.event({ policy: anyone({ effect: 'read' }), param: local() }, async (_input, ctx) => {
      const who: string | null = ctx.session.userId;
      return ctx.reject('NOT_FOUND', who === null ? ctx.message.none() : ctx.message.count(2, '2'));
    }),
    // D7: an item may say it is disabled; the session has the display name the sign-in gave, if any.
    close: orders.event({ policy: allow(USER) }, async (_input, ctx) => {
      const name: string = ctx.session.displayName ?? 'someone';
      return ctx.update({ rows: [{ id: 'o1', customer: name, disabled: true }] }).success(ctx.message.count(1, '1'));
    }),
  },
  view: ({ state, events }) => (
    <View title="Orders" dataClass="internal">
      <Text bind={state.filter} />
      <Field for={events.search.inputs.filter} label="Filter" />
      <Action id="search" event={events.search}>Search</Action>
      <Collection bind={state.rows} maxItems={10} label="Orders">
        {(o) => (
          <Action event={events.save} param={o.id}>
            {o.customer}
          </Action>
        )}
      </Collection>
    </View>
  ),
});

export const handlerCases = [
  orders.load(allow(USER), async (ctx) =>
    // @ts-expect-error T4 a missing field: a load shows the whole state
    ctx.snapshot(1, { filter: '', rows: [] }),
  ),
  orders.event({ policy: allow(USER) }, async (_input, ctx) =>
    // @ts-expect-error T1 a wrong path: the state has no "totl"
    ctx.update({ totl: 1 }),
  ),
  orders.event({ policy: allow(USER) }, async (_input, ctx) =>
    // @ts-expect-error T2 a value of the wrong type: money is integer cents, not text
    ctx.update({ total: '12.50' }),
  ),
  orders.event({ policy: allow(USER) }, async (_input, ctx) =>
    // @ts-expect-error T6 a status outside its declared values
    ctx.update({ rows: [{ id: 'o1', state: 'cancelled' }] }),
  ),
  orders.event({ policy: allow(USER) }, async (_input, ctx) =>
    // @ts-expect-error T7 an item without its key
    ctx.update({ rows: [{ customer: 'Ana' }] }),
  ),
  orders.event({ policy: allow(USER), inputs: { customer: input() } }, async (given, ctx) =>
    // @ts-expect-error T8 an input the event does not declare
    ctx.update({ filter: given.custmer }),
  ),
  orders.event({ policy: allow(USER) }, async (_input, ctx) =>
    // @ts-expect-error T9 an unknown message
    ctx.success(ctx.message.savd('x')),
  ),
  orders.event({ policy: allow(USER) }, async (_input, ctx) =>
    // @ts-expect-error T25 (D7) an item's disabled is a boolean
    ctx.update({ rows: [{ id: 'o1', disabled: 'yes' }] }),
  ),
  orders.event({ policy: allow(USER) }, async (_input, ctx) =>
    // @ts-expect-error T26 (D7) a plural message takes its count first, a number
    ctx.success(ctx.message.count('2', '2')),
  ),
  orders.event({ policy: allow(USER) }, async (_input, ctx) =>
    // @ts-expect-error T27 (D7) an unknown plural message
    ctx.success(ctx.message.counts(2, '2')),
  ),
  orders.event({ policy: allow(USER) }, async (_input, ctx) =>
    // @ts-expect-error T28 (D7) the display name may be absent
    ctx.update({ filter: ctx.session.displayName.trim() }),
  ),
  orders.event({ policy: allow(USER) }, async (_input, ctx) =>
    // @ts-expect-error T10 a message with a missing argument
    ctx.success(ctx.message.saved()),
  ),
  orders.event({ policy: allow(USER) }, async (_input, ctx) =>
    // @ts-expect-error T11 a parameter the event does not declare
    ctx.update({ filter: ctx.param }),
  ),
  orders.event({ policy: allow(USER, { effect: 'read' }) }, async (_input, ctx) =>
    // @ts-expect-error T12 a read has no event id
    ctx.update({ filter: ctx.eventId }),
  ),
  orders.event({ policy: anyone() }, async (_input, ctx) => {
    // @ts-expect-error T13 a public event's user may be anonymous
    const user: string = ctx.session.userId;
    return ctx.update({ filter: user });
  }),
  // @ts-expect-error T14 an event handler returns changes, not a snapshot's values
  orders.event({ policy: allow(USER) }, async () => ({ filter: '' })),
  // @ts-expect-error T5 a handler returning another screen's state
  orders.event({ policy: allow(USER) }, async () => accountChanges),
  orders.event({ policy: allow(USER) }, async (_input, ctx) =>
    // @ts-expect-error T15 a collection of another screen, with the very same key and fields
    ctx.remove(account.state.rows, 'o1'),
  ),
  orders.event({ policy: allow(USER) }, async (_input, ctx) =>
    // @ts-expect-error T16 a message of another screen
    ctx.success(accountMessage),
  ),
  orders.load(allow(USER), async (ctx) =>
    // @ts-expect-error T24 a field the state does not have, in a load
    ctx.snapshot(1, { filter: '', total: 0, rows: [], extra: 1 }),
  ),
  // @ts-expect-error T17 an event without a policy
  orders.event({ inputs: { customer: input() } }, async (_input, ctx) => ctx.update({})),
];

declare const accountChanges: Awaited<ReturnType<Parameters<typeof account.event>[1]>>;
declare const accountMessage: typeof account.types.message;

export const viewCases = orders.define({
  load: orders.staticLoad(),
  events: { search: orders.event({ policy: allow(USER, { effect: 'read' }), inputs: { filter: input() } }, async (_input, ctx) => ctx.update({})) },
  view: ({ state, events }) => [
    // @ts-expect-error T18 a wrong path in the view
    <Text key="a" bind={state.filtr} />,
    // @ts-expect-error T3 an unknown event
    <Action key="b" event={events.serch}>Search</Action>,
    // @ts-expect-error T19 an input the event does not declare
    <Field key="c" for={events.search.inputs.fliter} label="Filter" />,
    // @ts-expect-error T20 a field with both a name and an input
    <Field key="d" name="filter" for={events.search.inputs.filter} label="Filter" />,
    // @ts-expect-error T21 a collection bound to something that is not one
    <Collection key="e" bind={state.total} maxItems={5} label="Orders">{() => <Text>x</Text>}</Collection>,
    <Collection key="f" bind={state.rows} maxItems={5} label="Orders">
      {(o) => (
        // @ts-expect-error T22 an item field the collection does not declare
        <Text>{o.custmer}</Text>
      )}
    </Collection>,
    // @ts-expect-error T23 an event where a state accessor belongs
    <Text key="g" bind={events.search} />,
  ],
});

// C14 (Sprint 12.3): a short, fixed list exempt from the page size is declared with its bound, on the
// collection. Its view may leave `maxItems` out; every other collection still writes it.
const year = screen({
  state: {
    months: collection({ key: 'id', fields: { month: text(), total: money() }, page: false, maxItems: 12 }),
    agencies: collection({ key: 'id', fields: { name: text() } }),
  },
});

export const exemptControl = year.define({
  load: year.load(allow(USER), async (ctx) => ctx.snapshot(1, { months: [{ id: 'm1', month: 'January', total: 100 }], agencies: [{ id: 'a1', name: 'North' }] })),
  events: {},
  view: ({ state }) => (
    <View title="Year" dataClass="internal">
      <Collection bind={state.months} label="Months">{(m) => <Text>{m.month}</Text>}</Collection>
      <Collection bind={state.months} maxItems={6} label="First half">{(m) => <Text>{m.month}</Text>}</Collection>
      <Collection bind={state.agencies} maxItems={10} label="Agencies">{(a) => <Text>{a.name}</Text>}</Collection>
    </View>
  ),
});

// Control: the same list bound by a path, with its bound written.
export const pathControl = <Collection bind="year.months" itemKey="id" maxItems={12} label="Months">{() => <Text>month</Text>}</Collection>;

export const exemptCases = [
  // @ts-expect-error T29 (C14) a collection that is not exempt needs maxItems in the view
  <Collection key="a" bind={year.state.agencies} label="Agencies">{(a) => <Text>{a.name}</Text>}</Collection>,
  // @ts-expect-error T33 (C14) a collection bound by a path always writes maxItems (the path does not carry the bound)
  <Collection key="b" bind="year.months" itemKey="id" label="Months">{() => <Text>month</Text>}</Collection>,
  // @ts-expect-error T30 (C14) an exemption without its bound
  collection({ key: 'id', fields: { month: text() }, page: false }),
  // @ts-expect-error T31 (C14) a bound in the declaration without the exemption
  collection({ key: 'id', fields: { month: text() }, maxItems: 12 }),
  // @ts-expect-error T32 (C14) page takes false only
  collection({ key: 'id', fields: { month: text() }, page: true, maxItems: 12 }),
];

// ADR-072: only a read may give a pending value, and only a read has a signal.
export const pendingCases = [
  orders.event({ policy: allow(USER) }, async (_input, ctx) =>
    // @ts-expect-error T34 (ADR-072) a pending value in a write
    ctx.update({ filter: Promise.resolve('x') })),
  orders.event({ policy: allow(USER) }, async (_input, ctx) => {
    // @ts-expect-error T35 (ADR-072) a write has no signal
    const stopped: boolean = ctx.signal.aborted;
    return ctx.update({ filter: String(stopped) });
  }),
  orders.event({ policy: allow(USER, { effect: 'read' }) }, async (_input, ctx) =>
    // @ts-expect-error T36 (ADR-072) a pending value of the wrong type
    ctx.update({ filter: Promise.resolve(5) })),
];

// ADR-073: a load and a read may give a pending value as a function; a load has a signal; a write may not.
export const loadPending = orders.define({
  load: orders.load(allow(USER), async (ctx) => {
    const stopped: boolean = ctx.signal.aborted;
    return ctx.snapshot(1, { filter: '', total: () => (stopped ? 0 : 1250), rows: async () => [{ id: 'o1', customer: 'Ana', amount: 1250, state: 'open' as const }] });
  }),
  events: {
    recount: orders.event({ policy: allow(USER, { effect: 'read' }) }, async (_input, ctx) => ctx.update({ total: () => Promise.resolve(1250) })),
  },
  view: ({ state }) => (
    <View title="Orders" dataClass="internal">
      <Text bind={state.filter} />
    </View>
  ),
});
export const loadPendingCases = [
  orders.event({ policy: allow(USER) }, async (_input, ctx) =>
    // @ts-expect-error T37 (ADR-073) a function as a value in a write
    ctx.update({ filter: () => 'x' })),
  orders.load(allow(USER), async (ctx) =>
    // @ts-expect-error T38 (ADR-073) a function that returns the wrong type
    ctx.snapshot(1, { filter: () => 5, total: 0, rows: [] })),
  orders.load(allow(USER), async (ctx) =>
    // @ts-expect-error T39 (ADR-073) a function that takes a parameter
    ctx.snapshot(1, { filter: (page: number) => String(page), total: 0, rows: [] })),
];

// 0.4.1 (regression of 0.4.0): `types.complete` is the settled state, as in 0.3.1, so a value of that type
// goes to a write's `update`, to a read's `update` and to `snapshot`, with text, money and collection parts.
// A 0.3.1 application casts its own values to it once and passes them to all three.
type OrdersComplete = typeof orders.types.complete;
const asOrders = (values: { filter: string; total: number; rows: { id: string; customer: string; amount: number }[] }) => values as unknown as OrdersComplete;
const settledOrders = asOrders({ filter: '', total: 1250, rows: [{ id: 'o1', customer: 'Ana', amount: 1250 }] });
export const completeControl = orders.define({
  load: orders.load(allow(USER), async (ctx) => ctx.snapshot(1, settledOrders)),
  events: {
    save: orders.event({ policy: allow(USER) }, async (_input, ctx) => ctx.update(settledOrders).version(2).success(ctx.message.saved('o1'))),
    recount: orders.event({ policy: allow(USER, { effect: 'read' }) }, async (_input, ctx) => ctx.update(settledOrders).version(2)),
  },
  view: ({ state }) => (
    <View title="Orders" dataClass="internal">
      <Text bind={state.filter} />
    </View>
  ),
});
// The settled state has no function in it: each part reads as its value, with no narrowing.
export const completeParts: { filter: string | object; total: number; rows: readonly unknown[] } = settledOrders;
export const completeCases = [
  // @ts-expect-error T40 (0.4.1) a pending function where the settled state is asked for
  { filter: '', total: () => 1250, rows: [] } satisfies OrdersComplete,
];

// 0.5.0: `CompleteOrPending` names what `snapshot` takes: the whole state, where a part may be a pending function.
// It goes to `snapshot`; it does not go to a write's `update`. Every `types.complete` is one.
type OrdersInParts = typeof orders extends ScreenBuilder<infer S, infer M> ? CompleteOrPending<S, M> : never;
const partsOfOrders: OrdersInParts = { filter: '', total: () => 1250, rows: () => Promise.resolve([{ id: 'o1', customer: 'Ana', amount: 1250, state: 'open' as const }]) };
export const inPartsFromComplete: OrdersInParts = settledOrders;
export const inPartsControl = orders.load(allow(USER), async (ctx) => ctx.snapshot(1, partsOfOrders));
export const inPartsCases = [
  orders.event({ policy: allow(USER) }, async (_input, ctx) =>
    // @ts-expect-error T41 (0.5.0) the values of a load in parts given to a write
    ctx.update(partsOfOrders),
  ),
  // @ts-expect-error T42 (0.5.0) a load in parts still shows the whole state: a missing part
  { filter: '', total: () => 1250 } satisfies OrdersInParts,
];
