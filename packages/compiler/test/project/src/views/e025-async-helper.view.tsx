// expect: LUXEL-E025 11:5
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

async function Remote() {
  return <Text id="t">Remoto</Text>;
}

export default () => (
  <View title="Async" dataClass="internal">
    {/* @ts-expect-error async components are not components */}
    <Remote />
  </View>
);
