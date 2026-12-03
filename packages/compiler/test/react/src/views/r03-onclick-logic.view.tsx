// expect: LUXEL-E001 8:7
// react: onClick that updates state
// alternative: defineEvent
import { Action, View } from '@luxel-framework/ui';
export default function Cart() {
  let count = 0;
  return (<View title="Cart" dataClass="internal">
      <Action id="add" event="cart.add" onClick={() => { count += 1; }}>Add</Action>
    </View>);
}
