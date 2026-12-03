// expect: LUXEL-E008 7:5
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

export default () => (
  <View title="Lista" dataClass="internal">
    {/* @ts-expect-error itemKey is required */}
    <Collection bind="panel.devices" maxItems={30}>
      {(device) => <Action event="device.select" param={device.id}>{device.label}</Action>}
    </Collection>
  </View>
);
