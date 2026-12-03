// expect: LUXEL-E010 6:7
// react: a ref to focus an input
// alternative: onSuccess
import { Action, Field, Stack, View } from '@luxel-framework/ui';
export default () => (<View title="Cart" dataClass="internal"><Stack as="form">
      <Field name="name" label="Name" ref={null} />
      <Action id="add" event="cart.add">Add</Action>
    </Stack></View>);
