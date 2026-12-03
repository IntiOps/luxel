// expect: LUXEL-E016 6:5
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

export default () => (
  <View title="Lista" dataClass="internal">
    <Collection bind="panel.devices" itemKey="id" maxItems={30}>
      {(device) => <Action event="device.select" param={device.id}>{`${device.label} →`}</Action>}
    </Collection>
  </View>
);
