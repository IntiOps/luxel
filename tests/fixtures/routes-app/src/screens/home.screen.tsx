// A static public page of the route-table fixture, served at "/".
import { screen } from '@luxel-framework/server/screen';
import { Text, View } from '@luxel-framework/ui';
import { Nav } from '../nav.js';

const s = screen({ state: {} });

export default s.define({
  route: { path: '/' },
  load: s.staticLoad(),
  view: () => (
    <View title="Home" dataClass="public" className="page">
      <Nav />
      <Text id="title" as="h1">Home</Text>
      <Text id="body" as="p">The home page of the fixture, at the root path.</Text>
    </View>
  ),
});
