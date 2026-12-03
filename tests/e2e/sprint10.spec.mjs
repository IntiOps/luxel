// Sprint 10, against examples/03-luxel: a regression found by H-DX-AGENT. A row action whose label
// is an item field ("Desactivar"/"Activar", "Marcar"/"Desmarcar" on /dom/agencies) had no text slot
// mark in the compiled row template: the server's first paint showed the label, but rows cloned for
// another page were blank and a changed label never reached the page.
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { spawnLuxel } from './luxel-host.mjs';
import { port } from './ports.mjs';

const EXAMPLES = join(import.meta.dirname, '..', '..', 'examples');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const SCHEMA = `e2e_s10_${randomBytes(3).toString('hex')}`;
const PORT = port(197);
const ORIGIN = `http://127.0.0.1:${PORT}`;
let host;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  host = spawnLuxel(process.execPath, ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'], {
    cwd: EXAMPLES,
    env: { ...process.env, PORT: String(PORT), DATABASE_URL, LUXEL_PG_SCHEMA: SCHEMA, LUXEL_PG_POOL: '4', LUXEL_VIEW_KEYS: `s10:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 300; i += 1) {
    try {
      if ((await fetch(`${ORIGIN}/healthz`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('host did not start');
});

test.afterAll(async () => {
  host?.kill();
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await db.end();
});

test('row actions keep their item-field labels on a new page and after a change', async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/dom/login`);
  await page.locator('input[name=username]').fill('demo');
  await page.locator('input[name=password]').fill('luxel-demo');
  await page.locator('input[name=password]').press('Enter');
  await page.waitForURL(/secure-transfer$/);
  await page.goto(`${ORIGIN}/dom/agencies`);
  await expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');
  const labels = (row) => row.locator('button[data-a]').allTextContents();
  const first = page.locator('tbody tr').first();
  expect((await labels(first)).every((l) => l.trim() !== '')).toBe(true);
  // A new page: every row is cloned from the template and filled in the browser.
  await page.locator('.pager button', { hasText: '2' }).click();
  await expect(page.locator('[data-zone="summary"]')).toContainText('página 2');
  for (const row of await page.locator('tbody tr').all()) {
    const [toggle, flag, show] = await labels(row);
    expect(['Activar', 'Desactivar']).toContain(toggle);
    expect(['Marcar', 'Desmarcar']).toContain(flag);
    expect(show).toBe('Ver');
  }
  // A changed label reaches the page.
  const row = page.locator('tbody tr').first();
  const before = (await labels(row))[0];
  await row.locator('button[data-a="0"]').click();
  await expect(row.locator('button[data-a="0"]')).toHaveText(before === 'Activar' ? 'Desactivar' : 'Activar');
  await context.close();
});
