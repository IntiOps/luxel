// expect: LUXEL-E066 8:7
import { Action, Field, Logout, Stack, Status, View } from '@luxel-framework/ui';

export default () => (
  <View title="Salir" dataClass="internal">
    <Stack as="form">
      <Field name="recipient" label="Destinatario" />
      <Logout to="features">Salir</Logout>
      <Action id="go" event="transfer.submit" status="result">Pagar</Action>
    </Stack>
    <Status id="result" />
  </View>
);
