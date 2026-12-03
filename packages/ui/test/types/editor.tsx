// What the editor flags, as with React: every line below marked @ts-expect-error MUST be a type
// error (TypeScript fails on an unused @ts-expect-error), and the rest MUST type-check.
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

export const ok = (
  <View title="Bien" dataClass="internal" className="page">
    <Stack as="form" className="form">
      <Field name="amount" label="Monto" type="decimal" maxLength={16} required />
      <Action id="pay" event="transfer.submit" status="result" onSuccess={{ clear: ['amount'], focus: 'amount' }}>
        Pagar
      </Action>
    </Stack>
    <Collection bind="panel.devices" itemKey="id" maxItems={30}>
      {(device) => <Action event="device.select" param={device.id}>{device.label}</Action>}
    </Collection>
    <Row as="p">
      <Text bind="account.balance" label="Saldo" />
    </Row>
    <Status id="result" />
  </View>
);

export const mistakes = [
  // @ts-expect-error event handlers do not exist: logic runs on the server
  <Action id="a" event="x.y" onClick={() => 1}>A</Action>,
  // @ts-expect-error no intrinsic HTML elements
  <div className="x" />,
  // @ts-expect-error no inline styles: className and a stylesheet
  <Text id="t" style={{ color: 'red' }}>T</Text>,
  // @ts-expect-error Field types are text, decimal and password
  <Field name="mail" label="Correo" type="email" />,
  // @ts-expect-error dataClass is required: a security decision
  <View title="Sin clase" />,
  // @ts-expect-error Text renders as h1, h2, p, span or strong
  <Text id="t" as="button">T</Text>,
  // @ts-expect-error a collection declares its limit
  <Collection bind="p.d" itemKey="id">{(d) => <Action event="d.s">{d.label}</Action>}</Collection>,
  // @ts-expect-error a collection declares its key
  <Collection bind="p.d" maxItems={3}>{(d) => <Action event="d.s">{d.label}</Action>}</Collection>,
  // @ts-expect-error an Action needs its event
  <Action id="b">B</Action>,
  // @ts-expect-error autocomplete values are a closed list
  <Field name="n" label="N" autoComplete="email" />,
];
