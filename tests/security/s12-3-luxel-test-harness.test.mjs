// Sprint 12.3, criterion D4 (ADR-061 §5 and §6): what the screen-test harness (@luxel-framework/cli/test) may
// not become. It starts the real host and can open a session for any user of the app, so:
//   1. it does not run with LUXEL_ENV=production (neither `luxel test` nor open()), and it never uses
//      a view key from the environment;
//   2. it sends an event only through an action the compiled view has, with the inputs of its form
//      and a key the page shows: there is no way to name an event, a field or an id by hand;
//   3. a session opened with open(screen, { as }) passes every check a signed-in browser passes: the
//      load policy, the event policy, the scope function of each id. It is refused exactly as the
//      session of the real sign-in is;
//   4. it changes no rate limit.
// Every refusal has its control: the same step without the fault is accepted.
//
// The app: the fixture written as screen files, plus one screen ("vault") whose load allows the
// roles user and admin and whose event allows admin only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { luxel, screenApp } from '../helpers/screen-app.mjs';

const VAULT = `
import { allow, input, screen, text } from '@luxel-framework/server/screen';
import { Action, Field, Stack, Status, Text, View } from '@luxel-framework/ui';
import login from './login.screen.js';

const s = screen({ state: { note: text() }, messages: { sealed: 'Sealed: {0}.' } });
let sealed = 0;

export default s.define({ subject: 'none',
  route: { loginView: login },
  lockScope: 'view',
  load: s.load(allow(['user', 'admin']), async (ctx) => ctx.snapshot(1 + sealed, { note: sealed ? 'Sealed.' : 'Open.' })),
  events: {
    seal: s.event({ target: 'own', policy: allow(['admin']), inputs: { reason: input({ maxLength: 40, required: true }) } }, async ({ reason }, ctx) => {
      sealed += 1;
      return ctx.update({ note: 'Sealed.' }).success(ctx.message.sealed(reason)).version(1 + sealed);
    }),
  },
  view: ({ state, events }) => (
    <View title="Vault" dataClass="internal">
      <Text bind={state.note} as="p" />
      <Stack as="form">
        <Field for={events.seal.inputs.reason} label="Reason" />
        <Action id="seal" event={events.seal} status="result">Seal</Action>
      </Stack>
      <Status id="result" />
    </View>
  ),
});
`;

const app = screenApp({ build: false });
writeFileSync(join(app.dir, 'src', 'screens', 'vault.screen.tsx'), VAULT);
const built = luxel(['build'], app.dir);
assert.equal(built.status, 0, built.stderr);

// The harness of this process serves that build (what `luxel test` sets for the test files it runs).
process.env.LUXEL_TEST_ROOT = app.dir;
delete process.env.LUXEL_ENV;
const { open, Page } = await import('@luxel-framework/cli/test');
after(() => app.remove());

const user = (userId, roles = ['user']) => ({ as: { userId, roles } });
const add = async (page, name) => {
  page.fill({ Name: name, Email: `${name.toLowerCase()}@example.com` });
  assert.equal((await page.press('Add')).outcome, 'applied');
};

/* ── 1. never in production ───────────────────────────────────────── */

const SCRIPT = `
import { writeFileSync } from 'node:fs';
import { close, open } from '@luxel-framework/cli/test';
const given = process.env.LUXEL_VIEW_KEYS;
try {
  const page = await open(process.argv[2], process.argv[3] ? { as: { userId: 'u-script', roles: ['user'] } } : {});
  console.log(JSON.stringify({ screen: page.screen, keyKept: process.env.LUXEL_VIEW_KEYS === given }));
} catch (error) {
  console.log(JSON.stringify({ refused: error.name, message: error.message }));
} finally {
  await close();
}
`;
// Under tests/: a file there is not a source of the build (a new file anywhere else makes the build old).
const script = join(app.dir, 'tests', 'open-once.mjs');
writeFileSync(script, SCRIPT);
function runScript(args, env) {
  // Run as a person runs a script in the app's directory: the harness finds and checks the build itself.
  const { LUXEL_ENV: _env, NODE_TEST_CONTEXT: _context, LUXEL_TEST_ROOT: _root, ...rest } = process.env;
  const run = spawnSync(process.execPath, [script, ...args], { cwd: app.dir, encoding: 'utf8', env: { ...rest, ...env } });
  const line = run.stdout.split('\n').find((l) => l.startsWith('{"screen"') || l.startsWith('{"refused"'));
  return { ...run, answer: line ? JSON.parse(line) : null };
}

test('open() refuses LUXEL_ENV=production before any host starts, with or without `as` (control: it opens the page otherwise)', () => {
  for (const args of [['login'], ['contacts', 'as']]) {
    const refused = runScript(args, { LUXEL_ENV: 'production' });
    assert.equal(refused.answer?.refused, 'ScreenTestError', refused.stdout + refused.stderr);
    assert.match(refused.answer.message, /LUXEL_ENV=production: luxel test does not run in production/);
    assert.doesNotMatch(refused.stdout, /luxel\.start/, 'a host was started');
  }
  assert.equal(runScript(['login'], {}).answer?.screen, 'login');
  assert.equal(runScript(['contacts', 'as'], {}).answer?.screen, 'contacts');
  assert.equal(runScript(['contacts', 'as'], { LUXEL_ENV: 'development' }).answer?.screen, 'contacts');
});

test('`luxel test` refuses LUXEL_ENV=production and runs no test file (control: without it the file runs)', () => {
  const marker = join(app.dir, 'tests', 'ran.marker');
  const file = join(app.dir, 'tests', 'marker.test.mjs');
  writeFileSync(file, `import { writeFileSync } from 'node:fs';\nimport { test } from 'node:test';\ntest('runs', () => writeFileSync(${JSON.stringify(marker)}, 'ran'));\n`);
  const refused = luxel(['test', file], app.dir, { LUXEL_ENV: 'production' });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /luxel test: refused: LUXEL_ENV=production/);
  assert.equal(existsSync(marker), false);
  const control = luxel(['test', file], app.dir);
  assert.equal(control.status, 0, control.stdout + control.stderr);
  assert.equal(existsSync(marker), true);
});

test('the harness makes its own view key: a key in the environment is not the one the host runs with', () => {
  const run = runScript(['login'], { LUXEL_VIEW_KEYS: `prod:${Buffer.alloc(32, 7).toString('base64')}` });
  assert.deepEqual(run.answer, { screen: 'login', keyKept: false }, run.stdout + run.stderr);
  assert.match(run.stdout, /"viewKeys":"test"/);
});

/* ── 2. only what the compiled view has ───────────────────────────── */

test('the page has no way to name an event, a field or an id by hand: its whole surface is listed here', () => {
  const surface = Object.getOwnPropertyNames(Page.prototype).sort();
  assert.deepEqual(surface, ['action', 'close', 'constructor', 'field', 'fill', 'goto', 'path', 'press', 'pressIn', 'reload', 'rows', 'screen', 'status', 'statusKind', 'text', 'title']);
});

test('an action the compiled view does not have cannot be pressed, and nothing reaches the server (control: the view\'s own action is sent)', async () => {
  const admin = await open('vault', user('u-admin', ['admin']));
  assert.equal(admin.text('note'), 'Open.');
  await assert.rejects(admin.press('Unseal'), /shows no action labelled "Unseal" \(it has: "Seal"\)/);
  await assert.rejects(admin.press({ zone: 'unseal' }), /shows no action with the id "unseal"/);
  // An event of another screen (contacts' "Add") is not on this page either.
  await assert.rejects(admin.press('Add'), /shows no action labelled "Add"/);
  assert.throws(() => admin.fill({ Note: 'Sealed.' }), /shows no field labelled "Note" \(it has: "Reason"\)/);
  assert.throws(() => admin.fill({ Reason: 'x'.repeat(41) }), /takes at most 40 characters/);
  await admin.reload();
  assert.equal(admin.text('note'), 'Open.');
  // Control.
  admin.fill({ Reason: 'audit' });
  assert.equal((await admin.press('Seal')).outcome, 'applied');
  assert.equal(admin.status(), 'Sealed: audit.');
  assert.equal(admin.text('note'), 'Sealed.');
});

test('an action removed from the compiled view (the mutation run) cannot be pressed; the same page with it can', async () => {
  process.env.LUXEL_TEST_REMOVE_ZONE = 'vault/seal';
  try {
    const page = await open('vault', user('u-admin', ['admin']));
    page.fill({ Reason: 'again' });
    await assert.rejects(page.press('Seal'), /shows no action labelled "Seal" \(it has: none\)/);
    // The zone is removed from that view only.
    const other = await open('contacts', user('u-admin'));
    assert.equal(other.action('Add').disabled, false);
  } finally {
    delete process.env.LUXEL_TEST_REMOVE_ZONE;
  }
  const page = await open('vault', user('u-admin', ['admin']));
  page.fill({ Reason: 'again' });
  assert.equal((await page.press('Seal')).outcome, 'applied');
});

test('an item action takes only a key the page shows: another user\'s contact cannot be named (control: one\'s own is removed)', async () => {
  const ana = await open('contacts', user('u-ana'));
  await add(ana, 'Ana');
  const key = ana.rows('Contacts')[0].key;
  const eve = await open('contacts', user('u-eve'));
  await add(eve, 'Eve');
  await assert.rejects(eve.pressIn('Contacts', { key }, 'Remove'), /shows no item with the key/);
  await assert.rejects(eve.pressIn('Contacts', 'Ana', 'Remove'), /shows no item "Ana"/);
  await assert.rejects(eve.pressIn('Contacts', 'Eve', 'Promote'), /has no action labelled "Promote" \(it has: "Remove"\)/);
  await ana.reload();
  assert.deepEqual(ana.rows('Contacts').map((row) => row.cells[0]), ['Ana']);
  assert.equal((await eve.pressIn('Contacts', 'Eve', 'Remove')).outcome, 'applied');
  assert.deepEqual(eve.rows('Contacts'), []);
});

/* ── 3. an `as` session passes the same checks as a signed-in one ──── */

/** A page signed in through the app's sign-in screen (role "user", as the handler grants it). */
async function signedIn(screen) {
  const page = await open(screen);
  assert.equal(page.screen, 'login');
  page.fill({ Username: 'demo', Password: 'demo-password' });
  assert.equal((await page.press('Sign in')).outcome, 'applied');
  if (page.screen !== screen) await page.goto(screen);
  assert.equal(page.screen, screen);
  return page;
}

test('load policy: an `as` session without the role gets 403, with no role at all too (control: with the role, the page)', async () => {
  for (const roles of [['guest'], []]) {
    await assert.rejects(open('contacts', user('u-norole', roles)), (error) => error.name === 'ScreenTestError' && error.status === 403 && /answered 403 Forbidden/.test(error.message));
  }
  await assert.rejects(open('vault', user('u-norole', ['guest'])), (error) => error.status === 403);
  assert.equal((await open('contacts', user('u-norole'))).screen, 'contacts');
  assert.equal((await open('vault', user('u-norole'))).screen, 'vault');
});

test('event policy: an `as` session with the role "user" is refused the admin event exactly as the signed-in demo user is (control: admin is accepted)', async () => {
  const outcomes = [];
  for (const page of [await signedIn('vault'), await open('vault', user('u-plain'))]) {
    const before = page.text('note');
    page.fill({ Reason: 'not allowed' });
    const { outcome } = await page.press('Seal');
    outcomes.push({ outcome, kind: page.statusKind(), message: page.status() });
    await page.reload();
    assert.equal(page.text('note'), before, 'the refused event changed the state');
  }
  assert.equal(outcomes[0].outcome, 'FORBIDDEN');
  assert.equal(outcomes[0].kind, 'error');
  assert.deepEqual(outcomes[1], outcomes[0]);
  const admin = await open('vault', user('u-boss', ['admin']));
  admin.fill({ Reason: 'allowed' });
  assert.equal((await admin.press('Seal')).outcome, 'applied');
});

test('scope function: an id that is no longer the session\'s own is refused for an `as` session exactly as for the signed-in one', async () => {
  const answers = [];
  for (const make of [() => signedIn('contacts'), () => open('contacts', user('u-scope'))]) {
    const first = await make();
    await add(first, 'Zoe');
    await first.reload();
    // A second page of the same session's user still shows the contact after the first removed it.
    const stale = await make();
    assert.deepEqual(stale.rows('Contacts').map((row) => row.cells[0]), ['Zoe']);
    assert.equal((await first.pressIn('Contacts', 'Zoe', 'Remove')).outcome, 'applied');
    const { outcome } = await stale.pressIn('Contacts', 'Zoe', 'Remove');
    answers.push({ outcome, kind: stale.statusKind(), message: stale.status() });
  }
  assert.notEqual(answers[0].outcome, 'applied');
  assert.equal(answers[0].kind, 'error');
  assert.deepEqual(answers[1], answers[0]);
});

test('an `as` session is a session of the app\'s store: signing out ends it', async () => {
  const page = await open('contacts', user('u-leaving'));
  assert.equal(page.screen, 'contacts');
  await page.press('Sign out');
  assert.equal(page.screen, 'login');
  await page.goto('contacts');
  assert.equal(page.screen, 'login');
});

/* ── 4. the limits are the host's ─────────────────────────────────── */

test('the sign-in rate limit applies to a screen test as to anyone: attempts beyond it are answered RATE_LIMITED', async () => {
  const page = await open('login');
  const outcomes = [];
  // The default: 10 attempts per address, then one every 6 s. Some were used by the tests above.
  for (let attempt = 0; attempt < 12; attempt++) {
    page.fill({ Username: 'nobody', Password: `guess-${attempt}` });
    outcomes.push((await page.press('Sign in')).outcome);
  }
  assert.equal(outcomes[0], 'VALIDATION', outcomes.join(' '));
  assert.ok(outcomes.includes('RATE_LIMITED'), outcomes.join(' '));
  assert.equal(outcomes.at(-1), 'RATE_LIMITED');
  assert.equal(page.screen, 'login');
});
