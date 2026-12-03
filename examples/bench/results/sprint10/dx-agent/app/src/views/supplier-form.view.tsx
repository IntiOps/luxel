import { Action, Field, Stack, Status, Text, View } from '@aegis/ui';

// Supplier registration: the browser only sends what was typed; server/events.ts validates it.
export default function SupplierForm() {
  return (
    <View title="Register a supplier" dataClass="internal" className="page">
      <Text id="title" as="h1">Register a supplier</Text>
      <Stack as="section" className="card">
        <Stack as="form" className="form">
          <Field name="name" label="Name" maxLength={120} autoComplete="off" />
          <Field name="taxid" label="Tax ID" maxLength={20} autoComplete="off" />
          <Field name="email" label="Email" maxLength={254} autoComplete="off" />
          <Field name="credit" label="Credit limit" type="decimal" maxLength={16} placeholder="1500.50" autoComplete="off" />
          <Action id="register" event="supplier.register" status="result" busyLabel="Registering…"
                  onSuccess={{ clear: ['name', 'taxid', 'email', 'credit'], focus: 'name' }} className="button">
            Register
          </Action>
        </Stack>
        <Status id="result" errorClassName="notice notice--error" successClassName="notice notice--success" />
      </Stack>
    </View>
  );
}
