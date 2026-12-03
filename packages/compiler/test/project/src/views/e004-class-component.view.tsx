// expect: LUXEL-E004 13:5
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

class Legacy {
  render() {
    return null;
  }
}

export default () => (
  <View title="Clase" dataClass="internal">
    {/* @ts-expect-error a class is not a component */}
    <Legacy />
  </View>
);
