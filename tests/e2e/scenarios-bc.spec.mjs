// Scenarios B (/dashboard) and C (/transactions), examples/shared/ledger/SPEC.md, the same way
// against every baseline and CSS control variant (01, 02, 02-css, 04, 04-css, 05, 05-css). Chromium.
// Needs `npm run db:up` and `npm run build` first.
//
// Expected values are read with ledgerOps (examples/shared/server/ledger.mjs) directly from the
// implementation's own schema, so the page is compared with the server's data, never with
// constants. Per implementation:
//   B  caption, the three KPIs, the 5 recent rows and the 7 bars (value, and the bar's scale:
//      viewBox 0..maxCents, rect height = cents); an unchanged dashboard is revalidated with a 304;
//      a movement recorded with ledgerOps.record shows up within ~12 s;
//   C  summary and first row of the first page, Siguiente, q=metro + Transporte + amount-asc +
//      Aplicar, the pager with the form's CURRENT values (a category changed without Aplicar, then
//      Siguiente → page 2 of the newly selected category), and the last page (Siguiente disabled,
//      no page past the end);
//   every request carries at most one page of rows (≤ 50), and no CSP violation is reported.
//
// Luxel DOM (03-luxel-dom) runs the same scenarios with its own reader (READERS.luxel); its
// "unchanged" refresh is an answer with no op instead of a 304.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { captionText, formatLedgerDate, STATUS_LABELS, summaryText } from '../../examples/shared/ledger/catalog.mjs';
import { formatCents } from '../../examples/shared/scenario-a/render.mjs';
import { ensureLedger, ledgerOps } from '../../examples/shared/server/ledger.mjs';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { port } from './ports.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const EXAMPLES = join(ROOT, 'examples');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const RUN = Date.now().toString(36);
const USER = 'usr-1001'; // demo
const SERVER = 'shared/server/server.mjs';
const MAX_ROWS = 50;

/** Log in through the baselines' login form (POST /login), like a person. */
async function formLogin(page, t) {
  await page.goto(`${t.origin}/login`);
  const csrf = page.locator('input[name=_csrf]');
  if ((await csrf.count()) > 0) await expect(csrf).not.toHaveValue('');
  await page.locator('input[name=username]').fill('demo');
  await page.locator('input[name=password]').fill('luxel-demo');
  await page.locator('input[name=password]').press('Enter');
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));
}

/** Luxel: its login view (the same credentials). */
async function luxelLogin(page, t) {
  await page.goto(`${t.origin}/dom/login`);
  await page.locator('input[name=username]').fill('demo');
  await page.locator('input[name=password]').fill('luxel-demo');
  await page.locator('input[name=password]').press('Enter');
  await page.waitForURL(/secure-transfer$/);
}

const IMPLEMENTATIONS = [
  { name: '01-react-spa', args: [SERVER, '01-react-spa/dist'] },
  { name: '02-react-astro', args: [SERVER, '02-react-astro/dist'] },
  { name: '02-react-astro-css', args: [SERVER, '02-react-astro/dist-css'] },
  { name: '04-vanilla', args: [SERVER, '04-vanilla/dist', '04-vanilla/routes.mjs'] },
  { name: '04-vanilla-css', args: [SERVER, '04-vanilla/dist-css', '04-vanilla/routes-css.mjs'] },
  { name: '05-htmx', args: [SERVER, '05-htmx/dist', '05-htmx/server/routes.mjs'] },
  { name: '05-htmx-css', args: [SERVER, '05-htmx/dist-css', '05-htmx/server/routes-css.mjs'] },
  // Luxel DOM (Sprint 8): the same scenarios through luxel-host. It logs in through its own login
  // view; its refresh is a POST /_luxel/event answered with no op when nothing changed (no 304).
  {
    name: '03-luxel-dom',
    args: ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'],
    dashboard: '/dom/dashboard',
    transactions: '/dom/transactions',
    reader: 'luxel',
    login: luxelLogin,
    ready: '/healthz',
    isLedgerRequest: (url) => /^\/dom\/(dashboard|transactions)$|^\/_luxel\/event$/.test(url.pathname),
    isDashboardPoll: (path) => path === '/_luxel/event',
    quietPoll: 'empty-answer',
  },
].map((t, i) => ({
  dashboard: '/dashboard',
  transactions: '/transactions',
  reader: 'testid',
  login: formLogin,
  ready: '/login',
  // Requests that may carry ledger rows (their size is checked): the pages and the data requests.
  isLedgerRequest: (url) => /^\/(dashboard|transactions)$|^\/api\/ledger\/|^\/htmx\/(dashboard|transactions)$/.test(url.pathname),
  // The dashboard's refresh request (a path): unchanged, it must be revalidated with a 304.
  isDashboardPoll: (path) => path === '/api/ledger/dashboard' || path === '/htmx/dashboard',
  ...t,
  port: port(121 + i),
  schema: `e2e_bc_${t.name.replace(/-/g, '_')}_${RUN}`,
})).map((t) => ({ ...t, origin: `http://localhost:${t.port}` }));

/* ── how each DOM is read (one reader per DOM family) ─────────────── */

const READERS = {
  // The baselines share one DOM (examples/shared/ledger/render.mjs and the React views).
  testid: {
    async dashboard(page) {
      return page.evaluate(() => {
        const text = (el) => (el?.textContent ?? '').trim();
        const q = (s) => document.querySelector(s);
        return {
          caption: text(q('[data-testid=caption]')),
          kpis: ['income', 'spend', 'net'].map((k) => text(q(`[data-testid=kpi-${k}] .ledger-kpi__value`))),
          recent: [...document.querySelectorAll('[data-testid=recent] tbody tr')].map((tr) => [...tr.cells].map(text)),
          bars: [...document.querySelectorAll('[data-testid=bar]')].map((li) => ({
            label: text(li.querySelector('.ledger-bar__label')),
            value: text(li.querySelector('.ledger-bar__value')),
            viewBox: li.querySelector('svg')?.getAttribute('viewBox') ?? null,
            height: li.querySelector('rect')?.getAttribute('height') ?? null,
          })),
        };
      });
    },
    async transactions(page) {
      return page.evaluate(() => {
        const text = (el) => (el?.textContent ?? '').trim();
        const button = (which) => document.querySelector(`[data-pager=${which}]`);
        return {
          summary: text(document.querySelector('[data-testid=summary]')),
          rows: document.querySelectorAll('[data-testid=rows] tr').length,
          first: [...(document.querySelector('[data-testid=rows] tr')?.cells ?? [])].map(text),
          previousDisabled: button('previous')?.disabled ?? null,
          nextDisabled: button('next')?.disabled ?? null,
        };
      });
    },
    setQuery: (page, value) => page.getByLabel('Buscar').fill(value),
    setCategory: (page, value) => page.getByLabel('Categoría').selectOption(value),
    setSort: (page, value) => page.getByLabel('Orden').selectOption(value),
    apply: (page) => page.getByRole('button', { name: 'Aplicar' }).click(),
    next: (page) => page.getByRole('button', { name: 'Siguiente' }).click(),
  },
  // Luxel DOM: zones by data-zone, items by data-key (its bars: <Bar vertical>, the same geometry).
  luxel: {
    async dashboard(page) {
      return page.evaluate(() => {
        const text = (el) => (el?.textContent ?? '').trim();
        return {
          caption: text(document.querySelector('[data-zone=caption]')),
          kpis: ['income', 'spend', 'net'].map((k) => text(document.querySelector(`[data-zone=${k}]`))),
          recent: [...document.querySelectorAll('tbody[data-zone=recent] tr[data-key]')].map((tr) => [...tr.cells].map(text)),
          bars: [...document.querySelectorAll('li.ledger-bar[data-key]')].map((li) => ({
            label: text(li.querySelector('.ledger-bar__label')),
            value: text(li.querySelector('.ledger-bar__value')),
            viewBox: li.querySelector('svg')?.getAttribute('viewBox') ?? null,
            height: li.querySelector('rect')?.getAttribute('height') ?? null,
          })),
        };
      });
    },
    async transactions(page) {
      return page.evaluate(() => {
        const text = (el) => (el?.textContent ?? '').trim();
        const button = (label) => [...document.querySelectorAll('[data-zone=pager] button')].find((b) => text(b) === label);
        return {
          summary: text(document.querySelector('[data-zone=summary]')),
          rows: document.querySelectorAll('tbody[data-zone=rows] tr[data-key]').length,
          first: [...(document.querySelector('tbody[data-zone=rows] tr[data-key]')?.cells ?? [])].map(text),
          previousDisabled: button('Anterior')?.disabled ?? null,
          nextDisabled: button('Siguiente')?.disabled ?? null,
        };
      });
    },
    setQuery: (page, value) => page.getByLabel('Buscar').fill(value),
    setCategory: (page, value) => page.getByLabel('Categoría').selectOption({ label: value }),
    setSort: (page, value) => page.getByLabel('Orden').selectOption(value),
    apply: (page) => page.getByRole('button', { name: 'Aplicar' }).click(),
    next: (page) => page.getByRole('button', { name: 'Siguiente' }).click(),
  },
};

/* ── expected values, from ledgerOps on the implementation's schema ── */

const row = (m) => [formatLedgerDate(m.bookedOn), m.description, m.category, formatCents(m.amountCents), STATUS_LABELS[m.status]];

function expectedDashboard(d) {
  return {
    caption: captionText(d.kpis.count),
    kpis: [d.kpis.incomeCents, d.kpis.spendCents, d.kpis.netCents].map(formatCents),
    recent: d.recent.rows.map(row),
    bars: d.chart.sections.map((s) => ({ label: s.category, value: formatCents(s.cents), viewBox: `0 0 1 ${d.chart.maxCents}`, height: String(s.cents) })),
  };
}

const expectedPage = (p) => ({
  summary: summaryText(p),
  rows: p.rows.length,
  first: p.rows[0] ? row(p.rows[0]) : [],
  previousDisabled: p.page <= 1,
  nextDisabled: p.page >= p.pages,
});

/* ── servers ───────────────────────────────────────────────────────── */

const children = [];
let admin;

// Before any page script: collect CSP violations.
const INIT = () => {
  window.__cspViolations = [];
  document.addEventListener('securitypolicyviolation', (e) => window.__cspViolations.push(`${e.violatedDirective} ${e.blockedURI}`));
};

test.beforeAll(async () => {
  admin = new pg.Client({ connectionString: DATABASE_URL });
  await admin.connect();
  for (const t of IMPLEMENTATIONS) {
    children.push(
      spawn(process.execPath, t.args, {
        cwd: EXAMPLES,
        env: {
          ...process.env,
          PORT: String(t.port),
          DATABASE_URL,
          LUXEL_PG_SCHEMA: t.schema,
          LUXEL_PG_POOL: '5',
          LUXEL_VIEW_KEYS: `e2e:${randomBytes(32).toString('base64')}`,
          LUXEL_GATEWAY_LOG: '0',
          LUXEL_DATA_LATENCY_MS: '0',
          LOGIN_LATENCY_MS: '0',
        },
        stdio: ['ignore', 'ignore', 'inherit'],
      }),
    );
  }
  for (const t of IMPLEMENTATIONS) {
    for (let i = 0; i < 100; i += 1) {
      try {
        if ((await fetch(`${t.origin}${t.ready}`)).ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  // Seed every schema's ledger before the first page (the servers seed on first use; under load
  // that first request can be slow). Same advisory lock as the servers: whoever comes first seeds.
  for (const t of IMPLEMENTATIONS) {
    const seedPool = new pg.Pool({ connectionString: DATABASE_URL, max: 1, options: `-c search_path=${t.schema}` });
    await seedPool.query(`CREATE SCHEMA IF NOT EXISTS ${t.schema}`);
    await ensureLedger(seedPool);
    await seedPool.end();
  }
});

test.afterAll(async () => {
  for (const child of children) child.kill();
  for (const t of IMPLEMENTATIONS) await admin.query(`DROP SCHEMA IF EXISTS ${t.schema} CASCADE`);
  await admin.end();
});

/* ── the scenarios, per implementation ─────────────────────────────── */

for (const t of IMPLEMENTATIONS) {
  test.describe(t.name, () => {
    test.describe.configure({ mode: 'serial' });
    const read = READERS[t.reader];
    /** @type {import('@playwright/test').Page} */
    let page;
    let db;
    /** Every response that may carry ledger rows: [path, rows it carried]. */
    const carried = [];
    /**
     * The status each request got ON THE WIRE: a response the browser's cache revalidated reaches
     * the page (and Playwright's response event) as a 200 with the cached body, so the 304 is read
     * from the DevTools protocol (Network.responseReceivedExtraInfo). [path, status]
     */
    const wire = [];
    /** Luxel: the bodies of its event answers (an unchanged poll is `[version,[]]`). */
    const quiet = [];

    test.beforeAll(async ({ browser }) => {
      db = new pg.Client({ connectionString: DATABASE_URL, options: `-c search_path=${t.schema}` });
      await db.connect();
      page = await browser.newPage();
      await page.addInitScript(INIT);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Network.enable');
      const paths = new Map();
      cdp.on('Network.requestWillBeSent', (e) => paths.set(e.requestId, new URL(e.request.url).pathname));
      cdp.on('Network.responseReceivedExtraInfo', (e) => wire.push([paths.get(e.requestId) ?? '?', e.statusCode]));
      page.on('response', async (response) => {
        const url = new URL(response.url());
        if (!t.isLedgerRequest(url) || response.status() !== 200) return;
        let body;
        try {
          body = await response.text();
        } catch {
          return; // a navigation away discarded it
        }
        let rows;
        if (t.reader === 'luxel') {
          // Filled pages carry items as data-key="mv-…"; answers as {"k":"mv-…"} items.
          rows = Math.max((body.match(/data-key="mv-/g) ?? []).length, (body.match(/"k":"mv-/g) ?? []).length);
          if (url.pathname === '/_luxel/event') quiet.push(body);
        } else if ((response.headers()['content-type'] ?? '').startsWith('application/json')) {
          const json = JSON.parse(body);
          rows = Math.max(json.rows?.length ?? 0, json.recent?.rows?.length ?? 0);
        } else {
          // Rendered rows (the date cell) and serialized ones (island props carry each row once).
          rows = Math.max((body.match(/class="table__date"/g) ?? []).length, (body.match(/bookedOn/g) ?? []).length);
        }
        carried.push([url.pathname + url.search, rows]);
      });
      await t.login(page, t);
    });

    test.afterAll(async () => {
      await page?.close();
      await db?.end();
    });

    test('B /dashboard: caption, KPIs, recent rows and bars match ledgerOps.dashboard; unchanged polls get 304', async () => {
      await page.goto(`${t.origin}${t.dashboard}`);
      await expect(page).toHaveURL(new RegExp(`${t.dashboard}$`));
      await expect(page.locator('h1')).toHaveText('Panel');
      await expect(page.getByText(/\d[\d,]* movimientos? en noviembre de 2026/)).toBeVisible();
      const expected = expectedDashboard(await ledgerOps.dashboard(db, USER));
      expect(expected.recent).toHaveLength(5);
      expect(expected.bars).toHaveLength(7);
      await expect.poll(() => read.dashboard(page)).toEqual(expected);
      // Nothing changed: a poll is answered 304 (the browser's cache revalidates with If-None-Match).
      // (02 and 05 render the first dashboard on the server, so their first poll is a 200 that fills
      // the cache and the second is the first 304: up to ~10 s after hydration.)
      const revalidated = () => wire.filter(([path, status]) => t.isDashboardPoll(path) && status === 304).length;
      // Luxel: nothing changed → an answer with no op (`[version,[]]`), its own "not modified".
      const emptyAnswers = () => quiet.filter((b) => /^\[\d+,\[\]\]$/.test(b)).length;
      await expect.poll(t.quietPoll === 'empty-answer' ? emptyAnswers : revalidated, { timeout: 16_000, intervals: [250] }).toBeGreaterThan(0);
      expect(await page.evaluate(() => window.__cspViolations)).toEqual([]);
    });

    test('B /dashboard: a movement recorded on the server shows up within ~12 s', async () => {
      const description = `E2E ${t.name} ${RUN}`;
      await ledgerOps.record(db, USER, { description, category: 'Ocio', amountCents: -12_345 });
      const expected = expectedDashboard(await ledgerOps.dashboard(db, USER));
      expect(expected.recent[0][1]).toBe(description);
      await expect.poll(() => read.dashboard(page), { timeout: 12_000, intervals: [250] }).toEqual(expected);
      expect(await page.evaluate(() => window.__cspViolations)).toEqual([]);
    });

    test('C /transactions: first page, Siguiente, filters + Aplicar, pager with the form values, last page', async () => {
      const ops = (query) => ledgerOps.transactions(db, USER, query);
      await page.goto(`${t.origin}${t.transactions}`);
      await expect(page).toHaveURL(new RegExp(`${t.transactions}$`));
      await expect(page.locator('h1')).toHaveText('Movimientos');

      // First page (defaults).
      const first = await ops({ page: 1 });
      expect(first.pages).toBeGreaterThan(2);
      await expect.poll(() => read.transactions(page)).toEqual(expectedPage(first));

      // Siguiente → page 2 with the same (default) form values.
      await read.next(page);
      await expect.poll(() => read.transactions(page)).toEqual(expectedPage(await ops({ page: 2 })));

      // q=metro + Transporte + amount-asc, Aplicar → page 1 of that query.
      await read.setQuery(page, 'metro');
      await read.setCategory(page, 'Transporte');
      await read.setSort(page, 'amount-asc');
      await read.apply(page);
      const filtered = await ops({ q: 'metro', category: 'Transporte', sort: 'amount-asc', page: 1 });
      await expect.poll(() => read.transactions(page)).toEqual(expectedPage(filtered));

      // The pager sends the form's CURRENT values: change the category without Aplicar, then
      // Siguiente → page 2 of the newly selected category (with the same q and sort).
      await read.setQuery(page, '');
      await read.setCategory(page, 'Ingresos');
      await read.next(page);
      const income2 = await ops({ q: '', category: 'Ingresos', sort: 'amount-asc', page: 2 });
      expect(income2.page).toBe(2);
      await expect.poll(() => read.transactions(page)).toEqual(expectedPage(income2));

      // The last page: Siguiente until it is disabled; never a page past the end.
      await read.setQuery(page, 'Peaje');
      await read.setCategory(page, 'Transporte');
      await read.apply(page);
      let shown = await ops({ q: 'Peaje', category: 'Transporte', sort: 'amount-asc', page: 1 });
      expect(shown.pages).toBeGreaterThan(1);
      await expect.poll(() => read.transactions(page)).toEqual(expectedPage(shown));
      while (shown.page < shown.pages) {
        await read.next(page);
        shown = await ops({ q: 'Peaje', category: 'Transporte', sort: 'amount-asc', page: shown.page + 1 });
        await expect.poll(() => read.transactions(page)).toEqual(expectedPage(shown));
      }
      const last = await read.transactions(page);
      expect(last.nextDisabled).toBe(true);
      expect(last.summary).toBe(summaryText({ total: shown.total, page: shown.pages, pages: shown.pages }));
      expect(await page.evaluate(() => window.__cspViolations)).toEqual([]);
    });

    test(`no request carries more than ${MAX_ROWS} rows`, async () => {
      expect(carried.length).toBeGreaterThan(0);
      for (const [path, rows] of carried) expect(rows, path).toBeLessThanOrEqual(MAX_ROWS);
    });
  });
}
