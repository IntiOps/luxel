// expect: LUXEL-E010 6:5
// react: dangerouslySetInnerHTML for formatted text
// alternative: text
import { Text, View } from '@luxel-framework/ui';
export default () => (<View title="Cart" dataClass="internal">
    <Text id="note" dangerouslySetInnerHTML={{ __html: '<b>Hi</b>' }} />
  </View>);
