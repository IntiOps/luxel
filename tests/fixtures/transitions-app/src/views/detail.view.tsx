import { Link, Stack, View } from '@luxel-framework/ui';

export default function Detail() {
  return (
    <View title="Detail" dataClass="public">
      <Stack className="panel" transitionName="hero">
        <Link to="index">Home</Link>
      </Stack>
    </View>
  );
}
