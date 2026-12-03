// expect: LUXEL-E029 7:5
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

export default () => (
  <View title="Lista" dataClass="internal">
    {/* @ts-expect-error maxItems is required */}
    <Collection bind="panel.devices" itemKey="id">
      {(device) => <Action event="device.select" param={device.id}>{device.label}</Action>}
    </Collection>
  </View>
);
