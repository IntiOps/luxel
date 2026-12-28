// A consumer program written for 0.5.0, from that version's guide (server.md, "A load may leave values pending")
// and release notes: a load that leaves values pending, given to `ctx.snapshot` directly and through values
// built outside the handler and annotated with `CompleteOrPending<S, M>` (the form the guide gives for a screen
// file), a read with one value awaited and one pending, a write with settled values, and a table whose header
// cells are `as="th"`.
// FROZEN: never edited to follow a later version (tests/types-compat/README.md).
import { allow, collection, type CompleteOrPending, input, money, screen, type ScreenBuilder, text } from '@luxel-framework/server/screen';
import { Action, Collection, Field, Stack, Text, View } from '@luxel-framework/ui';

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

// The whole state where a part may be pending, as the guide writes it for a screen file.
type InParts = typeof s extends ScreenBuilder<infer S, infer M> ? CompleteOrPending<S, M> : never;

const rows = async (filter: string) => [{ id: 'i1', customer: `Ana ${filter}`, amount: 4200 }];
const slowTotal = async (signal: AbortSignal): Promise<number> => (signal.aborted ? 0 : 4200);
const slowCount = (signal: AbortSignal) => async (): Promise<string> => (signal.aborted ? '' : '1 invoice');

// Values built outside the handler: the rows settled, the count and the total pending.
async function invoices(filter: string, signal: AbortSignal): Promise<InParts> {
  return {
    filter,
    rows: await rows(filter),
    count: slowCount(signal),
    total: () => slowTotal(signal),
  };
}

// The settled state is a state in parts too.
const empty: typeof s.types.complete = { filter: '', count: '', total: 0, rows: [] };
export const emptyInParts: InParts = empty;

export default s.define({
  route: { path: '/invoices' },
  subject: 'none',
  lockScope: 'user',
  // The rows are painted first; the count and the total arrive when they are ready.
  load: s.load(allow(USER), async (ctx) => ctx.snapshot(1, await invoices('', ctx.signal))),
  events: {
    // A read: one value awaited, one pending.
    search: s.event({ policy: allow(USER, { effect: 'read' }), inputs: { filter: input() } }, async ({ filter }, ctx) =>
      ctx.update({ filter, rows: await rows(filter), total: slowTotal(ctx.signal) }),
    ),
    // A write shows settled values only.
    reset: s.event({ policy: allow(USER) }, async (_input, ctx) => ctx.update(empty).success(ctx.message.done())),
  },
  view: ({ state, events }) => (
    <View title="Invoices" dataClass="internal">
      <Text bind={state.count} />
      <Text bind={state.total} />
      <Field for={events.search.inputs.filter} label="Filter" />
      <Action id="search" event={events.search}>Search</Action>
      <Action id="reset" event={events.reset}>Reset</Action>
      <Stack as="table">
        <Stack as="thead">
          <Stack as="tr">
            <Text as="th">Customer</Text>
            <Text as="th">Amount</Text>
          </Stack>
        </Stack>
      </Stack>
      <Collection bind={state.rows} maxItems={10} label="Invoices">
        {(o) => <Text>{o.customer}</Text>}
      </Collection>
    </View>
  ),
});

// A second screen: the same values given to `ctx.snapshot` directly, a function written in place and one made
// elsewhere.
const direct = screen({ state: { count: text(), total: money() }, messages: {} });

export const summary = direct.define({
  route: { path: '/invoices/summary' },
  subject: 'none',
  lockScope: 'user',
  load: direct.load(allow(USER), async (ctx) =>
    ctx.snapshot(1, {
      count: slowCount(ctx.signal),
      total: () => slowTotal(ctx.signal),
    }),
  ),
  events: {},
  view: ({ state }) => (
    <View title="Summary" dataClass="internal">
      <Text bind={state.count} />
      <Text bind={state.total} />
    </View>
  ),
});
