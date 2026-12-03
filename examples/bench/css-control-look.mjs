#!/usr/bin/env node
// Sprint 7, Step 1 (ADR-023): "same look" check of the CSS control variants. Every page of each
// control variant and of its original is screenshotted in the same state, and the two images are
// compared pixel by pixel. It also checks the served CSS of every control page: inline <style>
// bytes, any remaining stylesheet <link>, and that each inline style's sha256 is in the page's CSP.
//
//   node bench/css-control-look.mjs [--out bench/results/sprint7/css-control] [--pairs 02,04,05]
//
// Pairs: 02-react-astro / 02-react-astro-css, 04-vanilla / 04-vanilla-css, 05-htmx / 05-htmx-css.
// Each server runs in its own process and PostgreSQL schema, with the artificial latencies at 0.
// Original and control go through exactly the same sequence of actions, so balances and device
// states stay in step. States: idle; login error and busy; transfer error, success and busy; device
// panel selection, restart (success), refused restart (error) and busy. "Busy" holds the fetch or
// htmx request in the browser until the screenshot is taken, then lets it through (the login form
// navigates, so there the navigation is prevented instead, after the app's submit handler ran). Light and dark color schemes at
// 1280×800; the idle pages also at 390×844 (the stylesheet's small-screen rules). Animations are
// disabled for the screenshot (Playwright: infinite animations go to their initial state), the
// pointer is moved away and focus is cleared. The only text replaced before a screenshot is a
// random transaction or action reference ("Referencia …"), the same in both images.
// Output (under --out): look/<pair>/<page>-<state>-<scheme>-<width>.png (one file when the two
// screenshots are byte-identical; otherwise .original.png, .control.png and .diff.png), look.json
// and css-report.json.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';

const EXAMPLES = join(import.meta.dirname, '..');
const { values } = parseArgs({
  options: {
    out: { type: 'string', default: join(EXAMPLES, 'bench', 'results', 'sprint7', 'css-control') },
    pairs: { type: 'string', default: '02,04,05' },
    // Determinism control: the "control" side is a second server of the ORIGINAL build.
    self: { type: 'boolean', default: false },
    // Repeat every capture of a differing comparison up to N more times (both sides), and keep
    // the first identical result, if any, recording how many attempts it took.
    retries: { type: 'string', default: '0' },
    states: { type: 'string' },
  },
});
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const SERVER = 'shared/server/server.mjs';

const TRANSFER = ['/login', '/secure-transfer'];
// Sprint 8: Scenarios B and C (idle state; files named panel-* and transactions-*).
const LEDGER = ['/dashboard', '/transactions'];
const PAIRS = [
  {
    id: '02',
    original: { name: '02-react-astro', args: [SERVER, '02-react-astro/dist'] },
    control: { name: '02-react-astro-css', args: [SERVER, '02-react-astro/dist-css'] },
    transferRequest: '**/api/transfer',
    pages: [...TRANSFER, '/', '/transactions-v1', '/transactions-static', '/transfer', ...LEDGER],
  },
  {
    id: '04',
    original: { name: '04-vanilla', args: [SERVER, '04-vanilla/dist', '04-vanilla/routes.mjs'] },
    control: { name: '04-vanilla-css', args: [SERVER, '04-vanilla/dist-css', '04-vanilla/routes-css.mjs'] },
    transferRequest: '**/api/transfer',
    pages: [...TRANSFER, ...LEDGER],
  },
  {
    id: '05',
    original: { name: '05-htmx', args: [SERVER, '05-htmx/dist', '05-htmx/server/routes.mjs'] },
    control: { name: '05-htmx-css', args: [SERVER, '05-htmx/dist-css', '05-htmx/server/routes-css.mjs'] },
    transferRequest: '**/htmx/transfer',
    pages: [...TRANSFER, '/device-panel', ...LEDGER],
  },
]
  .filter((p) => values.pairs.split(',').includes(p.id))
  .map((p) => (values.self ? { ...p, control: { ...p.original, name: `${p.original.name}-self` } } : p));
const RETRIES = Number(values.retries);
const ONLY = values.states?.split(',');

/* ------------------------------------------------------------------ servers */

const children = [];
const schemas = [];
let nextPort = 9821;
async function start(variant) {
  const port = nextPort++;
  const schema = `look_${Date.now().toString(36)}_${port}`;
  schemas.push(schema);
  const child = spawn(process.execPath, variant.args, {
    cwd: EXAMPLES,
    env: { ...process.env, PORT: String(port), DATABASE_URL, LUXEL_PG_SCHEMA: schema, LUXEL_PG_POOL: '4', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  children.push(child);
  const origin = `http://localhost:${port}`;
  for (let i = 0; i < 200; i += 1) {
    try {
      if ((await fetch(`${origin}/healthz`)).ok) return origin;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${variant.name} did not start`);
}

const cookiePair = (response) => (response.headers.getSetCookie()[0] ?? '').split(';')[0];
async function loginCookie(origin) {
  const first = await fetch(`${origin}/api/session`);
  const { csrfToken } = await first.json();
  const r = await fetch(`${origin}/api/login`, {
    method: 'POST',
    headers: { Origin: origin, Cookie: cookiePair(first), 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'demo', password: 'luxel-demo' }),
  });
  if (r.status !== 200) throw new Error(`login ${origin}: ${r.status}`);
  return cookiePair(r);
}

/* ------------------------------------------------------------------ browser helpers */

const browser = await chromium.launch();

async function openPage(origin, path, { scheme, width, height, signedIn }) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, deviceScaleFactor: 1 });
  context.setDefaultTimeout(20_000);
  const page = await context.newPage();
  if (signedIn) {
    const [name, ...rest] = (await loginCookie(origin)).split('=');
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.setCookie', { name, value: rest.join('='), url: `${origin}/`, path: '/', secure: true, httpOnly: true, sameSite: 'Strict' });
  }
  const response = await page.goto(origin + path, { waitUntil: 'networkidle' });
  if (!response || response.status() !== 200 || new URL(page.url()).pathname !== path) throw new Error(`${origin}${path}: ${response?.status()} at ${page.url()}`);
  await settle(page);
  return { context, page };
}

/** Islands hydrated, balance fetched (04), fonts ready. */
async function settle(page) {
  await page.waitForFunction(
    () => !document.querySelector('astro-island[ssr]') && !/^…$/.test(document.querySelector('[data-testid="balance"]')?.textContent ?? '') && document.fonts.status === 'loaded',
    null,
    { timeout: 15_000 },
  );
}

async function snapshot(page) {
  // htmx has finished its swap (settle classes gone) and two frames have been produced since.
  await page.waitForFunction(() => !document.querySelector('.htmx-swapping, .htmx-settling, .htmx-added'));
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.mouse.move(0, 0);
  await page.evaluate(() => {
    /** @type {HTMLElement | null} */ (document.activeElement)?.blur?.();
    for (const node of document.querySelectorAll('.notice__meta, [data-testid="confirmation"]')) {
      for (const text of node.childNodes) if (text.nodeType === 3 && /Referencia \S+/.test(text.textContent ?? '')) text.textContent = text.textContent.replace(/Referencia \S+/, 'Referencia 0000');
    }
  });
  return page.screenshot({ animations: 'disabled', caret: 'hide' });
}

/** Holds the next request matching `pattern` until `release()` (then lets it through). */
async function hold(page, pattern) {
  let release;
  const released = new Promise((r) => (release = r));
  let seen;
  const arrived = new Promise((r) => (seen = r));
  await page.route(pattern, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    seen();
    await released;
    await route.continue().catch(() => {});
  });
  return { arrived, release: () => release() };
}

/* ------------------------------------------------------------------ states */

const fill = async (page, recipient, amount) => {
  await page.locator('input[name=recipient]').fill(recipient);
  await page.locator('input[name=amount]').fill(amount);
};
const authorize = (page) => page.getByRole('button', { name: /Autorizar Pago/ }).click();

/** @type {Record<string, { signedIn: boolean, states: Record<string, (page: import('@playwright/test').Page, pair: any) => Promise<Buffer>> }>} */
const PAGES = {
  '/login': {
    signedIn: false,
    states: {
      idle: (page) => snapshot(page),
      error: async (page) => {
        await page.locator('#username').fill('demo');
        await page.locator('#password').fill('wrong-password');
        await Promise.all([page.waitForEvent('framenavigated'), page.getByRole('button', { name: 'Entrar' }).click()]);
        await page.waitForLoadState('networkidle');
        await settle(page);
        return snapshot(page);
      },
      busy: async (page) => {
        // A held navigation would block the screenshot, so the submission is stopped in the page
        // instead: a listener added after the app's own runs last and only prevents the navigation;
        // the busy state is what the app's submit handler draws (05's login has no script).
        await page.evaluate(() => document.querySelector('form[action="/login"]')?.addEventListener('submit', (event) => event.preventDefault()));
        await page.locator('#username').fill('demo');
        await page.locator('#password').fill('wrong-password');
        await page.getByRole('button', { name: 'Entrar' }).click({ noWaitAfter: true });
        await page.waitForTimeout(100); // the submit handler's setTimeout (disabled button) has run
        return snapshot(page);
      },
    },
  },
  '/secure-transfer': {
    signedIn: true,
    states: {
      idle: (page) => snapshot(page),
      error: async (page) => {
        await fill(page, 'Ana Pérez', '12,345');
        await authorize(page);
        await page.locator('[data-testid="error"]').waitFor();
        return snapshot(page);
      },
      success: async (page) => {
        await fill(page, 'Ana Pérez', '12.50');
        await authorize(page);
        await page.locator('[data-testid="confirmation"]').waitFor();
        return snapshot(page);
      },
      busy: async (page, pair) => {
        const held = await hold(page, pair.transferRequest);
        await fill(page, 'Ana Pérez', '1.00');
        await authorize(page);
        await held.arrived;
        await page.locator('button[aria-busy="true"], .form.htmx-request').first().waitFor();
        const image = await snapshot(page);
        held.release();
        await page.locator('[data-testid="confirmation"]').waitFor();
        return image;
      },
    },
  },
  '/device-panel': {
    signedIn: true,
    states: {
      idle: (page) => snapshot(page),
      select: async (page, _pair, run) => {
        await page.locator(`[data-key=${run.device}]`).click();
        await page.locator(`[data-key=${run.device}]`, { hasText: '✓' }).waitFor();
        await page.waitForLoadState('networkidle');
        return snapshot(page);
      },
      restart: async (page, _pair, run) => {
        await page.locator(`[data-key=${run.device}]`).click();
        await page.locator(`[data-key=${run.device}]`, { hasText: '✓' }).waitFor();
        await page.locator('[data-action=restart]').click();
        await page.locator('[data-testid="confirmation"]').waitFor();
        await page.waitForLoadState('networkidle');
        return snapshot(page);
      },
      error: async (page, _pair, run) => {
        await page.locator(`[data-key=${run.healthy}]`).click();
        await page.locator(`[data-key=${run.healthy}]`, { hasText: '✓' }).waitFor();
        await page.locator('[data-action=restart]').click();
        await page.locator('[data-testid="error"]').waitFor();
        await page.waitForLoadState('networkidle');
        return snapshot(page);
      },
      busy: async (page, _pair, run) => {
        await page.locator(`[data-key=${run.busy}]`).click();
        await page.locator(`[data-key=${run.busy}]`, { hasText: '✓' }).waitFor();
        await page.waitForLoadState('networkidle');
        const held = await hold(page, '**/htmx/devices/restart');
        await page.locator('[data-action=restart]').click();
        await held.arrived;
        await page.locator('main.htmx-request').waitFor();
        const image = await snapshot(page);
        held.release();
        await page.locator('[data-testid="confirmation"]').waitFor();
        return image;
      },
    },
  },
};
// Devices that a restart can fix, a different one per color scheme (the panel keeps its state).
const DEVICE_RUNS = { light: { device: 'd07', healthy: 'd01', busy: 'd05' }, dark: { device: 'd14', healthy: 'd02', busy: 'd10' } };
const OTHER_STATES = { idle: (page) => snapshot(page) };

/* ------------------------------------------------------------------ comparison */

const comparePage = await (await browser.newContext()).newPage();
/** Pixel comparison in the browser: no image library needed. Returns the count and a diff PNG. */
async function compare(a, b) {
  return comparePage.evaluate(
    async ([a64, b64]) => {
      const load = async (b64) => createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const [ia, ib] = await Promise.all([load(a64), load(b64)]);
      if (ia.width !== ib.width || ia.height !== ib.height) return { sizeMismatch: true, a: [ia.width, ia.height], b: [ib.width, ib.height] };
      const read = (img) => {
        const c = new OffscreenCanvas(img.width, img.height);
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, img.width, img.height);
      };
      const da = read(ia);
      const db = read(ib);
      const out = new ImageData(ia.width, ia.height);
      let differing = 0;
      let box = null;
      for (let i = 0; i < da.data.length; i += 4) {
        const same = da.data[i] === db.data[i] && da.data[i + 1] === db.data[i + 1] && da.data[i + 2] === db.data[i + 2] && da.data[i + 3] === db.data[i + 3];
        const p = i / 4;
        const x = p % ia.width;
        const y = Math.floor(p / ia.width);
        if (same) {
          const g = (da.data[i] + da.data[i + 1] + da.data[i + 2]) / 3;
          out.data.set([g, g, g, 60], i);
        } else {
          differing += 1;
          out.data.set([255, 0, 0, 255], i);
          box = box ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)] : [x, y, x, y];
        }
      }
      if (differing === 0) return { differing, total: da.data.length / 4 };
      const c = new OffscreenCanvas(ia.width, ia.height);
      c.getContext('2d').putImageData(out, 0, 0);
      const blob = await c.convertToBlob({ type: 'image/png' });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let s = '';
      for (const x of bytes) s += String.fromCharCode(x);
      return { differing, total: da.data.length / 4, box, diff: btoa(s) };
    },
    [a.toString('base64'), b.toString('base64')],
  );
}

/* ------------------------------------------------------------------ served CSS */

async function cssReport(origin, path, signedIn) {
  const headers = signedIn ? { Cookie: await loginCookie(origin) } : {};
  const r = await fetch(origin + path, { headers, redirect: 'manual' });
  const html = await r.text();
  const csp = r.headers.get('content-security-policy') ?? '';
  const styleSrc = csp.split(';').map((d) => d.trim()).find((d) => d.startsWith('style-src')) ?? '';
  const styles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => {
    const hash = `'sha256-${createHash('sha256').update(m[1], 'utf8').digest('base64')}'`;
    return { bytes: Buffer.byteLength(m[1], 'utf8'), hashInStyleSrc: styleSrc.split(/\s+/).includes(hash) };
  });
  const links = [...html.matchAll(/<link[^>]*rel="stylesheet"[^>]*>/g)].map((m) => m[0].match(/href="([^"]+)"/)?.[1]);
  const linked = [];
  for (const href of links) {
    const css = await fetch(origin + href);
    linked.push({ href, bytes: Buffer.byteLength(await css.text(), 'utf8') });
  }
  return { status: r.status, styles, linked, unsafeInline: /'unsafe-inline'/.test(styleSrc), styleSrcHashes: styleSrc.split(/\s+/).filter((t) => t.startsWith("'sha256-")).length };
}

/* ------------------------------------------------------------------ run */

const lookDir = join(values.out, 'look');
const results = { date: new Date().toISOString(), chromium: browser.version(), platform: `${process.platform} ${process.arch}`, self: values.self, retries: RETRIES, comparisons: [] };
const css = {};
try {
  for (const pair of PAIRS) {
    const origins = { original: await start(pair.original), control: await start(pair.control) };
    const dir = join(lookDir, pair.control.name);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    css[pair.control.name] = {};
    css[pair.original.name] = {};
    for (const path of pair.pages) {
      const spec = PAGES[path] ?? { signedIn: true, states: OTHER_STATES };
      css[pair.control.name][path] = await cssReport(origins.control, path, spec.signedIn);
      css[pair.original.name][path] = await cssReport(origins.original, path, spec.signedIn);
      const configs = [
        ...['light', 'dark'].flatMap((scheme) => Object.keys(spec.states).map((state) => ({ state, scheme, width: 1280, height: 800 }))),
        { state: 'idle', scheme: 'light', width: 390, height: 844 },
      ];
      for (const config of configs) {
        const base = `${path === '/' ? 'dashboard' : path === '/dashboard' ? 'panel' : path.slice(1)}-${config.state}-${config.scheme}-${config.width}`;
        if (ONLY && !ONLY.includes(base)) continue;
        const attempts = [];
        let shots;
        let result;
        let identicalBytes;
        for (let attempt = 0; attempt <= RETRIES; attempt += 1) {
          shots = {};
          for (const side of ['original', 'control']) {
            const { context, page } = await openPage(origins[side], path, { ...config, signedIn: spec.signedIn });
            try {
              shots[side] = await spec.states[config.state](page, pair, DEVICE_RUNS[config.scheme]);
            } finally {
              await context.close();
            }
          }
          identicalBytes = shots.original.equals(shots.control);
          result = identicalBytes ? { differing: 0 } : await compare(shots.original, shots.control);
          attempts.push({ differingPixels: result.differing ?? null, box: result.box ?? null });
          if (result.differing === 0) break;
        }
        if (identicalBytes) writeFileSync(join(dir, `${base}.png`), shots.control);
        else {
          writeFileSync(join(dir, `${base}.original.png`), shots.original);
          writeFileSync(join(dir, `${base}.control.png`), shots.control);
          if (result.diff) writeFileSync(join(dir, `${base}.diff.png`), Buffer.from(result.diff, 'base64'));
        }
        const entry = {
          pair: `${pair.original.name} vs ${pair.control.name}`,
          page: path,
          ...config,
          identical: result.differing === 0 && !result.sizeMismatch,
          differingPixels: result.differing ?? null,
          box: result.box ?? null,
          sizeMismatch: result.sizeMismatch ?? false,
          attempts,
          sha256: { original: createHash('sha256').update(shots.original).digest('hex'), control: createHash('sha256').update(shots.control).digest('hex') },
        };
        results.comparisons.push(entry);
        console.log(`${entry.identical ? 'identical' : 'DIFFERENT'}  ${pair.control.name} ${base}${entry.identical ? '' : ` (${entry.differingPixels} px, box ${entry.box})`}`);
      }
    }
  }
} finally {
  await browser.close();
  for (const child of children) child.kill();
  try {
    const { default: pg } = await import('pg');
    const db = new pg.Client({ connectionString: DATABASE_URL });
    await db.connect();
    for (const s of schemas) await db.query(`DROP SCHEMA IF EXISTS ${s} CASCADE`);
    await db.end();
  } catch (error) {
    console.error('could not drop schemas:', error.message);
  }
}
results.summary = { comparisons: results.comparisons.length, identical: results.comparisons.filter((c) => c.identical).length };
mkdirSync(values.out, { recursive: true });
writeFileSync(join(values.out, 'look.json'), `${JSON.stringify(results, null, 2)}\n`);
writeFileSync(join(values.out, 'css-report.json'), `${JSON.stringify(css, null, 2)}\n`);
console.log(`${results.summary.identical}/${results.summary.comparisons} identical; wrote ${join(values.out, 'look.json')} and css-report.json`);
process.exit(results.summary.identical === results.summary.comparisons ? 0 : 1);
