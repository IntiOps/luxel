// expect: LUXEL-E001 6:5
// react: onSubmit on the form
// alternative: Action
import { Action, Field, Stack, View } from '@luxel-framework/ui';
export default () => (<View title="Cart" dataClass="internal">
    <Stack as="form" onSubmit={() => undefined}>
      <Field name="name" label="Name" />
      <Action id="add" event="cart.add">Add</Action>
    </Stack>
  </View>);
