// expect: LUXEL-E054 6:22
// react: an environment variable read in the component
// alternative: server
import { Text, View } from '@luxel-framework/ui';
export default function Cart() {
  const api = String(process.env.API_URL ?? '');
  return (<View title="Cart" dataClass="internal"><Text id="api">{api}</Text></View>);
}
