import { Action, Collection, Field, Row, Stack, Text, View } from '@luxel-framework/ui';
import { Notice } from '../components/Notice';

// Sprint 9 (ADR-043, H-TOMBSTONE): the latest movements, each with two actions. "Anular" keeps the
// movement as a tombstone; "Corregir" books it again with the amount typed above (the server
// annuls the old one). Every answer brings the list to what it is now from what the page showed at
// its version: no page shows an annulled movement, an old amount or a mixed state.
export default function Corrections() {
  return (
    <View title="Correcciones" dataClass="internal" className="ledger">
      <Text id="title" as="h1">Correcciones</Text>
      <Stack as="section" className="card panel ledger-panel">
        <Row className="ledger-filters">
          <Stack className="filters__field">
            <Field name="amount" label="Monto corregido" maxLength={12} autoComplete="off" placeholder="0.00" />
          </Stack>
        </Row>
        <Text bind="corrections.summary" as="p" className="ledger__summary" />
        <Stack as="table" className="table ledger-table">
          <Stack as="thead">
            <Stack as="tr">
              <Text id="h-date" as="th">Fecha</Text>
              <Text id="h-description" as="th">Descripción</Text>
              <Text id="h-category" as="th">Categoría</Text>
              <Text id="h-amount" as="th" className="table__amount">Monto</Text>
              <Text id="h-actions" as="th">Acciones</Text>
            </Stack>
          </Stack>
          <Collection bind="corrections.rows" itemKey="id" maxItems={10} as="tbody" label="Movimientos">
            {(m) => (
              <Stack as="tr">
                <Text as="td" className="table__date">{m.date}</Text>
                <Text as="td">{m.description}</Text>
                <Text as="td" className="table__muted">{m.category}</Text>
                <Text as="td" state={m.flow} stateClasses={{ in: 'table__amount amount--in', out: 'table__amount amount--out' }}>
                  {m.amount}
                </Text>
                <Stack as="td">
                  <Action event="movement.void" param={m.id} status="result" className="button button--ghost">
                    Anular
                  </Action>
                  <Action event="movement.correct" param={m.id} fields={['amount']} status="result" className="button button--ghost">
                    Corregir
                  </Action>
                </Stack>
              </Stack>
            )}
          </Collection>
        </Stack>
        <Notice id="result" />
      </Stack>
    </View>
  );
}
