// ADR-071, against one luxel-host serving examples/03-luxel, on /dom/agencies: a table with a
// search (an action), pages (a collection) and row actions (writes). The lab app is not changed: a
// read is made slow by holding its request in the browser until the test lets it go.
//
//   pages    a second page pressed while the first is pending is sent at once; the first request
//            is aborted; nothing is disabled meanwhile
//   search   only the action that sent the read is busy, and it stays enabled; the same press
//            again asks nothing new; changed inputs supersede
//   write    a write pressed while a read is pending is sent at once and applied; the read is aborted
//   busy     decision 11 (0.2.3): the collection that sent a read says it is busy (aria-busy) and
//            stays usable; the mark goes with the answer, a network error and a write; it stays while a
//            read of another zone waits for it (amendment 0.5.0; in every engine: reads-zones.spec.mjs)
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { port } from './ports.mjs';
import { spawnLuxel } from './luxel-host.mjs';

const EXAMPLES = join(import.meta.dirname, '..', '..', 'examples');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const SCHEMA = `e2e_adr71_${randomBytes(3).toString('hex')}`;
const PORT = port(193);
const ORIGIN = `http://127.0.0.1:${PORT}`;
let host;
let db;

test.describe.configure({ mode: 'serial' });
// Not in WebKit, for two reasons. (1) Signing in over http://127.0.0.1 does not work there (tls-front.mjs). (2) Served
// to WebKit behind TLS, the sign-in works and the page behaves the same (the newer answer is shown, and the page's
// own AbortSignal fires for the older read), but Playwright's WebKit reported no `requestfailed` for a request the
// page aborts while this spec holds it with page.route, and that event is how four of the five tests here see
// that a read was superseded. Chromium and Firefox report it. Until the spec observes the abort another way it
// runs in those two engines.
test.skip(({ browserName }) => browserName === 'webkit', 'Playwright WebKit reports no requestfailed for a request aborted while page.route holds it, which is how this spec observes a superseded read; runs in Chromium and Firefox');

test.beforeAll(async () => {
  db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  host = spawnLuxel(process.execPath, ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'], {
    cwd: EXAMPLES,
    env: { ...process.env, PORT: String(PORT), DATABASE_URL, LUXEL_PG_SCHEMA: SCHEMA, LUXEL_PG_POOL: '5', LUXEL_VIEW_KEYS: `adr71:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 100; i += 1) {
    try {
      if ((await fetch(`${ORIGIN}/healthz`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
});

test.afterAll(async () => {
  host?.kill();
  // When every test is skipped (WebKit), beforeAll does not run and there is no connection to close.
  await db?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await db?.end();
});

/** A signed-in page on the agencies table, with its event requests recorded and a way to hold them. */
async function agencies(browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/dom/login`);
  await page.locator('input[name=username]').fill('demo');
  await page.locator('input[name=password]').fill('luxel-demo');
  await page.locator('input[name=password]').press('Enter');
  await page.waitForURL(/secure-transfer$/);
  await page.goto(`${ORIGIN}/dom/agencies`);
  await expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');
  const isEvent = (request) => new URL(request.url()).pathname === '/_luxel/event';
  const sent = [];
  const aborted = [];
  page.on('request', (request) => {
    if (isEvent(request)) sent.push(request);
  });
  page.on('requestfailed', (request) => {
    if (isEvent(request)) aborted.push(request);
  });
  // The next event request waits here until `release`: the read is slow, the server is not.
  let holdNext = false;
  const held = [];
  await page.route('**/_luxel/event', (route) => {
    if (!holdNext) return route.continue();
    holdNext = false;
    held.push(route);
    return undefined;
  });
  return {
    context,
    page,
    sent,
    aborted,
    hold: () => {
      holdNext = true;
    },
    // A request the page aborted has nothing left to continue.
    release: async () => {
      for (const route of held.splice(0)) await route.continue().catch(() => {});
    },
    // The held request never reaches the server: the page sees a network error.
    drop: async () => {
      for (const route of held.splice(0)) await route.abort('failed').catch(() => {});
    },
    pages: page.locator('.pager'),
    table: page.locator('tbody'),
    summary: page.locator('[data-zone="summary"]'),
    rows: page.locator('tbody tr'),
    pager: (label) => page.locator('.pager button', { hasText: label }),
    search: page.locator('button[data-zone="search"]'),
    query: page.locator('input[name="q"]'),
  };
}

test('ADR-071 pages: a newer read supersedes the pending one; no click is lost and nothing is disabled', async ({ browser }) => {
  const { context, page, sent, aborted, hold, release, summary, rows, pager } = await agencies(browser);
  await expect(summary).toHaveText('32 agencias · página 1 de 4');
  const disabledBefore = await page.locator('[data-luxel-context] :disabled').count();
  hold();
  await pager('2').click();
  await expect.poll(() => sent.length).toBe(1);
  // The read is pending: the page is as usable as before it.
  await expect(page.locator('[data-luxel-context] :disabled')).toHaveCount(disabledBefore);
  // Decision 11 (0.2.3): the one busy element is the collection that sent the read, never a control.
  await expect(page.locator('[data-luxel-context] [aria-busy="true"]')).toHaveCount(1);
  await expect(page.locator('.pager')).toHaveAttribute('aria-busy', 'true');
  await expect(summary).toHaveText('32 agencias · página 1 de 4');
  // A change of mind: the other page is sent at once and shown.
  await pager('3').click();
  await expect(summary).toHaveText('32 agencias · página 3 de 4');
  await expect(rows.first().locator('td').first()).toHaveText('AG-041');
  expect(sent.length, 'two presses, two requests').toBe(2);
  await expect.poll(() => aborted.length, 'the older request was aborted').toBe(1);
  expect(aborted[0]).toBe(sent[0]);
  await release();
  // The next read still starts from page 3: the superseded read left nothing behind.
  await pager('4').click();
  await expect(summary).toHaveText('32 agencias · página 4 de 4');
  expect(sent.length).toBe(3);
  await context.close();
});

test('ADR-071 search: only the action that sent the read is busy; the same press asks nothing new; changed inputs supersede', async ({ browser }) => {
  const { context, page, sent, aborted, hold, release, summary, rows, search, query } = await agencies(browser);
  await query.fill('Cusco');
  hold();
  await search.click();
  await expect.poll(() => sent.length).toBe(1);
  await expect(search).toHaveAttribute('aria-busy', 'true');
  await expect(search).toBeEnabled();
  await expect(page.locator('[data-luxel-context] [aria-busy="true"]')).toHaveCount(1);
  await expect(query).toBeEnabled();
  await expect(rows.first().locator('button[data-a="0"]')).toBeEnabled();
  // The same search again: the request in flight already asks it.
  await search.click();
  await expect(search).toHaveAttribute('aria-busy', 'true');
  expect(sent.length).toBe(1);
  expect(aborted.length).toBe(0);
  // Another search: sent at once, and its answer is the one shown.
  await query.fill('zzz');
  await search.click();
  await expect(summary).toHaveText('Ninguna agencia coincide con «zzz».');
  await expect(rows).toHaveCount(0);
  await expect(search).toHaveAttribute('aria-busy', 'false');
  expect(sent.length).toBe(2);
  await expect.poll(() => aborted.length).toBe(1);
  await release();
  await query.fill('Cusco');
  await search.click();
  await expect(summary).toContainText('página 1 de 1');
  expect((await rows.locator('td:nth-child(3)').allTextContents()).every((city) => city === 'Cusco')).toBe(true);
  await context.close();
});

test('ADR-071 write: a write pressed while a read is pending is sent at once and applied; the read is aborted', async ({ browser }) => {
  const { context, sent, aborted, hold, release, summary, rows, pager } = await agencies(browser);
  const row = rows.first();
  const code = await row.locator('td').first().textContent();
  const badge = row.locator('td').nth(3).locator('span');
  const wasActive = (await badge.getAttribute('class')) === 'badge badge--on';
  hold();
  await pager('2').click();
  await expect.poll(() => sent.length).toBe(1);
  // The person acts on the row they see, on page 1.
  await row.locator('button[data-a="0"]').click();
  await expect(badge).toHaveAttribute('class', wasActive ? 'badge badge--off' : 'badge badge--on');
  await expect(row.locator('td').first()).toHaveText(code);
  await expect(summary).toHaveText('32 agencias · página 1 de 4');
  expect(sent.length, 'the write did not wait for the read').toBe(2);
  await expect.poll(() => aborted.length).toBe(1);
  expect(aborted[0]).toBe(sent[0]);
  await release();
  // The write was applied once on the server: page 1, loaded again, shows it.
  await pager('2').click();
  await expect(summary).toHaveText('32 agencias · página 2 de 4');
  await pager('1').click();
  await expect(summary).toHaveText('32 agencias · página 1 de 4');
  await expect(badge).toHaveAttribute('class', wasActive ? 'badge badge--off' : 'badge badge--on');
  await context.close();
});

test('ADR-071 decision 11: a slow read marks its collection busy without disabling it; the mark goes with the answer', async ({ browser }) => {
  const { context, page, sent, aborted, hold, release, summary, rows, pager, pages, table, search, query } = await agencies(browser);
  await expect(page.locator('[data-luxel-context] [aria-busy="true"]')).toHaveCount(0);
  const disabledBefore = await page.locator('[data-luxel-context] :disabled').count();
  hold();
  await pager('2').click();
  await expect.poll(() => sent.length).toBe(1);
  // During the read: the list of pages says it is busy; the table (another collection) does not.
  await expect(pages).toHaveAttribute('aria-busy', 'true');
  await expect(table).not.toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('[data-luxel-context] [aria-busy="true"]')).toHaveCount(1);
  // Busy is not disabled: every control is as usable as before the read.
  await expect(page.locator('[data-luxel-context] :disabled')).toHaveCount(disabledBefore);
  for (const label of ['1', '2', '3', '4']) await expect(pager(label)).toBeEnabled();
  await expect(search).toBeEnabled();
  await expect(query).toBeEnabled();
  await expect(rows.first().locator('button[data-a="0"]')).toBeEnabled();
  // A second press supersedes: the older request is aborted, and the list is busy with the newer one.
  hold();
  await pager('3').click();
  await expect.poll(() => sent.length).toBe(2);
  await expect.poll(() => aborted.length).toBe(1);
  expect(aborted[0]).toBe(sent[0]);
  await expect(pages).toHaveAttribute('aria-busy', 'true');
  await expect(summary).toHaveText('32 agencias · página 1 de 4');
  // The answer arrives: page 3 is shown and nothing is busy.
  await release();
  await expect(summary).toHaveText('32 agencias · página 3 de 4');
  await expect(pages).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('[data-luxel-context] [aria-busy="true"]')).toHaveCount(0);
  await expect(page.locator('[data-luxel-context] :disabled')).toHaveCount(disabledBefore);
  await context.close();
});

test('ADR-071 decision 11: the mark goes with a network error and with a write, and stays while a read of another zone waits; a write marks no collection', async ({ browser }) => {
  const { context, page, sent, hold, release, drop, summary, rows, pager, pages, table, search, query } = await agencies(browser);
  // A network error.
  hold();
  await pager('2').click();
  await expect(pages).toHaveAttribute('aria-busy', 'true');
  await drop();
  await expect(page.locator('[data-zone="result"] [role="alert"]')).toHaveCount(1);
  await expect(pages).toHaveAttribute('aria-busy', 'false');
  await expect(summary).toHaveText('32 agencias · página 1 de 4');
  // A read of an action pressed meanwhile (amendment 0.5.0): it waits. The list's read goes on and the list
  // stays busy; the action that waits is not marked. When the page arrives, the action's read is sent: then
  // the action is busy and the list is not.
  hold();
  await pager('2').click();
  await expect(pages).toHaveAttribute('aria-busy', 'true');
  const whileWaiting = sent.length;
  await query.fill('Cusco');
  hold();
  await search.click();
  await expect(pages).toHaveAttribute('aria-busy', 'true');
  await expect(search).toHaveAttribute('aria-busy', 'false');
  expect(sent.length, 'the read of the other zone is not sent yet').toBe(whileWaiting);
  await release();
  await expect(search).toHaveAttribute('aria-busy', 'true');
  await expect(pages).toHaveAttribute('aria-busy', 'false');
  await expect(summary, 'the page change was applied, not lost').toHaveText('32 agencias · página 2 de 4');
  expect(sent.length).toBe(whileWaiting + 1);
  await release();
  await expect(summary).toContainText('página 1 de 1');
  await expect(search).toHaveAttribute('aria-busy', 'false');
  await query.fill('');
  await search.click();
  await expect(summary).toHaveText('32 agencias · página 1 de 4');
  // Superseded by a write (a row's action), which is held: while it is pending no collection is
  // marked busy and no item of a collection is disabled, as before this change.
  const itemsDisabled = () => page.locator('tbody button:disabled, .pager button:disabled').count();
  const disabledBefore = await itemsDisabled();
  hold();
  await pager('2').click();
  await expect(pages).toHaveAttribute('aria-busy', 'true');
  const before = sent.length;
  hold();
  await rows.first().locator('button[data-a="1"]').click();
  await expect.poll(() => sent.length).toBe(before + 1);
  await expect(search).toBeDisabled();
  await expect(pages).toHaveAttribute('aria-busy', 'false');
  await expect(table).not.toHaveAttribute('aria-busy', 'true');
  expect(await itemsDisabled()).toBe(disabledBefore);
  await release();
  await expect(search).toBeEnabled();
  await expect(page.locator('[data-luxel-context] [aria-busy="true"]')).toHaveCount(0);
  expect(await itemsDisabled()).toBe(disabledBefore);
  await expect(summary).toHaveText('32 agencias · página 1 de 4');
  await context.close();
});
