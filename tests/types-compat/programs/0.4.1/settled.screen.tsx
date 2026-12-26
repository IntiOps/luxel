// A consumer program written for 0.4.1: the whole settled state, built outside the handlers and typed with the
// screen's `types.complete`, given to the load's `ctx.snapshot`, to a write's `ctx.update` and to a read's.
// This is the pattern that compiled on 0.3.1, stopped compiling on 0.4.0 (TS2345 at the write) and that 0.4.1
// fixed (release notes 0.4.1, "types.complete is the settled state again"): text, money and a collection.
// FROZEN: never edited to follow a later version (tests/types-compat/README.md).
import { allow, collection, input, money, screen, text } from '@luxel-framework/server/screen';
import { Action, Collection, Field, Text, View } from '@luxel-framework/ui';

const USER = ['user'];

const s = screen({
  state: {
    title: text(),
    balance: money(),
    lines: collection({ key: 'id', fields: { concept: text(), amount: money() } }),
  },
  messages: { saved: 'Saved.' },
});

type Whole = typeof s.types.complete;

function initial(): Whole {
  return { title: 'Account', balance: 0, lines: [] };
}

const withLine = (concept: string, amount: number): typeof s.types.complete => ({
  title: 'Account',
  balance: amount,
  lines: [{ id: 'l1', concept, amount }],
});

const cleared = { title: 'Account', balance: 0, lines: [] } satisfies typeof s.types.complete;

async function find(concept: string): Promise<Whole> {
  return withLine(concept, 1500);
}

export default s.define({
  route: { path: '/account' },
  subject: 'none',
  lockScope: 'user',
  load: s.load(allow(USER), async (ctx) => ctx.snapshot(1, initial())),
  events: {
    // A write, given the whole settled state typed as types.complete (the 0.4.0 regression).
    add: s.event({ policy: allow(USER), inputs: { concept: input() } }, async ({ concept }, ctx) => {
      const next: typeof s.types.complete = withLine(concept, 1500);
      return ctx.update(next).success(ctx.message.saved());
    }),
    clear: s.event({ policy: allow(USER) }, async (_input, ctx) => ctx.update(cleared)),
    // A read, given the same type.
    search: s.event({ policy: allow(USER, { effect: 'read' }), inputs: { concept: input() } }, async ({ concept }, ctx) =>
      ctx.update(await find(concept)),
    ),
  },
  view: ({ state, events }) => (
    <View title="Account" dataClass="internal">
      <Text bind={state.title} />
      <Text bind={state.balance} />
      <Field for={events.add.inputs.concept} label="Concept" />
      <Action id="add" event={events.add}>Add</Action>
      <Action id="clear" event={events.clear}>Clear</Action>
      <Field for={events.search.inputs.concept} label="Search" />
      <Action id="search" event={events.search}>Search</Action>
      <Collection bind={state.lines} maxItems={10} label="Lines">
        {(l) => <Text>{l.concept}</Text>}
      </Collection>
    </View>
  ),
});
