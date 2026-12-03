// expect: LUXEL-E026 7:30
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

export default function Clock() {
  return (
    <View title="Reloj" dataClass="internal">
      <Text id="now">{String(Math.random())}</Text>
    </View>
  );
}
