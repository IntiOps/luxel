// Sprint 11 (SEC-STATIC-REVIEW, ADR-049): the browser policy of static forms, checked in real engines.
// A static view's event needs `Sec-Fetch-Site: same-origin` (no session CSRF token to fall back on).
// Each engine must send it on the runtime's request and sign in through the static login; a client
// that sends no Fetch Metadata is refused with a message that says why. The engines' versions are
// recorded next to the supported minimums of docs/guide/security.md.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { classicApp } from '../helpers/template-app.mjs';

let app;
let host;
const PORT = 9_720 + Math.floor(Math.random() * 60);
const ORIGIN = `http://127.0.0.1:${PORT}`;

test.beforeAll(async () => {
  app = classicApp();
  host = spawn(process.execPath, [join(app.dir, 'node_modules', '@luxel-framework', 'gateway', 'dist', 'src', 'cli.js'), 'luxel.config.json'], {
    cwd: app.dir,
    env: { ...process.env, PORT: String(PORT), LUXEL_VIEW_KEYS: `b:${Buffer.alloc(32, 3).toString('base64')}`, LUXEL_GATEWAY_LOG: '0' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 200; i += 1) {
    try {
      if ((await fetch(`${ORIGIN}/healthz`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('host did not start');
});

test.afterAll(() => {
  host?.kill();
  app?.remove();
});

test('the engine sends Fetch Metadata on the static form and signs in', async ({ browser, browserName }) => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const sent = [];
  const answers = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/_luxel/event')) sent.push(request.headers());
  });
  page.on('response', async (response) => {
    if (response.url().endsWith('/_luxel/event')) answers.push({ status: response.status(), cookie: (await response.allHeaders())['set-cookie'] ?? '' });
  });
  await page.goto(`${ORIGIN}/dom/login`);
  await expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');
  await page.locator('input[name=username]').fill('demo');
  await page.locator('input[name=password]').fill('demo-password');
  await page.locator('button[data-zone=signin]').click();
  await expect.poll(() => answers.length, { timeout: 15_000 }).toBeGreaterThan(0);
  test.info().annotations.push({ type: 'engine', description: `${browserName} ${browser.version()}` });
  // The gateway refuses a static form's event without Sec-Fetch-Site: same-origin; 200 means the
  // engine sent it. The answer signs in (a __Host- cookie) and asks the page to go to contacts.
  expect(sent.length).toBeGreaterThan(0);
  expect(answers[0].status, 'the gateway accepted the event (Fetch Metadata present)').toBe(200);
  expect(answers[0].cookie).toMatch(/__Host-luxel_session=/);
  // WebKit does not store a Secure cookie for http://127.0.0.1 (the other engines treat it as a
  // secure context), so only they reach the next page here; behind TLS all three do.
  if (browserName !== 'webkit') await page.waitForURL(/contacts$/, { timeout: 20_000 });
  // Playwright reports the request headers it sets; the network layer adds Sec-Fetch-* in every engine
  // that supports them. The gateway's acceptance is the proof: it refuses an event without them.
  await context.close();
});

test('a client without Fetch Metadata is refused with a message that names the reason', async ({ browserName }) => {
  test.skip(browserName !== 'chromium', 'one HTTP client is enough');
  const form = await (await fetch(`${ORIGIN}/_luxel/view/login`)).json();
  const res = await fetch(`${ORIGIN}/_luxel/event`, {
    method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Avt: form.viewToken },
    body: JSON.stringify(['0.9.0', 'login', 0, 0, ['demo', 'demo-password']]),
  });
  expect(res.status).toBe(403);
  const body = await res.json();
  expect(body.e).toBe('FORBIDDEN');
  expect(body.m).toMatch(/Fetch Metadata/);
});
