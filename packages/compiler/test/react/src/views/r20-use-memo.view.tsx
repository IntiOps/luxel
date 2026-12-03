// expect: LUXEL-E003 4:25
// react: useMemo for a derived total
// alternative: defineLoad
import { useMemo } from 'react';
import { Text, View } from '@luxel-framework/ui';
export default function Cart() {
  const total = useMemo(() => 1 + 1, []);
  return (<View title="Cart" dataClass="internal"><Text id="t">{String(total)}</Text></View>);
}
