// expect: LUXEL-E001 6:5
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

export default () => (
  <View title="Hover" dataClass="internal">
    <Text id="tip" onMouseEnter={() => undefined}>Pasa el ratón</Text>
  </View>
);
