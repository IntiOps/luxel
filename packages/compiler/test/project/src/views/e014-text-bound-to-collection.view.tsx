// expect: LUXEL-E014 6:5
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

export default () => (
  <View title="Lista" dataClass="internal">
    <Text bind="panel.devices" />
  </View>
);
