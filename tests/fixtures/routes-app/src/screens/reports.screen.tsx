// A screen only the role "admin" may load, on a nested path of the route-table fixture.
import { allow, screen, text } from '@luxel-framework/server/screen';
import { Link, Text, View } from '@luxel-framework/ui';
import login from './login.screen.js';

const s = screen({ state: { total: text() } });

export default s.define({
  route: { path: '/admin/reports', loginView: login },
  load: s.load(allow(['admin']), async (ctx) => ctx.snapshot(1, { total: 'ADMIN-ONLY-REPORT-TOTAL' })),
  view: ({ state }) => (
    <View title="Reports" dataClass="internal" className="page">
      <Link to="account" className="nav-link">Account</Link>
      <Text id="title" as="h1">Reports</Text>
      <Text id="total" bind={state.total} as="p" />
    </View>
  ),
});
