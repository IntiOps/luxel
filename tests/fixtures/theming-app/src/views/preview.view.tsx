import { Text, View } from '@luxel-framework/ui';

export default function Preview() {
  return (
    <View title="Theme preview" dataClass="public">
      <Text id="title" as="h1" className="theme-card">Theme preview</Text>
    </View>
  );
}
