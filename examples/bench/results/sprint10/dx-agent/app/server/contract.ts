// The server contract: what state each view can show, which events the server handles and who may
// send each one (deny by default), and the messages the server sends. The compiler checks your
// views against it and generates the handlers' types (.aegis/server.ts). Nothing here is published
// except the message templates, which are public text.
import { allow, collection, defineContract, LOCAL, money, number, numbers, publicEvent, status, text } from '@aegis/compiler/config';

const USER = ['user'];

export default defineContract({
  login: {
    state: {},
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
    state: {
      contacts: {
        rows: collection({ key: 'id', fields: { name: text(), email: text(), added: text() } }),
        pages: collection({ key: 'id', fields: { label: text() } }),
        summary: text(),
      },
    },
    events: {
      'contact.add': allow(USER),
      // A page key ("p2") names no record: LOCAL. A contact id is checked against the session's
      // own contacts by the scope function in server/bindings.mjs (object authorization).
      'contacts.page': allow(USER, { effect: 'read', refs: { param: LOCAL } }),
      'contact.remove': allow(USER, { refs: { param: 'contact' } }),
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
  'supplier-form': {
    state: {},
    events: {
      'supplier.register': allow(USER),
    },
    messages: {
      registered: 'Supplier {0} registered.',
      nameInvalid: 'Enter a name of 2 to 80 characters.',
      taxIdInvalid: 'Enter a tax ID of exactly 11 digits.',
      emailInvalid: 'Enter a valid email address.',
      creditInvalid: 'Enter a credit limit greater than 0 and at most 100000.00, for example 1500.50.',
    },
  },
  suppliers: {
    state: {
      suppliers: {
        rows: collection({
          key: 'id',
          fields: { name: text(), taxId: text(), credit: money(), state: status(['active', 'inactive']), stateLabel: text() },
        }),
        pages: collection({ key: 'id', fields: { label: text() } }),
        summary: text(),
      },
    },
    events: {
      'suppliers.search': allow(USER, { effect: 'read' }),
      // A page key ("p2") names no record: LOCAL. A supplier id is checked against the session's
      // own suppliers by the scope function in server/bindings.mjs.
      'suppliers.page': allow(USER, { effect: 'read', refs: { param: LOCAL } }),
      'supplier.activate': allow(USER, { refs: { param: 'supplier' } }),
      'supplier.deactivate': allow(USER, { refs: { param: 'supplier' } }),
      'supplier.delete': allow(USER, { refs: { param: 'supplier' } }),
    },
    messages: {
      'summary.one': '{0} supplier · page {1} of {2}',
      'summary.other': '{0} suppliers · page {1} of {2}',
      none: 'No suppliers match "{0}".',
      empty: 'No suppliers yet.',
      deleted: 'Supplier {0} deleted.',
      activated: 'Supplier {0} activated.',
      deactivated: 'Supplier {0} deactivated.',
      pageMissing: 'That page is not available.',
    },
  },
  purchases: {
    state: {
      purchases: {
        title: text(),
        // 12 monthly totals in integer cents and their maximum (the chart's scale), read together.
        months: numbers({ min: 0, max: 1_000_000_000_00, length: 12 }),
        max: number({ min: 1, max: 1_000_000_000_00 }),
        // The same values as text, formatted by the host.
        rows: collection({ key: 'id', fields: { line: text() } }),
        total: money(),
        years: collection({ key: 'id', fields: { label: text() } }),
      },
    },
    events: {
      // A year key ("y2025") names no record: LOCAL.
      'purchases.year': allow(USER, { effect: 'read', refs: { param: LOCAL } }),
    },
    messages: {
      title: 'Monthly purchases, {0}',
      yearMissing: 'That year is not available.',
    },
  },
});
