import { Action, Text, View } from '@luxel-framework/ui';

export default () => (
  <View title="Hola" dataClass="public">
    <Text id="heading" as="h1">Hola</Text>
    <Text bind="greeting.text" as="p" />
    <Action id="wave" event="hello.wave">Saludar</Action>
  </View>
);
