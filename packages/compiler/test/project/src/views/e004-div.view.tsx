// expect: LUXEL-E004 6:5
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

export default () => (
  <View title="Div" dataClass="internal">
    <div className="card">
      <Text id="t">Hola</Text>
    </div>
  </View>
);
