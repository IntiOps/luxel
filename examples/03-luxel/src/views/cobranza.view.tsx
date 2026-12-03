import { Action, Bar, Chart, Collection, Row, Stack, Text, View } from '@luxel-framework/ui';
import { Notice } from '../components/Notice';

// "Cobranza" (Sprint 7): charts as a section, a scale and values. The 12 columns are a fixed
// template whose heights the server sends with their maximum (both from one PostgreSQL query); the
// SVG engine scales. The bars are a collection (1–10) with the top amount as every bar's scale. The
// browser computes nothing. Built in es and in en from the same contract view (H-I18N-BASE).
const MONTHS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Set', 'Oct', 'Nov', 'Dic'];

export default function Cobranza() {
  return (
    <View title="Cobranza" dataClass="internal" className="pilot">
      <Stack as="section" className="card sheet">
        <Text id="title" as="h1">Cobranza</Text>
        <Text bind="cobranza.summary" as="p" className="sheet__count" />
        <Collection bind="cobranza.periods" itemKey="id" maxItems={4} label="Periodo" className="pager">
          {(p) => (
            <Action event="cobranza.period" param={p.id} status="result" className="pager__page">
              {p.label}
            </Action>
          )}
        </Collection>
        <Chart scale="cobranza.max" columns="cobranza.months" label="Cobranza mensual" className="chart" columnClassName="chart__column" />
        <Row className="chart__labels">
          {MONTHS.map((m, i) => (
            <Text id={`m${i + 1}`} as="span">
              {m}
            </Text>
          ))}
        </Row>
        <Text bind="cobranza.total" label="Total del año" className="sheet__total" labelClassName="sheet__label" />
        <Row as="p" className="sheet__detail">
          <Text id="updated-label" as="span">Actualizado al</Text>
          <Text bind="cobranza.updated" as="span" />
        </Row>
        <Text id="top" as="h2">Agencias con mayor cobranza</Text>
        <Collection bind="cobranza.agencies" itemKey="id" maxItems={10} as="ul" label="Agencias con mayor cobranza" className="bars">
          {(a) => (
            <Stack as="li" className="bars__item">
              <Text as="span" className="bars__label">{a.name}</Text>
              <Bar value={a.amount} scale={a.scale} className="bars__track" barClassName="bars__bar" />
              <Text as="span" className="bars__value">{a.shown}</Text>
            </Stack>
          )}
        </Collection>
        <Notice id="result" />
      </Stack>
    </View>
  );
}
