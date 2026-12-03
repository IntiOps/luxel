// expect: LUXEL-E006 6:5
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

export default () => (
  <View title="Saldo" dataClass="confidential">
    <Text bind="account.balanse" label="Saldo" />
  </View>
);
