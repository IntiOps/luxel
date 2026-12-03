// The behaviours of this app, written once: each case is a list of steps a person takes and the
// texts the page then shows. Two runners read this table: the screen tests (contacts.test.mjs, with
// @luxel-framework/cli/test, no browser) and the browser tests (tests/e2e/screen-parity.spec.mjs, Playwright).
// A case that passes in one and fails in the other is a difference between the page model and the
// browser.
//
// Steps:
//   { open: '<screen id>' }                              go to the screen (the first one opens the page)
//   { fill: { '<field label>': '<text>' } }              type into fields
//   { press: '<action label>' }                          press an action of the page
//   { pressIn: { collection, row, action? } }            press an action of the item showing `row`
//   { expect: { screen, title, status, text, field, rows } }
//       screen: the screen shown; title: the document's title; status: the status message ('' = none);
//       text: { '<zone id>': '<text>' }; field: { '<label>': '<value>' };
//       rows: { '<collection label>': [[cell, …], …] }   each row is compared on the cells listed
//
// Every press is followed by an expectation, so a browser waits for the answer before the next step.
// Each case signs in through the sign-in screen as the demo user and leaves no contact behind: the
// cases share one running app (and its in-memory data), in this order.

export const DEMO = { Username: 'demo', Password: 'demo-password' };
const EMPTY = 'No contacts yet. Add the first one above.';

const signIn = [
  { open: 'contacts' },
  { expect: { screen: 'login', title: 'Sign in · Luxel app' } },
  { fill: DEMO },
  { press: 'Sign in' },
  { expect: { screen: 'contacts', title: 'Contacts · Luxel app' } },
];
const signOut = [{ press: 'Sign out' }, { expect: { screen: 'login' } }];
const add = (name, email) => [{ fill: { Name: name, Email: email } }, { press: 'Add' }, { expect: { status: `Contact ${name} added.`, field: { Name: '', Email: '' } } }];
const remove = (name) => [{ pressIn: { collection: 'Contacts', row: name, action: 'Remove' } }, { expect: { status: 'Contact removed.' } }];

const people = ['Ada Lovelace', 'Grace Hopper', 'Alan Turing', 'Edsger Dijkstra', 'Barbara Liskov', 'Donald Knuth'].map((name) => ({ name, email: `${name.split(' ')[0].toLowerCase()}@example.com` }));
const [ada, grace] = people;

export const cases = [
  {
    name: 'sign-in: a wrong password and an unknown user get the same message, and no session',
    steps: [
      { open: 'contacts' },
      { expect: { screen: 'login', status: '' } },
      { fill: { Username: 'demo', Password: 'not-the-password' } },
      { press: 'Sign in' },
      { expect: { screen: 'login', status: 'Wrong username or password.' } },
      { fill: { Username: 'nobody', Password: 'not-the-password' } },
      { press: 'Sign in' },
      { expect: { screen: 'login', status: 'Wrong username or password.' } },
      { open: 'contacts' },
      { expect: { screen: 'login' } },
    ],
  },
  {
    name: 'sign-in and sign-out: the contacts screen opens empty, and is closed again after signing out',
    steps: [
      ...signIn,
      { expect: { status: '', text: { summary: EMPTY }, rows: { Contacts: [], Pages: [['1']] } } },
      ...signOut,
      { open: 'contacts' },
      { expect: { screen: 'login' } },
    ],
  },
  {
    name: 'validation: the server refuses a bad email and a blank name, says why, and adds nothing',
    steps: [
      ...signIn,
      { fill: { Name: 'Ada Lovelace', Email: 'not-an-email' } },
      { press: 'Add' },
      { expect: { status: 'Enter a valid email address.', field: { Name: 'Ada Lovelace', Email: 'not-an-email' }, rows: { Contacts: [] } } },
      { fill: { Name: '   ', Email: 'ada@example.com' } },
      { press: 'Add' },
      { expect: { status: 'Enter a name of 1 to 60 characters.', text: { summary: EMPTY }, rows: { Contacts: [] } } },
      // A required field left empty is refused by the framework before the handler runs.
      { fill: { Name: '', Email: '' } },
      { press: 'Add' },
      { expect: { status: 'Check the data you entered.', rows: { Contacts: [] } } },
      ...signOut,
    ],
  },
  {
    name: 'create: a new contact is first in the list, with its message; the form is cleared',
    steps: [
      ...signIn,
      ...add(ada.name, ' Ada@Example.com '),
      { expect: { text: { summary: '1 contact · page 1 of 1' }, rows: { Contacts: [[ada.name, ada.email]] } } },
      ...add(grace.name, grace.email),
      { expect: { text: { summary: '2 contacts · page 1 of 1' }, rows: { Contacts: [[grace.name, grace.email], [ada.name, ada.email]] } } },
      ...remove(ada.name),
      { expect: { text: { summary: '1 contact · page 1 of 1' }, rows: { Contacts: [[grace.name]] } } },
      ...remove(grace.name),
      { expect: { text: { summary: EMPTY }, rows: { Contacts: [] } } },
      ...signOut,
    ],
  },
  {
    name: 'page: the sixth contact opens a second page; the pager moves between them',
    steps: [
      ...signIn,
      ...people.flatMap((p) => add(p.name, p.email)),
      {
        expect: {
          text: { summary: '6 contacts · page 1 of 2' },
          rows: { Contacts: people.slice(1).reverse().map((p) => [p.name]), Pages: [['1'], ['2']] },
        },
      },
      { pressIn: { collection: 'Pages', row: '2' } },
      { expect: { status: '', text: { summary: '6 contacts · page 2 of 2' }, rows: { Contacts: [[ada.name, ada.email]] } } },
      { pressIn: { collection: 'Pages', row: '1' } },
      { expect: { text: { summary: '6 contacts · page 1 of 2' }, rows: { Contacts: people.slice(1).reverse().map((p) => [p.name]) } } },
      ...remove(people[5].name),
      { expect: { text: { summary: '5 contacts · page 1 of 1' }, rows: { Contacts: people.slice(0, 5).reverse().map((p) => [p.name]), Pages: [['1']] } } },
      ...people.slice(0, 5).flatMap((p) => remove(p.name)),
      { expect: { text: { summary: EMPTY }, rows: { Contacts: [] } } },
      ...signOut,
    ],
  },
];
