// expect: LUXEL-E013 6:5
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

export default () => (
  <View title="Estado" dataClass="internal">
    <Action id="go" event="transfer.submit" status="resultado">Pagar</Action>
    <Status id="result" />
  </View>
);
