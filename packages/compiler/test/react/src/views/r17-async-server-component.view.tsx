// expect: LUXEL-E025 5:1
// react: an async server component that awaits its data
// alternative: defineLoad
import { Text, View } from '@luxel-framework/ui';
export default async function Cart() {
  const data = await Promise.resolve({ summary: '3 items' });
  return (<View title="Cart" dataClass="internal"><Text id="s">{data.summary}</Text></View>);
}
