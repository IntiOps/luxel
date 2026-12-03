// A static public page of the route-table fixture, served at "/pricing".
import { screen } from '@luxel-framework/server/screen';
import { Text, View } from '@luxel-framework/ui';
import { Nav } from '../nav.js';

const s = screen({ state: {} });

export default s.define({
  route: { path: '/pricing' },
  load: s.staticLoad(),
  view: () => (
    <View title="Pricing" dataClass="public" className="page">
      <Nav />
      <Text id="title" as="h1">Pricing</Text>
      <Text id="body" as="p">One plan. It costs nothing: this is a test fixture.</Text>
    </View>
  ),
});
