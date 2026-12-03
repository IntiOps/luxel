import { Action, Field, Row, Stack, Text, View } from '@luxel-framework/ui';
import { Notice } from '../components/Notice';

export default function SecureTransfer() {
  return (
    <View title="Transferencia Segura" dataClass="confidential" className="scenario-a">
      <Stack as="section" className="card transfer">
        <Stack as="header" className="transfer__header">
          <Text id="title" as="h1">Transferencia Segura</Text>
          <Row as="p" className="balance">
            <Text bind="account.balance" label="Saldo disponible" className="balance__value" labelClassName="balance__label" />
          </Row>
        </Stack>
        <Stack as="form" className="form">
          <Field name="recipient" label="Destinatario" maxLength={80} required autoComplete="off" />
          <Field name="amount" label="Monto" type="decimal" maxLength={16} required autoComplete="off" placeholder="0.00" />
          <Action
            id="authorize"
            event="transfer.submit"
            status="result"
            busyLabel="Autorizando…"
            onSuccess={{ clear: ['recipient', 'amount'] }}
            className="button"
            busyClassName="spinner"
          >
            Autorizar Pago
          </Action>
        </Stack>
        <Notice id="result" />
      </Stack>
    </View>
  );
}
