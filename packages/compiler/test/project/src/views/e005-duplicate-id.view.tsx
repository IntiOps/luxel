// expect: LUXEL-E005 7:5
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

export default () => (
  <View title="Duplicado" dataClass="internal">
    <Text id="title" as="h1">Uno</Text>
    <Text id="title" as="h2">Dos</Text>
  </View>
);
