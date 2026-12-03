// A static public page of the route-table fixture, on a nested path: "/docs/getting-started".
import { screen } from '@luxel-framework/server/screen';
import { Text, View } from '@luxel-framework/ui';
import { Nav } from '../nav.js';

const s = screen({ state: {} });

export default s.define({
  route: { path: '/docs/getting-started' },
  load: s.staticLoad(),
  view: () => (
    <View title="Getting started" dataClass="public" className="page">
      <Nav />
      <Text id="title" as="h1">Getting started</Text>
      <Text id="body" as="p">A page on a nested path. Its links are absolute paths of the route table.</Text>
    </View>
  ),
});
