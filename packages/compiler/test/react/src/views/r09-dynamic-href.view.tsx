// expect: LUXEL-E016 6:5
// react: a link whose href is built from the item
// alternative: Action
import { Collection, View } from '@luxel-framework/ui';
export default () => (<View title="Cart" dataClass="internal">
    <Collection bind="cart.items" itemKey="id" maxItems={20}>
      {(i) => <a href={`/items/${i.id}`}>{i.name}</a>}
    </Collection>
  </View>);
