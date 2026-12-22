// Sprint 8 (docs/criteria-phase1e.md), against examples/03-luxel:
//   H-STREAM-SAFE        CLS ≤ 0.02 with the early send (data read delayed 100 ms and 1 500 ms);
//                        screenshots at the first paint (the template, no data yet) and at the end
//   H-CSS-CRITICAL       guide and transactions: the first paint with only the inlined critical CSS looks
//                        like the page with its whole CSS linked; CLS 0 when the rest arrives. Since ADR-059
//                        (8 KiB Brotli) their CSS fits the default budget, so this test builds its own copy of
//                        the app with the Sprints 8–12 budget (4 096 raw bytes) to keep the split covered
//   H-DASH               the poll carries the page's version; nothing changed → an answer with no op;
//                        a change → only the zones it touched; with the answers blocked no value moves
//   H-NO-CLIENT-COMPUTE  /transactions: with the answers blocked, changing filters changes nothing
//   H-MODULE-BUDGETS v2  core ≤ 8 144 B; poll and styles ≤ 2 KiB; Scenario A downloads only the core.
//                        Since 0.2.2 the core budget is 8 264 B (owner decision, 2026-12-21: ADR-071 decision 10,
//                        docs/criteria-13.5-notes.md); the criterion's own text keeps 8 144 B.
//                        Since 0.3.0 it is 8 530 B and the module `late` (≤ 2 KiB) reads an answer in parts
//                        (owner decision, 2026-12-21: ADR-072)
// The headers, the early part and the error state after the first byte: tests/security/sprint8.test.mjs.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { ledgerOps } from '../../examples/shared/server/ledger.mjs';
import { spawnLuxel } from './luxel-host.mjs';
import { port } from './ports.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const EXAMPLES = join(ROOT, 'examples');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const SCHEMA = `e2e_s8_${randomBytes(3).toString('hex')}`;
const KEYS = `s8:${randomBytes(32).toString('base64')}`;
const PORTS = { main: port(192), slow: port(193), slower: port(194), linked: port(195), critical: port(190) };
// H-CSS-CRITICAL's own build: a copy of 03-luxel next to it (its styles are ../shared/…), built and served with the
// Sprints 8–12 inline budget so guide's and transactions' CSS is split (ADR-034); removed in afterAll.
const CRITICAL = '03-a measurement container';
const SPLIT_BUDGET = { LUXEL_CSS_INLINE_LIMIT: '4096', LUXEL_CSS_INLINE_MEASURE: 'raw' };
const origin = (name) => `http://127.0.0.1:${PORTS[name]}`;
const RESULTS = join(import.meta.dirname, '.results', 'sprint8.json');
const SCREENS = join(import.meta.dirname, '.results', 'sprint8-screens');
// ADR-071 decision 10: 8 144 B until 0.2.0.
const CORE_BUDGET = 8530;
const { PNG } = createRequire(import.meta.url)('playwright-core/lib/utilsBundle');
/** Pixels that differ between two screenshots of the same size (-1 when the sizes differ). */
function differing(a, b) {
  const x = PNG.sync.read(a);
  const y = PNG.sync.read(b);
  if (x.width !== y.width || x.height !== y.height) return -1;
  let n = 0;
  for (let i = 0; i < x.data.length; i += 4) if (x.data[i] !== y.data[i] || x.data[i + 1] !== y.data[i + 1] || x.data[i + 2] !== y.data[i + 2]) n += 1;
  return n;
}
/** Anti-aliasing noise allowed after a late stylesheet repaints (of about 1.3 million pixels). */
const REPAINT_NOISE_PX = 100;
const results = {};
const hosts = [];
let db;

test.describe.configure({ mode: 'serial' });

function start(name, env, config = '03-luxel/luxel.config.json') {
  hosts.push(
    spawnLuxel(process.execPath, ['node_modules/@luxel-framework/gateway/dist/src/cli.js', config], {
      cwd: EXAMPLES,
      env: { ...process.env, PORT: String(PORTS[name]), DATABASE_URL, LUXEL_PG_SCHEMA: SCHEMA, LUXEL_PG_POOL: '4', LUXEL_VIEW_KEYS: KEYS, LUXEL_GATEWAY_LOG: '0', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0', ...env },
      stdio: ['ignore', 'ignore', 'inherit'],
    }),
  );
}
async function healthy(name) {
  for (let i = 0; i < 300; i += 1) {
    try {
      if ((await fetch(`${origin(name)}/healthz`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${name} did not start`);
}

test.beforeAll(async () => {
  db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  start('main', {});
  await healthy('main'); // migrates and seeds the schema first
  start('slow', { LUXEL_DATA_LATENCY_MS: '100' });
  start('slower', { LUXEL_DATA_LATENCY_MS: '1500' });
  start('linked', { LUXEL_CSS: 'link' });
  const copy = join(EXAMPLES, CRITICAL);
  rmSync(copy, { recursive: true, force: true });
  const generated = /\/(\.luxel|manifests|pages|assets)(\/|$)|\/luxel\.config[^/]*\.json$| \d+(\.[a-z]+)?$/;
  cpSync(join(EXAMPLES, '03-luxel'), copy, { recursive: true, filter: (src) => !generated.test(src.slice(join(EXAMPLES, '03-luxel').length)) });
  execFileSync(process.execPath, ['node_modules/@luxel-framework/cli/dist/src/cli.js', 'build', '--root', CRITICAL], { cwd: EXAMPLES, env: { ...process.env, ...SPLIT_BUDGET }, stdio: 'ignore' });
  start('critical', SPLIT_BUDGET, `${CRITICAL}/luxel.config.json`);
  for (const name of ['slow', 'slower', 'linked', 'critical']) await healthy(name);
  mkdirSync(SCREENS, { recursive: true });
});

test.afterAll(async () => {
  for (const h of hosts) h.kill();
  rmSync(join(EXAMPLES, CRITICAL), { recursive: true, force: true });
  await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await db.end();
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(RESULTS, JSON.stringify(results, null, 2));
});

async function session(browser, name, user = 'demo', password = 'luxel-demo', options = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, ...options });
  await context.addInitScript(() => {
    window.__cls = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (!e.hadRecentInput) window.__cls += e.value;
    }).observe({ type: 'layout-shift', buffered: true });
  });
  const page = await context.newPage();
  await page.goto(`${origin(name)}/dom/login`);
  await page.locator('input[name=username]').fill(user);
  await page.locator('input[name=password]').fill(password);
  await page.locator('input[name=password]').press('Enter');
  await page.waitForURL(/secure-transfer$/);
  return { context, page };
}
const mounted = (page) => expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');
const MARKERS = {
  'secure-transfer': /\$\d{1,3}(,\d{3})*\.\d{2}/,
  guide: /\d+ líneas?$/,
  agencies: /\d+ agencias · página/,
  cobranza: /agencias? con cobranza en \d{4}/,
  dashboard: /\d[\d,]* movimientos? en noviembre de 2026/,
  transactions: /\d[\d,]* movimientos? · página \d+ de \d+/,
  'device-panel': /DEV-\d\d/,
  multi: /DEV-\d\d/,
};

/* ── H-STREAM-SAFE: CLS and screenshots ───────────────────────────── */

test('H-STREAM-SAFE: CLS ≤ 0.02 with the early send (reads delayed 100 ms and 1 500 ms); screenshots before the data and at the end', async ({ browser }) => {
  test.setTimeout(300_000);
  const cls = {};
  for (const name of ['slow', 'slower']) {
    const { context, page } = await session(browser, name);
    for (const view of Object.keys(MARKERS)) {
      await page.goto('about:blank');
      await page.evaluate(() => {
        window.__cls = 0;
      });
      const navigation = page.goto(`${origin(name)}/dom/${view}`, { waitUntil: 'commit' });
      await navigation;
      if (name === 'slower') {
        // While the data is still being read (1.5 s), only the head and the critical CSS have
        // arrived: the first paint is the page's background, nothing that can move (ADR-033).
        await page.waitForTimeout(400);
        await page.screenshot({ path: join(SCREENS, `${view}-before-data.png`) });
      }
      await expect(page.getByText(MARKERS[view]).first()).toBeVisible({ timeout: 30_000 });
      await page.waitForLoadState('load');
      await page.waitForTimeout(300);
      if (name === 'slower') await page.screenshot({ path: join(SCREENS, `${view}-end.png`) });
      const value = await page.evaluate(() => window.__cls);
      cls[`${name} ${view}`] = Number(value.toFixed(4));
      expect(value, `${name} ${view}`).toBeLessThanOrEqual(0.02);
    }
    await context.close();
  }
  results.cls = cls;
});

/* ── H-CSS-CRITICAL: the first paint looks like the whole CSS ─────── */

test('H-CSS-CRITICAL: the views whose CSS does not fit the inline budget (guide, transactions, under 4 096 raw bytes) paint with the inlined critical CSS exactly as with their whole CSS; nothing moves when the rest arrives', async ({ browser }) => {
  const shots = {};
  const shot = async (name, view, { blockRest = false, scheme = 'light', width = 1280 } = {}) => {
    const { context, page } = await session(browser, name, 'demo', 'luxel-demo', { colorScheme: scheme, viewport: { width, height: 1000 } });
    if (blockRest) await page.route(/\/_luxel\/a\/[a-z-]+\.page\.[0-9a-f]{12}\.css$/, (r) => r.abort());
    await page.goto(`${origin(name)}/dom/${view}`);
    await mounted(page);
    await page.waitForTimeout(300);
    const links = await page.evaluate(() => [...document.querySelectorAll('link[data-luxel-css]')].map((l) => l.rel));
    const cls = await page.evaluate(() => window.__cls);
    // Native <select> and date controls draw a few pixels differently from load to load (also
    // between two loads of the same page); they are masked.
    const png = await page.screenshot({ fullPage: true, mask: [page.locator('select'), page.locator('input[type="date"]')] });
    await context.close();
    return { png, links, cls };
  };
  const split = JSON.parse(readFileSync(join(EXAMPLES, CRITICAL, 'luxel.config.json'), 'utf8')).views;
  for (const view of ['guide', 'transactions']) expect(split[view].criticalCss, `${view}: its CSS is split under the 4 096-raw-byte budget`).toBeTruthy();
  for (const view of ['guide', 'transactions']) {
    for (const scheme of ['light', 'dark']) {
      for (const width of [1280, 390]) {
        const reference = await shot('linked', view, { scheme, width });
        const first = await shot('critical', view, { blockRest: true, scheme, width });
        const full = await shot('critical', view, { scheme, width });
        const key = `${view} ${scheme} ${width}`;
        if (process.env.S8_DEBUG_SHOTS) for (const [n, b] of Object.entries({ reference, first, full })) writeFileSync(join(SCREENS, `css-${view}-${scheme}-${width}-${n}.png`), b.png);
        shots[key] = { firstPaintDifferingPx: differing(reference.png, first.png), afterRestDifferingPx: differing(reference.png, full.png), restApplied: full.links, cls: full.cls };
        expect(reference.links, `${key}: the reference links its whole CSS`).toEqual([]);
        expect(full.links, `${key}: the rest of the CSS is applied`).toEqual(['stylesheet']);
        expect(shots[key].firstPaintDifferingPx, `${key}: first paint`).toBe(0);
        expect(shots[key].afterRestDifferingPx, `${key}: after the rest`).toBeGreaterThanOrEqual(0);
        expect(shots[key].afterRestDifferingPx, `${key}: after the rest`).toBeLessThanOrEqual(REPAINT_NOISE_PX);
        expect(full.cls, key).toBeLessThanOrEqual(0.02);
      }
    }
  }
  results.criticalCss = shots;
});

/* ── H-DASH ───────────────────────────────────────────────────────── */

test('H-DASH: the poll carries the version; nothing changed → no op; a change → only its zones; blocked answers move nothing', async ({ browser }) => {
  const { context, page } = await session(browser, 'main');
  const polls = [];
  page.on('response', async (r) => {
    if (new URL(r.url()).pathname !== '/_luxel/event') return;
    polls.push({ request: JSON.parse(r.request().postData()), status: r.status(), body: await r.text() });
  });
  await page.goto(`${origin('main')}/dom/dashboard`);
  await mounted(page);
  const version = JSON.parse(await page.locator('#luxel-resume').textContent()).v;
  await expect.poll(() => polls.length, { timeout: 12_000 }).toBeGreaterThanOrEqual(1);
  const quiet = polls[0];
  // Sprint 11 (VSA 0.9, ADR-050): the poll is a read: no event id, so the version is at [3].
  expect(quiet.request[3], 'the page version travels with the poll').toBe(version);
  expect(JSON.parse(quiet.body)).toEqual([version, []]);
  // An income booked on the server: KPIs and recent movements change, the spending chart does not.
  const pool = new pg.Pool({ connectionString: DATABASE_URL, options: `-c search_path=${SCHEMA}` });
  await ledgerOps.record(pool, 'usr-1001', { description: 'Abono de prueba', category: 'Ingresos', amountCents: 123_45 });
  const before = await page.locator('[data-zone="income"]').textContent();
  await expect(page.locator('[data-zone="income"]')).not.toHaveText(before, { timeout: 12_000 });
  const changed = polls.find((p) => JSON.parse(p.body)[1].length > 0);
  const zones = JSON.parse(changed.body)[1].map((op) => op[0]);
  const manifest = JSON.parse(readFileSync(join(EXAMPLES, '03-luxel', 'manifests', 'dashboard.json'), 'utf8'));
  const changedZones = [...new Set(zones.map((i) => manifest.addresses[i]))].sort();
  expect(changedZones).toEqual(['caption', 'income', 'net', 'recent'].sort());
  expect(await page.locator('tbody tr').first().textContent()).toContain('Abono de prueba');
  results.dash = { quietAnswer: quiet.body, quietBytes: Buffer.byteLength(quiet.body), changedZones, changedBytes: Buffer.byteLength(changed.body) };
  // Blocked answers: a change on the server shows nowhere, the browser computes nothing.
  await page.route('**/_luxel/event', (r) => r.abort());
  const frozen = await page.locator('main').textContent();
  await ledgerOps.record(pool, 'usr-1001', { description: 'Gasto bloqueado', category: 'Ocio', amountCents: -999_00 });
  await page.waitForTimeout(11_000); // two poll intervals
  expect(await page.locator('main').textContent()).toBe(frozen);
  await pool.end();
  await context.close();
});

/* ── H-NO-CLIENT-COMPUTE on /transactions ─────────────────────────── */

test('H-NO-CLIENT-COMPUTE /transactions: with the answers blocked, filters, sort and pager change nothing', async ({ browser }) => {
  const { context, page } = await session(browser, 'main');
  await page.goto(`${origin('main')}/dom/transactions`);
  await mounted(page);
  await page.route('**/_luxel/event', (r) => r.abort());
  const frozen = await page.locator('table').textContent();
  const summary = await page.locator('[data-zone=summary]').textContent();
  await page.fill('input[name=q]', 'metro');
  await page.selectOption('select[name=sort]', 'amount-asc');
  await page.getByRole('button', { name: 'Aplicar' }).click();
  await page.getByRole('button', { name: 'Siguiente' }).click();
  await page.waitForTimeout(500);
  expect(await page.locator('table').textContent()).toBe(frozen);
  expect(await page.locator('[data-zone=summary]').textContent()).toBe(summary);
  await context.close();
});

/* ── H-MODULE-BUDGETS v2 ──────────────────────────────────────────── */

test('H-MODULE-BUDGETS v2: core ≤ 8 530 B (8 144 B until 0.2.0, 8 264 B until 0.2.3: ADR-071, ADR-072); new modules ≤ 2 KiB; each page downloads only what it uses', async ({ browser }) => {
  const shipped = JSON.parse(readFileSync(join(ROOT, 'packages', 'runtime', 'dist', 'runtime-manifest.json'), 'utf8')).modules;
  const sizes = Object.fromEntries(Object.entries(shipped).map(([name, m]) => [name, m.brotli]));
  results.moduleBrotli = sizes;
  expect(sizes.core).toBeLessThanOrEqual(CORE_BUDGET);
  for (const name of ['poll', 'styles', 'collection', 'forms', 'numeric', 'late']) expect(sizes[name], name).toBeLessThanOrEqual(2048);
  const { context, page } = await session(browser, 'main');
  const loaded = {};
  for (const path of ['/dom/secure-transfer', '/dom/dashboard', '/dom/transactions', '/dom/guide', '/dom/agencies']) {
    const scripts = [];
    const listener = (r) => {
      if (/\/_luxel\/r\//.test(r.url())) scripts.push(/luxel-([a-z]+)\.[0-9a-f]{12}\.js$/.exec(new URL(r.url()).pathname)?.[1]);
    };
    page.on('request', listener);
    await page.goto(`${origin('main')}${path}`);
    await mounted(page);
    await page.waitForTimeout(200);
    page.off('request', listener);
    loaded[path] = [...new Set(scripts)].sort();
  }
  results.modulesPerPage = loaded;
  expect(loaded['/dom/secure-transfer']).toEqual(['core']);
  expect(loaded['/dom/dashboard']).toEqual(['collection', 'core', 'poll']);
  // "styles" carries the rest of a split CSS (ADR-034): expected exactly where this build split the page's CSS. Under
  // ADR-059's default (8 KiB Brotli) guide's and transactions' CSS fits; H-CSS-CRITICAL covers the split on its own build.
  const built = JSON.parse(readFileSync(join(EXAMPLES, '03-luxel', 'luxel.config.json'), 'utf8')).views;
  const styles = (view) => (built[view].criticalCss ? ['styles'] : []);
  expect(loaded['/dom/transactions']).toEqual(['collection', 'core', 'forms', ...styles('transactions')]);
  expect(loaded['/dom/guide']).toEqual(['collection', 'core', 'forms', ...styles('guide')]);
  expect(loaded['/dom/agencies']).toEqual(['collection', 'core']);
  await context.close();
});
