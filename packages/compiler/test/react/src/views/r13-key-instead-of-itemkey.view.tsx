// expect: LUXEL-E008 6:5
// react: key on the mapped child instead of itemKey
// alternative: itemKey
import { Collection, Text, View } from '@luxel-framework/ui';
export default () => (<View title="Cart" dataClass="internal">
    <Collection bind="cart.items" maxItems={20}>
      {(i) => <Text>{i.name}</Text>}
    </Collection>
  </View>);
