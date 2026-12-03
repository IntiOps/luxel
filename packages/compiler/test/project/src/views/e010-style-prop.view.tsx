// expect: LUXEL-E010 7:5
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

export default () => (
  <View title="Estilo" dataClass="internal">
    {/* @ts-expect-error style is not a prop */}
    <Text id="t" style={{ color: 'red' }}>Rojo</Text>
  </View>
);
