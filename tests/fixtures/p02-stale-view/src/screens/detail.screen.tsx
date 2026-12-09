// The checked write sends the one rendered record key from this detail screen.
import { allow, collection, ref, screen, text } from '@luxel-framework/server/screen';
import { Action, Collection, Stack, Status, Text, View } from '@luxel-framework/ui';
import { actionItems, mark, resolveSelection, selected, version } from '../../server/p02.mjs';
import login from './login.screen.js';

const USER = ['user'];
const s = screen({
  state: { name: text(), rows: collection({ key: 'id', fields: { label: text() } }) },
  messages: { marked: 'Marked {0}.' },
});

export default s.define({
  route: { path: '/detail', loginView: login },
  subject: { kind: 'pick', resolve: resolveSelection },
  lockScope: 'user',
  load: s.load(allow(USER), async (ctx) => ctx.snapshot(version(ctx.session.userId), {
    name: selected(ctx.session.userId)?.name ?? 'none',
    rows: actionItems(ctx.session.userId),
  })),
  events: {
    mark: s.event({ policy: allow(USER), target: 'subject', param: ref('pick') }, async (_input, ctx) => {
      const userId = ctx.session.userId;
      const contact = mark(userId, ctx.target ?? ctx.param);
      if (!contact) return ctx.reject('NOT_FOUND', 'No selection.');
      return ctx.update({ name: contact.name, rows: actionItems(userId) }).success(ctx.message.marked(contact.name)).navigate('detail').version(version(userId));
    }),
    look: s.event({ policy: allow(USER, { effect: 'read' }) }, async (_input, ctx) => ctx.update({
      name: selected(ctx.session.userId)?.name ?? 'none',
      rows: actionItems(ctx.session.userId),
    })),
    signOut: s.event({ policy: allow(USER), target: 'own' }, async (_input, ctx) => ctx.signOut().navigate(login)),
  },
  view: ({ state, events }) => (
    <View title="Contact" dataClass="internal">
      <Stack as="section">
        <Text bind={state.name} as="p" />
        <Collection bind={state.rows} maxItems={1} label="Selected contact">
          {(contact) => <Action event={events.mark} param={contact.id} status="result">{contact.label}</Action>}
        </Collection>
        <Action id="look" event={events.look}>Look</Action>
        <Action id="leave" event={events.signOut} status="result">Sign out</Action>
        <Status id="result" />
      </Stack>
    </View>
  ),
});
