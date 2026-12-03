// expect: LUXEL-E016 6:5
// react: map with logic (render only the active items)
// alternative: server
import { Collection, Text, View } from '@luxel-framework/ui';
export default () => (<View title="Cart" dataClass="internal">
    <Collection bind="cart.items" itemKey="id" maxItems={20}>
      {(i) => (String(i.active) === 'on' ? <Text>{i.name}</Text> : null)}
    </Collection>
  </View>);
