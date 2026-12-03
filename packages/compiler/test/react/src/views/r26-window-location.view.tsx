// expect: LUXEL-E053 6:23
// react: read the URL from window.location
// alternative: server
import { Text, View } from '@luxel-framework/ui';
export default function Cart() {
  const here = String(window.location.pathname);
  return (<View title="Cart" dataClass="internal"><Text id="t">{here}</Text></View>);
}
