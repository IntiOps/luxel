import { Action, Field, Link, Stack, View } from '@luxel-framework/ui';

export default function Index() {
  return (
    <View title="Home" dataClass="public">
      <Stack as="form" className="panel" transitionName="hero">
        <Field name="query" label="Query" />
        <Action id="submit" event="form.submit">Submit</Action>
      </Stack>
      <Link to="detail">Detail</Link>
    </View>
  );
}
