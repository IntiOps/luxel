// App D-mini ("Panel de dispositivos", ADR-005) in Baseline 5 (05-htmx), Chromium:
//   - the page reproduces the Luxel DOM structure and texts;
//   - select answers with an out-of-band fragment (only what changed), never the grid;
//   - restart obeys the shared rule, counted in PostgreSQL (luxel_device_actions),
//     and a double-click restarts once;
//   - the fragment endpoints answer the security controls with the same status codes
//     as /htmx/transfer;
//   - the page runs under 05's CSP with no violation.
// Byte sizes of the fragments: tests/e2e/.results/htmx-device-panel.json.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { deviceText, summaryText } from '../../examples/shared/device-panel/text.mjs';
import { seedDevices } from '../../examples/shared/server/devices.mjs';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { port } from './ports.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const EXAMPLES = join(ROOT, 'examples');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const PORT = port(171);
const ORIGIN = `http://localhost:${PORT}`;
const DRAINED_PORT = port(172);
const DRAINED_ORIGIN = `http://localhost:${DRAINED_PORT}`;
const SCHEMA = `e2e_hdp_${Date.now().toString(36)}`;
const RESULTS = join(import.meta.dirname, '.results', 'htmx-device-panel.json');
const results = { run: new Date().toISOString(), fragments: {}, doubleClick: {} };

let server;
let drained;
let db;
let context;
let page;

// Before any page script: collect CSP violations.
const INIT = () => {
  window.__cspViolations = [];
  document.addEventListener('securitypolicyviolation', (e) => window.__cspViolations.push(`${e.violatedDirective} ${e.blockedURI}`));
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  server = startServer(PORT);
  await ready(server, PORT);
  context = await browser.newContext();
  page = await context.newPage();
  await page.addInitScript(INIT);
  await login(page);
});

test.afterAll(async () => {
  await context?.close();
  server?.kill();
  drained?.kill();
  await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await db.end();
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(RESULTS, JSON.stringify(results, null, 2));
});

/** Starts the 05 lab server on a port. `env` adds to its environment. */
function startServer(serverPort, env = {}) {
  return spawn(process.execPath, ['shared/server/server.mjs', '05-htmx/dist', '05-htmx/server/routes.mjs'], {
    cwd: EXAMPLES,
    env: {
      ...process.env,
      PORT: String(serverPort),
      DATABASE_URL,
      LUXEL_PG_SCHEMA: SCHEMA,
      LUXEL_PG_POOL: '5',
      LOGIN_LATENCY_MS: '0',
      TRANSFER_LATENCY_MS: '0',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
}

/**
 * Waits until THIS process says it is listening (the lab server prints one line from its listen
 * callback, ending in "on :<port>"). An answer from the port would not do: another process could be
 * the one answering. Fails if the process ends first (a taken port ends it) or stays silent.
 */
function ready(child, serverPort) {
  return new Promise((resolve, reject) => {
    let printed = '';
    const timer = setTimeout(() => reject(new Error(`the lab server for :${serverPort} did not start listening`)), 15_000);
    child.once('exit', () => {
      clearTimeout(timer);
      reject(new Error(`the lab server for :${serverPort} ended before it was listening`));
    });
    child.stdout.on('data', (chunk) => {
      printed = `${printed}${chunk}`.slice(-2000);
      if (!printed.includes(` on :${serverPort}\n`)) return;
      clearTimeout(timer);
      resolve();
    });
  });
}

/** Logs in through the /login page, as scenario-a.spec.mjs does for 05, then opens the panel. */
async function login(p, origin = ORIGIN) {
  await p.goto(`${origin}/login`);
  await expect(p.locator('input[name=_csrf]')).not.toHaveValue('');
  await p.locator('input[name=username]').fill('demo');
  await p.locator('input[name=password]').fill('luxel-demo');
  await p.locator('input[name=password]').press('Enter');
  await p.waitForURL((url) => !url.pathname.endsWith('/login'));
  await p.goto(`${origin}/device-panel`);
  await expect(p).toHaveURL(/\/device-panel$/);
}

const deviceActions = async () => {
  const { rows } = await db.query(`SELECT count(*)::int AS n FROM ${SCHEMA}.luxel_device_actions`).catch(() => ({ rows: [{ n: 0 }] }));
  return rows[0].n;
};

/** Clicks and returns the fragment response with its decoded and on-the-wire sizes. */
async function clickFor(locator, path) {
  const [response] = await Promise.all([page.waitForResponse((r) => r.url().endsWith(path)), locator.click()]);
  const body = await response.text();
  const sizes = await response.request().sizes();
  return { response, body, decodedBytes: Buffer.byteLength(body), encodedBodyBytes: sizes.responseBodySize, headerBytes: sizes.responseHeadersSize };
}

const selected = () => page.locator('.devices__selected');
const notice = () => page.locator('#device-result .notice');

test('GET /device-panel without a session redirects to /login', async () => {
  const response = await fetch(`${ORIGIN}/device-panel`, { redirect: 'manual' });
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe('/login');
});

test('the page has the structure and texts of the Luxel DOM version', async () => {
  const seed = { selected: null, version: 0, devices: seedDevices() };
  await expect(page.locator('main.devices > section.card.devices__card > h1')).toHaveText('Panel de dispositivos');
  await expect(page.locator('section.devices__card > p.devices__summary')).toHaveText(summaryText(seed));
  const buttons = page.locator('section.devices__card > div.devices__grid > button.device');
  await expect(buttons).toHaveCount(30);
  expect(await buttons.allTextContents()).toEqual(seed.devices.map((d) => deviceText(d, false)));
  expect(await buttons.evaluateAll((els) => els.map((e) => e.getAttribute('data-key')))).toEqual(seed.devices.map((d) => d.deviceId));
  await expect(selected()).toHaveText('Ningún dispositivo seleccionado.');
  const restart = page.locator('section.devices__card > button.button[data-action=restart]');
  await expect(restart).toHaveText('Reiniciar dispositivo', { useInnerText: true });
  await expect(page.locator('section.devices__card > div[aria-live=polite]')).toBeEmpty();
});

test('select an offline device: OOB fragment with only what changed', async () => {
  const { response, body, decodedBytes, encodedBodyBytes, headerBytes } = await clickFor(page.locator('[data-key=d14]'), '/htmx/devices/select');
  expect(response.status()).toBe(200);
  await expect(selected()).toHaveText('Seleccionado: DEV-14 · Cusco · Sin conexión · 3 alertas');
  await expect(page.locator('[data-key=d14]')).toHaveText('✓ DEV-14 · Cusco · Sin conexión · 3 alertas');
  await expect(page.locator('#device-result')).toBeEmpty();
  // Minimal answer: out-of-band pieces, no grid and no full device buttons.
  expect(body).toContain('hx-swap-oob');
  expect(body).not.toContain('devices__grid');
  expect((body.match(/class="device"/g) ?? []).length).toBeLessThan(5);
  results.fragments.selectFirst = { status: response.status(), decodedBytes, encodedBodyBytes, headerBytes, encoding: response.headers()['content-encoding'] ?? null };

  // Moving the selection replaces the two changed buttons only.
  const second = await clickFor(page.locator('[data-key=d07]'), '/htmx/devices/select');
  await expect(selected()).toHaveText('Seleccionado: DEV-07 · Iquitos · Sin conexión · 3 alertas');
  await expect(page.locator('[data-key=d14]')).toHaveText('DEV-14 · Cusco · Sin conexión · 3 alertas');
  expect((second.body.match(/hx-swap-oob="innerHTML"/g) ?? []).length).toBe(4); // d14, d07, selected text, status
  expect((second.body.match(/class="device"/g) ?? []).length).toBeLessThan(5);
  results.fragments.selectMove = {
    status: second.response.status(),
    decodedBytes: second.decodedBytes,
    encodedBodyBytes: second.encodedBodyBytes,
    headerBytes: second.headerBytes,
    encoding: second.response.headers()['content-encoding'] ?? null,
  };
  const back = await clickFor(page.locator('[data-key=d14]'), '/htmx/devices/select');
  expect(back.response.status()).toBe(200);
  await expect(selected()).toHaveText('Seleccionado: DEV-14 · Cusco · Sin conexión · 3 alertas');
});

test('restart: success notice and one row in luxel_device_actions', async () => {
  const before = await deviceActions();
  const { response, body, decodedBytes, encodedBodyBytes, headerBytes } = await clickFor(page.locator('[data-action=restart]'), '/htmx/devices/restart');
  expect(response.status()).toBe(200);
  await expect(page.locator('#device-result .notice.notice--success')).toHaveText(/^DEV-14 reiniciado: en línea, sin alertas\. Referencia ACT-\d{6}$/);
  await expect(page.locator('[data-key=d14]')).toHaveText('✓ DEV-14 · Cusco · En línea');
  await expect(selected()).toHaveText('Seleccionado: DEV-14 · Cusco · En línea · 0 alertas');
  await expect(page.locator('.devices__summary')).toHaveText('30 dispositivos · 21 en línea · 6 degradados · 3 sin conexión · 15 alertas activas');
  await expect(page.locator('[data-action=restart]')).toHaveText('Reiniciar dispositivo', { useInnerText: true });
  await expect(page.locator('[data-action=restart]')).toBeEnabled();
  expect(await deviceActions()).toBe(before + 1);
  expect((body.match(/class="device"/g) ?? []).length).toBeLessThan(5);
  results.fragments.restartOk = { status: response.status(), decodedBytes, encodedBodyBytes, headerBytes, encoding: response.headers()['content-encoding'] ?? null };
});

test('restart again: the rule refuses it, no new row', async () => {
  const before = await deviceActions();
  const { response, decodedBytes, encodedBodyBytes, headerBytes } = await clickFor(page.locator('[data-action=restart]'), '/htmx/devices/restart');
  expect(response.status()).toBe(400);
  const error = page.locator('#device-result .notice.notice--error[role=alert]');
  await expect(error).toHaveText('DEV-14 está en línea: no necesita reinicio.');
  expect(await deviceActions()).toBe(before);
  results.fragments.restartRefused = { status: response.status(), decodedBytes, encodedBodyBytes, headerBytes, encoding: response.headers()['content-encoding'] ?? null };

  // A select clears the status region again.
  await clickFor(page.locator('[data-key=d21]'), '/htmx/devices/select');
  await expect(notice()).toHaveCount(0);
  await expect(selected()).toHaveText('Seleccionado: DEV-21 · Lima Norte · Sin conexión · 3 alertas');
});

test('double-click on restart restarts once', async () => {
  const before = await deviceActions();
  let requests = 0;
  const count = (request) => {
    if (request.url().endsWith('/htmx/devices/restart')) requests += 1;
  };
  page.on('request', count);
  await page.locator('[data-action=restart]').dblclick();
  await expect(page.locator('#device-result .notice.notice--success')).toHaveText(/^DEV-21 reiniciado: en línea, sin alertas\. Referencia ACT-\d{6}$/);
  // Leave time for a second request, if any, to land.
  await page.waitForTimeout(500);
  page.off('request', count);
  expect(await deviceActions()).toBe(before + 1);
  results.doubleClick = { restartRequests: requests, rowsAdded: (await deviceActions()) - before };
});

test('while a restart is in flight: busy label with spinner, every panel button disabled', async () => {
  await clickFor(page.locator('[data-key=d05]'), '/htmx/devices/select'); // degraded
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  await page.route('**/htmx/devices/restart', async (route) => {
    await held;
    await route.continue();
  });
  const done = page.waitForResponse((r) => r.url().endsWith('/htmx/devices/restart'));
  await page.locator('[data-action=restart]').click();
  const restart = page.locator('[data-action=restart]');
  await expect(restart).toHaveText('Reiniciando…', { useInnerText: true });
  await expect(restart.locator('.spinner')).toBeVisible();
  await expect(restart).toBeDisabled();
  expect(await page.locator('.devices__grid button.device:disabled').count()).toBe(30);
  release();
  await done;
  await page.unroute('**/htmx/devices/restart');
  await expect(page.locator('#device-result .notice.notice--success')).toHaveText(/^DEV-05 reiniciado: en línea, sin alertas\. Referencia ACT-\d{6}$/);
  await expect(restart).toHaveText('Reiniciar dispositivo', { useInnerText: true });
  await expect(restart).toBeEnabled();
  expect(await page.locator('.devices__grid button.device:disabled').count()).toBe(0);
});

test('network failure: error notice, and the retry reuses the key (one restart)', async () => {
  await clickFor(page.locator('[data-key=d10]'), '/htmx/devices/select'); // degraded
  const before = await deviceActions();
  const sent = [];
  const record = (request) => {
    if (request.url().endsWith('/htmx/devices/restart')) sent.push(new URLSearchParams(request.postData() ?? '').get('idempotencyKey'));
  };
  page.on('request', record);
  // The request reaches the server, the answer is lost.
  await page.route('**/htmx/devices/restart', async (route) => {
    await route.fetch();
    await route.abort('connectionreset');
  });
  await page.locator('[data-action=restart]').click();
  await expect(page.locator('#device-result .notice.notice--error[role=alert]')).toHaveText(
    'No se pudo contactar al servidor. Revisa tu conexión e inténtalo de nuevo.',
  );
  await expect(page.locator('[data-action=restart]')).toBeEnabled();
  expect(await deviceActions()).toBe(before + 1);
  await page.unroute('**/htmx/devices/restart');
  const retry = await clickFor(page.locator('[data-action=restart]'), '/htmx/devices/restart');
  page.off('request', record);
  expect(retry.response.status()).toBe(200);
  // Replayed result: the same success notice, no second restart.
  await expect(page.locator('#device-result .notice.notice--success')).toHaveText(/^DEV-10 reiniciado: en línea, sin alertas\. Referencia ACT-\d{6}$/);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toBe(sent[0]);
  expect(await deviceActions()).toBe(before + 1);
});

test('the fragment endpoints answer the security controls like /htmx/transfer', async () => {
  const cookie = (await context.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
  const csrf = await page.locator('#device-csrf').inputValue();
  const post = (path, { origin = ORIGIN, withCookie = true, body = '' } = {}) =>
    fetch(`${ORIGIN}${path}`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        ...(origin ? { Origin: origin } : {}),
        ...(withCookie ? { Cookie: cookie } : {}),
      },
      body,
    });
  const key = () => `k${crypto.randomUUID().replaceAll('-', '')}`;
  const cases = {
    noSession: { withCookie: false, body: `_csrf=${csrf}` },
    foreignOrigin: { origin: 'https://evil.example', body: `_csrf=${csrf}` },
    noOrigin: { origin: null, body: `_csrf=${csrf}` },
    noCsrf: { body: '' },
    badCsrf: { body: '_csrf=wrong' },
  };
  for (const [name, options] of Object.entries(cases)) {
    const transfer = (await post('/htmx/transfer', options)).status;
    for (const path of ['/htmx/devices/select', '/htmx/devices/restart']) {
      expect((await post(path, options)).status, `${name} ${path}`).toBe(transfer);
    }
    expect([401, 403], name).toContain(transfer);
  }
  const get = await fetch(`${ORIGIN}/htmx/devices/select`, { headers: { Cookie: cookie } });
  expect(get.status).toBe(405);

  // Idempotency mismatch: one key, two different commands → 409 with the error notice, like /htmx/transfer.
  const reused = key();
  const first = await post('/htmx/devices/select', { body: `_csrf=${csrf}&idempotencyKey=${reused}&deviceId=d03` });
  expect(first.status).toBe(200);
  const mismatch = await post('/htmx/devices/restart', { body: `_csrf=${csrf}&idempotencyKey=${reused}` });
  expect(mismatch.status).toBe(409);
  expect(await mismatch.text()).toContain('La clave de idempotencia ya se usó con otra solicitud.');
  // Replaying the same command with the same key changes nothing and repeats the answer.
  const replay = await post('/htmx/devices/select', { body: `_csrf=${csrf}&idempotencyKey=${reused}&deviceId=d03` });
  expect(replay.status).toBe(200);

  // Validation: a device id outside d01…d30, a missing key.
  const badDevice = await post('/htmx/devices/select', { body: `_csrf=${csrf}&idempotencyKey=${key()}&deviceId=d31` });
  expect(badDevice.status).toBe(400);
  const noKey = await post('/htmx/devices/restart', { body: `_csrf=${csrf}` });
  expect(noKey.status).toBe(400);
  expect(await noKey.text()).toContain('Falta una clave de idempotencia válida.');
});

test('rate limiting: 429 with Retry-After, shared with /htmx/transfer', async ({ browser }) => {
  // This test has its own lab server, the same code with one parameter changed: a bucket that
  // regains one token every 1 000 s instead of every 100 ms. With the lab's rate, a request sent
  // after the burst passes the limiter every so often (the bucket has just regained a token) and
  // gets the next control's answer, so which status the requests below receive depended on the
  // time between requests (it failed on a slow runner: docs/sprints/12.3-falencias.md, K7). The
  // burst of 30 (set here, so that the environment cannot change it) and the order of the
  // controls are the lab's. Not 0: the limiter computes Retry-After by dividing by the rate.
  // A token would return after 1 000 s; a test here ends, passed or not, within 90 s (the
  // timeout of playwright.config.mjs).
  drained = startServer(DRAINED_PORT, { LUXEL_RATE_CAPACITY: '30', LUXEL_RATE_REFILL: '0.001' });
  await ready(drained, DRAINED_PORT);
  const own = await browser.newContext();
  const p = await own.newPage();
  await login(p, DRAINED_ORIGIN);
  const cookie = (await own.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
  const post = (path) =>
    fetch(`${DRAINED_ORIGIN}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: DRAINED_ORIGIN, Cookie: cookie },
      body: '',
    });
  const statuses = [];
  for (let i = 0; i < 40; i += 1) statuses.push((await post('/htmx/devices/restart')).status);
  expect(statuses).toContain(429);
  const limited = await post('/htmx/devices/select');
  expect(limited.status).toBe(429);
  expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
  expect((await post('/htmx/transfer')).status).toBe(429);
  await own.close();
});

test('no CSP violation on the panel page', async () => {
  const csp = (await page.request.get(`${ORIGIN}/device-panel`)).headers()['content-security-policy'];
  expect(csp).toContain("script-src 'self'");
  expect(await page.evaluate(() => window.__cspViolations)).toEqual([]);
});
