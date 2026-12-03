// A static public page of the route-table fixture that declares no path: it keeps its id address,
// "/dom/status".
import { screen } from '@luxel-framework/server/screen';
import { Text, View } from '@luxel-framework/ui';
import { Nav } from '../nav.js';

const s = screen({ state: {} });

export default s.define({
  load: s.staticLoad(),
  view: () => (
    <View title="Status" dataClass="public" className="page">
      <Nav />
      <Text id="title" as="h1">Status</Text>
      <Text id="body" as="p">This screen declares no path: it keeps its id address.</Text>
    </View>
  ),
});
