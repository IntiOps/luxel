// Phase 0 apps (Sprint 3), against one luxel-host serving examples/03-luxel with
// the universal runtime:
//   - H-RUNTIME-SHARING (per module since Sprint 6, decision 15): secure-transfer and device-panel
//     run only universal runtime modules, the SAME file for every module both load
//     (same URL, same SRI, same SHA-256 of the bytes served) and no other executable;
//   - D-mini (device-panel) works in Luxel DOM, Visual Accessible and Visual Pure,
//     and its authorized action is counted in PostgreSQL;
//   - H-MULTICONTEXT smoke test (no verdict): both views on one page as two contexts;
//     the events of one never change the other, and every event carries only the
//     viewToken issued to its own view;
//   - ADR-078 (0.6.0): a Visual page whose core, canvas or bridge module does not load is blank, and after 8 s
//     shows one link to its own address; a failed manifest or state shows it at once; the composite page has one
//     link for its two contexts.
// Results: tests/e2e/.results/phase0-apps.json.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { port } from './ports.mjs';
import { spawnLuxel } from './luxel-host.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const EXAMPLES = join(ROOT, 'examples');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const PORT = port(151);
const ORIGIN = `http://localhost:${PORT}`;
const SCHEMA = `e2e_apps_${Date.now().toString(36)}`;
const VARIANTS = ['dom', 'visual', 'visual-pure'];
const DEVICE_MANIFEST = JSON.parse(readFileSync(join(EXAMPLES, '03-luxel', 'manifests', 'device-panel.json'), 'utf8'));
const DEVICE_SLOTS = DEVICE_MANIFEST.extensions['render.canvas@1'].slots;
const RESULTS = join(import.meta.dirname, '.results', 'phase0-apps.json');
const results = { run: new Date().toISOString(), runtimeSharing: {}, devicePanel: {}, multicontext: {} };

let host;
let db;

const INIT = () => {
  window.__luxelTest = { raf: 0, fill: [] };
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => {
    window.__luxelTest.raf += 1;
    return raf(cb);
  };
  const fillText = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function patched(text, ...rest) {
    window.__luxelTest.fill.push(String(text));
    return fillText.call(this, text, ...rest);
  };
};

test.describe.configure({ mode: 'serial' });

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
      LUXEL_VIEW_KEYS: `apps:${randomBytes(32).toString('base64')}`,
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
  writeFileSync(RESULTS, JSON.stringify(results, null, 2));
});

async function login(page, variant = 'dom') {
  await page.goto(`${ORIGIN}/${variant}/login`);
  await page.locator('input[name=username]').fill('demo');
  await page.locator('input[name=password]').fill('luxel-demo');
  await page.locator('input[name=password]').press('Enter');
  await page.waitForURL(/secure-transfer$/);
}

const deviceActions = async () => {
  const { rows } = await db.query(`SELECT count(*)::int AS n FROM ${SCHEMA}.luxel_device_actions`).catch(() => ({ rows: [{ n: 0 }] }));
  return rows[0].n;
};

/** Item `index` of a collection on its canvas grid (render.canvas@1, 0.4). */
const gridCell = (slot, index) => {
  const g = slot.grid;
  return { x: slot.box.x + (index % g.columns) * (g.itemW + g.gapX), y: slot.box.y + Math.floor(index / g.columns) * (g.itemH + g.gapY), w: g.itemW, h: g.itemH };
};

/** Clicks a device-panel zone the way a person would in each variant. */
async function clickDeviceZone(page, variant, zoneId, scope = page) {
  // VSA 0.4: devices are the items of the "devices" collection (key dNN); restart is a zone.
  const item = /^d\d\d$/.test(zoneId);
  if (variant !== 'visual-pure') {
    await scope.locator(item ? `[data-zone=devices][data-key=${zoneId}]` : `[data-zone=${zoneId}]`).first().click();
    return;
  }
  const canvas = scope.locator('[data-luxel-surface] canvas').nth(1);
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  const slot = item ? gridCell(DEVICE_SLOTS.devices, Number(zoneId.slice(1)) - 1) : DEVICE_SLOTS[zoneId].box;
  const scale = box.width / DEVICE_MANIFEST.extensions['render.canvas@1'].width;
  await page.mouse.click(box.x + (slot.x + slot.w / 2) * scale, box.y + (slot.y + slot.h / 2) * scale);
}

/** What the device panel says, read as a person would (painted text for Pure). */
async function devicePanelText(page, variant, scope = page) {
  if (variant !== 'visual-pure') return ((await scope.locator('[data-zone=result], [data-zone=selected]').allTextContents()).join(' ') ?? '').replace(/\s+/g, ' ');
  return page.evaluate(() => window.__luxelTest.fill.filter((s) => /Seleccionado|reiniciado|en línea: no necesita|Selecciona un/.test(s)).join(' | '));
}

/* ── H-RUNTIME-SHARING ────────────────────────────────────────────── */

test('H-RUNTIME-SHARING (per module, decision 15): secure-transfer and device-panel run only universal runtime modules, the same file for the same module', async ({ browser }) => {
  const shipped = JSON.parse(readFileSync(join(ROOT, 'packages', 'runtime', 'dist', 'runtime-manifest.json'), 'utf8'));
  const byFile = new Map(Object.entries(shipped.modules).map(([name, m]) => [`/_luxel/r/${m.file}`, { name, ...m }]));
  const context = await browser.newContext();
  const page = await context.newPage();
  await login(page);
  const cookie = (await context.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
  for (const variant of VARIANTS) {
    const perView = {};
    for (const view of ['secure-transfer', 'device-panel']) {
      const html = await (await fetch(`${ORIGIN}/${variant}/${view}`, { headers: { Cookie: cookie } })).text();
      // Executable script elements only: the resume block (type="application/json") and the import
      // map (type="importmap") are data the browser never executes; the import map is pinned by
      // its hash in the page CSP.
      const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].filter(([, attributes]) => !/\btype="(application\/json|importmap)"/.test(attributes));
      expect(scripts.length, `${variant}/${view}: at least the core module`).toBeGreaterThan(0);
      const modules = [];
      for (const [, attributes, inline] of scripts) {
        expect(inline.trim(), 'no inline code').toBe('');
        expect(attributes, 'an ES module').toMatch(/\btype="module"/);
        const src = /src="([^"]+)"/.exec(attributes)?.[1];
        const integrity = /integrity="([^"]+)"/.exec(attributes)?.[1];
        const known = byFile.get(src);
        expect(known, `${variant}/${view}: ${src} is a shipped runtime module`).toBeTruthy();
        const body = Buffer.from(await (await fetch(`${ORIGIN}${src}`)).arrayBuffer());
        expect(createHash('sha256').update(body).digest('hex'), `${src}: the shipped bytes`).toBe(known.sha256);
        expect(integrity, `${src}: its SRI`).toBe(known.integrity);
        modules.push({ name: known.name, src, integrity, sha256: known.sha256, bytes: body.length });
      }
      expect(modules[0]?.name, 'the core module comes first').toBe('core');
      // What the browser actually executed: every script / worker / wasm resource of the page.
      await page.goto(`${ORIGIN}/${variant}/${view}`);
      await expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');
      const executables = await page.evaluate(() =>
        performance
          .getEntriesByType('resource')
          .filter((r) => r.initiatorType === 'script' || /\.(m?js|wasm)(\?|$)/.test(new URL(r.name).pathname))
          .map((r) => ({ path: new URL(r.name).pathname, decodedBytes: r.decodedBodySize })),
      );
      const appSpecific = executables.filter((e) => !byFile.has(e.path));
      perView[view] = { modules, executables, appSpecificExecutableBytes: appSpecific.reduce((n, e) => n + e.decodedBytes, 0) };
      expect(appSpecific, `${variant}/${view}: executables besides the universal modules (ASEF)`).toEqual([]);
    }
    // A module both pages load is the same file, with the same hash and integrity, for both.
    for (const m of perView['secure-transfer'].modules) {
      const other = perView['device-panel'].modules.find((x) => x.name === m.name);
      if (other) expect(other, `${variant}: module ${m.name}`).toEqual(m);
    }
    expect(perView['device-panel'].modules.some((m) => m.name === 'core') && perView['secure-transfer'].modules.some((m) => m.name === 'core')).toBe(true);
    results.runtimeSharing[variant] = perView;
  }
  await context.close();
});

/* ── D-mini in the three variants ─────────────────────────────────── */

for (const variant of VARIANTS) {
  test(`D-mini (${variant}): select a device, restart it once, the server refuses a second restart`, async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.addInitScript(INIT);
    await login(page);
    await page.goto(`${ORIGIN}/${variant}/device-panel`);
    await expect(page.locator('[data-luxel-context]')).toHaveAttribute('data-luxel-phase', 'mounted');
    // Each variant restarts a different offline device (the panel is per user and shared by the three runs).
    const device = { dom: 'd14', visual: 'd21', 'visual-pure': 'd28' }[variant];
    const name = `DEV-${device.slice(1)}`;
    const before = await deviceActions();
    await clickDeviceZone(page, variant, device);
    await expect.poll(() => devicePanelText(page, variant)).toContain(`Seleccionado: ${name}`);
    await expect.poll(() => devicePanelText(page, variant)).toContain('Sin conexión');
    const requests = [];
    page.on('request', (r) => r.url().endsWith('/_luxel/event') && requests.push(r.postDataJSON()));
    await clickDeviceZone(page, variant, 'restart');
    await expect.poll(() => devicePanelText(page, variant)).toContain(`${name} reiniciado`);
    expect(await deviceActions()).toBe(before + 1);
    await clickDeviceZone(page, variant, 'restart');
    await expect.poll(() => devicePanelText(page, variant)).toContain(`${name} está en línea: no necesita reinicio`);
    expect(await deviceActions()).toBe(before + 1);
    // Hover over the whole grid: no network.
    const hovered = [];
    const onRequest = (r) => hovered.push(r.url());
    page.on('request', onRequest);
    const surface = await page.locator(variant === 'dom' ? 'section.card' : '[data-luxel-surface]').first().boundingBox();
    for (let i = 0; i <= 20; i += 1) await page.mouse.move(surface.x + (surface.width * i) / 20, surface.y + (surface.height * (20 - i)) / 20, { steps: 2 });
    await page.waitForTimeout(300);
    page.off('request', onRequest);
    // IDLE (short form; the 10 s conformance test runs in scenario-a.spec): no frames at rest.
    await page.mouse.move(0, 0);
    await page.waitForTimeout(500);
    const raf0 = await page.evaluate(() => window.__luxelTest.raf);
    await page.waitForTimeout(3000);
    const idleFrames = (await page.evaluate(() => window.__luxelTest.raf)) - raf0;
    // 0.6 compact wire (ADR-016): the request names its event by index in the view's manifest.
    const manifestUrl = await page.locator('[data-luxel-context]').getAttribute('data-luxel-manifest');
    const { events } = await (await fetch(`${ORIGIN}${manifestUrl}`)).json();
    const eventNames = requests.map((r) => events[r[2]]?.event);
    results.devicePanel[variant] = { device, restartEvents: eventNames, hoverRequests: hovered.length, idleFrames3s: idleFrames };
    expect(eventNames).toEqual(['device.restart', 'device.restart']);
    expect(hovered).toEqual([]);
    expect(idleFrames).toBe(0);
    await context.close();
  });
}

/* ── H-MULTICONTEXT smoke test ────────────────────────────────────── */

for (const variant of VARIANTS) {
  test(`H-MULTICONTEXT smoke (${variant}): two contexts on one page do not touch each other`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
    const page = await context.newPage();
    await page.addInitScript(INIT);
    await login(page);

    // Every viewToken the server hands out, by the view it was issued for.
    const issued = { 'secure-transfer': new Set(), 'device-panel': new Set() };
    const sent = [];
    page.on('response', async (response) => {
      const url = response.url();
      const view = /\/_luxel\/view\/([a-z-]+)$/.exec(url)?.[1];
      if (!view && !url.endsWith('/_luxel/event')) return;
      const body = await response.json().catch(() => null);
      // A DynamicState carries its token; a 0.6 answer re-issues one in its extras ([v, ops, { t }]),
      // for the view its request named.
      const token = view ? body?.viewToken : Array.isArray(body) ? body[2]?.t : undefined;
      if (!token) return;
      issued[view ?? response.request().postDataJSON()[1]]?.add(token);
    });
    page.on('request', (request) => {
      // 0.6 compact request (ADR-016); Sprint 9 (VSA 0.8, ADR-042): the view token is the Avt (0.8.1)
      // header, the body [vsa, viewId, event index, eventId, stateVersion, inputs, param?].
      if (!request.url().endsWith('/_luxel/event')) return;
      const [, viewId, event] = request.postDataJSON();
      const viewToken = request.headers()['avt'];
      sent.push({ viewId, event, viewToken, csrf: request.headers()['x-csrf-token'] ?? null });
    });

    await page.goto(`${ORIGIN}/${variant}/multi`);
    const transfer = page.locator('[data-luxel-view=secure-transfer]');
    const devices = page.locator('[data-luxel-view=device-panel]');
    await expect(transfer).toHaveAttribute('data-luxel-phase', 'mounted');
    await expect(devices).toHaveAttribute('data-luxel-phase', 'mounted');
    await page.waitForTimeout(400);
    // Sprint 5: on a filled page (slot projection) each context's first token arrives in its
    // own resume block instead of a GET /_luxel/view response; it counts as issued to that view.
    const fromPage = await page.evaluate(() =>
      [...document.querySelectorAll('[data-luxel-context]')].flatMap((c) => {
        const block = c.querySelector(':scope > script[type="application/json"]');
        return block ? [[c.dataset.luxelView, JSON.parse(block.textContent).t]] : [];
      }),
    );
    for (const [view, token] of fromPage) issued[view]?.add(token);

    // A snapshot of what each context shows: its text (DOM, bridge) or its painted pixels (canvas).
    // Focus and hover are local visual state that moves between contexts by design (clicking
    // in B blurs A), so both are reset first: what is compared is the view's state.
    const snapshot = async (scope) => {
      await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
      await page.mouse.move(1, 1);
      await page.waitForTimeout(150);
      return scope.evaluate((host) => {
        const canvases = [...host.querySelectorAll('canvas')].map((c) => c.toDataURL());
        return { text: host.textContent, inputs: [...host.querySelectorAll('input')].map((i) => i.value), canvases };
      });
    };

    // 1. A transfer in context A must not change context B.
    const devicesBefore = await snapshot(devices);
    await transfer.locator('input[name=recipient]').fill('Multi contexto');
    await transfer.locator('input[name=amount]').fill('1.00');
    if (variant === 'visual-pure') {
      await transfer.locator('[data-luxel-surface] canvas').nth(1).scrollIntoViewIfNeeded();
      const box = await transfer.locator('[data-luxel-surface] canvas').nth(1).boundingBox();
      const scale = box.width / 448;
      await page.mouse.click(box.x + 224 * scale, box.y + 369 * scale);
      await expect.poll(() => page.evaluate(() => window.__luxelTest.fill.some((s) => s.includes('Multi contexto autorizado')))).toBe(true);
    } else {
      await transfer.locator('[data-zone=authorize]').first().click();
      await expect(transfer.locator('[data-zone=result]')).toContainText('Multi contexto autorizado');
    }
    await page.waitForTimeout(300);
    const devicesAfter = await snapshot(devices);
    expect(devicesAfter, 'device-panel unchanged by a transfer').toEqual(devicesBefore);

    // 2. A selection in context B must not change context A.
    const transferBefore = await snapshot(transfer);
    await clickDeviceZone(page, variant, 'd03', devices);
    await expect.poll(() => devicePanelText(page, variant, devices)).toContain('Seleccionado: DEV-03');
    await page.waitForTimeout(300);
    const transferAfter = await snapshot(transfer);
    expect(transferAfter, 'secure-transfer unchanged by a selection').toEqual(transferBefore);

    // 3. Every event carried its own view's token, never the other view's.
    expect(sent.map((e) => e.viewId)).toEqual(['secure-transfer', 'device-panel']);
    const checks = sent.map((e) => {
      const other = e.viewId === 'secure-transfer' ? 'device-panel' : 'secure-transfer';
      return { viewId: e.viewId, event: e.event, ownToken: issued[e.viewId].has(e.viewToken), otherViewsToken: issued[other].has(e.viewToken) };
    });
    results.multicontext[variant] = { events: checks, devicePanelUnchangedByTransfer: true, transferUnchangedBySelection: true };
    for (const check of checks) {
      expect(check.ownToken, `${check.event}: token issued to ${check.viewId}`).toBe(true);
      expect(check.otherViewsToken, `${check.event}: no token of the other view`).toBe(false);
    }
    await context.close();
  });
}

/* ── ADR-078 (0.6.0): a start that fails says so ──────────────────── */

/** The link every document carries after its contexts (the lab's pages are in Spanish), and the style's delay. */
const START_AGAIN = '[data-luxel-context] ~ [aria-live="polite"] > a';
const START_AGAIN_TEXT = 'Volver a cargar la página';
const START_DELAY = 8000;
const MODULE = (name) => new RegExp(`/_luxel/r/luxel-${name}\\.[0-9a-f]+\\.js$`);

/** What a person and assistive technology are given of the link, with the page's own clock. */
async function startAgain(page) {
  const link = page.locator(START_AGAIN);
  return {
    at: Math.round(await page.evaluate(() => performance.now())),
    visible: await link.isVisible(),
    byRole: await page.getByRole('link', { name: START_AGAIN_TEXT }).count(),
    // Whether it takes room: no box at all (not rendered) and a box of height 0 (the delay) are both "no".
    box: ((await link.boundingBox())?.height ?? 0) > 0,
    href: await link.getAttribute('href'),
    phases: await page.locator('[data-luxel-context]').evaluateAll((list) => list.map((host) => host.getAttribute('data-luxel-phase'))),
    // What the contexts show: nothing at all on a Visual page whose runtime never started.
    text: (await page.locator('[data-luxel-context]').allTextContents()).join('').trim(),
    children: await page.locator('[data-luxel-context] > *').count(),
  };
}

for (const [variant, modules] of [
  ['visual', ['core', 'canvas', 'bridge']],
  ['visual-pure', ['core', 'canvas']],
]) {
  test(`ADR-078 (${variant}): the ${modules.join(', the ')} module does not load: blank with no link at 3 s, one link to the page after 8 s`, async ({ browser }) => {
    const context = await browser.newContext();
    await login(await context.newPage());
    // One page per module that fails, side by side: each waits its own 8 s.
    const seen = await Promise.all(
      modules.map(async (name) => {
        const page = await context.newPage();
        let aborted = 0;
        await page.route(MODULE(name), (route) => {
          aborted += 1;
          return route.abort('failed');
        });
        await page.goto(`${ORIGIN}/${variant}/secure-transfer`);
        await page.waitForFunction((ms) => performance.now() > ms, 3000);
        const early = await startAgain(page);
        await expect(page.locator(START_AGAIN)).toBeVisible({ timeout: START_DELAY });
        const late = await startAgain(page);
        await page.getByRole('link', { name: START_AGAIN_TEXT }).focus();
        const focused = await page.locator(START_AGAIN).evaluate((a) => document.activeElement === a);
        await page.close();
        return { name, aborted, early, late, focused };
      }),
    );
    for (const { name, aborted, early, late, focused } of seen) {
      expect(aborted, `${name}: the module was asked for and failed`).toBeGreaterThan(0);
      // Before the delay: the page is blank, and says nothing yet.
      expect({ visible: early.visible, byRole: early.byRole, box: early.box, phases: early.phases, text: early.text, children: early.children }, name).toEqual({ visible: false, byRole: 0, box: false, phases: [null], text: '', children: 0 });
      expect(early.at, name).toBeLessThan(START_DELAY);
      // After it: still no phase and nothing painted, and one link to the page's own address.
      expect({ visible: late.visible, byRole: late.byRole, box: late.box, phases: late.phases, text: late.text, href: late.href }, name).toEqual({ visible: true, byRole: 1, box: true, phases: [null], text: '', href: `/${variant}/secure-transfer` });
      expect(late.at, name).toBeGreaterThanOrEqual(START_DELAY);
      expect(focused, name).toBe(true);
    }
    await context.close();
  });
}

test('ADR-078 (visual): the manifest or the first state request fails: the failure text and, at once, the link under it; a page that starts never shows it', async ({ browser }) => {
  const context = await browser.newContext();
  await login(await context.newPage());
  for (const [what, pattern] of [
    ['the manifest', /\/_luxel\/m\/secure-transfer\.[0-9a-f]+\.json$/],
    ['the state', /\/_luxel\/view\/secure-transfer$/],
  ]) {
    const page = await context.newPage();
    await page.route(pattern, (route) => route.abort('failed'));
    await page.goto(`${ORIGIN}/visual/secure-transfer`);
    await expect(page.locator('[data-luxel-context]'), what).toHaveAttribute('data-luxel-phase', 'failed');
    await expect(page.locator(START_AGAIN), what).toBeVisible();
    const state = await startAgain(page);
    expect(state.at, what).toBeLessThan(START_DELAY - 2000);
    expect({ byRole: state.byRole, href: state.href, text: state.text }, what).toEqual({ byRole: 1, href: '/visual/secure-transfer', text: 'Unexpected error.' });
    const order = await page.evaluate(() => {
      const host = document.querySelector('[data-luxel-context]');
      const holder = document.querySelector('[data-luxel-context] ~ [aria-live]');
      return { position: getComputedStyle(holder).position, text: host.getBoundingClientRect().bottom, link: holder.getBoundingClientRect().top };
    });
    expect(order.position, what).toBe('static');
    expect(order.link, what).toBeGreaterThanOrEqual(order.text);
    await page.close();
  }
  // The control: the same page with nothing failing, past the delay.
  for (const variant of ['visual', 'visual-pure']) {
    const page = await context.newPage();
    await page.goto(`${ORIGIN}/${variant}/secure-transfer`);
    await expect(page.locator('[data-luxel-context]')).toHaveAttribute('data-luxel-phase', 'mounted');
    const first = await startAgain(page);
    await page.waitForFunction((ms) => performance.now() > ms, START_DELAY + 300);
    const second = await startAgain(page);
    for (const state of [first, second]) expect({ visible: state.visible, byRole: state.byRole, box: state.box, href: state.href }, variant).toEqual({ visible: false, byRole: 0, box: false, href: `/${variant}/secure-transfer` });
    await page.close();
  }
  await context.close();
});

test('ADR-078 (/dom/multi, two contexts): one link for the page; shown while any context has no phase (after 8 s) or failed (at once); not rendered when both are mounted', async ({ browser }) => {
  const context = await browser.newContext();
  await login(await context.newPage());
  // Both mounted.
  const healthy = await context.newPage();
  await healthy.goto(`${ORIGIN}/dom/multi`);
  for (const view of ['secure-transfer', 'device-panel']) await expect(healthy.locator(`[data-luxel-view=${view}]`)).toHaveAttribute('data-luxel-phase', 'mounted');
  await expect(healthy.locator(START_AGAIN)).toHaveCount(1);
  expect(await startAgain(healthy)).toMatchObject({ visible: false, byRole: 0, box: false, href: '/dom/multi', phases: ['mounted', 'mounted'] });
  await healthy.close();
  // One context fails (its manifest is refused), the other mounts: the link at once, after both contexts.
  const half = await context.newPage();
  await half.route(/\/_luxel\/m\/device-panel\.[0-9a-f]+\.json$/, (route) => route.abort('failed'));
  await half.goto(`${ORIGIN}/dom/multi`);
  await expect(half.locator('[data-luxel-view=device-panel]')).toHaveAttribute('data-luxel-phase', 'failed');
  await expect(half.locator('[data-luxel-view=secure-transfer]')).toHaveAttribute('data-luxel-phase', 'mounted');
  await expect(half.locator(START_AGAIN)).toBeVisible();
  const failed = await startAgain(half);
  expect(failed.at).toBeLessThan(START_DELAY - 2000);
  expect(failed).toMatchObject({ byRole: 1, href: '/dom/multi', phases: ['mounted', 'failed'] });
  // The first context failed and the second mounted: the same (the rule is "any context", whatever its place).
  const other = await context.newPage();
  await other.route(/\/_luxel\/m\/secure-transfer\.[0-9a-f]+\.json$/, (route) => route.abort('failed'));
  await other.goto(`${ORIGIN}/dom/multi`);
  await expect(other.locator('[data-luxel-view=secure-transfer]')).toHaveAttribute('data-luxel-phase', 'failed');
  await expect(other.locator('[data-luxel-view=device-panel]')).toHaveAttribute('data-luxel-phase', 'mounted');
  await expect(other.locator(START_AGAIN)).toBeVisible();
  expect(await startAgain(other)).toMatchObject({ byRole: 1, href: '/dom/multi', phases: ['failed', 'mounted'] });
  await half.close();
  await other.close();
  // The core does not load: neither context gets a phase; the filled page stays; one link after the delay.
  const none = await context.newPage();
  await none.route(MODULE('core'), (route) => route.abort('failed'));
  await none.goto(`${ORIGIN}/dom/multi`);
  await none.waitForFunction((ms) => performance.now() > ms, 3000);
  expect(await startAgain(none)).toMatchObject({ visible: false, byRole: 0, box: false, phases: [null, null] });
  await expect(none.locator(START_AGAIN)).toBeVisible({ timeout: START_DELAY });
  const late = await startAgain(none);
  expect(late.at).toBeGreaterThanOrEqual(START_DELAY);
  expect(late).toMatchObject({ byRole: 1, href: '/dom/multi', phases: [null, null] });
  await expect(none.locator(START_AGAIN)).toHaveCount(1);
  await context.close();
});

