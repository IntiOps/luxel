// Scenario A ("Transferencia Segura") end to end, the same way against every
// implementation: valid, invalid, duplicate, network error + retry, and lost
// response + retry. Charges are counted in PostgreSQL.
// 03-luxel additionally: 0 requests on hover, IDLE conformance, CSP + Trusted
// Types with no violation, and identical VSA traffic for DOM and Visual.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { port } from './ports.mjs';
import { spawnLuxel } from './luxel-host.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const EXAMPLES = join(ROOT, 'examples');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const RUN = Date.now().toString(36);
const HOST = ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'];

const TARGETS = [
  { name: '01-react-spa', kind: 'testid', args: ['shared/server/server.mjs', '01-react-spa/dist'], login: '/login', page: '/secure-transfer', event: '**/api/transfer' },
  { name: '02-react-astro', kind: 'testid', args: ['shared/server/server.mjs', '02-react-astro/dist'], login: '/login', page: '/secure-transfer', event: '**/api/transfer' },
  { name: '03-luxel-dom', kind: 'zone', luxel: true, args: HOST, login: '/dom/login', page: '/dom/secure-transfer', event: '**/_luxel/event' },
  { name: '03-luxel-visual', kind: 'zone', luxel: true, args: HOST, login: '/visual/login', page: '/visual/secure-transfer', event: '**/_luxel/event' },
  { name: '03-luxel-visual-pure', kind: 'pure', luxel: true, args: HOST, login: '/visual-pure/login', page: '/visual-pure/secure-transfer', event: '**/_luxel/event' },
  { name: '04-vanilla', kind: 'testid', args: ['shared/server/server.mjs', '04-vanilla/dist', '04-vanilla/routes.mjs'], login: '/login', page: '/secure-transfer', event: '**/api/transfer' },
  { name: '05-htmx', kind: 'testid', args: ['shared/server/server.mjs', '05-htmx/dist', '05-htmx/server/routes.mjs'], login: '/login', page: '/secure-transfer', event: '**/htmx/transfer' },
].map((t, i) => ({ ...t, port: port(101 + i), schema: `e2e_${t.name.replace(/-/g, '_')}_${RUN}` }));

const children = [];
let db;

// Observations are persisted at once: Playwright restarts the worker after a
// failure, so module memory cannot carry them to the comparison tests.
const OBSERVATIONS = join(import.meta.dirname, '.results', `observations-${RUN}.json`);
const LATEST = join(import.meta.dirname, '.results', 'observations.json');
function record(kind, name, value) {
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  const all = existsSync(OBSERVATIONS) ? JSON.parse(readFileSync(OBSERVATIONS, 'utf8')) : {};
  all[kind] = { ...all[kind], [name]: value };
  writeFileSync(OBSERVATIONS, JSON.stringify(all, null, 2));
  writeFileSync(LATEST, JSON.stringify(all, null, 2));
}
const observed = () => (existsSync(OBSERVATIONS) ? JSON.parse(readFileSync(OBSERVATIONS, 'utf8')) : {});

// Before any page script: count frames, collect CSP violations, record what Canvas paints.
const INIT = () => {
  window.__luxelTest = { raf: 0, violations: [], fill: [], mark: 0 };
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => {
    window.__luxelTest.raf += 1;
    return raf(cb);
  };
  document.addEventListener('securitypolicyviolation', (e) => window.__luxelTest.violations.push(`${e.violatedDirective} ${e.blockedURI}`));
  const fillText = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function patched(text, ...rest) {
    window.__luxelTest.fill.push(String(text));
    return fillText.call(this, text, ...rest);
  };
};

test.beforeAll(async () => {
  db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  for (const t of TARGETS) {
    children.push(
      spawnLuxel(process.execPath, t.args, {
        cwd: EXAMPLES,
        env: {
          ...process.env,
          PORT: String(t.port),
          DATABASE_URL,
          LUXEL_PG_SCHEMA: t.schema,
          LUXEL_PG_POOL: '5',
          LUXEL_VIEW_KEYS: `e2e:${randomBytes(32).toString('base64')}`,
          LUXEL_GATEWAY_LOG: '0',
          LOGIN_LATENCY_MS: '0',
          TRANSFER_LATENCY_MS: '150',
        },
        stdio: ['ignore', 'ignore', 'inherit'],
      }),
    );
  }
  for (const t of TARGETS) {
    for (let i = 0; i < 100; i += 1) {
      try {
        if ((await fetch(`http://localhost:${t.port}${t.login}`)).ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
  }
});

test.afterAll(async () => {
  for (const child of children) child.kill();
  for (const t of TARGETS) await db.query(`DROP SCHEMA IF EXISTS ${t.schema} CASCADE`);
  await db.end();
});

/* ── per-implementation adapters (how a person would read and act) ── */

const charges = async (t) => {
  const { rows } = await db.query(`SELECT count(*)::int AS n FROM ${t.schema}.luxel_movements`).catch(() => ({ rows: [{ n: 0 }] }));
  return rows[0].n;
};

async function balance(page, t) {
  if (t.kind === 'pure') return page.evaluate(() => window.__luxelTest.fill.filter((s) => s.startsWith('$')).at(-1) ?? null);
  const text = (await page.locator(t.kind === 'testid' ? '[data-testid=balance]' : '[data-zone=balance]').first().textContent()) ?? '';
  return text.match(/-?\$[\d,]+\.\d{2}/)?.[0] ?? text;
}

async function message(page, t) {
  if (t.kind === 'pure') {
    return page.evaluate(() =>
      window.__luxelTest.fill
        .slice(window.__luxelTest.mark)
        .filter((s) => /Pago de|supera|válido|contactar|destinatario|autorizado|saldo:/i.test(s))
        .join(' '),
    );
  }
  const locator = t.kind === 'testid' ? page.locator('[data-testid=error], [data-testid=confirmation]') : page.locator('[data-zone=result]');
  return ((await locator.allTextContents()).join(' ') ?? '').replace(/\s+/g, ' ');
}

/** Messages are read from here on; the balance is read from the whole paint history. */
async function clearPaintLog(page) {
  await page.evaluate(() => {
    window.__luxelTest.mark = window.__luxelTest.fill.length;
  });
}

async function submit(page, t, { double = false } = {}) {
  if (t.kind === 'pure') {
    // Pure profile: no DOM button. Click the painted button (hit testing on the interaction canvas).
    const box = await page.locator('[data-luxel-surface] canvas').nth(1).boundingBox();
    const scale = box.width / 448;
    const x = box.x + 224 * scale;
    const y = box.y + 369 * scale;
    await page.mouse.click(x, y);
    if (double) await page.mouse.click(x, y);
    return;
  }
  const button = t.kind === 'zone' ? page.locator('button[data-zone=authorize]') : page.getByRole('button', { name: 'Autorizar Pago' });
  if (double) await button.dblclick();
  else await button.click();
}

async function fill(page, recipient, amount) {
  await page.locator('input[name=recipient]').fill(recipient);
  await page.locator('input[name=amount]').fill(amount);
}

async function login(page, t) {
  await page.addInitScript(INIT);
  await page.goto(`http://localhost:${t.port}${t.login}`);
  const csrf = page.locator('input[name=_csrf]');
  if ((await csrf.count()) > 0) await expect(csrf).not.toHaveValue('');
  await page.locator('input[name=username]').fill('demo');
  await page.locator('input[name=password]').fill('luxel-demo');
  await page.locator('input[name=password]').press('Enter');
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));
  if (!t.luxel) await page.goto(`http://localhost:${t.port}${t.page}`);
  await expect(page).toHaveURL(new RegExp(`${t.page}$`));
  if (t.luxel) await expect(page.locator('[data-luxel-context]')).toHaveAttribute('data-luxel-phase', 'mounted');
  await expect.poll(() => balance(page, t)).toBe('$1,500.00');
}

/* ── the scenario, per implementation ─────────────────────────────── */

for (const t of TARGETS) {
  test.describe(t.name, () => {
    test.describe.configure({ mode: 'serial' });
    let page;

    test.beforeAll(async ({ browser }) => {
      page = await browser.newPage();
      await login(page, t);
    });

    test.afterAll(async () => {
      record('csp', t.name, await page.evaluate(() => window.__luxelTest.violations));
      await page.close();
    });

    test('valid transfer', async () => {
      const before = await charges(t);
      await clearPaintLog(page);
      await fill(page, 'Renta marzo', '250.50');
      const sent = [];
      const listener = (request) => {
        if (request.url().endsWith('/_luxel/event')) sent.push(request.postDataJSON());
      };
      page.on('request', listener);
      const answered = t.luxel ? page.waitForResponse((r) => r.url().endsWith('/_luxel/event')) : null;
      await submit(page, t);
      await expect.poll(() => message(page, t)).toContain('Pago de $250.50 a Renta marzo autorizado');
      await expect.poll(() => balance(page, t)).toBe('$1,249.50');
      expect(await charges(t)).toBe(before + 1);
      page.off('request', listener);
      if (answered) {
        const response = await (await answered).json();
        record('vsa', t.name, { request: shape(sent[0]), response: shape(response) });
      }
      await expect(page.locator('input[name=amount]')).toHaveValue('');
    });

    test('invalid transfer: bad amount, then over the balance', async () => {
      const before = await charges(t);
      await clearPaintLog(page);
      await fill(page, 'Renta marzo', 'abc');
      await submit(page, t);
      await expect.poll(() => message(page, t)).toContain('Ingresa un monto válido');
      await clearPaintLog(page);
      await fill(page, 'Renta marzo', '5000');
      await submit(page, t);
      await expect.poll(() => message(page, t)).toContain('supera tu saldo disponible');
      expect(await charges(t)).toBe(before);
      await expect.poll(() => balance(page, t)).toBe('$1,249.50');
    });

    test('duplicate submit charges once', async () => {
      const before = await charges(t);
      await clearPaintLog(page);
      await fill(page, 'Doble clic', '10.00');
      await submit(page, t, { double: true });
      await expect.poll(() => message(page, t)).toContain('Pago de $10.00 a Doble clic autorizado');
      await page.waitForTimeout(500);
      expect(await charges(t)).toBe(before + 1);
    });

    test('network error, then a retry succeeds', async () => {
      const before = await charges(t);
      await clearPaintLog(page);
      await fill(page, 'Sin red', '5.00');
      await page.route(t.event, (route) => route.abort('internetdisconnected'), { times: 1 });
      await submit(page, t);
      await expect.poll(() => message(page, t)).toContain('No se pudo contactar al servidor');
      expect(await charges(t)).toBe(before);
      await clearPaintLog(page);
      await submit(page, t);
      await expect.poll(() => message(page, t)).toContain('Pago de $5.00 a Sin red autorizado');
      expect(await charges(t)).toBe(before + 1);
    });

    test('response lost after the charge: the retry does not charge twice', async () => {
      const before = await charges(t);
      await clearPaintLog(page);
      await fill(page, 'Respuesta perdida', '7.00');
      await page.route(
        t.event,
        async (route) => {
          await route.fetch(); // the server processes and charges...
          await route.abort('connectionreset'); // ...but the answer never arrives
        },
        { times: 1 },
      );
      await submit(page, t);
      await expect.poll(() => message(page, t)).toContain('No se pudo contactar al servidor');
      expect(await charges(t)).toBe(before + 1);
      await clearPaintLog(page);
      await submit(page, t);
      await expect.poll(() => message(page, t)).toContain('Pago de $7.00 a Respuesta perdida autorizado');
      expect(await charges(t)).toBe(before + 1);
      await expect.poll(() => balance(page, t)).toBe('$1,227.50');
    });

    test('idle: requestAnimationFrame calls and CPU over 10 s', async () => {
      await page.mouse.move(0, 0);
      await page.waitForTimeout(1500);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Performance.enable');
      const metric = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration').value;
      const raf0 = await page.evaluate(() => window.__luxelTest.raf);
      const cpu0 = await metric();
      await page.waitForTimeout(10_000);
      const rafCalls = (await page.evaluate(() => window.__luxelTest.raf)) - raf0;
      const cpuSeconds = (await metric()) - cpu0;
      record('idle', t.name, { rafCalls, cpuSeconds: Number(cpuSeconds.toFixed(4)), cpuShare: Number((cpuSeconds / 10).toFixed(5)) });
      if (t.luxel) {
        expect(rafCalls).toBe(0);
        expect(cpuSeconds).toBeLessThan(0.1); // < 1 % of one core over 10 s
      }
    });

    if (t.luxel) {
      test('hover makes no network request', async () => {
        const requests = [];
        const listener = (request) => requests.push(request.url());
        page.on('request', listener);
        const surface = page.locator(t.kind === 'zone' && t.name.endsWith('dom') ? 'section.card' : '[data-luxel-surface]').first();
        const box = await surface.boundingBox();
        for (let i = 0; i <= 20; i += 1) await page.mouse.move(box.x + (box.width * i) / 20, box.y + (box.height * (20 - i)) / 20, { steps: 3 });
        await page.locator('input[name=amount]').hover();
        await page.locator(t.kind === 'pure' ? 'input[name=recipient]' : '[data-zone=authorize]').hover();
        await page.waitForTimeout(500);
        page.off('request', listener);
        record('hover', t.name, requests.length);
        expect(requests).toEqual([]);
      });

      test('CSP with Trusted Types is enforced and nothing violates it', async () => {
        const response = await page.request.get(`http://localhost:${t.port}${t.page}`);
        const csp = response.headers()['content-security-policy'] ?? '';
        expect(csp).toContain("require-trusted-types-for 'script'");
        expect(csp).toContain("trusted-types 'none'");
        expect(csp).toMatch(/script-src 'sha256-[A-Za-z0-9+/]{43}='/);
        expect(await page.evaluate(() => window.__luxelTest.violations)).toEqual([]);
      });
    }

    if (!t.name.includes('visual')) {
      // F4 (Sprint 4 regression): the shared .button had `border: 0`, so under forced colors
      // its boundary disappeared (system colors replace the background, not a missing border).
      test('F4: the primary button keeps a visible boundary under forced colors', async () => {
        await page.emulateMedia({ forcedColors: 'active' });
        const button = t.kind === 'zone' ? page.locator('button[data-zone=authorize]') : page.getByRole('button', { name: 'Autorizar Pago' });
        const style = await button.evaluate((el) => {
          const cs = getComputedStyle(el);
          const parent = getComputedStyle(el.parentElement ?? document.body);
          return { width: cs.borderTopWidth, style: cs.borderTopStyle, color: cs.borderTopColor, background: cs.backgroundColor, parentBackground: parent.backgroundColor };
        });
        await page.emulateMedia({ forcedColors: 'none' });
        record('f4', t.name, style);
        expect(Number.parseFloat(style.width), 'border width').toBeGreaterThanOrEqual(1);
        expect(style.style).not.toBe('none');
        expect(style.color, 'the border is not the same color as the button').not.toBe(style.background);
      });
    }

    if (t.luxel) {
      test('transport timeout (default 15 s): a hung request ends in the network error and stops the spinner', async () => {
        test.setTimeout(60_000);
        const before = await charges(t);
        await fill(page, 'Sin respuesta', '3.00');
        // The request never gets an answer (nor reaches the server): only the runtime's timeout can end it.
        await page.route(t.event, () => {}, { times: 1 });
        const sentAt = Date.now();
        await submit(page, t);
        await expect.poll(() => message(page, t), { timeout: 25_000, intervals: [250] }).toContain('No se pudo contactar al servidor');
        const elapsed = Date.now() - sentAt;
        const raf0 = await page.evaluate(() => window.__luxelTest.raf);
        await page.waitForTimeout(1500);
        const framesAfter = (await page.evaluate(() => window.__luxelTest.raf)) - raf0;
        const busy = t.kind === 'pure' ? null : await page.locator('[data-zone=authorize]').first().getAttribute('aria-busy');
        record('timeout', t.name, { msUntilNetworkError: elapsed, framesIn1500msAfter: framesAfter, ariaBusyAfter: busy });
        expect(elapsed).toBeGreaterThanOrEqual(14_500);
        expect(elapsed).toBeLessThan(20_000);
        expect(framesAfter).toBe(0); // spinner stopped
        if (busy !== null) expect(busy).toBe('false');
        expect(await charges(t)).toBe(before);
        // The view is usable again: the retry goes through, once.
        await submit(page, t);
        await expect.poll(() => message(page, t)).toContain('Pago de $3.00 a Sin respuesta autorizado');
        expect(await charges(t)).toBe(before + 1);
      });
    }

    if (t.luxel && t.name.includes('visual')) {
      test('spinner: frames only while the event is in flight, none after it settles', async () => {
        await fill(page, 'Spinner', '1.00');
        // Hold the answer for 1.2 s so the processing state is long enough to observe.
        await page.route(
          t.event,
          async (route) => {
            await new Promise((resolve) => setTimeout(resolve, 1200));
            await route.continue();
          },
          { times: 1 },
        );
        const raf0 = await page.evaluate(() => window.__luxelTest.raf);
        await submit(page, t);
        await page.waitForTimeout(800);
        const inFlight = (await page.evaluate(() => window.__luxelTest.raf)) - raf0;
        await expect.poll(() => message(page, t)).toContain('Pago de $1.00 a Spinner autorizado');
        await page.waitForTimeout(300);
        const settled = await page.evaluate(() => window.__luxelTest.raf);
        await page.waitForTimeout(2000);
        const afterwards = (await page.evaluate(() => window.__luxelTest.raf)) - settled;
        record('spinner', t.name, { framesWhileProcessing800ms: inFlight, framesIn2sAfterSettling: afterwards });
        expect(inFlight).toBeGreaterThan(10); // animated (≈ 48 frames at 60 Hz)
        expect(afterwards).toBe(0); // and stopped
      });
    }
  });
}

/** Keys and value types only: the contract, not the data. */
function shape(value) {
  if (Array.isArray(value)) return value.map(shape);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((k) => [k, k === 'viewToken' || k === 'eventId' ? 'string' : shape(value[k])]));
  return typeof value;
}

test('DOM and Visual speak the same VSA (no renderer-specific traffic)', () => {
  const vsa = observed().vsa ?? {};
  const dom = vsa['03-luxel-dom'];
  expect(dom).toBeTruthy();
  expect(vsa['03-luxel-visual']).toEqual(dom);
  expect(vsa['03-luxel-visual-pure']).toEqual(dom);
});

test('no CSP violation in any implementation', () => {
  const csp = observed().csp ?? {};
  for (const t of TARGETS) expect(csp[t.name], t.name).toEqual([]);
});
