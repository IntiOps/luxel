import { Action, Collection, Field, Row, Select, Stack, Text, View } from '@luxel-framework/ui';
import { Notice } from '../components/Notice';

// "Guía de remisión" (Sprint 7, inspired by the pilot application guias/nueva). Every value shown is the
// server's: the agency options (searched on the server), each line's amount and the total
// (computed by PostgreSQL). A line is recalculated when one of its fields is left or its product
// changes, never per keystroke. The submit sends every line; it is idempotent.
export default function Guide() {
  return (
    <View title="Guía de remisión" dataClass="internal" className="pilot">
      <Stack as="section" className="card sheet">
        <Text id="title" as="h1">Guía de remisión</Text>
        <Stack className="sheet__header">
          <Row className="sheet__search sheet__field">
            <Field name="agencyq" label="Buscar agencia" maxLength={40} autoComplete="off" placeholder="Código o nombre" />
            <Action id="search" event="guide.agency-search" fields={['agencyq']} status="result" className="button button--ghost">
              Buscar
            </Action>
          </Row>
          <Stack className="sheet__field">
            <Select name="agency" label="Agencia" options="guide.agencies" required />
          </Stack>
          <Stack className="sheet__field">
            <Field name="date" label="Fecha de emisión" type="date" required />
          </Stack>
        </Stack>
        <Stack as="table" className="table">
          <Stack as="thead">
            <Stack as="tr">
              <Text id="h-product" as="th">Producto</Text>
              <Text id="h-qty" as="th">Cantidad</Text>
              <Text id="h-amount" as="th">Importe</Text>
              <Text id="h-action" as="th">Línea</Text>
            </Stack>
          </Stack>
          <Collection bind="guide.lines" itemKey="id" maxItems={50} as="tbody" label="Líneas" changeEvent="guide.line-change" changeStatus="result">
            {(line) => (
              <Stack as="tr">
                <Stack as="td">
                  {/* Not required per event: a new line has no product yet; the submit checks every line. */}
                  <Select name="product" label="Producto" options="guide.products" />
                </Stack>
                <Stack as="td">
                  <Field name="qty" label="Cantidad" type="integer" min={1} max={9999} maxLength={4} className="sheet__qty" />
                </Stack>
                <Text as="td" className="table__amount">{line.amount}</Text>
                <Stack as="td">
                  <Action event="guide.line-remove" param={line.id} fields={['lines']} status="result" className="button button--ghost">
                    Quitar
                  </Action>
                </Stack>
              </Stack>
            )}
          </Collection>
        </Stack>
        <Row className="sheet__footer">
          <Action id="add" event="guide.line-add" fields={['lines']} status="result" className="button button--ghost">
            Agregar línea
          </Action>
          <Text bind="guide.count" as="span" className="sheet__count" />
          <Text bind="guide.total" label="Total" className="sheet__total" labelClassName="sheet__label" />
        </Row>
        <Action id="submit" event="guide.submit" fields={['agency', 'date', 'lines']} status="result" busyLabel="Enviando…" className="button" busyClassName="spinner">
          Enviar guía
        </Action>
        <Notice id="result" />
      </Stack>
    </View>
  );
}
