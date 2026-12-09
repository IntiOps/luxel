// The server contract: what state each view can show, which events the server handles and who may
// send each one (deny by default), and the messages the server sends. The compiler checks your
// views against it and generates the handlers' types (.luxel/server.ts). Nothing here is published
// except the message templates, which are public text.
import { allow, collection, defineContract, LOCAL, publicEvent, publicLoad, text } from '@luxel-framework/compiler/config';

const USER = ['user'];

export default defineContract({
  login: {
    state: {},
    // Sprint 12: anyone may load the sign-in page (a public view declares it).
    load: publicLoad(),
    events: {
      // Anyone may try to sign in; it reads the user store and changes no business data.
      'session.login': publicEvent({ effect: 'read' }),
    },
    messages: {
      missing: 'Enter your username and password.',
      // One message for an unknown user and a wrong password: it does not reveal who exists.
      invalid: 'Wrong username or password.',
    },
  },
  contacts: {
    // Each user's own contacts: the lock scope of the view's writes (P4, ADR-068).
    subject: 'none', // Contact creation and scoped row removal are independent of selection.
    lockScope: 'user',
    // Who may load the view (deny by default, like events).
    load: allow(USER),
    state: {
      contacts: {
        rows: collection({ key: 'id', fields: { name: text(), email: text(), added: text() } }),
        pages: collection({ key: 'id', fields: { label: text() } }),
        summary: text(),
      },
    },
    events: {
      'contact.add': allow(USER, { target: 'own' }),
      // A page key ("p2") names no record: LOCAL. A contact id is checked against the session's
      // own contacts by the scope function in server/bindings.mjs (object authorization).
      'contacts.page': allow(USER, { effect: 'read', refs: { param: LOCAL } }),
      'contact.remove': allow(USER, { target: 'own', refs: { param: 'contact' } }),
      'session.logout': allow(USER, { effect: 'read' }),
    },
    messages: {
      added: 'Contact {0} added.',
      removed: 'Contact removed.',
      nameInvalid: 'Enter a name of 1 to 60 characters.',
      emailInvalid: 'Enter a valid email address.',
      empty: 'No contacts yet. Add the first one above.',
      'summary.one': '{0} contact · page {1} of {2}',
      'summary.other': '{0} contacts · page {1} of {2}',
    },
  },
});
