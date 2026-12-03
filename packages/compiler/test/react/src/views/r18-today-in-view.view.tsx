// expect: LUXEL-E026 6:23
// react: today's date computed in the component
// alternative: server
import { Text, View } from '@luxel-framework/ui';
export default () => (<View title="Cart" dataClass="internal">
    <Text id="today">{new Date().toISOString()}</Text>
  </View>);
