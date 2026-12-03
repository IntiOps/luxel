// What the shared cases cannot say with one demo user: sessions opened for a test with
// open(screen, { as }), which asks the app's own session store for a session and skips only the
// sign-in screen. Each test has its own user, so its contacts are its own.
import { open, test } from '@luxel-framework/cli/test';

const as = (userId, roles = ['user']) => ({ as: { userId, roles } });
const add = async (page, name) => {
  page.fill({ Name: name, Email: `${name.toLowerCase()}@example.com` });
  return page.press('Add');
};

test('a user sees and removes only their own contacts', async (t) => {
  const mine = await open('contacts', as('u-ines'));
  const theirs = await open('contacts', as('u-omar'));
  t.equal((await add(mine, 'Ines')).outcome, 'applied');
  await theirs.reload();
  t.deepEqual(theirs.rows('Contacts'), []);
  t.equal(theirs.text('summary'), 'No contacts yet. Add the first one above.');
  await mine.reload();
  t.deepEqual(mine.rows('Contacts').map((row) => row.cells.slice(0, 2)), [['Ines', 'ines@example.com']]);
  t.deepEqual(mine.rows('Contacts')[0]?.actions, ['Remove']);
});

test('a session without the screen\'s role is refused the page, as a browser with that session is', async (t) => {
  await t.rejects(open('contacts', as('u-guest', ['guest'])), (error) => error.name === 'ScreenTestError' && error.status === 403);
  // Control: the same user with the role gets the screen.
  t.equal((await open('contacts', as('u-guest'))).screen, 'contacts');
});

test('a page that still shows a removed contact cannot remove it again: the server answers as for an id that is not the user\'s', async (t) => {
  const first = await open('contacts', as('u-lena'));
  await add(first, 'Lena');
  const stale = await open('contacts', as('u-lena'));
  t.equal((await first.pressIn('Contacts', 'Lena', 'Remove')).outcome, 'applied');
  t.equal(first.status(), 'Contact removed.');
  const answer = await stale.pressIn('Contacts', 'Lena', 'Remove');
  t.equal(answer.outcome, 'VALIDATION');
  t.equal(stale.statusKind(), 'error');
});

test('a test can do only what the page offers: no unknown action, no text longer than the field takes', async (t) => {
  const page = await open('contacts', as('u-noor'));
  await t.rejects(page.press('Delete everything'), /shows no action labelled "Delete everything" \(it has: "Sign out", "Add"\)/);
  t.throws(() => page.fill({ Name: 'x'.repeat(61) }), /takes at most 60 characters/);
  t.throws(() => page.fill({ Phone: '555' }), /shows no field labelled "Phone" \(it has: "Name", "Email"\)/);
  await t.rejects(page.pressIn('Contacts', 'Nobody', 'Remove'), /shows no item "Nobody"/);
  t.deepEqual(page.field('Name'), { label: 'Name', value: '', disabled: false, type: 'text', maxLength: 60, required: true });
  t.deepEqual(page.action('Add'), { label: 'Add', disabled: false });
  // A screen is named by its id, or by the generated reference of .luxel/server.ts (views.<id>: { view }).
  t.equal((await open({ view: 'login' })).screen, 'login');
  await t.rejects(open('settings'), /the app has no screen "settings" \(it has: contacts, login\)/);
});
