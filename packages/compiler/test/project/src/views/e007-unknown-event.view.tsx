// expect: LUXEL-E007 6:5
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

export default () => (
  <View title="Evento" dataClass="internal">
    <Action id="go" event="transfer.sumbit">Pagar</Action>
  </View>
);
