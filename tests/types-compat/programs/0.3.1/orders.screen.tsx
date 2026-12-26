// A consumer program written for 0.3.1, from that version's guide (getting-started.md, screens.md) and starter
// template: a screen with a text, an amount and a collection; a load; a read; two writes. FROZEN: this file is
// never edited to follow a later version (tests/types-compat/README.md). It must keep compiling.
import { allow, collection, input, money, plural, ref, screen, status, text } from '@luxel-framework/server/screen';
import { Action, Collection, Field, Status, Text, View } from '@luxel-framework/ui';

const USER = ['user'];

const s = screen({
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

interface Order {
  id: string;
  customer: string;
  cents: number;
  paid: boolean;
}
const ORDERS: Order[] = [{ id: 'o1', customer: 'Ana', cents: 1250, paid: false }];

// The names a screen gives to its own types: the whole state, a partial update, a message, the message functions.
type Whole = typeof s.types.complete;
type Partial = typeof s.types.values;
type Shown = typeof s.types.message;

/** The whole state, read once: every write and the load show it. Annotated with the screen's own type. */
function whole(filter: string): Whole {
  const found = ORDERS.filter((o) => o.customer.includes(filter));
  return {
    filter,
    total: found.reduce((sum, o) => sum + o.cents, 0),
    rows: found.map((o) => ({ id: o.id, customer: o.customer, amount: o.cents, state: o.paid ? 'paid' : 'open' })),
  };
}

/** A partial update built outside the handler. */
function onlyTotal(): Partial {
  return { total: ORDERS.reduce((sum, o) => sum + o.cents, 0) };
}

function summary(message: typeof s.types.messages, n: number): Shown {
  return n === 0 ? message.none() : message.count(n, String(n));
}

export default s.define({
  route: { path: '/orders' },
  subject: 'none',
  lockScope: 'user',
  // The load shows the whole state: a value of `types.complete` given to `ctx.snapshot`.
  load: s.load(allow(USER), async (ctx) => {
    const values: Whole = whole('');
    return ctx.snapshot(1, values);
  }),
  events: {
    // A write that shows the whole state again: a value of `types.complete` given to `ctx.update`.
    pay: s.event({ policy: allow(USER), param: ref('order') }, async (_input, ctx) => {
      const order = ORDERS.find((o) => o.id === ctx.param);
      if (!order) return ctx.reject('NOT_FOUND', ctx.message.none());
      order.paid = true;
      const values: typeof s.types.complete = whole('');
      return ctx.update(values).success(ctx.message.saved(order.id)).version(ctx.seen + 1);
    }),
    // A write that changes one item and one value.
    rename: s.event({ policy: allow(USER), param: ref('order'), inputs: { customer: input({ maxLength: 60, required: true }) } }, async ({ customer }, ctx) => {
      return ctx.item(ctx.state.rows, ctx.param, { customer }).update(onlyTotal()).success(summary(ctx.message, 1));
    }),
    // A read: the whole state for a filter, again through `types.complete`.
    search: s.event({ policy: allow(USER, { effect: 'read' }), inputs: { filter: input() } }, async ({ filter }, ctx) => {
      const values: Whole = whole(filter);
      return ctx.update(values);
    }),
  },
  view: ({ state, events }) => (
    <View title="Orders" dataClass="internal">
      <Text bind={state.total} />
      <Field for={events.search.inputs.filter} label="Filter" />
      <Action id="search" event={events.search}>Search</Action>
      <Collection bind={state.rows} maxItems={10} label="Orders">
        {(o) => (
          <Action event={events.pay} param={o.id}>
            {o.customer}
          </Action>
        )}
      </Collection>
      <Status id="result" />
    </View>
  ),
});
