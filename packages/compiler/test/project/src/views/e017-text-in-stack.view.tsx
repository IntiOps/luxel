// expect: LUXEL-E017 6:5
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

export default () => (
  <View title="Texto suelto" dataClass="internal">
    <Stack className="card">Hola sin Text</Stack>
  </View>
);
