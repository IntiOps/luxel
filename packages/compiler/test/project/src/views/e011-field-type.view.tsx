// expect: LUXEL-E011 8:7
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

export default () => (
  <View title="Campo" dataClass="internal">
    <Stack as="form">
      {/* @ts-expect-error "email" is not a field type */}
      <Field name="mail" label="Correo" type="email" />
    </Stack>
  </View>
);
