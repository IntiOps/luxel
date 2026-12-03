import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

// A form validated on the server and a table paginated on the server, with an action per row.
// Every value comes from server/events.ts through the paths of server/contract.ts.
export default function Contacts() {
  return (
    <View title="Contacts" dataClass="internal" className="page">
      <Row as="header" className="topbar">
        <Text id="title" as="h1">Contacts</Text>
        <Action id="logout" event="session.logout" className="button button--ghost">
          Sign out
        </Action>
      </Row>
      <Stack as="section" className="card">
        <Text id="add-title" as="h2">Add a contact</Text>
        <Row as="form" className="form form--inline">
          <Field name="name" label="Name" maxLength={60} required autoComplete="off" />
          <Field name="email" label="Email" maxLength={254} required autoComplete="off" />
          <Action id="add" event="contact.add" status="result" busyLabel="Adding…" onSuccess={{ clear: ['name', 'email'], focus: 'name' }} className="button">
            Add
          </Action>
        </Row>
        <Status id="result" errorClassName="notice notice--error" successClassName="notice notice--success" />
      </Stack>
      <Stack as="section" className="card">
        <Text bind="contacts.summary" as="p" className="summary" />
        <Stack as="table" className="table">
          <Stack as="thead">
            <Stack as="tr">
              <Text id="h-name" as="th">Name</Text>
              <Text id="h-email" as="th">Email</Text>
              <Text id="h-added" as="th">Added</Text>
              <Text id="h-actions" as="th">Actions</Text>
            </Stack>
          </Stack>
          <Collection bind="contacts.rows" itemKey="id" maxItems={5} as="tbody" label="Contacts">
            {(c) => (
              <Stack as="tr">
                <Text as="td">{c.name}</Text>
                <Text as="td">{c.email}</Text>
                <Text as="td">{c.added}</Text>
                <Stack as="td">
                  <Action event="contact.remove" param={c.id} status="result" className="button button--ghost">
                    Remove
                  </Action>
                </Stack>
              </Stack>
            )}
          </Collection>
        </Stack>
        <Collection bind="contacts.pages" itemKey="id" maxItems={10} label="Pages" className="pager">
          {(p) => (
            <Action event="contacts.page" param={p.id} status="result" className="pager__page">
              {p.label}
            </Action>
          )}
        </Collection>
      </Stack>
    </View>
  );
}
