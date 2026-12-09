// P0.2 fixture: the list. `open` stores the selection for the session and goes to the detail (the fixture's pattern).
import { allow, collection, ref, screen, text } from '@luxel-framework/server/screen';
import { Action, Collection, Stack, Status, Text, View } from '@luxel-framework/ui';
import { choose, list, pickVersion } from '../../server/p02.mjs';
import detail from './detail.screen.js';
import login from './login.screen.js';

const USER = ['user'];
const s = screen({ state: { rows: collection({ key: 'id', fields: { name: text() } }) } });

export default s.define({
  route: { path: '/pick', loginView: login },
  subject: 'none', // A pick names its absolute destination.
  lockScope: 'user',
  load: s.load(allow(USER), async (ctx) => ctx.snapshot(pickVersion(ctx.session.userId), { rows: list(ctx.session.userId).map((c: { id: string; name: string }) => ({ id: c.id, name: c.name })) })),
  events: {
    open: s.event({ policy: allow(USER), target: 'select', param: ref('pick') }, async (_input, ctx) => {
      return ctx.navigate(detail).version(choose(ctx.session.userId, ctx.param));
    }),
  },
  view: ({ state, events }) => (
    <View title="Pick" dataClass="internal" className="page">
      <Stack as="section" className="card">
        <Collection bind={state.rows} maxItems={10} label="Contacts">
          {(c) => (
            <Stack>
              <Text>{c.name}</Text>
              <Action event={events.open} param={c.id} status="result" className="button">Open</Action>
            </Stack>
          )}
        </Collection>
        <Status id="result" />
      </Stack>
    </View>
  ),
});
