// expect: LUXEL-E003 4:27
// react: navigate with useRouter (Next.js)
// alternative: navigate
import { useRouter } from 'next/navigation';
import { Text, View } from '@luxel-framework/ui';
export default function Cart() {
  const router = useRouter();
  return (<View title="Cart" dataClass="internal"><Text id="t">{String(router)}</Text></View>);
}
