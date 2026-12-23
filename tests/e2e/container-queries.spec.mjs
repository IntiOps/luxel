// 0.2.3, container SIZE queries, against one luxel-host serving examples/03-luxel, on /dom/agencies.
// The view's own stylesheet (examples/03-luxel/src/styles/agencies.css) makes the sheet a size
// container; below 30rem of SHEET width the search row and each row's actions stack. The test shows
// that the layout follows the width the container is given and not the viewport's:
//
//   1. a wide viewport and a wide sheet: side by side;
//   2. the same wide viewport, the sheet's parent made narrow: stacked;
//   3. a viewport narrower than any phone breakpoint a media query would use for this, with the sheet
//      still wider than 30rem: side by side again.
//
// The width is changed through the CSSOM of one element by the test (the page's CSP allows no inline
// style and none is written); the app has no JavaScript of its own and computes nothing.
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { port } from './ports.mjs';
import { originFor } from './tls-front.mjs';
import { spawnLuxel } from './luxel-host.mjs';

const EXAMPLES = join(import.meta.dirname, '..', '..', 'examples');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const SCHEMA = `e2e_cq_${randomBytes(3).toString('hex')}`;
const PORT = port(184);
const DIRECT = `http://127.0.0.1:${PORT}`;
// The origin the browser uses: the host itself, or in WebKit a TLS front before it (tests/e2e/tls-front.mjs).
let ORIGIN = DIRECT;
let front;
let host;
let db;

test.beforeAll(async ({ browserName }) => {
  db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  host = spawnLuxel(process.execPath, ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'], {
    cwd: EXAMPLES,
    env: { ...process.env, PORT: String(PORT), DATABASE_URL, LUXEL_PG_SCHEMA: SCHEMA, LUXEL_PG_POOL: '5', LUXEL_VIEW_KEYS: `cq:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 100; i += 1) {
    try {
      if ((await fetch(`${DIRECT}/healthz`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  front = await originFor(browserName, PORT, port(183));
  ORIGIN = front.origin;
});

test.afterAll(async () => {
  front?.stop();
  host?.kill();
  await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await db.end();
});

test('container size queries: the agencies sheet adapts to the width of its container, not of the viewport', async ({ browser }) => {
  const context = await browser.newContext({ ...front.contextOptions, viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const violations = [];
  page.on('console', (message) => {
    if (/Content Security Policy|Refused to/i.test(message.text())) violations.push(message.text());
  });
  await page.goto(`${ORIGIN}/dom/login`);
  await page.locator('input[name=username]').fill('demo');
  await page.locator('input[name=password]').fill('luxel-demo');
  await page.locator('input[name=password]').press('Enter');
  await page.waitForURL(/secure-transfer$/);
  await page.goto(`${ORIGIN}/dom/agencies`);
  await expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');

  const sheet = page.locator('.sheet');
  const search = page.locator('.sheet__search');
  const actions = page.locator('tbody tr').first().locator('.sheet__actions');
  const direction = (locator) => locator.evaluate((el) => getComputedStyle(el).flexDirection);
  const box = async (locator) => (await locator.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
  /** Whether the search field and its button are side by side (the button starts right of the field). */
  const sideBySide = async () => {
    const field = await box(search.locator('input[name="q"]'));
    const button = await box(search.locator('button'));
    return button.x >= field.x + field.width && button.y < field.y + field.height;
  };
  /** Whether a row's three actions are one above the other. */
  const stacked = async () => {
    const [first, second] = [await box(actions.locator('button').nth(0)), await box(actions.locator('button').nth(1))];
    return second.y >= first.y + first.height;
  };

  // The compiled page declares the container and carries the query (nothing was dropped on the way).
  expect(await sheet.evaluate((el) => [getComputedStyle(el).containerType, getComputedStyle(el).containerName])).toEqual(['inline-size', 'sheet']);

  // 1. Wide viewport, wide sheet.
  expect((await box(sheet)).width).toBeGreaterThan(480);
  expect(await direction(search)).toBe('row');
  expect(await direction(actions)).toBe('row');
  expect(await sideBySide()).toBe(true);
  expect(await stacked()).toBe(false);

  // 2. The same viewport; only the space the sheet is given changes.
  await sheet.locator('xpath=..').evaluate((el) => el.style.setProperty('width', '420px'));
  expect(page.viewportSize()).toEqual({ width: 1280, height: 900 });
  expect((await box(sheet)).width).toBeLessThanOrEqual(420);
  await expect.poll(() => direction(search)).toBe('column');
  expect(await direction(actions)).toBe('column');
  expect(await sideBySide()).toBe(false);
  expect(await stacked()).toBe(true);

  // 3. The container wide again and the viewport narrow: a viewport query at this width would have
  // changed the layout; the container query does not, because the sheet is still wider than 30rem.
  await sheet.locator('xpath=..').evaluate((el) => el.style.removeProperty('width'));
  await page.setViewportSize({ width: 620, height: 900 });
  expect((await box(sheet)).width).toBeGreaterThan(480);
  expect((await box(sheet)).width).toBeLessThanOrEqual(620);
  await expect.poll(() => direction(search)).toBe('row');
  expect(await direction(actions)).toBe('row');
  expect(await sideBySide()).toBe(true);

  // The table still works after the layout changed: a page is read and shown.
  await page.locator('.pager button', { hasText: '2' }).click();
  await expect(page.locator('[data-zone="summary"]')).toHaveText('32 agencias · página 2 de 4');
  expect(violations).toEqual([]);
  await context.close();
});
