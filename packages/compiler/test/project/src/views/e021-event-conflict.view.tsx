// expect: LUXEL-E021 10:5
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

export default () => (
  <View title="Conflicto" dataClass="internal">
    <Stack as="form">
      <Field name="amount" label="Monto" type="decimal" />
      <Action id="pay" event="transfer.submit">Pagar</Action>
    </Stack>
    <Action id="again" event="transfer.submit">Repetir</Action>
  </View>
);
