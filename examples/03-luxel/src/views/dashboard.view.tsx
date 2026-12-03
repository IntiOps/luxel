import { Action, Bar, Collection, Row, Stack, Text, View } from '@luxel-framework/ui';

// Scenario B (Sprint 8): the lab's dashboard, on the shared ledger stylesheet (the baselines'
// classes, examples/shared/ledger/ledger.css). KPIs, the five most recent movements and the month's
// spending by category (each column: its amount and the chart's scale, both from the server; the SVG
// engine draws the proportion). Every value comes from one PostgreSQL statement with its version.
// The hidden `refresh` action is pressed by the `poll` module every views.dashboard.pollMs; the
// server answers with only what changed since the page's version (nothing otherwise).
export default function Dashboard() {
  return (
    <View title="Panel" dataClass="internal" className="ledger">
      <Text id="title" as="h1">Panel</Text>
      <Text bind="dashboard.caption" as="p" className="ledger__caption" />
      <Row className="ledger-kpis">
        <Stack className="card ledger-kpi">
          <Text bind="dashboard.income" label="Ingresos del mes" className="ledger-kpi__value" labelClassName="ledger-kpi__label" />
        </Stack>
        <Stack className="card ledger-kpi">
          <Text bind="dashboard.spend" label="Gastos del mes" className="ledger-kpi__value" labelClassName="ledger-kpi__label" />
        </Stack>
        <Stack className="card ledger-kpi">
          <Text bind="dashboard.net" label="Saldo neto" className="ledger-kpi__value" labelClassName="ledger-kpi__label" />
        </Stack>
      </Row>
        <Stack as="section" className="card panel ledger-panel">
          <Text id="recent-title" as="h2" className="ledger__heading">Últimos movimientos</Text>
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
            <Collection bind="dashboard.recent" itemKey="id" maxItems={5} as="tbody" label="Últimos movimientos">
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
        </Stack>
        <Stack as="section" className="card panel ledger-panel">
          <Text id="chart-title" as="h2" className="ledger__heading">Gastos por categoría</Text>
          <Collection bind="dashboard.sections" itemKey="id" maxItems={7} as="ul" label="Gastos por categoría" className="ledger-bars">
            {(c) => (
              <Stack as="li" className="ledger-bar">
                <Text as="span" className="ledger-bar__value">{c.shown}</Text>
                <Bar value={c.amount} scale={c.scale} vertical className="ledger-bar__plot" barClassName="ledger-bar__fill" />
                <Text as="span" className="ledger-bar__label">{c.name}</Text>
              </Stack>
            )}
          </Collection>
        </Stack>
      <Action id="refresh" event="dashboard.refresh" poll>
        Actualizar
      </Action>
    </View>
  );
}
