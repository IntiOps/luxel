// expect: LUXEL-E028 7:15
// react: a className chosen from the item's data
// alternative: stateClasses
import { Collection, Text, View } from '@luxel-framework/ui';
export default () => (<View title="Cart" dataClass="internal">
    <Collection bind="cart.items" itemKey="id" maxItems={20}>
      {(i) => <Text className={i.active}>{i.name}</Text>}
    </Collection>
  </View>);
