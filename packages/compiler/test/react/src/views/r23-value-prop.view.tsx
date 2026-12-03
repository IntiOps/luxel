// expect: LUXEL-E010 6:7
// react: an input's value set from a variable
// alternative: defineLoad
import { Action, Field, Stack, View } from '@luxel-framework/ui';
export default () => (<View title="Cart" dataClass="internal"><Stack as="form">
      <Field name="name" label="Name" value="Ada" />
      <Action id="add" event="cart.add">Add</Action>
    </Stack></View>);
