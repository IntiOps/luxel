// A valid view using what a React developer expects at build time: imports, constants, a helper
// component, .map() over static data, fragments and conditional rendering.
import { Action, type LuxelNode, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';
import { FIELDS, SHOW_HINT } from '../lib/fields';

const TITLE = 'Funciones';

function Section({ id, title, children }: { id: string; title: string; children?: LuxelNode }) {
  return (
    <Stack as="section" className="card">
      <Text id={id} as="h2">{title}</Text>
      {children}
    </Stack>
  );
}

export default function Features() {
  return (
    <View title={TITLE} dataClass="internal">
      <Section id="money" title="Saldo">
        <Row as="p" className="balance">
          <Text bind="account.balance" label="Saldo disponible" />
        </Row>
      </Section>
      <Stack as="form" className="form">
        {FIELDS.map((f) => (
          <Field key={f.name} name={f.name} label={f.label} maxLength={f.maxLength} {...(f.type ? { type: f.type } : {})} required />
        ))}
        <Action id="pay" event="transfer.submit" status="result" onSuccess={{ clear: FIELDS.map((f) => f.name), focus: 'recipient' }}>
          Pagar
        </Action>
      </Stack>
      <>
        <Collection bind="panel.devices" itemKey="id" maxItems={12} label="Dispositivos">
          {(device) => (
            <Action event="device.select" param={device.id} status="result">
              {device.label}
            </Action>
          )}
        </Collection>
        {SHOW_HINT && <Text id="hint">Pista</Text>}
        {!SHOW_HINT && <Text id="never">Nunca</Text>}
      </>
      <Status id="result" errorClassName="notice notice--error" />
    </View>
  );
}
