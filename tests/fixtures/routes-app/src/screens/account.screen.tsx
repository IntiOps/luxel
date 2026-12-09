// A private screen of the route-table fixture, served at "/account": a clean path changes the
// address, not who may load the screen.
import { allow, screen, text } from '@luxel-framework/server/screen';
import { Action, Link, Status, Text, View } from '@luxel-framework/ui';
import login from './login.screen.js';

const USER = ['user'];
const s = screen({ state: { who: text() } });

export default s.define({
  route: { path: '/account', loginView: login },
  subject: 'none', // Sign-out ends the authenticated request session.
  lockScope: 'user',
  load: s.load(allow(USER), async (ctx) => ctx.snapshot(1, { who: `Signed in as ${ctx.session.userId}` })),
  events: {
    signOut: s.event({ policy: allow(USER), target: 'own' }, async (_input, ctx) => ctx.signOut().navigate(login)),
  },
  view: ({ state, events }) => (
    <View title="Account" dataClass="internal" className="page">
      <Link to="home" className="nav-link">Home</Link>
      <Link to="reports" className="nav-link">Reports</Link>
      <Text id="title" as="h1">Account</Text>
      <Text id="who" bind={state.who} as="p" />
      <Action id="out" event={events.signOut} status="result" className="button">Sign out</Action>
      <Status id="result" errorClassName="notice" />
    </View>
  ),
});
