// Sprint 7 (docs/criteria-phase1d.md), against one luxel-host serving examples/03-luxel:
//   H-MODULE-BUDGETS     module sizes; Scenario A still downloads only the core
//   H-FORMS              guide (1–50 lines, server search, date, server total, idempotent submit),
//                        agencies (server pagination and search, three actions per row), cobranza
//                        (a variable number of bars)
//   H-NO-CLIENT-COMPUTE  with the server's answers blocked, changing inputs changes no total, chart
//                        or page (the dynamic half; the static half is tests/conformance)
//   H-I18N-BASE          es and en builds of one view: lang, texts, keys and arguments on the wire,
//                        the same runtime file
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { port } from './ports.mjs';
import { spawnLuxel } from './luxel-host.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const EXAMPLES = join(ROOT, 'examples');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const SCHEMA = `e2e_s7_${randomBytes(3).toString('hex')}`;
const PORT = port(191);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const RESULTS = join(import.meta.dirname, '.results', 'sprint7.json');
// The core's size in Sprint 6 was 8 168 B, and "does not grow" held until 0.2.0 (8 144 B). Since 0.2.2 the limit is
// the core budget the owner raised for ADR-071 (decision 10, docs/criteria-13.5-notes.md).
const SPRINT6_CORE_BROTLI = 8530; // 0.3.0 (ADR-072, owner decision 2026-12-21); 8 264 in 0.2.2 (ADR-071)
const results = {};
let host;
let db;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  host = spawnLuxel(process.execPath, ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'], {
    cwd: EXAMPLES,
    env: { ...process.env, PORT: String(PORT), DATABASE_URL, LUXEL_PG_SCHEMA: SCHEMA, LUXEL_PG_POOL: '5', LUXEL_VIEW_KEYS: `s7:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0' },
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
  await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await db.end();
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(RESULTS, JSON.stringify(results, null, 2));
});

async function session(browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/dom/login`);
  await page.locator('input[name=username]').fill('demo');
  await page.locator('input[name=password]').fill('luxel-demo');
  await page.locator('input[name=password]').press('Enter');
  await page.waitForURL(/secure-transfer$/);
  return { context, page };
}
const mounted = (page) => expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');
const moduleOf = (path) => /luxel-([a-z]+)\.[0-9a-f]{12}\.js$/.exec(path)?.[1] ?? path;
/** Event requests sent by the page (to count them). */
const eventCounter = (page) => {
  const sent = [];
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/_luxel/event') sent.push(r.postData());
  });
  return sent;
};
const settled = async (page) => {
  await page.waitForFunction(() => !document.querySelector('button[aria-busy="true"]') && ![...document.querySelectorAll('button[data-a], tbody button')].some((b) => b.disabled));
  await page.waitForTimeout(50);
};
const guides = async () => Number((await db.query(`SELECT count(*) FROM ${SCHEMA}.luxel_guides`)).rows[0].count);

/* ── H-MODULE-BUDGETS ─────────────────────────────────────────────── */

test('H-MODULE-BUDGETS: the core does not grow; each new or extended module ≤ 2 KiB; each page downloads only what it uses', async ({ browser }) => {
  const shipped = JSON.parse(readFileSync(join(ROOT, 'packages', 'runtime', 'dist', 'runtime-manifest.json'), 'utf8')).modules;
  const sizes = Object.fromEntries(Object.entries(shipped).map(([name, m]) => [name, m.brotli]));
  results.moduleBrotli = sizes;
  expect(sizes.core).toBeLessThanOrEqual(SPRINT6_CORE_BROTLI);
  for (const name of ['collection', 'forms', 'numeric']) expect(sizes[name], name).toBeLessThanOrEqual(2048);
  const { context, page } = await session(browser);
  const loaded = {};
  for (const path of ['/dom/secure-transfer', '/dom/guide', '/dom/agencies', '/dom/cobranza']) {
    const scripts = [];
    const listener = (r) => {
      if (/\/_luxel\/r\//.test(r.url())) scripts.push(moduleOf(new URL(r.url()).pathname));
    };
    page.on('request', listener);
    await page.goto(`${ORIGIN}${path}`);
    await mounted(page);
    await page.waitForTimeout(200);
    page.off('request', listener);
    loaded[path] = [...new Set(scripts)].sort();
  }
  results.modulesPerPage = loaded;
  expect(loaded['/dom/secure-transfer']).toEqual(['core']);
  // Sprint 8 (ADR-034): a page whose CSS does not fit the inline budget gets its rest through "styles". Under the
  // Sprints 8–12 budget (4 096 raw bytes) that was guide; under ADR-059's (8 KiB Brotli) guide's CSS fits, so the
  // module is expected exactly when the build split guide's CSS (its manifest names a critical CSS).
  const built = JSON.parse(readFileSync(join(ROOT, 'examples', '03-luxel', 'luxel.config.json'), 'utf8'));
  const guideSplit = Boolean(built.views.guide.criticalCss);
  expect(loaded['/dom/guide']).toEqual(['collection', 'core', 'forms', ...(guideSplit ? ['styles'] : [])]);
  results.guideCssSplit = guideSplit;
  expect(loaded['/dom/agencies']).toEqual(['collection', 'core']);
  expect(loaded['/dom/cobranza']).toEqual(['collection', 'core', 'numeric']);
  await context.close();
});

/* ── H-FORMS: guide ───────────────────────────────────────────────── */

test('H-FORMS guide: recalculated by the server on leaving a field (never per key), 1 to 50 lines, server search, date, idempotent submit of every line', async ({ browser }) => {
  const { context, page } = await session(browser);
  await page.goto(`${ORIGIN}/dom/guide`);
  await mounted(page);
  const sent = eventCounter(page);
  const rows = page.locator('tbody tr');
  const total = page.locator('output[data-zone="total"]');
  await expect(rows).toHaveCount(1);
  // Typing sends nothing; leaving the field sends one recalculation, and the server's total appears.
  const qty = rows.nth(0).locator('input');
  await qty.fill('');
  await qty.pressSequentially('12', { delay: 30 });
  await page.waitForTimeout(250);
  expect(sent.length, 'no event per keystroke').toBe(0);
  await qty.blur();
  await expect(total).toHaveText('$30.00'); // 12 × p01 ($2.50), computed by PostgreSQL
  expect(sent.length).toBe(1);
  // A select change recalculates too.
  await rows.nth(0).locator('select').selectOption('p07');
  await expect(total).toHaveText('$144.00');
  // Lines up to 50, then a refusal from the server.
  for (let i = 1; i < 50; i += 1) {
    await page.locator('button[data-zone="add"]').click();
    await expect(rows).toHaveCount(i + 1);
  }
  await expect(page.locator('[data-zone="count"]')).toHaveText('50 líneas');
  await page.locator('button[data-zone="add"]').click();
  await expect(page.locator('[data-zone="result"] [role="alert"]')).toContainText('máximo de 50');
  await expect(rows).toHaveCount(50);
  // Remove lines down to one, then the last one is refused.
  for (let i = 50; i > 2; i -= 1) {
    await rows.nth(1).locator('button[data-a="0"]').click();
    await expect(rows).toHaveCount(i - 1);
  }
  await expect(total).toHaveText('$144.00');
  await rows.nth(1).locator('button[data-a="0"]').click();
  await expect(rows).toHaveCount(1);
  await rows.nth(0).locator('button[data-a="0"]').click();
  await expect(page.locator('[data-zone="result"] [role="alert"]')).toContainText('al menos una línea');
  // Server search for the agency select.
  const before = await page.locator('select[name="agency"] option').count();
  await page.locator('input[name="agencyq"]').fill('Cusco');
  await page.locator('button[data-zone="search"]').click();
  await expect(page.locator('select[name="agency"] option')).not.toHaveCount(before);
  const options = await page.locator('select[name="agency"] option').allTextContents();
  expect(options.every((o) => o.includes('Cusco'))).toBe(true);
  await page.locator('select[name="agency"]').selectOption({ index: 0 });
  await page.locator('input[name="date"]').fill('2026-11-30');
  // Two lines, then a double click on submit: one guide.
  await page.locator('button[data-zone="add"]').click();
  await expect(rows).toHaveCount(2);
  await rows.nth(1).locator('select').selectOption('p03');
  await rows.nth(1).locator('input').fill('4');
  await rows.nth(1).locator('input').blur();
  await expect(total).toHaveText('$156.00');
  const n = await guides();
  await page.locator('button[data-zone="submit"]').dblclick();
  await expect(page.locator('[data-zone="result"] p')).toContainText('registrada');
  await settled(page);
  expect(await guides()).toBe(n + 1);
  const saved = (await db.query(`SELECT total_cents, lines FROM ${SCHEMA}.luxel_guides ORDER BY id DESC LIMIT 1`)).rows[0];
  expect(saved).toEqual({ total_cents: '15600', lines: 2 });
  await expect(rows).toHaveCount(1);
  await expect(total).toHaveText('$0.00');
  results.guide = { eventsPerKeystroke: 0, lines: { max: 50, min: 1 }, search: options.length, guideTotalCents: 15600, submitsOnDoubleClick: 1 };
  await context.close();
});

/* ── H-FORMS: agencies ────────────────────────────────────────────── */

test('H-FORMS agencies: a table paginated and searched on the server, three actions per row', async ({ browser }) => {
  const { context, page } = await session(browser);
  await page.goto(`${ORIGIN}/dom/agencies`);
  await mounted(page);
  const rows = page.locator('tbody tr');
  await expect(rows).toHaveCount(10);
  await expect(page.locator('[data-zone="summary"]')).toHaveText('32 agencias · página 1 de 4');
  await page.locator('.pager button', { hasText: '3' }).click();
  await expect(page.locator('[data-zone="summary"]')).toHaveText('32 agencias · página 3 de 4');
  await expect(rows.first().locator('td').first()).toHaveText('AG-041');
  // Three actions on one row.
  const row = rows.first();
  const badge = row.locator('td').nth(3).locator('span');
  const wasActive = (await badge.getAttribute('class')) === 'badge badge--on';
  await row.locator('button[data-a="0"]').click();
  await expect(badge).toHaveAttribute('class', wasActive ? 'badge badge--off' : 'badge badge--on');
  await row.locator('button[data-a="1"]').click();
  await expect(row.locator('td').nth(1)).toContainText('⚑');
  await row.locator('button[data-a="2"]').click();
  await expect(page.locator('[data-zone="detail"]')).toContainText('AG-041');
  // Search on the server.
  await page.locator('input[name="q"]').fill('Cusco');
  await page.locator('button[data-zone="search"]').click();
  await expect(page.locator('[data-zone="summary"]')).toContainText('página 1 de 1');
  const cities = await rows.locator('td:nth-child(3)').allTextContents();
  expect(cities.length).toBeGreaterThan(0);
  expect(cities.every((c) => c === 'Cusco')).toBe(true);
  await page.locator('input[name="q"]').fill('zzz');
  await page.locator('button[data-zone="search"]').click();
  await expect(page.locator('[data-zone="summary"]')).toHaveText('Ninguna agencia coincide con «zzz».');
  await expect(rows).toHaveCount(0);
  results.agencies = { pageSize: 10, pages: 4, actionsPerRow: 3, search: cities.length };
  await context.close();
});

/* ── H-FORMS: cobranza ────────────────────────────────────────────── */

test('H-FORMS cobranza: chart scale and values from the server; a variable number of bars', async ({ browser }) => {
  const { context, page } = await session(browser);
  await page.goto(`${ORIGIN}/dom/cobranza`);
  await mounted(page);
  const bars = page.locator('ul.bars li');
  const count2026 = await bars.count();
  const box2026 = await page.locator('svg.chart').getAttribute('viewBox');
  await page.locator('.pager button', { hasText: '2025' }).click();
  await expect(page.locator('[data-zone="summary"]')).toContainText('2025');
  const count2025 = await bars.count();
  const box2025 = await page.locator('svg.chart').getAttribute('viewBox');
  expect(count2025).not.toBe(count2026);
  expect(box2025).not.toBe(box2026);
  expect(box2025).toMatch(/^0 0 12 \d+$/);
  const heights = await page.locator('svg.chart rect').evaluateAll((rects) => rects.map((r) => Number(r.getAttribute('height'))));
  expect(heights).toHaveLength(12);
  // The largest column is exactly the scale: the server sent both, nothing was computed here.
  expect(Math.max(...heights)).toBe(Number(box2025.split(' ')[3]));
  results.cobranza = { bars: { 2026: count2026, 2025: count2025 }, viewBox: { 2026: box2026, 2025: box2025 } };
  await context.close();
});

/* ── H-NO-CLIENT-COMPUTE (dynamic half) ───────────────────────────── */

test('H-NO-CLIENT-COMPUTE: with the server\'s answers blocked, changing inputs changes no total, no chart and no page', async ({ browser }) => {
  const { context, page } = await session(browser);
  const snapshot = (selectors) => page.evaluate((list) => list.map((s) => [...document.querySelectorAll(s)].map((e) => `${e.textContent}|${e.getAttribute('viewBox') ?? ''}|${e.getAttribute('height') ?? ''}|${e.getAttribute('width') ?? ''}`).join(';')), selectors);
  const observed = {};
  for (const [path, selectors, act] of [
    [
      '/dom/guide',
      ['output[data-zone="total"]', 'tbody td:nth-child(3)', 'tbody tr', '[data-zone="count"]'],
      async () => {
        const qty = page.locator('tbody tr').first().locator('input');
        await qty.fill('99');
        await qty.blur();
        await page.locator('tbody tr').first().locator('select').selectOption('p12');
        await page.locator('button[data-zone="add"]').click();
      },
    ],
    ['/dom/agencies', ['tbody tr', '[data-zone="summary"]'], async () => page.locator('.pager button', { hasText: '2' }).click()],
    ['/dom/cobranza', ['svg.chart', 'svg.chart rect', 'ul.bars li', 'ul.bars svg', 'ul.bars rect', '[data-zone="total"]'], async () => page.locator('.pager button', { hasText: '2025' }).click()],
  ]) {
    await page.goto(`${ORIGIN}${path}`);
    await mounted(page);
    const before = await snapshot(selectors);
    await page.route('**/_luxel/event', (route) => route.abort());
    await act();
    await page.waitForTimeout(600);
    const after = await snapshot(selectors);
    await page.unroute('**/_luxel/event');
    expect(after, path).toEqual(before);
    observed[path] = 'unchanged';
  }
  results.noClientCompute = observed;
  await context.close();
});

/* ── H-I18N-BASE ──────────────────────────────────────────────────── */

test('H-I18N-BASE: one view built in es and in en from catalogs; lang per page; keys and arguments on the wire; the same runtime file', async ({ browser }) => {
  const { context, page } = await session(browser);
  const core = {};
  for (const [path, lang, title] of [
    ['/dom/cobranza', 'es-PE', 'Cobranza'],
    ['/dom/cobranza-en', 'en-US', 'Collections'],
  ]) {
    await page.goto(`${ORIGIN}${path}`);
    await mounted(page);
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await expect(page.locator('h1')).toHaveText(title);
    core[path] = await page.locator('script[type="module"][src*="luxel-core"]').getAttribute('src');
  }
  expect(core['/dom/cobranza-en']).toBe(core['/dom/cobranza']);
  await expect(page.locator('[data-zone="m1"]')).toHaveText('Jan');
  await expect(page.locator('[data-zone="updated"]')).toHaveText('Nov 30, 2026');
  await expect(page.locator('[data-zone="total"]')).toContainText('PEN');
  // An event of the English page: the server answers with keys and arguments, never a phrase.
  const answer = page.waitForResponse((r) => new URL(r.url()).pathname === '/_luxel/event');
  await page.locator('.pager button', { hasText: '2025' }).click();
  const body = await (await answer).json();
  const texts = JSON.stringify(body);
  const summary = body[1].find((op) => op[1]?.t && Array.isArray(op[1].t) && typeof op[1].t[0] === 'number');
  expect(summary, 'the summary travels as [index, ...args]').toBeTruthy();
  expect(texts).not.toMatch(/agencias|agencies|cobranza|collections/i);
  await expect(page.locator('[data-zone="summary"]')).toHaveText(/^\d agenc(y|ies) with collections in 2025$/);
  // A refusal of the framework is a key too (an unknown period sent by hand).
  results.i18n = { lang: { es: 'es-PE', en: 'en-US' }, sameCore: core['/dom/cobranza'], summaryWire: summary };
  await context.close();
});
