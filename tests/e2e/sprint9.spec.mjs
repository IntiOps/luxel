// Sprint 9 (docs/criteria-phase2a.md), against examples/03-luxel:
//   H-TOMBSTONE  two pages of /dom/corrections and a dashboard opened at the same version; one
//                annuls, the other (stale) corrects, the dashboard polls: each ends up showing
//                exactly what a page loaded now shows — no annulled movement, no old amount, no
//                mixed state; /transactions never lists an annulled movement.
//   H-NO-CLIENT-COMPUTE  with the answers blocked, annulling and correcting change nothing.
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { spawnLuxel } from './luxel-host.mjs';
import { port } from './ports.mjs';

const EXAMPLES = join(import.meta.dirname, '..', '..', 'examples');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const SCHEMA = `e2e_s9_${randomBytes(3).toString('hex')}`;
const PORT = port(196);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const RESULTS = join(import.meta.dirname, '.results', 'sprint9.json');
const results = {};
let host;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  host = spawnLuxel(process.execPath, ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'], {
    cwd: EXAMPLES,
    env: { ...process.env, PORT: String(PORT), DATABASE_URL, LUXEL_PG_SCHEMA: SCHEMA, LUXEL_PG_POOL: '4', LUXEL_VIEW_KEYS: `s9:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0' },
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
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(RESULTS, JSON.stringify(results, null, 2));
});

async function signIn(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/dom/login`);
  await page.locator('input[name=username]').fill('demo');
  await page.locator('input[name=password]').fill('luxel-demo');
  await page.locator('input[name=password]').press('Enter');
  await page.waitForURL(/secure-transfer$/);
  return context;
}
const mounted = (page) => expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');
const rows = (page) => page.locator('tbody tr').evaluateAll((trs) => trs.map((tr) => [...tr.querySelectorAll('td')].slice(0, 4).map((td) => td.textContent?.trim()).join(' | ')));
async function open(context, view) {
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/dom/${view}`);
  await mounted(page);
  return page;
}
/** What a page loaded now shows (the reference every stale page must reach). */
async function fresh(context, view) {
  const page = await open(context, view);
  const shown = { rows: await rows(page), kpis: view === 'dashboard' ? await page.locator('[data-zone=income], [data-zone=spend], [data-zone=net], [data-zone=caption]').allTextContents() : [] };
  await page.close();
  return shown;
}

test('H-TOMBSTONE: an annulment and a correction reach pages at older versions exactly', async ({ browser }) => {
  const context = await signIn(browser);
  const a = await open(context, 'corrections');
  const b = await open(context, 'corrections');
  const dash = await open(context, 'dashboard');
  const initial = await rows(a);
  expect(await rows(b)).toEqual(initial);
  const annulled = initial[1];
  // A annuls the second movement.
  await a.locator('tbody tr').nth(1).getByRole('button', { name: 'Anular' }).click();
  await expect(a.locator('[data-zone=result]')).toContainText('Movimiento anulado');
  expect(await rows(a)).not.toContain(annulled);
  expect(await rows(a)).toEqual((await fresh(context, 'corrections')).rows);
  // B still shows the annulled movement (its version is older): it corrects the fourth one.
  expect(await rows(b)).toContain(annulled);
  const target = initial[3];
  await b.locator('input[name=amount]').fill('77.70');
  await b.locator('tbody tr').nth(3).getByRole('button', { name: 'Corregir' }).click();
  await expect(b.locator('[data-zone=result]')).toContainText('Movimiento corregido');
  const afterB = await rows(b);
  expect(afterB, 'the stale page no longer shows the movement another page annulled').not.toContain(annulled);
  expect(afterB, 'nor the old amount of the corrected one').not.toContain(target);
  expect(afterB.some((r) => r.includes('77.70')), 'it shows the corrected amount').toBe(true);
  const now = await fresh(context, 'corrections');
  expect(afterB).toEqual(now.rows);
  // A is stale now (B corrected after it): its next action brings it to the same list.
  await a.locator('tbody tr').nth(0).getByRole('button', { name: 'Anular' }).click();
  await expect(a.locator('[data-zone=result]')).toContainText('Movimiento anulado');
  const finalA = await rows(a);
  expect(finalA).toEqual((await fresh(context, 'corrections')).rows);
  // The dashboard opened before all of it: its poll (every 5 s) brings it to a fresh one.
  await expect.poll(async () => JSON.stringify({ rows: await rows(dash), kpis: await dash.locator('[data-zone=income], [data-zone=spend], [data-zone=net], [data-zone=caption]').allTextContents() }), { timeout: 15_000 }).toBe(JSON.stringify(await fresh(context, 'dashboard')));
  // /transactions never lists an annulled movement.
  const tx = await open(context, 'transactions');
  const description = annulled.split(' | ')[1];
  await tx.locator('input[name=q]').fill(description.slice(0, 30));
  await tx.getByRole('button', { name: 'Aplicar' }).click();
  await expect(tx.locator('[data-zone=summary]')).toBeVisible();
  await tx.waitForTimeout(300);
  expect((await rows(tx)).filter((r) => r === annulled)).toEqual([]);
  results.tombstone = { annulled, corrected: target, staleCorrector: afterB.slice(0, 4), dashboard: 'reached a fresh load by polling' };
  await context.close();
});

test('H-NO-CLIENT-COMPUTE corrections: with the answers blocked, annulling and correcting change nothing', async ({ browser }) => {
  const context = await signIn(browser);
  const page = await open(context, 'corrections');
  await page.route('**/_luxel/event', (r) => r.abort());
  const frozen = await page.locator('table').textContent();
  await page.locator('tbody tr').nth(0).getByRole('button', { name: 'Anular' }).click();
  await page.locator('input[name=amount]').fill('1.00');
  await page.locator('tbody tr').nth(1).getByRole('button', { name: 'Corregir' }).click();
  await page.waitForTimeout(500);
  expect(await page.locator('table').textContent()).toBe(frozen);
  await context.close();
});
