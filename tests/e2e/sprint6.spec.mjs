// Sprint 6 (docs/criteria-phase1c.md), against one luxel-host serving examples/03-luxel:
//   H-RUNTIME-MODULES  /dom/secure-transfer downloads only the core module, ≤ 8 530 B Brotli since 0.3.0 (ADR-072; 8 264 B in 0.2.2; the criterion's
//                      own text says 8 KiB; since 0.2.2 the owner accepts the core above it: ADR-071 decision 10,
//                      docs/criteria-13.5-notes.md) on the
//                      wire, the same file (hash) as every other page that loads core;
//   H-DYN-MODULE       a compiled view downloads 0 bytes of the dynamic module; the dynamic
//                      surface (/dom/assistant) and the Canvas → DOM fallback work end to end;
//   H-POLICY-GEN       (host side) a surface that violates the policies is refused with 422 and
//                      nothing of it is projected or registered;
//   SEC-WIRE           (modules) each page's CSP lists exactly the hashes it may run; a tampered
//                      module or manifest is refused by its integrity; no CSP violation.
// Results: tests/e2e/.results/sprint6.json.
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
const PORT = port(181);
const ORIGIN = `http://localhost:${PORT}`;
const SCHEMA = `e2e_s6_${Date.now().toString(36)}`;
const RESULTS = join(import.meta.dirname, '.results', 'sprint6.json');
const SHIPPED = JSON.parse(readFileSync(join(ROOT, 'packages', 'runtime', 'dist', 'runtime-manifest.json'), 'utf8'));
const results = { run: new Date().toISOString(), runtimeModules: {}, dynModule: {}, policyGen: {}, secWire: {} };
// 8 KiB (8 192 B) until 0.2.0. ADR-071 decision 10: the core budget, which the owner raised and accepted above 8 KiB.
const CORE_WIRE_LIMIT = 8530;
let host;
let db;

const moduleOf = (path) => Object.entries(SHIPPED.modules).find(([, m]) => path === `/_luxel/r/${m.file}`)?.[0];

const INIT = () => {
  window.__s6 = { violations: [] };
  document.addEventListener('securitypolicyviolation', (e) => window.__s6.violations.push(`${e.violatedDirective} ${e.blockedURI}`));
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
      LUXEL_VIEW_KEYS: `s6:${randomBytes(32).toString('base64')}`,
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

async function login(page) {
  await page.goto(`${ORIGIN}/dom/login`);
  await page.locator('input[name=username]').fill('demo');
  await page.locator('input[name=password]').fill('luxel-demo');
  await page.locator('input[name=password]').press('Enter');
  await page.waitForURL(/secure-transfer$/);
}

async function session(browser, init = []) {
  const context = await browser.newContext();
  await context.addInitScript(INIT);
  for (const script of init) await context.addInitScript(script);
  const page = await context.newPage();
  await login(page);
  const cookie = (await context.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
  return { context, page, cookie };
}

const mounted = (page) => expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');

/* ── H-RUNTIME-MODULES ────────────────────────────────────────────── */

test('H-RUNTIME-MODULES: /dom/secure-transfer downloads only the core module, ≤ 8 530 B Brotli on the wire (8 KiB until 0.2.0, 8 264 B until 0.2.3: ADR-071, ADR-072)', async ({ browser }) => {
  const { context, page, cookie } = await session(browser);
  const scripts = [];
  page.on('request', (r) => {
    if (r.resourceType() === 'script' || /\.m?js$/.test(new URL(r.url()).pathname)) scripts.push(new URL(r.url()).pathname);
  });
  await page.goto(`${ORIGIN}/dom/secure-transfer`);
  await mounted(page);
  await page.waitForTimeout(300);
  expect(scripts.map(moduleOf)).toEqual(['core']);
  // The bytes on the wire: Brotli, as the host serves it to a browser that accepts it.
  let wire = 0;
  for (const path of scripts) {
    const response = await fetch(`${ORIGIN}${path}`, { headers: { 'Accept-Encoding': 'br', Cookie: cookie } });
    expect(response.headers.get('content-encoding')).toBe('br');
    wire += Number(response.headers.get('content-length'));
    await response.arrayBuffer();
  }
  results.runtimeModules = { page: '/dom/secure-transfer', modules: scripts.map(moduleOf), executableBrotliBytes: wire, limit: CORE_WIRE_LIMIT, shipped: SHIPPED.modules.core };
  expect(wire).toBe(SHIPPED.modules.core.brotli);
  expect(wire).toBeLessThanOrEqual(CORE_WIRE_LIMIT);
  await context.close();
});

/* ── H-DYN-MODULE ─────────────────────────────────────────────────── */

test('H-DYN-MODULE: compiled views download 0 bytes of the dynamic module', async ({ browser }) => {
  const { context, page } = await session(browser);
  const seen = {};
  for (const path of ['/dom/login', '/dom/secure-transfer', '/dom/device-panel', '/dom/multi', '/visual/secure-transfer', '/visual/device-panel', '/visual-pure/secure-transfer']) {
    if (path === '/dom/login') continue; // signed in: login redirects; covered by the others
    const requested = [];
    const onRequest = (r) => requested.push(new URL(r.url()).pathname);
    page.on('request', onRequest);
    await page.goto(`${ORIGIN}${path}`);
    await mounted(page);
    await page.waitForTimeout(300);
    page.off('request', onRequest);
    const modules = requested.map(moduleOf).filter(Boolean);
    seen[path] = modules;
    expect(modules, `${path} downloads the dynamic module`).not.toContain('dynamic');
  }
  results.dynModule.compiled = seen;
  await context.close();
});

test('H-DYN-MODULE: the dynamic surface (/dom/assistant) is projected, addressed by path, and sends a transfer', async ({ browser }) => {
  const { context, page } = await session(browser);
  const requested = [];
  page.on('request', (r) => requested.push(new URL(r.url()).pathname));
  const answers = [];
  page.on('response', async (r) => {
    if (r.url().endsWith('/_luxel/event')) answers.push(await r.text());
  });
  const response = await page.goto(`${ORIGIN}/dom/assistant`);
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toBe('no-store');
  await mounted(page);
  await expect(page.locator('[data-zone=balance]')).toHaveText(/\$\d/);
  await expect(page.locator('[data-zone=intro]')).toHaveText('Asistente de pagos');
  const balanceBefore = await page.locator('[data-zone=balance]').textContent();
  await page.locator('input[name=recipient]').fill('Asistente');
  await page.locator('input[name=amount]').fill('3.00');
  await page.locator('[data-zone=pay]').click();
  await expect(page.locator('[data-zone=answer]')).toContainText('Pago de $3.00 a Asistente autorizado');
  await expect(page.locator('[data-zone=balance]')).not.toHaveText(balanceBefore);
  const modules = requested.map(moduleOf).filter(Boolean);
  expect(modules).toContain('dynamic');
  expect(answers[0]).toMatch(/^\[\d+,\[\["balance",/);
  const violations = await page.evaluate(() => window.__s6.violations);
  expect(violations).toEqual([]);
  results.dynModule.surface = { modules, answer: answers[0], violations };
  await context.close();
});

for (const view of ['secure-transfer', 'device-panel']) {
  test(`H-DYN-MODULE: Canvas → DOM fallback (${view}): no canvas, the declared fallback projects DOM on demand`, async ({ browser }) => {
    const { context, page, cookie } = await session(browser, [
      () => {
        HTMLCanvasElement.prototype.getContext = () => null;
      },
    ]);
    const html = await (await fetch(`${ORIGIN}/visual/${view}`, { headers: { Cookie: cookie } })).text();
    // The page loads core, canvas and bridge; dynamic (and collection) only through the import map.
    const scriptModules = [...html.matchAll(/<script type="module" src="([^"]+)"/g)].map((m) => moduleOf(m[1]));
    expect(scriptModules).not.toContain('dynamic');
    expect(html).toContain('"luxel:dynamic"');
    const requested = [];
    page.on('request', (r) => requested.push(new URL(r.url()).pathname));
    await page.goto(`${ORIGIN}/visual/${view}`);
    await mounted(page);
    expect(await page.locator('canvas').count()).toBe(0);
    if (view === 'secure-transfer') {
      await page.locator('input[name=recipient]').fill('Respaldo');
      await page.locator('input[name=amount]').fill('1.00');
      await page.locator('[data-zone=authorize]').click();
      await expect(page.locator('[data-zone=result]')).toContainText('Pago de $1.00 a Respaldo autorizado');
    } else {
      await expect(page.locator('[data-zone=devices] [data-key]')).toHaveCount(30);
      await page.locator('[data-zone=devices] [data-key=d04]').click();
      await expect(page.locator('[data-zone=selected]')).toContainText('Seleccionado: DEV-04');
    }
    const modules = requested.map(moduleOf).filter(Boolean);
    expect(modules).toContain('dynamic');
    if (view === 'device-panel') expect(modules).toContain('collection');
    expect(await page.evaluate(() => window.__s6.violations)).toEqual([]);
    results.dynModule[`fallback-${view}`] = { pageScripts: scriptModules, downloaded: modules };
    await context.close();
  });
}

/* ── H-POLICY-GEN (host side) ─────────────────────────────────────── */

test('H-POLICY-GEN: surfaces that violate the policies are refused before projection (422, nothing registered)', async ({ browser }) => {
  const { context, cookie } = await session(browser);
  const { PROPOSALS } = await import(join(EXAMPLES, 'shared', 'server', 'vsa', 'assistant.mjs'));
  const { surfaceViewId } = await import('@luxel-framework/check');
  const refused = {};
  for (const ask of Object.keys(PROPOSALS).filter((a) => a !== 'transfer')) {
    const response = await fetch(`${ORIGIN}/dom/assistant?ask=${ask}`, { headers: { Cookie: cookie } });
    const body = await response.text();
    expect(response.status, ask).toBe(422);
    expect(body).not.toContain('data-luxel-context');
    expect(body).not.toContain('<script');
    // Nothing was registered: the view the surface would have become does not exist.
    const state = await fetch(`${ORIGIN}/_luxel/view/${surfaceViewId(PROPOSALS[ask]())}`, { headers: { Cookie: cookie } });
    expect(state.status, `${ask}: not registered`).toBe(404);
    await state.text();
    refused[ask] = response.status;
  }
  results.policyGen.host = refused;
  await context.close();
});

/* ── SEC-WIRE: modules, SRI and CSP ───────────────────────────────── */

test('SEC-WIRE: each page\'s CSP lists exactly the hashes of the modules it may run (and its import map, its inline CSS)', async ({ browser }) => {
  const { context, cookie } = await session(browser);
  const report = {};
  for (const path of ['/dom/secure-transfer', '/dom/device-panel', '/visual/device-panel', '/dom/assistant']) {
    const response = await fetch(`${ORIGIN}${path}`, { headers: { Cookie: cookie } });
    const html = await response.text();
    const csp = response.headers.get('content-security-policy');
    const scriptSrc = /script-src ([^;]+)/.exec(csp)[1].split(' ').map((s) => s.replace(/'/g, ''));
    const importMap = /<script type="importmap">([\s\S]*?)<\/script>/.exec(html)?.[1];
    const expected = new Set([...[...html.matchAll(/<script type="module" src="[^"]+" integrity="([^"]+)"/g)].map((m) => m[1])]);
    if (importMap) {
      expected.add(`sha256-${createHash('sha256').update(importMap).digest('base64')}`);
      for (const integrity of Object.values(JSON.parse(importMap).integrity)) expected.add(integrity);
    }
    expect(new Set(scriptSrc), path).toEqual(expected);
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|strict-dynamic/);
    expect(csp).toMatch(/require-trusted-types-for 'script'; trusted-types 'none'/);
    const style = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1];
    if (style) expect(csp).toContain(`'sha256-${createHash('sha256').update(style).digest('base64')}'`);
    report[path] = { scriptSrc: scriptSrc.length, inlineStyle: Boolean(style) };
  }
  results.secWire.csp = report;
  await context.close();
});

test('SEC-WIRE: a tampered runtime module is refused by its integrity and never runs', async ({ browser }) => {
  const { context, page } = await session(browser);
  await page.route(/\/_luxel\/r\/luxel-core\.[0-9a-f]+\.js$/, async (route) => {
    const original = await route.fetch();
    const body = `${await original.text()};window.__tampered=1;`;
    await route.fulfill({ response: original, body, headers: { ...original.headers(), 'content-encoding': '', 'content-length': String(Buffer.byteLength(body)) } });
  });
  await page.goto(`${ORIGIN}/dom/secure-transfer`);
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => window.__tampered)).toBeUndefined();
  expect(await page.locator('[data-luxel-context]').getAttribute('data-luxel-phase')).toBeNull();
  // The filled page still reads complete without the runtime.
  await expect(page.locator('[data-zone=balance]')).toHaveText(/\$\d/);
  results.secWire.tamperedModule = 'refused';
  await context.close();
});

test('SEC-WIRE: a tampered manifest is refused by its integrity (the context fails closed)', async ({ browser }) => {
  const { context, page } = await session(browser);
  await page.route(/\/_luxel\/m\/secure-transfer\.[0-9a-f]+\.json$/, async (route) => {
    const original = await route.fetch();
    const manifest = await original.json();
    manifest.events[0].event = 'transfer.everything';
    await route.fulfill({ response: original, body: JSON.stringify(manifest), headers: { ...original.headers(), 'content-encoding': '' } });
  });
  await page.goto(`${ORIGIN}/dom/secure-transfer`);
  await expect(page.locator('[data-luxel-context]')).toHaveAttribute('data-luxel-phase', 'failed');
  results.secWire.tamperedManifest = 'refused';
  await context.close();
});
