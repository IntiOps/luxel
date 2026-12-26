// 0.2.3 (GAPS, S10 and S12.3 D4): a <Collection label> is the accessible name of its list, on the
// lab's agencies view (examples/03-luxel): the table body is "Agencias", the pages are "Páginas".
// The names are read from the accessibility tree the browser builds (roles and names), not from the
// attribute, and they stay after the runtime changes the lists.
import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { spawnLuxel } from '../e2e/luxel-host.mjs';
import { port } from '../e2e/ports.mjs';
import { originFor } from '../e2e/tls-front.mjs';
import { DATABASE_URL, EXAMPLES } from './helpers.mjs';

const SCHEMA = `a11y_label_${randomBytes(3).toString('hex')}`;
const PORT = port(188);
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
    env: { ...process.env, PORT: String(PORT), DATABASE_URL, LUXEL_PG_SCHEMA: SCHEMA, LUXEL_PG_POOL: '5', LUXEL_VIEW_KEYS: `label:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 100; i += 1) {
    try {
      if ((await fetch(`${DIRECT}/healthz`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  front = await originFor(browserName, PORT, port(180));
  ORIGIN = front.origin;
});

test.afterAll(async () => {
  front?.stop();
  host?.kill();
  await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await db.end();
});

async function agencies(page) {
  await page.goto(`${ORIGIN}/dom/login`);
  await page.locator('input[name=username]').fill('demo');
  await page.locator('input[name=password]').fill('luxel-demo');
  await page.locator('input[name=password]').press('Enter');
  await page.waitForURL(/secure-transfer$/);
  await page.goto(`${ORIGIN}/dom/agencies`);
}

test('collection label: the lists of the agencies view have their label as accessible name, before and after the runtime', async ({ browser }) => {
  const context = await browser.newContext(front.contextOptions);
  const page = await context.newPage();
  await agencies(page);
  await expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');
  // Without JavaScript (the same session): the names are in the page the server sent.
  const plain = await browser.newContext({ ...front.contextOptions, javaScriptEnabled: false, storageState: await context.storageState() });
  const first = await plain.newPage();
  await first.goto(`${ORIGIN}/dom/agencies`);
  await expect(first.getByRole('group', { name: 'Páginas', exact: true })).toHaveCount(1);
  await expect(first.getByRole('rowgroup', { name: 'Agencias', exact: true })).toHaveCount(1);
  await expect(first.getByRole('rowgroup', { name: 'Agencias', exact: true }).getByRole('row')).toHaveCount(10);
  // 0.5.0: each header cell says it heads a column (`scope="col"`), in the page the server sent.
  await expect(first.getByRole('columnheader')).toHaveCount(6);
  await expect(first.locator('thead th[scope="col"]')).toHaveCount(6);
  await expect(first.locator('th:not([scope])')).toHaveCount(0);
  await expect(first.getByRole('columnheader', { name: 'Saldo', exact: true })).toHaveAttribute('scope', 'col');
  await plain.close();

  const pages = page.getByRole('group', { name: 'Páginas', exact: true });
  const rows = page.getByRole('rowgroup', { name: 'Agencias', exact: true });
  await expect(pages).toHaveCount(1);
  await expect(rows).toHaveCount(1);
  // The named elements are the collections' lists, and their items are reached through the name.
  await expect(pages).toHaveAttribute('data-zone', 'pages');
  await expect(rows).toHaveAttribute('data-zone', 'rows');
  await expect(pages.getByRole('button')).toHaveCount(4);
  await expect(rows.getByRole('row')).toHaveCount(10);
  // The header's row group has no name of its own: only the collection is named.
  await expect(page.getByRole('rowgroup')).toHaveCount(2);
  // A read changes both lists; the names stay, and a list is never named twice.
  await pages.getByRole('button', { name: '4', exact: true }).click();
  await expect(page.locator('[data-zone="summary"]')).toHaveText('32 agencias · página 4 de 4');
  await expect(rows.getByRole('row')).toHaveCount(2);
  await expect(page.getByRole('group', { name: 'Páginas', exact: true })).toHaveCount(1);
  await expect(page.getByRole('rowgroup', { name: 'Agencias', exact: true })).toHaveCount(1);
  // 0.5.0: the header cells keep their scope after the runtime changed the rows under them.
  await expect(page.getByRole('columnheader')).toHaveCount(6);
  await expect(page.locator('thead th[scope="col"]')).toHaveCount(6);
  // While a read is pending the list is busy and keeps its name (ADR-071 decision 11).
  let held;
  await page.route('**/_luxel/event', (route) => {
    held = route;
  });
  await pages.getByRole('button', { name: '1', exact: true }).click();
  await expect(pages).toHaveAttribute('aria-busy', 'true');
  await expect(page.getByRole('group', { name: 'Páginas', exact: true })).toHaveCount(1);
  await held.continue();
  await expect(page.locator('[data-zone="summary"]')).toHaveText('32 agencias · página 1 de 4');
  await expect(pages).toHaveAttribute('aria-busy', 'false');
  await context.close();
});
