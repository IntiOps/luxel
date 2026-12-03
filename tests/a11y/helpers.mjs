// Helpers for the Phase 0 accessibility checklist (H-CANVAS-A11Y evidence).
// Server start-up and the per-implementation adapters follow tests/e2e/scenario-a.spec.mjs.
// Nothing here decides a verdict: every check returns what it measured.
import { execSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const ROOT = join(import.meta.dirname, '..', '..');
export const EXAMPLES = join(ROOT, 'examples');
export const RESULTS_DIR = join(import.meta.dirname, '.results');
export const SHOTS_DIR = join(RESULTS_DIR, 'screens');
export const RESULTS_FILE = join(RESULTS_DIR, 'a11y.json');
export const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const RUN = process.env.A11Y_RUN ?? Date.now().toString(36);
const HOST = ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'];

const manifest = (name) => JSON.parse(readFileSync(join(EXAMPLES, '03-luxel', 'manifests', `${name}.json`), 'utf8'));
export const MANIFESTS = { login: manifest('login'), 'secure-transfer': manifest('secure-transfer'), 'device-panel': manifest('device-panel') };
export const canvasLayout = (view) => MANIFESTS[view].extensions['render.canvas@1'];

// renderer: how the screen is drawn ('dom' or 'canvas'); profile: what the criterion asks of it.
export const TARGETS = [
  { name: '01-react-spa', kind: 'testid', renderer: 'dom', profile: 'baseline', args: ['shared/server/server.mjs', '01-react-spa/dist'], login: '/login', page: '/secure-transfer' },
  { name: '02-react-astro', kind: 'testid', renderer: 'dom', profile: 'baseline', args: ['shared/server/server.mjs', '02-react-astro/dist'], login: '/login', page: '/secure-transfer' },
  { name: '04-vanilla', kind: 'testid', renderer: 'dom', profile: 'baseline', args: ['shared/server/server.mjs', '04-vanilla/dist', '04-vanilla/routes.mjs'], login: '/login', page: '/secure-transfer' },
  { name: '05-htmx', kind: 'testid', renderer: 'dom', profile: 'baseline', args: ['shared/server/server.mjs', '05-htmx/dist', '05-htmx/server/routes.mjs'], login: '/login', page: '/secure-transfer' },
  { name: '03-luxel-dom', kind: 'zone', renderer: 'dom', profile: 'luxel-dom', luxel: true, variant: 'dom', args: HOST, login: '/dom/login', page: '/dom/secure-transfer' },
  { name: '03-luxel-visual', kind: 'zone', renderer: 'canvas', profile: 'accessible', luxel: true, variant: 'visual', args: HOST, login: '/visual/login', page: '/visual/secure-transfer' },
  { name: '03-luxel-visual-pure', kind: 'pure', renderer: 'canvas', profile: 'pure', luxel: true, variant: 'visual-pure', args: HOST, login: '/visual-pure/login', page: '/visual-pure/secure-transfer' },
].map((t, i) => ({ ...t, port: 9981 + i, origin: `http://localhost:${9981 + i}`, schema: `a11y_${t.name.replace(/-/g, '_')}_${RUN}` }));

/* ── servers ──────────────────────────────────────────────────────── */

export function startServers(targets) {
  return targets.map((t) =>
    spawn(process.execPath, t.args, {
      cwd: EXAMPLES,
      env: {
        ...process.env,
        PORT: String(t.port),
        DATABASE_URL,
        LUXEL_PG_SCHEMA: t.schema,
        LUXEL_PG_POOL: '5',
        LUXEL_VIEW_KEYS: `a11y:${randomBytes(32).toString('base64')}`,
        LUXEL_GATEWAY_LOG: '0',
        LOGIN_LATENCY_MS: '0',
        TRANSFER_LATENCY_MS: '150',
      },
      stdio: ['ignore', 'ignore', 'inherit'],
    }),
  );
}

/* ── results (persisted at once: Playwright restarts the worker after a failure) ── */

export function gitState() {
  const commit = execSync('git rev-parse HEAD', { cwd: ROOT }).toString().trim();
  const porcelain = execSync('git status --porcelain', { cwd: ROOT }).toString();
  return { commit, dirty: porcelain.trim().length > 0, dirtyFiles: porcelain.split('\n').filter(Boolean).length };
}

export function initResults(meta) {
  mkdirSync(SHOTS_DIR, { recursive: true });
  writeFileSync(RESULTS_FILE, JSON.stringify({ meta, scenarioA: {}, deviceMini: {} }, null, 2));
}

export function loadResults() {
  return existsSync(RESULTS_FILE) ? JSON.parse(readFileSync(RESULTS_FILE, 'utf8')) : { meta: {}, scenarioA: {}, deviceMini: {} };
}

/** section: 'scenarioA' | 'deviceMini'; key: target or variant; item: checklist id. */
export function record(section, key, item, value) {
  const all = loadResults();
  all[section][key] = { ...all[section][key], [item]: value };
  writeFileSync(RESULTS_FILE, JSON.stringify(all, null, 2));
}

export function saveShot(name, buffer) {
  mkdirSync(SHOTS_DIR, { recursive: true });
  const file = join(SHOTS_DIR, `${name}.png`);
  writeFileSync(file, buffer);
  return `tests/a11y/.results/screens/${name}.png`;
}

/* ── page instrumentation (before any page script) ────────────────── */

export const INIT = () => {
  window.__luxelTest = { fill: [], mark: 0 };
  const fillText = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function patched(text, ...rest) {
    window.__luxelTest.fill.push(String(text));
    return fillText.call(this, text, ...rest);
  };
};

export const MONEY = /-?\$[\d,]+\.\d{2}/;
const MESSAGE = /Pago de|supera|válido|contactar|destinatario|autorizado|saldo:/i;

/* ── adapters (how a person reads and acts, per implementation) ───── */

export async function balance(page, t) {
  if (t.kind === 'pure') return page.evaluate(() => window.__luxelTest.fill.filter((s) => s.startsWith('$')).at(-1) ?? null);
  const text = (await page.locator(t.kind === 'testid' ? '[data-testid=balance]' : '[data-zone=balance]').first().textContent()) ?? '';
  return text.match(MONEY)?.[0] ?? text;
}

export async function message(page, t) {
  if (t.kind === 'pure') {
    return page.evaluate(
      (source) =>
        window.__luxelTest.fill
          .slice(window.__luxelTest.mark)
          .filter((s) => new RegExp(source, 'i').test(s))
          .join(' '),
      MESSAGE.source,
    );
  }
  const locator = t.kind === 'testid' ? page.locator('[data-testid=error], [data-testid=confirmation]') : page.locator('[data-zone=result]');
  return ((await locator.allTextContents()).join(' ') ?? '').replace(/\s+/g, ' ');
}

/** Painted text from here on (Pure reads messages from the paint log). */
export async function markPaint(page) {
  await page.evaluate(() => {
    if (window.__luxelTest) window.__luxelTest.mark = window.__luxelTest.fill.length;
  });
}

export async function waitFor(fn, predicate, timeout = 8000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await fn().catch(() => null);
    if (predicate(last)) return { ok: true, value: last };
    await new Promise((r) => setTimeout(r, 100));
  }
  return { ok: false, value: last };
}

export async function mounted(page, t) {
  if (t.luxel) await page.locator('[data-luxel-context]').first().waitFor({ state: 'attached' });
  if (t.luxel) {
    await waitFor(
      () => page.locator('[data-luxel-context]').first().getAttribute('data-luxel-phase'),
      (v) => v === 'mounted',
    );
  }
}

/** Login by filling the native inputs (used when the item under test is not the login itself). */
export async function login(page, t) {
  await page.goto(`${t.origin}${t.login}`);
  await mounted(page, t);
  const csrf = page.locator('input[name=_csrf]');
  if ((await csrf.count()) > 0) await waitFor(() => csrf.inputValue(), (v) => Boolean(v));
  await page.locator('input[name=username]').fill('demo');
  await page.locator('input[name=password]').fill('luxel-demo');
  await page.locator('input[name=password]').press('Enter');
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));
  await openTransfer(page, t);
}

export async function openTransfer(page, t) {
  await page.goto(`${t.origin}${t.page}`);
  await mounted(page, t);
  const b = await waitFor(() => balance(page, t), (v) => MONEY.test(v ?? ''));
  if (!b.ok) throw new Error(`${t.name}: balance never shown (${b.value})`);
}

/** A canvas slot (layout units) to page CSS coordinates, given the canvas element. */
export async function slotRect(page, view, zoneId, canvasIndex = 1) {
  const layout = canvasLayout(view);
  const canvas = page.locator('[data-luxel-surface] canvas').nth(canvasIndex);
  const box = await canvas.boundingBox();
  const scale = box.width / layout.width;
  // VSA 0.4: "dNN" is item NN of the "devices" collection, laid out on its grid.
  const devices = layout.slots.devices;
  const slot =
    !layout.slots[zoneId] && /^d\d\d$/.test(zoneId) && devices?.grid
      ? (() => {
          const g = devices.grid;
          const i = Number(zoneId.slice(1)) - 1;
          return { x: devices.box.x + (i % g.columns) * (g.itemW + g.gapX), y: devices.box.y + Math.floor(i / g.columns) * (g.itemH + g.gapY), w: g.itemW, h: g.itemH };
        })()
      : layout.slots[zoneId].box;
  return { x: box.x + slot.x * scale, y: box.y + slot.y * scale, w: slot.w * scale, h: slot.h * scale, scale, canvas: box };
}

export const center = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

export async function submitByClick(page, t, view = 'secure-transfer', zone = 'authorize') {
  if (t.kind === 'pure') {
    const r = await slotRect(page, view, zone);
    const c = center(r);
    await page.mouse.click(c.x, c.y);
    return;
  }
  const label = MANIFESTS[view].zones.find((z) => z.zoneId === zone).label;
  await page.getByRole('button', { name: label }).first().click();
}

/** What has keyboard focus: tag, identifiers and the accessible role + name (ARIA snapshot). */
export async function focused(page) {
  const info = await page.evaluate(() => {
    const a = document.activeElement;
    if (!a || a === document.body || a === document.documentElement) return null;
    return {
      tag: a.tagName.toLowerCase(),
      type: a.getAttribute('type'),
      name: a.getAttribute('name'),
      zone: a.dataset?.zone ?? null,
      text: (a.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80),
      href: a.getAttribute('href'),
      disabled: Boolean(a.disabled),
    };
  });
  if (!info) return { tag: 'body', aria: null, key: 'body' };
  const aria = await page
    .locator(':focus')
    .first()
    .ariaSnapshot({ timeout: 2000 })
    .then((s) => s.split('\n')[0].replace(/^- /, '').replace(/:$/, ''))
    .catch(() => null);
  return { ...info, aria, key: [info.tag, info.type, info.name, info.zone, info.text, info.href].join('|') };
}

export async function tabTo(page, predicate, { max = 40, key = 'Tab' } = {}) {
  for (let i = 1; i <= max; i += 1) {
    await page.keyboard.press(key);
    const d = await focused(page);
    if (predicate(d)) return { reached: true, presses: i, element: d };
  }
  return { reached: false, presses: max, element: await focused(page) };
}

/* ── pixel analysis, done in a blank page (no app CSP, no app DOM) ── */

// One in-page function for both analyses (no eval: the code is passed as a function).
async function analyse(analysis, op, pngs, rect, dpr) {
  return analysis.evaluate(
    async ({ op, b64s, rect, dpr }) => {
      const decode = async (b64) => {
        const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
        const bmp = await createImageBitmap(blob);
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const x = c.getContext('2d');
        x.drawImage(bmp, 0, 0);
        return x.getImageData(0, 0, bmp.width, bmp.height);
      };
      const lum = (r, g, b) => {
        const f = (v) => {
          const x = v / 255;
          return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const images = [];
      for (const b of b64s) images.push(await decode(b));
      const w = Math.min(...images.map((i) => i.width));
      const h = Math.min(...images.map((i) => i.height));
      const x0 = Math.max(0, Math.floor(rect.x * dpr));
      const y0 = Math.max(0, Math.floor(rect.y * dpr));
      const x1 = Math.min(w, Math.ceil((rect.x + rect.w) * dpr));
      const y1 = Math.min(h, Math.ceil((rect.y + rect.h) * dpr));
      if (op === 'diff') {
        const [A, B] = images;
        let changed = 0;
        let strong = 0;
        let maxContrast = 1;
        for (let y = y0; y < y1; y += 1) {
          for (let x = x0; x < x1; x += 1) {
            const i = (y * A.width + x) * 4;
            const j = (y * B.width + x) * 4;
            const d = Math.max(Math.abs(A.data[i] - B.data[j]), Math.abs(A.data[i + 1] - B.data[j + 1]), Math.abs(A.data[i + 2] - B.data[j + 2]));
            if (d <= 8) continue;
            changed += 1;
            const la = lum(A.data[i], A.data[i + 1], A.data[i + 2]);
            const lb = lum(B.data[j], B.data[j + 1], B.data[j + 2]);
            const c = (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
            if (c >= 3) strong += 1;
            if (c > maxContrast) maxContrast = c;
          }
        }
        return { changedPx: changed, changedPxContrast3: strong, maxContrast: Number(maxContrast.toFixed(2)), regionPx: Math.max(0, x1 - x0) * Math.max(0, y1 - y0) };
      }
      const [img] = images;
      const values = [];
      const colors = new Set();
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const i = (y * img.width + x) * 4;
          values.push(lum(img.data[i], img.data[i + 1], img.data[i + 2]));
          colors.add(`${img.data[i] >> 3},${img.data[i + 1] >> 3},${img.data[i + 2] >> 3}`);
        }
      }
      if (!values.length) return { px: 0, distinctColors: 0, contrastP1P99: 1, contrastMinMax: 1 };
      values.sort((p, q) => p - q);
      const at = (q) => values[Math.min(values.length - 1, Math.floor(q * values.length))];
      const ratio = (hi, lo) => Number(((hi + 0.05) / (lo + 0.05)).toFixed(2));
      return { px: values.length, distinctColors: colors.size, contrastP1P99: ratio(at(0.99), at(0.01)), contrastMinMax: ratio(values.at(-1), values[0]) };
    },
    { op, b64s: pngs.map((p) => p.toString('base64')), rect, dpr },
  );
}

/**
 * Pixels that change between two screenshots inside a CSS-px rectangle, and how many of the
 * changed pixels differ by a contrast ratio >= 3:1 (focused vs unfocused colour at that pixel).
 */
export const diffRegion = (analysis, pngA, pngB, rect, dpr = 1) => analyse(analysis, 'diff', [pngA, pngB], rect, dpr);

/** Luminance spread inside a CSS-px rectangle: is there text-like contrast, or is it one flat colour? */
export const regionStats = (analysis, png, rect, dpr = 1) => analyse(analysis, 'stats', [png], rect, dpr);

/* ── colour helpers for computed styles ───────────────────────────── */

export function parseColor(value) {
  const m = /rgba?\(([^)]+)\)/.exec(value ?? '');
  if (!m) return null;
  const parts = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
  return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
}

export function contrast(c1, c2) {
  const f = (v) => {
    const x = v / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  const l = (c) => 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  const [a, b] = [l(c1), l(c2)];
  return Number(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toFixed(2));
}

/** In-page: colour, effective background and border of the element matching `selector` (first). */
export const STYLE_PROBE = (el) => {
  const cs = getComputedStyle(el);
  const bgOf = (node) => {
    for (let n = node; n; n = n.parentElement) {
      const bg = getComputedStyle(n).backgroundColor;
      const m = /rgba?\(([^)]+)\)/.exec(bg);
      if (m) {
        const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
        if (p.length < 4 || p[3] > 0.5) return bg;
      }
    }
    return null;
  };
  return {
    color: cs.color,
    background: bgOf(el),
    parentBackground: bgOf(el.parentElement),
    borderColor: cs.borderTopColor,
    borderWidth: cs.borderTopWidth,
    borderStyle: cs.borderTopStyle,
    outline: `${cs.outlineStyle} ${cs.outlineWidth} ${cs.outlineColor}`,
    boxShadow: cs.boxShadow,
    forcedColorAdjust: cs.forcedColorAdjust,
  };
};
