// expect: LUXEL-E001 7:7
// react: a controlled input with onChange
// alternative: Field
import { Action, Field, Stack, View } from '@luxel-framework/ui';
export default function Cart() {
  return (<View title="Cart" dataClass="internal"><Stack as="form">
      <Field name="name" label="Name" onChange={(e: unknown) => e} />
      <Action id="add" event="cart.add">Add</Action>
    </Stack></View>);
}
