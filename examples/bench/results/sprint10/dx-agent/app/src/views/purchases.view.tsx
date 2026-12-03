import { Action, Chart, Collection, Row, Stack, Status, Text, View } from '@aegis/ui';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Monthly purchases: the server sends the 12 totals (integer cents), the scale and the formatted
// amounts. Switching the year is a server event; the browser computes nothing.
export default function Purchases() {
  return (
    <View title="Purchases" dataClass="internal" className="page">
      <Row as="header" className="topbar">
        <Text bind="purchases.title" as="h1" />
        <Collection bind="purchases.years" itemKey="id" maxItems={2} label="Year" className="pager">
          {(y) => (
            <Action event="purchases.year" param={y.id} status="result" className="pager__page">
              {y.label}
            </Action>
          )}
        </Collection>
      </Row>
      <Status id="result" errorClassName="notice notice--error" successClassName="notice notice--success" />
      <Stack as="section" className="card">
        <Chart scale="purchases.max" columns="purchases.months" label="Monthly purchases" className="chart" columnClassName="chart__column" />
        <Row className="chart__labels">
          {MONTHS.map((m, i) => (
            <Text id={`m${i + 1}`} as="span">{m}</Text>
          ))}
        </Row>
      </Stack>
      <Stack as="section" className="card">
        <Text id="values-title" as="h2">Monthly values</Text>
        <Collection bind="purchases.rows" itemKey="id" maxItems={12} as="ul" label="Monthly purchases" className="values">
          {(r) => <Text as="li">{r.line}</Text>}
        </Collection>
        <Text bind="purchases.total" label="Total" labelClassName="total__label" className="total__value" />
      </Stack>
    </View>
  );
}
