// expect: LUXEL-E016 6:5
// react: money formatted in JSX (cents / 100, toFixed)
// alternative: money
import { Collection, Text, View } from '@luxel-framework/ui';
export default () => (<View title="Cart" dataClass="internal">
    <Collection bind="cart.items" itemKey="id" maxItems={20}>
      {(i) => <Text>{(Number(i.price) / 100).toFixed(2)}</Text>}
    </Collection>
  </View>);
