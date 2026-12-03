// expect: LUXEL-E053 6:24
// react: read a preference from localStorage
// alternative: server
import { Text, View } from '@luxel-framework/ui';
export default function Cart() {
  const theme = String(localStorage.getItem('theme'));
  return (<View title="Cart" dataClass="internal"><Text id="t">{theme}</Text></View>);
}
