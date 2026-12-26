// A consumer program written for 0.4.0, from that version's guide (server.md, "A load in parts") and release
// notes: a load that leaves a value pending, a read that passes `ctx.signal`, a write that shows settled values.
// FROZEN: never edited to follow a later version (tests/types-compat/README.md).
import { allow, collection, input, money, screen, text } from '@luxel-framework/server/screen';
import { Action, Collection, Field, Text, View } from '@luxel-framework/ui';

const USER = ['user'];

const s = screen({
  state: {
    filter: text(),
    total: money(),
    rows: collection({ key: 'id', fields: { customer: text(), amount: money() } }),
  },
  messages: { done: 'Done.' },
});

const rows = async (filter: string) => [{ id: 'o1', customer: `Ana ${filter}`, amount: 1250 }];
const slowTotal = async (signal: AbortSignal): Promise<number> => (signal.aborted ? 0 : 1250);

export default s.define({
  route: { path: '/orders' },
  subject: 'none',
  lockScope: 'user',
  // The rows are painted first; the total arrives when it is ready.
  load: s.load(allow(USER), async (ctx) =>
    ctx.snapshot(1, {
      filter: '',
      rows: await rows(''),
      total: () => slowTotal(ctx.signal),
    }),
  ),
  events: {
    // A read: one value awaited, one pending.
    search: s.event({ policy: allow(USER, { effect: 'read' }), inputs: { filter: input() } }, async ({ filter }, ctx) =>
      ctx.update({ filter, rows: await rows(filter), total: slowTotal(ctx.signal) }),
    ),
    // A write shows settled values only.
    reset: s.event({ policy: allow(USER) }, async (_input, ctx) => ctx.update({ filter: '', total: 0, rows: [] }).success(ctx.message.done())),
  },
  view: ({ state, events }) => (
    <View title="Orders" dataClass="internal">
      <Text bind={state.total} />
      <Field for={events.search.inputs.filter} label="Filter" />
      <Action id="search" event={events.search}>Search</Action>
      <Collection bind={state.rows} maxItems={10} label="Orders">
        {(o) => <Text>{o.customer}</Text>}
      </Collection>
    </View>
  ),
});
