// expect: LUXEL-E003 3:10
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';
import { useEffect } from '@luxel-framework/ui';

export default function V() {
  useEffect(() => undefined, []);
  return <View title="Efecto" dataClass="internal" />;
}
