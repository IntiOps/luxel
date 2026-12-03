// expect: LUXEL-E052 6:8
// react: fetch the data inside the component
// alternative: defineLoad
import { Text, View } from '@luxel-framework/ui';
export default function Cart() {
  void fetch('/api/cart');
  return (<View title="Cart" dataClass="internal"><Text bind="cart.summary" /></View>);
}
