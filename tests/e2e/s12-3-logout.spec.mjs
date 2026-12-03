// Sprint 12.3 (C15): <Logout> in a browser. The fixture app written as screen files
// (tests/fixtures/screen-app), built and served by luxel-host as a user would.
//   - With JavaScript disabled, the sign-out button ends the session and the browser lands on the
//     sign-in page (the form is submitted by the browser; the criterion's "works without JavaScript").
//   - With the runtime loaded, the same button does the same (the runtime leaves the form alone).
//   - A page of another site, and a page of the same site on another origin (which the SameSite
//     cookie does not stop), post the same form: the session is not ended.
// The headers the browser really sent with the form (Origin, Sec-Fetch-*) are recorded in the
// test's annotations: the gateway's check was written for them (packages/gateway/src/gateway.ts,
// logoutFormAllowed).
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { port } from './ports.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const HOST = join(ROOT, 'packages', 'gateway', 'dist', 'src', 'cli.js');
const PORT = port(185);
const ATTACKER_PORT = port(186);
const ORIGIN = `http://localhost:${PORT}`;
const COOKIE = '__Host-luxel_session';

let dir;
let host;
let attacker;

test.beforeAll(async () => {
  // Inside the repository, so the app finds the workspace packages as built.
  dir = mkdtempSync(join(import.meta.dirname, '.tmp-logout-'));
  cpSync(FIXTURE, dir, { recursive: true });
  const built = spawnSync(process.execPath, [CLI, 'build'], { cwd: dir, encoding: 'utf8' });
  if (built.status !== 0) throw new Error(`${built.stdout}\n${built.stderr}`);
  host = spawn(process.execPath, [HOST, 'luxel.config.json'], {
    cwd: dir,
    env: { ...process.env, PORT: String(PORT), LUXEL_VIEW_KEYS: `c15:${Buffer.alloc(32, 15).toString('base64')}`, LUXEL_GATEWAY_LOG: '0' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  // Another origin with the same form (what a hostile page would hold), submitted by a click.
  attacker = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><title>Elsewhere</title><form method="post" action="${ORIGIN}/_luxel/logout"><button type="submit">Win a prize</button></form>`);
  });
  await new Promise((done) => attacker.listen(ATTACKER_PORT, '127.0.0.1', done));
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
  attacker?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** Signs in through the sign-in screen (its form needs the runtime) and returns the context's state. */
async function signIn(browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/dom/contacts`);
  await expect(page).toHaveURL(/\/dom\/login$/);
  await page.getByLabel('Username').fill('demo');
  await page.getByLabel('Password').fill('demo-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/dom\/contacts$/);
  return { context, page };
}
const sessionCookie = async (context) => (await context.cookies(ORIGIN)).find((c) => c.name === COOKIE)?.value;

/** Clicks `button` and returns the sign-out request the browser made and its answer. */
async function clickAndCapture(page, button) {
  const [request] = await Promise.all([page.waitForRequest((r) => r.url() === `${ORIGIN}/_luxel/logout` && r.method() === 'POST'), button.click()]);
  const response = await request.response();
  const sent = await request.allHeaders();
  // In the run's output too (the list reporter shows it): the headers the gateway's check was written for.
  console.log(`C15 sign-out form request from ${new URL(page.url()).origin}: Origin=${JSON.stringify(sent.origin)} Sec-Fetch-Site=${sent['sec-fetch-site']} Sec-Fetch-Mode=${sent['sec-fetch-mode']} Sec-Fetch-Dest=${sent['sec-fetch-dest']} Content-Type=${JSON.stringify(sent['content-type'])}`);
  return { status: response?.status(), location: (await response?.allHeaders())?.location, sent: { origin: sent.origin, 'sec-fetch-site': sent['sec-fetch-site'], 'sec-fetch-mode': sent['sec-fetch-mode'], 'sec-fetch-dest': sent['sec-fetch-dest'], 'content-type': sent['content-type'] } };
}

test('C15: with JavaScript disabled, the sign-out button ends the session and lands on the sign-in page', async ({ browser }, testInfo) => {
  const signed = await signIn(browser);
  expect(await sessionCookie(signed.context)).toBeTruthy();
  const noJs = await browser.newContext({ javaScriptEnabled: false, storageState: await signed.context.storageState() });
  const page = await noJs.newPage();
  try {
    await page.goto(`${ORIGIN}/dom/contacts`);
    await expect(page).toHaveURL(/\/dom\/contacts$/);
    const button = page.getByRole('button', { name: 'Sign out' });
    await expect(button).toBeVisible();
    await expect(page.locator('form[action="/_luxel/logout"]')).toHaveAttribute('method', 'post');
    // The form holds its button and nothing else: no field, no token.
    expect(await page.locator('form[action="/_luxel/logout"] input, form[action="/_luxel/logout"] select').count()).toBe(0);

    const { status, location, sent } = await clickAndCapture(page, button);
    testInfo.annotations.push({ type: 'headers the browser sent with the form (no JavaScript)', description: JSON.stringify(sent) });
    expect(status).toBe(303);
    expect(location).toBe('/dom/login');
    expect(sent['sec-fetch-site']).toBe('same-origin');
    expect(sent['sec-fetch-mode']).toBe('navigate');
    expect(sent['sec-fetch-dest']).toBe('document');
    expect([ORIGIN, 'null']).toContain(sent.origin);
    await expect(page).toHaveURL(/\/dom\/login$/);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();

    // The cookie is gone and the session is ended on the server: for this context, and for the one
    // that signed in (it still holds the cookie's old value).
    expect(await sessionCookie(noJs)).toBeUndefined();
    await page.goto(`${ORIGIN}/dom/contacts`);
    await expect(page).toHaveURL(/\/dom\/login$/);
    await signed.page.goto(`${ORIGIN}/dom/contacts`);
    await expect(signed.page).toHaveURL(/\/dom\/login$/);
  } finally {
    await noJs.close();
    await signed.context.close();
  }
});

test('C15: with the runtime loaded, the sign-out button does the same (the browser submits the form)', async ({ browser }, testInfo) => {
  const { context, page } = await signIn(browser);
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  try {
    await expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');
    // The runtime is working on this page: an event goes through it.
    await page.getByLabel('Name').fill('Ada Lovelace');
    await page.getByLabel('Email').fill('ada@example.com');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByText('Contact Ada Lovelace added.')).toBeVisible();
    const events = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/_luxel/event')) events.push(r.url());
    });

    const { status, location, sent } = await clickAndCapture(page, page.getByRole('button', { name: 'Sign out' }));
    testInfo.annotations.push({ type: 'headers the browser sent with the form (runtime loaded)', description: JSON.stringify(sent) });
    expect(status).toBe(303);
    expect(location).toBe('/dom/login');
    expect(sent['sec-fetch-mode']).toBe('navigate');
    await expect(page).toHaveURL(/\/dom\/login$/);
    expect(events, 'signing out sends no event').toEqual([]);
    expect(await sessionCookie(context)).toBeUndefined();
    await page.goto(`${ORIGIN}/dom/contacts`);
    await expect(page).toHaveURL(/\/dom\/login$/);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

for (const [name, attackerOrigin, site] of [
  ['another site', `http://127.0.0.1:${ATTACKER_PORT}`, 'cross-site'],
  // Same site, another origin (another port): the SameSite=Strict cookie IS sent; the origin checks decide.
  ['the same site on another origin', `http://localhost:${ATTACKER_PORT}`, 'same-site'],
]) {
  test(`C15: the same form on ${name} does not end the session`, async ({ browser }, testInfo) => {
    const { context, page } = await signIn(browser);
    try {
      const before = await sessionCookie(context);
      await page.goto(`${attackerOrigin}/`);
      const { status, location, sent } = await clickAndCapture(page, page.getByRole('button', { name: 'Win a prize' }));
      testInfo.annotations.push({ type: `headers the browser sent from ${name}`, description: JSON.stringify(sent) });
      expect(sent['sec-fetch-site']).toBe(site);
      expect(status).toBe(403);
      expect(location).toBeUndefined();
      // Still signed in, with the same cookie.
      expect(await sessionCookie(context)).toBe(before);
      await page.goto(`${ORIGIN}/dom/contacts`);
      await expect(page).toHaveURL(/\/dom\/contacts$/);
      await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    } finally {
      await context.close();
    }
  });
}
