// expect: LUXEL-E001 8:7
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

export default function V() {
  const pay = () => console.log('pay');
  return (
    <View title="Pago" dataClass="internal">
      <Action id="pay" event="transfer.submit" onClick={pay}>Pagar</Action>
    </View>
  );
}
