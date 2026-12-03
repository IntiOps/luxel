// expect: LUXEL-E012 6:3
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

export default () => (
  // @ts-expect-error dataClass is required
  <View title="Sin clase">
    <Text id="t">Hola</Text>
  </View>
);
