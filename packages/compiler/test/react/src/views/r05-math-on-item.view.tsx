// expect: LUXEL-E016 6:5
// react: a line total computed in JSX (qty × price)
// alternative: server
import { Collection, Stack, Text, View } from '@luxel-framework/ui';
export default () => (<View title="Cart" dataClass="internal">
    <Collection bind="cart.items" itemKey="id" maxItems={20}>
      {(i) => <Stack><Text>{i.name}</Text><Text>{String(Number(i.qty) * Number(i.price))}</Text></Stack>}
    </Collection>
  </View>);
