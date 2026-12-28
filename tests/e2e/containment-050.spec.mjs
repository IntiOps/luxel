// ADR-075 (graded containment, first delivery) together with what 0.5.0 added, in a browser (Chromium, the DOM
// renderer: the screen fixture has no other variant; both renderers paint the refusal in containment.spec.mjs).
// One luxel-host serves a copy of the screen fixture app with one more screen:
//
//   ledger   a load with a pending value (ADR-073: the document carries the pending zone and the page's automatic
//            read fills it), a poll (`<Action poll>`), two reads sent by different zones and one write.
//
// The containment list is a hand-written list of the app's bindings that reads a file this spec writes: the host
// runs in another process, and the list's contract asks nothing more of a list than `read()`.
//
//   read-only   the document is painted with its settled values, the automatic read fills the pending zone, the
//               poll keeps ticking and a person's read is applied; the write shows the fixed text and nothing is
//               saved; after the release the same press works, with no reload
//   reads rule  a contained read and, pressed in the same task, a read of another zone: the first shows the fixed
//               text, the second waited for it and is applied (ADR-071, amendment of 0.5.0)
//   view        the view is contained after its document was sent and before its automatic read: the alert shows
//               the fixed text with the link under it at once (ADR-073 amendment 4); the link gives the refused
//               page; after the release the page loads again
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { HOST, luxel, screenApp } from '../helpers/screen-app.mjs';
import { port } from './ports.mjs';

const PORT = port(166);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const TEXT = 'Esta acción no está disponible temporalmente.';
const POLL_MS = 100;
/** How long the load's pending value takes on the server. */
const LOAD_MS = 600;
let app;
let host;
let listFile;
let change = 0;

const LEDGER = `import { anyone, screen, text } from '@luxel-framework/server/screen';
import { Action, Status, Text, View } from '@luxel-framework/ui';
const s = screen({ state: { line: text(), total: text(), ticks: text(), note: text(), panel: text(), saved: text() } });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let ticks = 0;
let looks = 0;
let saves = 0;
export default s.define({
  route: { pollMs: 1000 },
  subject: 'none',
  lockScope: 'view',
  load: s.load(anyone(), async (ctx) =>
    ctx.snapshot(1 + saves, {
      line: 'settled',
      ticks: 'tick ' + ticks,
      note: 'none',
      panel: 'closed',
      saved: 'saved ' + saves,
      total: () => wait(${LOAD_MS}).then(() => 'total of the load'),
    })),
  events: {
    refresh: s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) => {
      ticks += 1;
      return ctx.update({ ticks: 'tick ' + ticks });
    }),
    look: s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) => {
      looks += 1;
      return ctx.update({ note: 'looked ' + looks });
    }),
    filters: s.event({ policy: anyone({ effect: 'read' }) }, async (_input, ctx) => ctx.update({ panel: 'filters open' })),
    save: s.event({ policy: anyone(), target: 'own' }, async (_input, ctx) => {
      saves += 1;
      return ctx.update({ saved: 'saved ' + saves }).version(1 + saves);
    }),
  },
  view: ({ state, events }) => (
    <View title="Ledger" dataClass="public">
      <Text id="line" bind={state.line} />
      <Text id="total" bind={state.total} />
      <Text id="ticks" bind={state.ticks} />
      <Text id="note" bind={state.note} />
      <Text id="panel" bind={state.panel} />
      <Text id="saved" bind={state.saved} />
      <Action id="refresh" event={events.refresh} poll>Refresh</Action>
      <Action id="look" event={events.look} status="look-result">Look</Action>
      <Action id="open-filters" event={events.filters} status="result">Filters</Action>
      <Action id="save" event={events.save} status="result">Save</Action>
      <Status id="look-result" />
      <Status id="result" />
    </View>
  ),
});
`;

/** What the operator's command would have written: the list as the host reads it at its next poll. */
function setList(entries) {
  change += 1;
  writeFileSync(listFile, JSON.stringify({ change, entries: entries.map((entry, i) => ({ id: `c-${String(change).padStart(6, '0')}${String(i).padStart(6, '0')}`, ...entry })) }));
}
/** Two polls and a margin: the host has applied the list. */
const applied = () => new Promise((done) => setTimeout(done, POLL_MS * 4));

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  app = screenApp({ build: false });
  writeFileSync(join(app.dir, 'src', 'screens', 'ledger.screen.tsx'), LEDGER);
  listFile = join(app.dir, 'containment-list.json');
  setList([]);
  appendFileSync(
    join(app.dir, 'server', 'bindings.mjs'),
    `
import { readFileSync } from 'node:fs';
// A hand-written containment list: the host only reads it (the test writes the file an operator's command would write).
export const containment = {
  kind: 'memory',
  shared: false,
  read: async () => JSON.parse(readFileSync(process.env.LUXEL_TEST_CONTAINMENT_FILE, 'utf8')),
  contain: async () => null,
  release: async () => [],
  writable: async () => false,
};
`,
  );
  const built = luxel(['build'], app.dir);
  if (built.status !== 0) throw new Error(`luxel build failed:\n${built.stdout}\n${built.stderr}`);
  const { LUXEL_ENV: _unset, ...env } = process.env;
  host = spawn(process.execPath, [HOST, join(app.dir, 'luxel.config.json')], {
    cwd: app.dir,
    env: { ...env, PORT: String(PORT), LUXEL_VIEW_KEYS: `c75:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', LUXEL_REVOCATION_POLL_MS: String(POLL_MS), LUXEL_TEST_CONTAINMENT_FILE: listFile },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  let up = false;
  for (let i = 0; i < 300 && !up; i += 1) {
    try {
      up = (await fetch(`${ORIGIN}/healthz`)).ok;
    } catch {}
    if (!up) await new Promise((r) => setTimeout(r, 100));
  }
  if (!up) throw new Error('host did not start');
});

test.afterAll(() => {
  host?.kill();
  app?.remove();
});

const isEvent = (url) => new URL(url).pathname === '/_luxel/event';

/** The ledger in a fresh browser context. `answers`: the status of each event answer, in order. */
async function open(browser, { hold = false } = {}) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const answers = [];
  page.on('response', (response) => {
    if (isEvent(response.url())) answers.push(response.status());
  });
  // `hold`: the page's event requests wait until the spec lets them go (a slow network), so that an entry can be
  // applied between the document and its automatic read.
  let release = () => {};
  if (hold) {
    const gate = new Promise((done) => {
      release = done;
    });
    await page.route('**/_luxel/event', async (route) => {
      await gate;
      await route.continue();
    });
  }
  await page.goto(`${ORIGIN}/dom/ledger`);
  await expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');
  const zone = (id) => page.locator(`[data-zone="${id}"]`);
  const button = (name) => page.getByRole('button', { name, exact: true });
  return { page, context, answers, zone, button, release };
}

test('read-only: the page with a pending value is painted and filled by its automatic read, the poll ticks and a read is applied; the write shows the fixed text; after the release the same press works', async ({ browser }) => {
  setList([{ level: 'read-only' }]);
  await applied();
  const p = await open(browser);
  await expect(p.zone('line')).toHaveText('settled');
  // The automatic read (the reserved read) is not a write: the pending zone is filled.
  await expect(p.zone('total')).toHaveText('total of the load');
  // The poll's read keeps being answered.
  const tick = await p.zone('ticks').textContent();
  await expect(p.zone('ticks')).not.toHaveText(tick, { timeout: 5_000 });
  // A person's read.
  await p.button('Look').click();
  await expect(p.zone('note')).toHaveText(/^looked \d+$/);
  // The write: the fixed text in its status zone, nothing saved, the control still usable.
  const saved = await p.zone('saved').textContent();
  await p.button('Save').click();
  await expect(p.zone('result')).toHaveText(TEXT);
  await expect(p.zone('saved')).toHaveText(saved);
  await expect(p.button('Save')).toBeEnabled();
  expect(p.answers).toContain(403);
  // No link of the load is shown: the automatic read did not fail.
  await expect(p.page.getByRole('link', { name: 'Reload the page' })).toHaveCount(0);

  setList([]);
  await applied();
  await p.button('Save').click();
  await expect(p.zone('saved')).not.toHaveText(saved);
  await expect(p.zone('result')).not.toHaveText(TEXT);
  await p.context.close();
});

test('the reads rule under an `event` entry: a contained read and a read of another zone pressed in the same task; the first shows the fixed text, the second waited and is applied', async ({ browser }) => {
  setList([{ level: 'event', view: 'ledger', event: 'look' }]);
  await applied();
  const p = await open(browser);
  await expect(p.zone('total')).toHaveText('total of the load');
  // Wait for a poll's answer, then press: nothing else is in flight for most of the next second.
  const tick = await p.zone('ticks').textContent();
  await expect(p.zone('ticks')).not.toHaveText(tick, { timeout: 5_000 });
  p.answers.length = 0;
  // Two presses in one task, made by the page itself: the second is pressed while the first is in flight.
  await p.page.evaluate(() => {
    const press = (name) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === name).click();
    press('Look');
    press('Filters');
  });
  await expect(p.zone('look-result')).toHaveText(TEXT);
  await expect(p.zone('panel')).toHaveText('filters open');
  await expect(p.zone('note')).toHaveText('none');
  expect(p.answers.slice(0, 2)).toEqual([403, 200]);
  await expect(p.page.locator('[aria-busy="true"]')).toHaveCount(0);
  await p.context.close();
  setList([]);
  await applied();
});

test('a `view` entry applied after the document and before its automatic read: the alert holds the fixed text and the link is under it at once; the link gives the refused page; after the release the page loads', async ({ browser }) => {
  setList([]);
  await applied();
  const p = await open(browser, { hold: true });
  await expect(p.zone('line')).toHaveText('settled');
  setList([{ level: 'view', view: 'ledger' }]);
  await applied();
  p.release();
  // ADR-073 amendment 4: the read that follows the document was refused; the alert says so and the link is seen at once.
  await expect(p.zone('luxel-load-status')).toHaveText(TEXT);
  const link = p.page.getByRole('link', { name: 'Reload the page' });
  await expect(link).toBeVisible();
  await expect(p.zone('total')).toHaveText('');
  expect(p.answers[0]).toBe(403);
  // The link loads the page whole: a contained view's page is the fixed sentence, as plain text.
  const [response] = await Promise.all([p.page.waitForResponse((r) => new URL(r.url()).pathname === '/dom/ledger'), link.click()]);
  expect(response.status()).toBe(403);
  await expect(p.page.locator('body')).toHaveText(TEXT);

  setList([]);
  await applied();
  await p.page.goto(`${ORIGIN}/dom/ledger`);
  await expect(p.zone('total')).toHaveText('total of the load');
  await p.context.close();
});

// 0.6.0: containment (ADR-075) and the link of a page whose runtime does not start (ADR-078), in a browser. Each
// was built without the other: an entry must not stop the link, and the link must not get around an entry.
const OWN_LINK = '[data-luxel-context] ~ [aria-live="polite"] > a';
test('containment and the page\'s own link: under read-only a page whose core module fails to load shows its own link after the delay, and the link starts the page; the write of the started page shows the fixed text and the link is not rendered; under a `view` entry the link of a page that did not start gives the fixed sentence', async ({ browser }) => {
  setList([{ level: 'read-only' }]);
  await applied();
  const context = await browser.newContext();
  let failing = true;
  await context.route(/\/luxel-core\.[0-9a-f]+\.js$/, (route) => (failing ? route.abort('failed') : route.continue()));
  const page = await context.newPage();
  const zone = (id) => page.locator(`[data-zone="${id}"]`);
  const own = page.locator(OWN_LINK);
  const view = page.locator('[data-luxel-context]').first();
  await page.goto(`${ORIGIN}/dom/ledger`);
  // Read-only does not refuse a document: the server's page is there, its runtime is not.
  await expect(zone('line')).toHaveText('settled');
  await expect(own).toHaveCount(1);
  await expect(own).toBeHidden();
  await expect(page.getByRole('link')).toHaveCount(0);
  // After the delay of ADR-078: one link, the page's own.
  await expect(own).toBeVisible({ timeout: 12_000 });
  expect(await page.evaluate(() => performance.now())).toBeGreaterThanOrEqual(8000);
  await expect(page.getByRole('link')).toHaveCount(1);
  await expect(own).toHaveAttribute('href', '/dom/ledger');
  expect(await view.getAttribute('data-luxel-phase')).toBeNull();
  // The link asks for the same address. The module loads this time: the page starts, under the entry.
  failing = false;
  await own.click();
  await expect(view).toHaveAttribute('data-luxel-phase', 'mounted');
  await expect(zone('total')).toHaveText('total of the load');
  // Its write is contained: the fixed text, nothing saved; the page's own link is in the document and not rendered.
  const saved = await zone('saved').textContent();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(zone('result')).toHaveText(TEXT);
  await expect(zone('saved')).toHaveText(saved);
  await expect(own).toHaveCount(1);
  await expect(own).toBeHidden();
  await expect(page.getByRole('link')).toHaveCount(0);

  // A page that did not start, whose view is contained after its document was sent: the link is seen after the
  // delay as on any page, and what it asks for is the contained page, the fixed sentence as plain text.
  failing = true;
  await page.goto(`${ORIGIN}/dom/ledger`);
  await expect(zone('line')).toHaveText('settled');
  setList([{ level: 'view', view: 'ledger' }]);
  await applied();
  await expect(own).toBeVisible({ timeout: 12_000 });
  const [response] = await Promise.all([page.waitForResponse((r) => new URL(r.url()).pathname === '/dom/ledger'), own.click()]);
  expect(response.status()).toBe(403);
  await expect(page.locator('body')).toHaveText(TEXT);
  await expect(page.getByRole('link')).toHaveCount(0);

  setList([]);
  await applied();
  failing = false;
  await page.goto(`${ORIGIN}/dom/ledger`);
  await expect(zone('total')).toHaveText('total of the load');
  await context.close();
});
