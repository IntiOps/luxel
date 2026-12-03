// expect: LUXEL-E003 4:28
// react: read the session in the component (next-auth)
// alternative: policies
import { useSession } from 'next-auth/react';
import { Text, View } from '@luxel-framework/ui';
export default function Cart() {
  const session = useSession();
  return (<View title="Cart" dataClass="internal"><Text id="who">{String(session)}</Text></View>);
}
