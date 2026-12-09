// The contacts screen: a form validated on the server and a table paginated on the server, with an
// action per row. State, messages, policies, handlers and view are declared once, here; the view
// names them with `state.…` and `events.…`, never with strings. Every value the page shows is
// computed in the handlers: totals, pages, dates, labels. The browser computes nothing.
import { allow, collection, input, local, plural, ref, screen, text } from '@luxel-framework/server/screen';
import { Action, Collection, Field, Logout, Row, Stack, Status, Text, View } from '@luxel-framework/ui';
import { contactOps } from '../../server/contacts.mjs';
import login from './login.screen.js';

const USER = ['user'];
const PAGE_SIZE = 5;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;
const DAY = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });

const s = screen({
  state: {
    rows: collection({ key: 'id', fields: { name: text(), email: text(), added: text() } }),
    pages: collection({ key: 'id', fields: { label: text() } }),
    summary: text(),
  },
  messages: {
    added: 'Contact {0} added.',
    removed: 'Contact removed.',
    nameInvalid: 'Enter a name of 1 to 60 characters.',
    emailInvalid: 'Enter a valid email address.',
    empty: 'No contacts yet. Add the first one above.',
    summary: plural({ one: '{0} contact · page {1} of {2}', other: '{0} contacts · page {1} of {2}' }),
  },
});

/** One page of the user's contacts, its pager and its summary, with the version they were read at. */
function contactPage(message: typeof s.types.messages, userId: string, page: number) {
  const { rows, total, version } = contactOps.page(userId, page, PAGE_SIZE);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  return {
    version,
    count: pages,
    values: {
      rows: rows.map((c: { id: string; name: string; email: string; addedAt: number }) => ({ id: c.id, name: c.name, email: c.email, added: DAY.format(c.addedAt) })),
      pages: Array.from({ length: Math.min(pages, 10) }, (_, i) => ({ id: `p${i + 1}`, label: String(i + 1) })),
      summary: total === 0 ? message.empty() : message.summary(total, String(total), String(page), String(pages)),
    } satisfies typeof s.types.complete,
  };
}

export default s.define({
  // The home page, at "/". A visitor without a session is sent to the sign-in screen.
  route: { path: '/', loginView: login },
  // Every write (add, remove) is compared with the version the page holds, under this lock: each user has their own
  // contact book, so one user's writes run one after another ('view' would serialize every user's). Required.
  subject: 'none', // Add creates a contact and remove uses its scoped row key.
  lockScope: 'user',
  load: s.load(allow(USER), async (ctx) => {
    const p = contactPage(ctx.message, ctx.session.userId, 1);
    return ctx.snapshot(p.version, p.values);
  }),
  events: {
    add: s.event(
      { policy: allow(USER), target: 'own', inputs: { name: input({ maxLength: 60, required: true }), email: input({ maxLength: 254, required: true }) } },
      async ({ name, email }, ctx) => {
        // Validation is the server's: the page only shows the message.
        const cleanName = name.trim();
        const cleanEmail = email.trim().toLowerCase();
        if (cleanName.length < 1 || cleanName.length > 60) return ctx.reject('VALIDATION', ctx.message.nameInvalid());
        if (!EMAIL.test(cleanEmail)) return ctx.reject('VALIDATION', ctx.message.emailInvalid());
        contactOps.add(ctx.session.userId, { name: cleanName, email: cleanEmail, addedAt: Date.now() });
        const p = contactPage(ctx.message, ctx.session.userId, 1);
        return ctx.update(p.values).success(ctx.message.added(cleanName)).version(p.version);
      },
    ),
    // A page key ("p2") names no record: local(). A contact id is checked against the session's own
    // contacts by the scope function in server/bindings.mjs (object authorization): ref('contact').
    page: s.event({ policy: allow(USER, { effect: 'read' }), param: local() }, async (_input, ctx) => {
      const page = Number(/^p(\d{1,2})$/.exec(ctx.param)?.[1] ?? 0);
      const p = contactPage(ctx.message, ctx.session.userId, Math.max(1, page));
      if (page < 1 || page > p.count) return ctx.reject('NOT_FOUND', 'Page not available.');
      return ctx.update(p.values).version(p.version);
    }),
    remove: s.event({ policy: allow(USER), target: 'own', param: ref('contact') }, async (_input, ctx) => {
      // ctx.param is one of this user's contacts: the scope function checked it before this runs.
      contactOps.remove(ctx.session.userId, ctx.param);
      const p = contactPage(ctx.message, ctx.session.userId, 1);
      return ctx.update(p.values).success(ctx.message.removed()).version(p.version);
    }),
  },
  // <Logout> is a form of its own: it signs out without JavaScript and goes to this screen's loginView.
  view: ({ state, events }) => (
    <View title="Contacts" dataClass="internal" className="page">
      <Row as="header" className="topbar">
        <Text id="title" as="h1">Contacts</Text>
        <Logout className="button button--ghost">Sign out</Logout>
      </Row>
      <Stack as="section" className="card">
        <Text id="add-title" as="h2">Add a contact</Text>
        <Row as="form" className="form form--inline">
          <Field for={events.add.inputs.name} label="Name" autoComplete="off" />
          <Field for={events.add.inputs.email} label="Email" autoComplete="off" />
          <Action id="add" event={events.add} status="result" busyLabel="Adding…" onSuccess={{ clear: [events.add.inputs.name, events.add.inputs.email], focus: events.add.inputs.name }} className="button">
            Add
          </Action>
        </Row>
        <Status id="result" errorClassName="notice notice--error" successClassName="notice notice--success" />
      </Stack>
      <Stack as="section" className="card">
        <Text bind={state.summary} as="p" className="summary" />
        <Stack as="table" className="table">
          <Stack as="thead">
            <Stack as="tr">
              <Text id="h-name" as="th">Name</Text>
              <Text id="h-email" as="th">Email</Text>
              <Text id="h-added" as="th">Added</Text>
              <Text id="h-actions" as="th">Actions</Text>
            </Stack>
          </Stack>
          <Collection bind={state.rows} maxItems={5} as="tbody" label="Contacts">
            {(c) => (
              <Stack as="tr">
                <Text as="td">{c.name}</Text>
                <Text as="td">{c.email}</Text>
                <Text as="td">{c.added}</Text>
                <Stack as="td">
                  <Action event={events.remove} param={c.id} status="result" className="button button--ghost">
                    Remove
                  </Action>
                </Stack>
              </Stack>
            )}
          </Collection>
        </Stack>
        <Collection bind={state.pages} maxItems={10} label="Pages" className="pager">
          {(p) => (
            <Action event={events.page} param={p.id} status="result" className="pager__page">
              {p.label}
            </Action>
          )}
        </Collection>
      </Stack>
    </View>
  ),
});
