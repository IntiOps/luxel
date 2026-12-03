import { Action, Collection, Field, Row, Select, Stack, Text, View } from '@luxel-framework/ui';

// Scenario C (Sprint 8): /transactions, 10 000 movements, on the shared ledger stylesheet. Search,
// category, sort, page and count are the server's (one PostgreSQL statement per answer, 50 rows at
// most); the category and the sort are values of closed lists. The pager's buttons send the form's
// current values with the page the server put in their key (examples/shared/ledger/SPEC.md).
export default function Transactions() {
  return (
    <View title="Movimientos" dataClass="internal" className="ledger">
      <Text id="title" as="h1">Movimientos</Text>
      <Stack as="section" className="card panel ledger-panel">
        <Row as="form" className="ledger-filters">
          <Stack className="filters__field">
            <Field name="q" label="Buscar" maxLength={40} autoComplete="off" placeholder="Buscar descripción o comercio" />
          </Stack>
          <Stack className="filters__field">
            <Select name="category" label="Categoría" options="transactions.categories" />
          </Stack>
          <Stack className="filters__field">
            <Select name="sort" label="Orden" options="transactions.sorts" />
          </Stack>
          <Action id="apply" event="transactions.apply" className="button">
            Aplicar
          </Action>
        </Row>
          <Text bind="transactions.summary" as="p" className="ledger__summary" />
          <Stack as="table" className="table ledger-table">
            <Stack as="thead">
              <Stack as="tr">
                <Text id="h-date" as="th">Fecha</Text>
                <Text id="h-description" as="th">Descripción</Text>
                <Text id="h-category" as="th">Categoría</Text>
                <Text id="h-amount" as="th" className="table__amount">Monto</Text>
                <Text id="h-status" as="th">Estado</Text>
              </Stack>
            </Stack>
            <Collection bind="transactions.rows" itemKey="id" maxItems={50} as="tbody" label="Movimientos">
              {(m) => (
                <Stack as="tr">
                  <Text as="td" className="table__date">{m.date}</Text>
                  <Text as="td">{m.description}</Text>
                  <Text as="td" className="table__muted">{m.category}</Text>
                  <Text as="td" state={m.flow} stateClasses={{ in: 'table__amount amount--in', out: 'table__amount amount--out' }}>
                    {m.amount}
                  </Text>
                  <Stack as="td">
                    <Text as="span" state={m.state} stateClasses={{ posted: 'badge badge--posted', pending: 'badge badge--pending' }}>
                      {m.status}
                    </Text>
                  </Stack>
                </Stack>
              )}
            </Collection>
          </Stack>
          <Collection bind="transactions.pager" itemKey="id" maxItems={2} label="Páginas" className="ledger-pager">
            {(p) => (
              <Action event="transactions.page" param={p.id} fields={['q', 'category', 'sort']} className="button button--ghost">
                {p.label}
              </Action>
            )}
          </Collection>
      </Stack>
    </View>
  );
}
