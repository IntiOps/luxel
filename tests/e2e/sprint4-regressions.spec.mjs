// Sprint 4 regression tests, written BEFORE their fixes (docs/criteria-phase1a.md):
//   F6            during an event in flight, the status zone shows no earlier confirmation
//                 (neither its text nor its pixels);
//   F1            under emulated forced colors, no semantic-bridge text is visible over the canvas;
//   Pure-teclado  D-mini fully operable with the keyboard in Visual Pure.
// Results: tests/e2e/.results/sprint4-regressions.json.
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
const PORT = port(161);
const ORIGIN = `http://localhost:${PORT}`;
const SCHEMA = `e2e_s4_${Date.now().toString(36)}`;
const TRANSFER_LAYOUT = JSON.parse(readFileSync(join(EXAMPLES, '03-luxel', 'manifests', 'secure-transfer.json'), 'utf8')).extensions['render.canvas@1'];
const results = { run: new Date().toISOString(), f6: {}, f1: {}, pureKeyboard: {} };
let host;
let db;

const INIT = () => {
  window.__luxelTest = { fill: [] };
  const fillText = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function patched(text, ...rest) {
    window.__luxelTest.fill.push(String(text));
    return fillText.call(this, text, ...rest);
  };
};

test.beforeAll(async () => {
  db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  host = spawnLuxel(process.execPath, ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'], {
    cwd: EXAMPLES,
    env: {
      ...process.env,
      PORT: String(PORT),
      DATABASE_URL,
      LUXEL_PG_SCHEMA: SCHEMA,
      LUXEL_PG_POOL: '5',
      LUXEL_VIEW_KEYS: `s4:${randomBytes(32).toString('base64')}`,
      LUXEL_GATEWAY_LOG: '0',
      LOGIN_LATENCY_MS: '0',
      TRANSFER_LATENCY_MS: '0',
    },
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
  writeFileSync(join(import.meta.dirname, '.results', 'sprint4-regressions.json'), JSON.stringify(results, null, 2));
});

async function login(page) {
  await page.goto(`${ORIGIN}/dom/login`);
  await page.locator('input[name=username]').fill('demo');
  await page.locator('input[name=password]').fill('luxel-demo');
  await page.locator('input[name=password]').press('Enter');
  await page.waitForURL(/secure-transfer$/);
}

async function submitTransfer(page, variant) {
  if (variant === 'visual-pure') {
    const canvas = page.locator('[data-luxel-surface] canvas').nth(1);
    const box = await canvas.boundingBox();
    const scale = box.width / TRANSFER_LAYOUT.width;
    const slot = TRANSFER_LAYOUT.slots.authorize.box;
    await page.mouse.click(box.x + (slot.x + slot.w / 2) * scale, box.y + (slot.y + slot.h / 2) * scale);
  } else {
    await page.locator('button[data-zone=authorize]').first().click();
  }
}

/** Pixels of the status slot on the base canvas: how many look like the success notice background. */
async function successPixels(page) {
  return page.evaluate((slot) => {
    const canvas = document.querySelectorAll('[data-luxel-surface] canvas')[0];
    if (!canvas) return null;
    const scale = canvas.width / 448;
    const ctx = canvas.getContext('2d');
    const data = ctx.getImageData(Math.round(slot.x * scale), Math.round(slot.y * scale), Math.round(slot.w * scale), Math.round(slot.h * scale)).data;
    // --luxel-success-bg is a pale green (#e6f4ec in light mode): count pixels close to it.
    let hits = 0;
    for (let i = 0; i < data.length; i += 4) if (Math.abs(data[i] - 230) < 8 && Math.abs(data[i + 1] - 244) < 8 && Math.abs(data[i + 2] - 236) < 8) hits += 1;
    return hits;
  }, TRANSFER_LAYOUT.slots.result.box);
}

/* ── F6 ───────────────────────────────────────────────────────────── */

for (const variant of ['dom', 'visual', 'visual-pure']) {
  test(`F6 (${variant}): no earlier confirmation is shown while a new transfer is in flight`, async ({ browser }) => {
    const context = await browser.newContext({ colorScheme: 'light' });
    const page = await context.newPage();
    await page.addInitScript(INIT);
    await login(page);
    await page.goto(`${ORIGIN}/${variant}/secure-transfer`);
    await expect(page.locator('[data-luxel-context]')).toHaveAttribute('data-luxel-phase', 'mounted');

    // 1. A first transfer succeeds: its confirmation is on screen.
    await page.locator('input[name=recipient]').fill('Primera');
    await page.locator('input[name=amount]').fill('1.00');
    await submitTransfer(page, variant);
    await expect.poll(() => page.evaluate(() => window.__luxelTest.fill.join(' ') + document.body.textContent)).toContain('Primera autorizado');
    await page.waitForTimeout(300);
    const pixelsAfterFirst = variant === 'dom' ? null : await successPixels(page);

    // 2. A second transfer whose answer is held for 1.5 s.
    let release;
    const held = new Promise((r) => {
      release = r;
    });
    let continued;
    await page.route(
      '**/_luxel/event',
      async (route) => {
        await held;
        continued = route.continue();
        await continued;
      },
      { times: 1 },
    );
    await page.locator('input[name=recipient]').fill('Segunda');
    await page.locator('input[name=amount]').fill('1.00');
    const mark = await page.evaluate(() => window.__luxelTest.fill.length);
    await submitTransfer(page, variant);
    await page.waitForTimeout(700);
    const duringText =
      variant === 'visual-pure'
        ? await page.evaluate((m) => window.__luxelTest.fill.slice(m).join(' | '), mark)
        : (await page.locator('[data-zone=result]').first().textContent()) ?? '';
    const paintedDuring = variant === 'dom' ? '' : await page.evaluate((m) => window.__luxelTest.fill.slice(m).join(' | '), mark);
    const pixelsDuring = variant === 'dom' ? null : await successPixels(page);
    release();
    await expect.poll(() => page.evaluate(() => window.__luxelTest.fill.join(' ') + document.body.textContent)).toContain('Segunda autorizado');

    results.f6[variant] = { duringText: duringText.slice(0, 200), paintedDuring: paintedDuring.slice(0, 200), pixelsAfterFirst, pixelsDuring };
    expect(duringText, 'status text while in flight').not.toContain('autorizado');
    expect(paintedDuring, 'text painted on the canvas while in flight').not.toContain('autorizado');
    if (variant !== 'dom') {
      expect(pixelsAfterFirst, 'the success notice was painted after the first transfer').toBeGreaterThan(100);
      expect(pixelsDuring, 'no success notice pixels while in flight').toBeLessThan(20);
    }
    await context.close();
  });
}

/* ── F1 ───────────────────────────────────────────────────────────── */

test('F1: under emulated forced colors no semantic-bridge text is visible over the canvas', async ({ browser }) => {
  const context = await browser.newContext({ forcedColors: 'active' });
  const page = await context.newPage();
  await login(page);
  await page.goto(`${ORIGIN}/visual/secure-transfer`);
  await expect(page.locator('[data-luxel-context]')).toHaveAttribute('data-luxel-phase', 'mounted');
  await page.waitForTimeout(300);
  // Every bridge node carrying text: its used color must stay fully transparent.
  const nodes = await page.evaluate(() =>
    [...document.querySelectorAll('[data-luxel-surface] [data-zone]')]
      .filter((el) => !(el instanceof HTMLInputElement) && (el.textContent ?? '').trim())
      .map((el) => ({ zone: el.dataset.zone, tag: el.tagName, color: getComputedStyle(el).color, text: (el.textContent ?? '').slice(0, 40) })),
  );
  results.f1 = { forcedColors: true, nodes };
  expect(nodes.length, 'the bridge exposes text nodes').toBeGreaterThan(2);
  for (const n of nodes) expect(n.color, `${n.tag}[data-zone=${n.zone}] "${n.text}" is visible`).toMatch(/rgba\(\d+, \d+, \d+, 0\)|transparent/);
  await context.close();
});

/* ── Pure: D-mini fully operable with the keyboard ────────────────── */

test('Pure-teclado: every D-mini action is reachable and operable with the keyboard', async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.addInitScript(INIT);
  await login(page);
  await page.goto(`${ORIGIN}/visual-pure/device-panel`);
  await expect(page.locator('[data-luxel-context]')).toHaveAttribute('data-luxel-phase', 'mounted');
  const painted = () => page.evaluate(() => window.__luxelTest.fill.join(' | '));
  const lastSelected = async () => ((await painted()).match(/Seleccionado: DEV-\d\d/g) ?? []).at(-1) ?? null;

  // Reach the painted actions with Tab only (no mouse, no focus() from code).
  await page.locator('body').click({ position: { x: 1, y: 1 } });
  let reached = false;
  for (let i = 0; i < 5 && !reached; i += 1) {
    await page.keyboard.press('Tab');
    reached = await page.evaluate(() => document.activeElement?.tagName === 'CANVAS');
  }
  results.pureKeyboard.tabReachesCanvas = reached;
  expect(reached, 'Tab reaches the painted actions').toBe(true);

  // Every device: Home, then ArrowRight k times, then Enter selects device k + 1.
  const failures = [];
  for (let k = 0; k < 30; k += 1) {
    await page.keyboard.press('Home');
    for (let j = 0; j < k; j += 1) await page.keyboard.press('ArrowRight');
    await page.keyboard.press(k % 2 === 0 ? 'Enter' : 'Space');
    const expected = `Seleccionado: DEV-${String(k + 1).padStart(2, '0')}`;
    try {
      await expect.poll(lastSelected, { timeout: 3000 }).toBe(expected);
    } catch {
      failures.push(expected);
    }
  }
  results.pureKeyboard.deviceFailures = failures;
  expect(failures, 'devices that the keyboard could not select').toEqual([]);

  // Select an offline device (DEV-07), then reach the restart action and activate it.
  await page.keyboard.press('Home');
  for (let j = 0; j < 6; j += 1) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect.poll(lastSelected).toBe('Seleccionado: DEV-07');
  const before = (await db.query(`SELECT count(*)::int AS n FROM ${SCHEMA}.luxel_device_actions`)).rows[0].n;
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect.poll(painted).toContain('DEV-07 reiniciado');
  const after = (await db.query(`SELECT count(*)::int AS n FROM ${SCHEMA}.luxel_device_actions`)).rows[0].n;
  results.pureKeyboard.restartByKeyboard = after - before;
  expect(after - before).toBe(1);
  await context.close();
});
