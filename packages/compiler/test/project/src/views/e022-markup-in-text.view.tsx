// expect: LUXEL-E022 6:5
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

export default () => (
  <View title="Marcado" dataClass="internal">
    <Text id="t">{'<b>negrita</b>'}</Text>
  </View>
);
