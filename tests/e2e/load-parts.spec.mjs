// ADR-073 (0.4.0), in a browser: a load whose values are pending. One luxel-host serves a copy of the screen
// fixture app with three more screens: `ledger` (its load gives two pending values, as functions), `faulty` (a
// pending value of its load fails) and `plain` (a load without pending values: the control).
//
//   document        the page arrives whole with the settled values; a pending zone is empty and carries no mark;
//                   the document has the generated button and status element, the module `late` and the refresh
//   follow-up       ONE event request, sent by the page itself, answered in parts: the pending values are painted
//                   as they arrive; busy and live-region attributes as ADR-072; nothing stays busy
//   failed          a pending value that fails: an alert at the end of the view, the settled values stay, the
//                   pending zone is empty and not busy (ADR-073 amendment A2)
//   write           a write pressed after the follow-up's first line: applied at once, the follow-up asked again
//   read (limit)    a person's read supersedes the follow-up: the pending zones stay empty, no message (the limit
//                   amendment A2 states, asserted as it is)
//   no JavaScript   one refresh to the same page with the mark `?whole`: complete, no pending zone, no second
//                   refresh; with JavaScript the refresh is ignored
//   whole           `?whole` and LUXEL_PARTS=0 answer the document whole: no button, no module, no refresh
//   budget          a page whose jsBudgetKiB has no room for the module `late` is answered whole (amendment A1)
//   control         a page whose load has no pending value carries none of it and sends no request
//
// Written to run in every engine (playwright.engines.config.mjs): the origin comes from tls-front.mjs.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { HOST, luxel, screenApp } from '../helpers/screen-app.mjs';
import { port } from './ports.mjs';
import { originFor } from './tls-front.mjs';

const PORT = port(147);
const PORT_WHOLE = port(146);
const FRONT = port(145);
const FRONT_WHOLE = port(144);
const PORT_TIGHT = port(143);
const FRONT_TIGHT = port(142);
const DELAY = 700;
let app;
let tight;
let front;
let frontWhole;
let frontTight;
const hosts = [];

// `total` arrives after DELAY, `rows` after twice that. The load runs once for the document and once for the
// follow-up (and again for a write's version): it shows what is stored (`saves`), so a follow-up asked again
// after a write repeats the write's value.
const screenFile = (total) => `import { anyone, collection, screen, text } from '@luxel-framework/server/screen';
import { Action, Collection, Status, Text, View } from '@luxel-framework/ui';
const s = screen({ state: { line: text(), total: text(), saved: text(), rows: collection({ key: 'id', fields: { label: text() } }) } });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let saves = 0;
export default s.define({
  subject: 'none',
  lockScope: 'view',
  load: s.load(anyone(), async (ctx) =>
    ctx.snapshot(1, {
      line: 'settled',
      saved: saves ? 'saved ' + saves : 'never',
      total: ${total},
      rows: () => wait(${DELAY * 2}).then(() => [{ id: 'r1', label: 'first row' }]),
    })),
  events: {
    quick: s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) => ctx.update({ line: 'quick' })),
    save: s.event({ policy: anyone({ effect: 'write' }), target: 'own' }, async (_input, ctx) => {
      saves += 1;
      return ctx.update({ saved: 'saved ' + saves });
    }),
  },
  view: ({ state, events }) => (
    <View title="Ledger" dataClass="public">
      <Text id="line" bind={state.line} />
      <Text id="total" bind={state.total} />
      <Text id="saved" bind={state.saved} />
      <Collection bind={state.rows} maxItems={5} label="Rows">
        {(row) => <Text>{row.label}</Text>}
      </Collection>
      <Action id="quick" event={events.quick} status="result">Quick</Action>
      <Action id="save" event={events.save} status="result">Save</Action>
      <Status id="result" />
    </View>
  ),
});
`;
const LEDGER = screenFile(`() => wait(${DELAY}).then(() => 'total of the load')`);
const FAULTY = screenFile(`() => wait(300).then(() => { throw new Error('source down'); })`);
const PLAIN = `import { anyone, screen, text } from '@luxel-framework/server/screen';
import { Text, View } from '@luxel-framework/ui';
const s = screen({ state: { line: text() } });
export default s.define({
  subject: 'none',
  load: s.load(anyone(), async (ctx) => ctx.snapshot(1, { line: 'settled' })),
  events: {},
  view: ({ state }) => (
    <View title="Plain" dataClass="public">
      <Text id="line" bind={state.line} />
    </View>
  ),
});
`;

async function start(listen, extra = {}, from = app) {
  const { LUXEL_ENV: _unset, ...env } = process.env;
  hosts.push(
    spawn(process.execPath, [HOST, join(from.dir, 'luxel.config.json')], {
      cwd: from.dir,
      env: { ...env, PORT: String(listen), LUXEL_VIEW_KEYS: `load:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', ...extra },
      stdio: ['ignore', 'ignore', 'inherit'],
    }),
  );
  for (let i = 0; i < 300; i += 1) {
    try {
      if ((await fetch(`http://127.0.0.1:${listen}/healthz`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('host did not start');
}

test.describe.configure({ mode: 'serial' });

/** A copy of the fixture app with the three screens, built. `budget`: its `policies.jsBudgetKiB` (KiB). */
function build(budget) {
  const copy = screenApp({ build: false });
  for (const [name, text] of [['ledger', LEDGER], ['second', LEDGER.replace('title="Ledger"', 'title="Second"')], ['faulty', FAULTY], ['plain', PLAIN]]) writeFileSync(join(copy.dir, 'src', 'screens', `${name}.screen.tsx`), text);
  // A composite page: two views, each with pending values of its own load (decision 10).
  {
    const file = join(copy.dir, 'luxel.config.ts');
    const config = readFileSync(file, 'utf8');
    if (!config.includes('  variants: {')) throw new Error('the fixture app has no variants');
    writeFileSync(file, config.replace('  variants: {', "  pages: { both: { title: 'Both', contexts: ['ledger', 'second'], loginView: 'login' } },\n  variants: {"));
  }
  if (budget !== undefined) {
    const file = join(copy.dir, 'luxel.config.ts');
    const config = readFileSync(file, 'utf8');
    if (!/jsBudgetKiB: [0-9.]+,/.test(config)) throw new Error('the fixture app has no jsBudgetKiB');
    writeFileSync(file, config.replace(/jsBudgetKiB: [0-9.]+,/, `jsBudgetKiB: ${budget},`));
  }
  const built = luxel(['build'], copy.dir);
  if (built.status !== 0) throw new Error(`luxel build failed:\n${built.stdout}\n${built.stderr}`);
  return copy;
}

test.beforeAll(async ({ browserName }) => {
  app = build();
  // The same app with the budget the starter had before 0.4.0: core + collection fit, the module `late` does not.
  tight = build(9);
  await start(PORT);
  await start(PORT_WHOLE, { LUXEL_PARTS: '0' });
  await start(PORT_TIGHT, {}, tight);
  front = await originFor(browserName, PORT, FRONT);
  frontWhole = await originFor(browserName, PORT_WHOLE, FRONT_WHOLE);
  frontTight = await originFor(browserName, PORT_TIGHT, FRONT_TIGHT);
});

test.afterAll(() => {
  front?.stop();
  frontWhole?.stop();
  frontTight?.stop();
  for (const host of hosts) host.kill();
  app?.remove();
  tight?.remove();
});

const isEvent = (url) => new URL(url).pathname === '/_luxel/event';
const BUTTON = 'button[data-zone="luxel-load"]';
const STATUS = '[data-zone="luxel-load-status"]';

/** A page of the app, with its document and event requests recorded. `hold`: stop the event requests until released. */
async function open(browser, path, { origin = front, options = {}, mounted = true, context: given } = {}) {
  const context = given ?? (await browser.newContext({ ...origin.contextOptions, ...options }));
  const page = await context.newPage();
  const events = [];
  const answers = [];
  const documents = [];
  page.on('request', (request) => {
    if (isEvent(request.url())) events.push(request);
    if (request.isNavigationRequest()) documents.push(request.url());
  });
  page.on('response', (response) => {
    if (isEvent(response.url())) answers.push(response);
  });
  const response = await page.goto(`${origin.origin}${path}`);
  if (mounted) await expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');
  const zone = (id) => page.locator(`[data-zone="${id}"]:not([data-key])`);
  return { page, context, events, answers, documents, response, zone, list: page.getByRole('group', { name: 'Rows' }), button: (name) => page.getByRole('button', { name }) };
}

test('document and follow-up: the page arrives with its settled values, the pending ones in one automatic read in parts', async ({ browser }) => {
  const opened = Date.now();
  const p = await open(browser, '/dom/ledger', { mounted: false });
  // The document itself: whole, private, the settled values in it, the pending zones empty and unmarked.
  const html = await p.response.text();
  expect(p.response.headers()['cache-control']).toBe('no-store');
  expect(p.response.headers().vary).toContain('Cookie');
  expect(html).toContain('>settled<');
  expect(html).not.toContain('total of the load');
  expect(html).not.toContain('first row');
  expect(html).not.toContain('aria-busy="true"');
  expect(html).toContain('<button type="button" hidden data-zone="luxel-load"></button><div data-zone="luxel-load-status"></div></div>');
  expect(html).toMatch(/<noscript><meta http-equiv="refresh" content="0;url=\/dom\/ledger\?whole"><\/noscript>/);
  expect(html).toMatch(/<script type="module" src="\/_luxel\/r\/luxel-late\.[0-9a-f]{12}\.js"/);
  // The settled value is on screen well before the first pending value exists.
  await expect(p.zone('line')).toHaveText('settled');
  expect(Date.now() - opened).toBeLessThan(DELAY * 2 + 2000);
  // Line 1 of the follow-up: the pending zones are busy; a text is a polite live region.
  await expect(p.zone('total')).toHaveAttribute('aria-busy', 'true');
  await expect(p.zone('total')).toHaveAttribute('aria-live', 'polite');
  await expect(p.zone('total')).toHaveText('');
  await expect(p.zone('total')).toHaveText('total of the load');
  await expect(p.list.getByRole('listitem')).toHaveCount(0);
  await expect(p.list.getByText('first row')).toBeVisible();
  // Afterwards nothing is busy, the status element is empty, and the button is not in the accessibility tree.
  await expect(p.page.locator('[aria-busy="true"]')).toHaveCount(0);
  await expect(p.page.locator(STATUS)).toBeEmpty();
  await expect(p.page.locator(BUTTON)).toBeHidden();
  await expect(p.page.getByRole('button')).toHaveCount(2);
  // One request, sent by the page; one response in parts; the page did not navigate again.
  expect(p.events).toHaveLength(1);
  expect(p.answers[0].status()).toBe(200);
  expect(p.answers[0].headers()['content-type']).toContain('application/x-ndjson');
  expect(p.answers[0].headers()['x-luxel-parts']).toBe('2');
  expect(p.answers[0].headers()['cache-control']).toBe('no-store');
  expect(p.documents).toHaveLength(1);
  expect(new URL(p.page.url()).search).toBe('');
  await p.context.close();
});

test('composite page (decision 10): two views with pending values, each asks for its own in its own read; a document with pending values in both', async ({ browser }) => {
  // A composite page needs a signed-in session: sign in first, then open it in the same browser context.
  const context = await browser.newContext(front.contextOptions);
  const signIn = await context.newPage();
  await signIn.goto(`${front.origin}/dom/login`);
  await signIn.locator('input[name=username]').fill('demo');
  await signIn.locator('input[name=password]').fill('demo-password');
  await signIn.getByRole('button', { name: 'Sign in' }).click();
  await signIn.waitForURL(/\/dom\/contacts$/);
  await signIn.close();
  const p = await open(browser, '/dom/both', { mounted: false, context });
  const html = await p.response.text();
  expect(html.split('<button type="button" hidden data-zone="luxel-load"></button>').length - 1).toBe(2);
  expect(html.split('http-equiv="refresh"').length - 1).toBe(1);
  expect(html).toMatch(/content="0;url=\/dom\/both\?whole"/);
  expect(html).not.toContain('total of the load');
  const views = p.page.locator('[data-luxel-context]');
  await expect(views).toHaveCount(2);
  for (const index of [0, 1]) {
    const view = views.nth(index);
    await expect(view.locator('[data-zone="line"]')).toHaveText('settled');
    await expect(view.locator('[data-zone="total"]')).toHaveText('total of the load');
    await expect(view.getByText('first row')).toBeVisible();
    await expect(view.locator(STATUS)).toBeEmpty();
  }
  await expect(p.page.locator('[aria-busy="true"]')).toHaveCount(0);
  // One read per view, each in parts, each naming its own view.
  expect(p.events).toHaveLength(2);
  expect(p.events.map((request) => JSON.parse(request.postData())[1]).sort()).toEqual(['ledger', 'second']);
  for (const answer of p.answers) expect(answer.headers()['x-luxel-parts']).toBe('2');
  expect(p.documents).toHaveLength(1);
  await p.page.close();
  // With the mark: one whole document for both views.
  const whole = await open(browser, '/dom/both?whole', { mounted: false, context });
  const wholeHtml = await whole.response.text();
  expect(wholeHtml.split('total of the load').length - 1).toBe(2);
  expect(wholeHtml).not.toContain('luxel-load');
  await whole.context.close();
});

test('a pending value that fails: an alert in the view, the settled values stay, the pending zone is empty and not busy', async ({ browser }) => {
  const p = await open(browser, '/dom/faulty');
  await expect(p.zone('line')).toHaveText('settled');
  const alert = p.page.locator(`${STATUS} [role="alert"]`);
  await expect(alert).toBeVisible();
  await expect(alert).not.toBeEmpty();
  await expect(p.zone('total')).toHaveText('');
  await expect(p.zone('total')).not.toHaveAttribute('aria-busy', 'true');
  await expect(p.page.locator('[aria-busy="true"]')).toHaveCount(0);
  expect(p.events).toHaveLength(1);
  await p.context.close();
});

test('a write pressed after the first line of the follow-up is applied at once; the follow-up is asked again and completes', async ({ browser }) => {
  const p = await open(browser, '/dom/ledger');
  await expect(p.zone('total')).toHaveAttribute('aria-busy', 'true');
  await p.button('Save').click();
  await expect(p.zone('saved')).toHaveText(/^saved \d+$/);
  await expect(p.zone('total')).toHaveText('total of the load');
  await expect(p.list.getByText('first row')).toBeVisible();
  await expect(p.page.locator('[aria-busy="true"]')).toHaveCount(0);
  // The follow-up, the write, the follow-up again.
  expect(p.events).toHaveLength(3);
  await p.context.close();
});

test('known limit (amendment A2, 3): a person\'s read supersedes the follow-up; the pending zones stay empty, with no message', async ({ browser }) => {
  const p = await open(browser, '/dom/ledger');
  await expect(p.zone('total')).toHaveAttribute('aria-busy', 'true');
  await p.button('Quick').click();
  await expect(p.zone('line')).toHaveText('quick');
  await p.page.waitForTimeout(DELAY * 2 + 500);
  await expect(p.zone('total')).toHaveText('');
  await expect(p.list.getByRole('listitem')).toHaveCount(0);
  await expect(p.page.locator('[aria-busy="true"]')).toHaveCount(0);
  await expect(p.page.locator(STATUS)).toBeEmpty();
  expect(p.events).toHaveLength(2);
  // A reload asks again.
  await p.page.reload();
  await expect(p.zone('total')).toHaveText('total of the load');
  await p.context.close();
});

test('without JavaScript: one refresh to the whole answer; the page is complete and does not refresh again', async ({ browser }) => {
  const p = await open(browser, '/dom/ledger', { options: { javaScriptEnabled: false }, mounted: false });
  await p.page.waitForURL(/\/dom\/ledger\?whole$/);
  await expect(p.zone('line')).toHaveText('settled');
  await expect(p.zone('total')).toHaveText('total of the load');
  await expect(p.page.getByText('first row')).toBeVisible();
  await expect(p.page.locator('noscript')).toHaveCount(0);
  await expect(p.page.locator(BUTTON)).toHaveCount(0);
  await p.page.waitForTimeout(1500);
  expect(p.documents.map((url) => new URL(url).pathname + new URL(url).search)).toEqual(['/dom/ledger', '/dom/ledger?whole']);
  expect(p.events).toHaveLength(0);
  await p.context.close();
});

test('whole answers: the mark, LUXEL_PARTS=0 and a page budget with no room for the module give today\'s document: every value, no button, no module, no refresh', async ({ browser }) => {
  for (const [origin, path] of [[front, '/dom/ledger?whole'], [frontWhole, '/dom/ledger'], [frontTight, '/dom/ledger']]) {
    const p = await open(browser, path, { origin });
    const html = await p.response.text();
    expect(html).toContain('total of the load');
    expect(html).toContain('first row');
    expect(html).not.toContain('luxel-load');
    // The view has a read of its own, so the module is mapped for it (0.3.0); it is not a script of the page.
    expect(html).not.toMatch(/<script type="module" src="[^"]*luxel-late/);
    expect(html).not.toContain('noscript');
    expect(p.response.headers()['cache-control']).toBe('no-store');
    await p.page.waitForTimeout(500);
    expect(p.events).toHaveLength(0);
    await p.context.close();
  }
});

test('control: a page whose load has no pending value carries nothing of it and sends nothing', async ({ browser }) => {
  const p = await open(browser, '/dom/plain');
  const html = await p.response.text();
  expect(html).not.toContain('luxel-load');
  expect(html).not.toContain('luxel-late');
  expect(html).not.toContain('noscript');
  await p.page.waitForTimeout(500);
  expect(p.events).toHaveLength(0);
  await p.context.close();
});
