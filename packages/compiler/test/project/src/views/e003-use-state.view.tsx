// expect: LUXEL-E003 3:26
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';
import { useState } from 'react';

export default function Counter() {
  const [count] = useState(0);
  return (
    <View title="Contador" dataClass="internal">
      <Text id="count">{count}</Text>
    </View>
  );
}
