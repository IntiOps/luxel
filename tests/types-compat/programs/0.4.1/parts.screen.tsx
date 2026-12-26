// A consumer program written for 0.4.1, from that version's guide (server.md, "A load may leave values pending")
// and release notes: a load that leaves values pending, given to `ctx.snapshot` directly (the way the 0.4.1 notes
// tell a program to give them), a read with one value awaited and one pending, a write with settled values.
// FROZEN: never edited to follow a later version (tests/types-compat/README.md).
import { allow, collection, input, money, screen, text } from '@luxel-framework/server/screen';
import { Action, Collection, Field, Text, View } from '@luxel-framework/ui';

const USER = ['user'];

const s = screen({
  state: {
    filter: text(),
    count: text(),
    total: money(),
    rows: collection({ key: 'id', fields: { customer: text(), amount: money() } }),
  },
  messages: { done: 'Done.' },
});

const rows = async (filter: string) => [{ id: 'i1', customer: `Ana ${filter}`, amount: 4200 }];
const slowTotal = async (signal: AbortSignal): Promise<number> => (signal.aborted ? 0 : 4200);
const slowCount = (signal: AbortSignal) => async (): Promise<string> => (signal.aborted ? '' : '1 invoice');

export default s.define({
  route: { path: '/invoices' },
  subject: 'none',
  lockScope: 'user',
  // The rows are painted first; the count and the total arrive when they are ready. One pending value is a
  // function written in place, the other a function made elsewhere.
  load: s.load(allow(USER), async (ctx) =>
    ctx.snapshot(1, {
      filter: '',
      rows: await rows(''),
      count: slowCount(ctx.signal),
      total: () => slowTotal(ctx.signal),
    }),
  ),
  events: {
    // A read: one value awaited, one pending.
    search: s.event({ policy: allow(USER, { effect: 'read' }), inputs: { filter: input() } }, async ({ filter }, ctx) =>
      ctx.update({ filter, rows: await rows(filter), total: slowTotal(ctx.signal) }),
    ),
    // A write shows settled values only.
    reset: s.event({ policy: allow(USER) }, async (_input, ctx) =>
      ctx.update({ filter: '', count: '', total: 0, rows: [] }).success(ctx.message.done()),
    ),
  },
  view: ({ state, events }) => (
    <View title="Invoices" dataClass="internal">
      <Text bind={state.count} />
      <Text bind={state.total} />
      <Field for={events.search.inputs.filter} label="Filter" />
      <Action id="search" event={events.search}>Search</Action>
      <Action id="reset" event={events.reset}>Reset</Action>
      <Collection bind={state.rows} maxItems={10} label="Invoices">
        {(o) => <Text>{o.customer}</Text>}
      </Collection>
    </View>
  ),
});
