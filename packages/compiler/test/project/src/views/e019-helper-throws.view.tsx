// expect: LUXEL-E019 11:5
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

function Price({ cents }: { cents: number }) {
  if (cents < 0) throw new Error('negative price');
  return <Text id="price">{cents}</Text>;
}

export default () => (
  <View title="Precio" dataClass="internal">
    <Price cents={-1} />
  </View>
);
