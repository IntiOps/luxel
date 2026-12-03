import { Action, Collection, Stack, Text, View } from '@luxel-framework/ui';
import { Notice } from '../components/Notice';

export default function DevicePanel() {
  return (
    <View title="Panel de dispositivos" dataClass="internal" version="2.0.0" className="devices">
      <Stack as="section" className="card devices__card">
        <Text id="title" as="h1">Panel de dispositivos</Text>
        <Text bind="panel.summary" as="p" className="devices__summary" />
        <Collection bind="panel.devices" itemKey="id" label="Dispositivos" maxItems={30} className="devices__grid">
          {(device) => (
            <Action event="device.select" param={device.id} status="result" className="device">
              {device.label}
            </Action>
          )}
        </Collection>
        <Text bind="panel.selected" as="p" className="devices__selected" />
        <Action id="restart" event="device.restart" status="result" busyLabel="Reiniciando…" className="button" busyClassName="spinner">
          Reiniciar dispositivo
        </Action>
        <Notice id="result" />
      </Stack>
    </View>
  );
}
