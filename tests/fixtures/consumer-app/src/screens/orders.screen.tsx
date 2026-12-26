// The consumer check's richer screen (examples/bench/create-luxel-check.mjs copies this directory over a second
// app made by create-luxel, installed from the packed tarballs, then runs `npm run typecheck` and `npm run build`
// there). It uses the public types the way an application does, so a release whose packed declarations break such
// a program fails before the tag: the screen's `types.*` names, a value of `types.complete` given to a write's and
// a read's `ctx.update` and to `ctx.snapshot`, a load in parts typed with `CompleteOrPending`, `ctx.signal`.
// Unlike tests/types-compat/programs, this file follows the current version: it is edited when the API changes.
import { allow, type CompleteOrPending, type ScreenBuilder, collection, input, local, money, plural, screen, status, text } from '@luxel-framework/server/screen';
import { Action, Collection, Field, Stack, Status, Text, View } from '@luxel-framework/ui';
import login from './login.screen.js';

const USER = ['user'];

const s = screen({
  state: {
    filter: text(),
    total: money(),
    summary: text(),
    rows: collection({ key: 'id', fields: { customer: text(), amount: money(), state: status(['open', 'paid']) } }),
  },
  messages: {
    paid: 'Order {0} paid.',
    unknown: 'No such order.',
    count: plural({ one: '{0} order', other: '{0} orders' }),
  },
});

interface Order {
  id: string;
  customer: string;
  cents: number;
  paid: boolean;
}
const ORDERS: Order[] = [
  { id: 'o1', customer: 'Ana', cents: 1250, paid: false },
  { id: 'o2', customer: 'Luis', cents: 990, paid: true },
];

type Whole = typeof s.types.complete;
type Some = typeof s.types.values;
type InParts = typeof s extends ScreenBuilder<infer S, infer M> ? CompleteOrPending<S, M> : never;

/** The whole, settled state for a filter. */
function whole(message: typeof s.types.messages, filter: string): Whole {
  const found = ORDERS.filter((o) => o.customer.toLowerCase().includes(filter.toLowerCase()));
  return {
    filter,
    total: found.reduce((sum, o) => sum + o.cents, 0),
    summary: message.count(found.length, String(found.length)),
    rows: found.map((o) => ({ id: o.id, customer: o.customer, amount: o.cents, state: o.paid ? 'paid' : 'open' })),
  };
}

const onlyFilter = (filter: string): Some => ({ filter });

/** The values of a load in parts, built outside the handler: the settled state, with the total left pending. */
function inParts(message: typeof s.types.messages, signal: AbortSignal): InParts {
  return { ...whole(message, ''), total: () => slowTotal(signal) };
}

/** A slow value: it stops when nobody waits for it. */
async function slowTotal(signal: AbortSignal): Promise<number> {
  return signal.aborted ? 0 : ORDERS.reduce((sum, o) => sum + o.cents, 0);
}

export default s.define({
  route: { path: '/orders', loginView: login },
  subject: 'none',
  lockScope: 'user',
  // A load in parts: the settled values of `types.complete`, with the total left pending.
  load: s.load(allow(USER), async (ctx) => ctx.snapshot(1, inParts(ctx.message, ctx.signal))),
  events: {
    // A write shows the whole state again: a value of `types.complete` given to `ctx.update`.
    pay: s.event({ policy: allow(USER), target: 'own', param: local() }, async (_input, ctx) => {
      const order = ORDERS.find((o) => o.id === ctx.param);
      if (!order) return ctx.reject('NOT_FOUND', ctx.message.unknown());
      order.paid = true;
      const values: typeof s.types.complete = whole(ctx.message, '');
      return ctx.update(values).success(ctx.message.paid(order.customer)).version(ctx.seen + 1);
    }),
    // A read: the same type, then one value that may arrive later.
    search: s.event({ policy: allow(USER, { effect: 'read' }), inputs: { filter: input({ maxLength: 60 }) } }, async ({ filter }, ctx) => {
      const values: Whole = whole(ctx.message, filter);
      return ctx.update(values).update(onlyFilter(filter)).update({ total: slowTotal(ctx.signal) });
    }),
  },
  view: ({ state, events }) => (
    <View title="Orders" dataClass="internal" className="page">
      <Text id="summary" as="p" bind={state.summary} />
      <Text id="total" as="p" bind={state.total} />
      <Stack as="form" className="form form--inline">
        <Field for={events.search.inputs.filter} label="Customer" />
        <Action id="search" event={events.search} status="result" className="button">
          Search
        </Action>
      </Stack>
      <Status id="result" errorClassName="notice notice--error" successClassName="notice notice--success" />
      <Stack as="table" className="table">
        <Collection bind={state.rows} maxItems={10} as="tbody" label="Orders">
          {(o) => (
            <Stack as="tr">
              <Text as="td">{o.customer}</Text>
              <Text as="td">{o.amount}</Text>
              <Stack as="td">
                <Action event={events.pay} param={o.id} status="result" className="button button--ghost">
                  Pay
                </Action>
              </Stack>
            </Stack>
          )}
        </Collection>
      </Stack>
    </View>
  ),
});
