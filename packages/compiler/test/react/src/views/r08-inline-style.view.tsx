// expect: LUXEL-E010 6:5
// react: an inline style object
// alternative: className
import { Text, View } from '@luxel-framework/ui';
export default () => (<View title="Cart" dataClass="internal">
    <Text id="title" as="h1" style={{ color: 'red' }}>Cart</Text>
  </View>);
