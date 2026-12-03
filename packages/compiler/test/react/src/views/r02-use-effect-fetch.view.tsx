// expect: LUXEL-E003 4:27
// react: useEffect to load data after mount
// alternative: defineLoad
import { useEffect } from 'react';
import { Text, View } from '@luxel-framework/ui';
export default function Cart() {
  useEffect(() => {}, []);
  return (<View title="Cart" dataClass="internal"><Text bind="cart.summary" /></View>);
}
