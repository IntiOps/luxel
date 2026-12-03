// expect: LUXEL-E003 4:30
// react: a counter in component state
// alternative: bind
import { Action, Text, View, useState } from '@luxel-framework/ui';
export default function Cart() {
  const [count, setCount] = useState(0);
  return (<View title="Cart" dataClass="internal"><Text id="n">{String(count)}</Text><Action id="add" event="cart.add">Add</Action></View>);
}
