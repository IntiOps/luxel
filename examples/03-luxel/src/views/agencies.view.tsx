import { Action, Collection, Field, Row, Stack, Text, View } from '@luxel-framework/ui';
import { Notice } from '../components/Notice';

// "Agencias" (Sprint 7): a table searched and paginated on the server (page size 10), with three
// actions per row, each an event of the contract with the row key as its parameter. The badge is
// an enumerated attribute: the server sends the state, the template declares its classes.
export default function Agencies() {
  return (
    <View title="Agencias" dataClass="internal" className="pilot">
      <Stack as="section" className="card sheet">
        <Text id="title" as="h1">Agencias</Text>
        <Row className="sheet__search">
          <Field name="q" label="Buscar" maxLength={40} autoComplete="off" placeholder="Código, nombre o ciudad" />
          <Action id="search" event="agencies.search" fields={['q']} status="result" className="button button--ghost">
            Buscar
          </Action>
        </Row>
        <Text bind="agencies.summary" as="p" className="sheet__count" />
        <Stack as="table" className="table">
          <Stack as="thead">
            <Stack as="tr">
              <Text id="h-code" as="th">Código</Text>
              <Text id="h-name" as="th">Nombre</Text>
              <Text id="h-city" as="th">Ciudad</Text>
              <Text id="h-state" as="th">Estado</Text>
              <Text id="h-balance" as="th">Saldo</Text>
              <Text id="h-actions" as="th">Acciones</Text>
            </Stack>
          </Stack>
          <Collection bind="agencies.rows" itemKey="id" maxItems={10} as="tbody" label="Agencias">
            {(a) => (
              <Stack as="tr">
                <Text as="td">{a.code}</Text>
                <Text as="td">{a.name}</Text>
                <Text as="td">{a.city}</Text>
                <Stack as="td">
                  <Text as="span" state={a.state} stateClasses={{ active: 'badge badge--on', inactive: 'badge badge--off' }}>
                    {a.stateLabel}
                  </Text>
                </Stack>
                <Text as="td" className="table__amount">{a.balance}</Text>
                <Stack as="td" className="sheet__actions">
                  <Action event="agency.toggle" param={a.id} status="result" className="button button--ghost">
                    {a.toggle}
                  </Action>
                  <Action event="agency.flag" param={a.id} status="result" className="button button--ghost">
                    {a.flag}
                  </Action>
                  <Action event="agency.show" param={a.id} status="result" className="button button--ghost">
                    Ver
                  </Action>
                </Stack>
              </Stack>
            )}
          </Collection>
        </Stack>
        <Collection bind="agencies.pages" itemKey="id" maxItems={12} label="Páginas" className="pager">
          {(p) => (
            <Action event="agencies.page" param={p.id} fields={['q']} status="result" className="pager__page">
              {p.label}
            </Action>
          )}
        </Collection>
        <Text bind="agencies.detail" as="p" className="sheet__detail" />
        <Notice id="result" />
      </Stack>
    </View>
  );
}
