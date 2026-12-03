// Screen tests (`npm test`): the app's behaviours without a browser. `luxel test` starts the real
// host on the build and opens its pages; a test fills fields, presses actions and reads what the page
// shows, by the names a person sees. The same story runs in a browser in app.spec.mjs.
// Guide: "Testing screens".
import { open, test } from '@luxel-framework/cli/test';

const EMPTY = 'No contacts yet. Add the first one above.';
// The tests of this file share one running app. Each one has its own user, so its contacts are its own.
const as = (userId) => ({ as: { userId, roles: ['user'] } });
const add = async (page, name, email) => {
  page.fill({ Name: name, Email: email });
  return page.press('Add');
};

test('sign-in: a wrong password is refused; the demo user arrives at the contacts; sign-out closes them', async (t) => {
  // No session: the contacts screen (the home page, "/") sends the visitor to /sign-in.
  const page = await open('contacts');
  t.equal(page.screen, 'login');
  t.equal(page.path, '/sign-in');
  page.fill({ Username: 'demo', Password: 'wrong-password' });
  await page.press('Sign in');
  t.equal(page.screen, 'login');
  t.equal(page.status(), 'Wrong username or password.');
  page.fill({ Username: 'demo', Password: 'demo-password' });
  await page.press('Sign in');
  t.equal(page.screen, 'contacts');
  t.equal(page.path, '/');
  t.equal(page.title, 'Contacts · Luxel app');
  t.equal(page.text('summary'), EMPTY);

  await page.press('Sign out');
  t.equal(page.screen, 'login');
  await page.goto('contacts');
  t.equal(page.screen, 'login');
  page.close();
});

test('validation: the server refuses a bad email and a blank name, says why, and adds nothing', async (t) => {
  const page = await open('contacts', as('u-validation'));
  t.equal((await add(page, 'Ada Lovelace', 'not-an-email')).outcome, 'VALIDATION');
  t.equal(page.status(), 'Enter a valid email address.');
  t.equal(page.statusKind(), 'error');
  t.equal(page.field('Name').value, 'Ada Lovelace', 'a refused form keeps what was typed');
  await add(page, '   ', 'ada@example.com');
  t.equal(page.status(), 'Enter a name of 1 to 60 characters.');
  t.deepEqual(page.rows('Contacts'), []);
  page.close();
});

test('contacts: added newest first, paged by the server, removed one by one', async (t) => {
  const page = await open('contacts', as('u-contacts'));
  for (let i = 1; i <= 6; i++) {
    t.equal((await add(page, `Contact ${i}`, `contact${i}@example.com`)).outcome, 'applied');
    t.equal(page.status(), `Contact Contact ${i} added.`);
    t.equal(page.field('Name').value, '', 'the form is cleared');
  }
  t.equal(page.text('summary'), '6 contacts · page 1 of 2');
  t.deepEqual(page.rows('Contacts').map((row) => row.cells.slice(0, 2)), [6, 5, 4, 3, 2].map((i) => [`Contact ${i}`, `contact${i}@example.com`]));
  t.deepEqual(page.rows('Pages').map((row) => row.cells), [['1'], ['2']]);

  await page.pressIn('Pages', '2');
  t.equal(page.text('summary'), '6 contacts · page 2 of 2');
  t.deepEqual(page.rows('Contacts').map((row) => row.cells[0]), ['Contact 1']);

  await page.pressIn('Contacts', 'Contact 1', 'Remove');
  t.equal(page.status(), 'Contact removed.');
  t.equal(page.text('summary'), '5 contacts · page 1 of 1');
  t.deepEqual(page.rows('Contacts').map((row) => row.cells[0]), [6, 5, 4, 3, 2].map((i) => `Contact ${i}`));
  page.close();
});

test('a user sees only their own contacts', async (t) => {
  const mine = await open('contacts', as('u-mine'));
  const theirs = await open('contacts', as('u-theirs'));
  await add(mine, 'Grace Hopper', 'grace@example.com');
  await theirs.reload();
  t.deepEqual(theirs.rows('Contacts'), []);
  t.equal(theirs.text('summary'), EMPTY);
  mine.close();
  theirs.close();
});
