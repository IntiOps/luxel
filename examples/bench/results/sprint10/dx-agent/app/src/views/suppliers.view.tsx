import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@aegis/ui';

// Suppliers, paginated and searched on the server. The pager and the row actions send the search
// field too, so they keep the search.
export default function Suppliers() {
  return (
    <View title="Suppliers" dataClass="internal" className="page">
      <Text id="title" as="h1">Suppliers</Text>
      <Stack as="section" className="card">
        <Row className="search">
          <Field name="q" label="Search by name" maxLength={40} autoComplete="off" placeholder="Name contains…" />
          <Action id="search" event="suppliers.search" fields={['q']} status="result" busyLabel="Searching…" className="button button--ghost">
            Search
          </Action>
        </Row>
        <Status id="result" errorClassName="notice notice--error" successClassName="notice notice--success" />
      </Stack>
      <Stack as="section" className="card">
        <Text bind="suppliers.summary" as="p" className="summary" />
        <Stack as="table" className="table">
          <Stack as="thead">
            <Stack as="tr">
              <Text id="h-name" as="th">Name</Text>
              <Text id="h-taxid" as="th">Tax ID</Text>
              <Text id="h-credit" as="th">Credit limit</Text>
              <Text id="h-status" as="th">Status</Text>
              <Text id="h-actions" as="th">Actions</Text>
            </Stack>
          </Stack>
          <Collection bind="suppliers.rows" itemKey="id" maxItems={5} as="tbody" label="Suppliers">
            {(s) => (
              <Stack as="tr">
                <Text as="td">{s.name}</Text>
                <Text as="td">{s.taxId}</Text>
                <Text as="td" className="table__amount">{s.credit}</Text>
                <Stack as="td">
                  <Text as="span" state={s.state} stateClasses={{ active: 'badge badge--on', inactive: 'badge badge--off' }}>
                    {s.stateLabel}
                  </Text>
                </Stack>
                <Stack as="td" className="row-actions">
                  {/* An item-field label is not re-stamped after an update, so each state has its own
                      action; the stylesheet shows the one that applies (the badge's state class). */}
                  <Action event="supplier.activate" param={s.id} fields={['q']} status="result" className="button button--ghost act-activate">
                    Activate
                  </Action>
                  <Action event="supplier.deactivate" param={s.id} fields={['q']} status="result" className="button button--ghost act-deactivate">
                    Deactivate
                  </Action>
                  <Action event="supplier.delete" param={s.id} fields={['q']} status="result" className="button button--danger">
                    Delete
                  </Action>
                </Stack>
              </Stack>
            )}
          </Collection>
        </Stack>
        <Collection bind="suppliers.pages" itemKey="id" maxItems={12} label="Pages" className="pager">
          {(p) => (
            <Action event="suppliers.page" param={p.id} fields={['q']} status="result" className="pager__page">
              {p.label}
            </Action>
          )}
        </Collection>
      </Stack>
    </View>
  );
}
