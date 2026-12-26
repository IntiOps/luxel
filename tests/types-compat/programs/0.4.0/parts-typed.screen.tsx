// A consumer program written for 0.4.0: a load in parts whose values are built outside the handler and annotated
// with the screen's `types.complete`, which in 0.4.0 admitted a function for a pending part.
// 0.4.1 made `types.complete` the settled state again (CHANGELOG 0.4.1, "Behaviour to review"): this program is
// the recorded, accepted break (tests/types-compat/expected-errors.json). FROZEN: never edited.
import { allow, money, screen, text } from '@luxel-framework/server/screen';
import { Text, View } from '@luxel-framework/ui';

const s = screen({
  state: { title: text(), total: money() },
  messages: {},
});

const slowTotal = async (): Promise<number> => 1250;

function parts(): typeof s.types.complete {
  return { title: 'Orders', total: () => slowTotal() };
}

export default s.define({
  route: { path: '/totals' },
  load: s.load(allow(['user']), async (ctx) => ctx.snapshot(1, parts())),
  events: {},
  view: ({ state }) => (
    <View title="Totals" dataClass="internal">
      <Text bind={state.title} />
      <Text bind={state.total} />
    </View>
  ),
});
