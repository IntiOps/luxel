// Sprint 12.3, C5 (ADR-061 §8): clean paths in a browser. The app is tests/fixtures/routes-app.
//   - With JavaScript disabled, the links between clean paths work, from a nested path too.
//   - With JavaScript, a handler's navigate() arrives at the target's path (through the id address the
//     unchanged runtime goes to, which redirects), and the private page is reached only signed in.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { startHost } from '@luxel-framework/gateway';
import { buildRoutesApp, errorsOf } from '../helpers/routes-app.mjs';

const TMP = join(import.meta.dirname, '.tmp-routes');
let host;
let origin;

test.beforeAll(async () => {
  process.env.LUXEL_GATEWAY_LOG = '0';
  process.env.LUXEL_VIEW_KEYS = `c5e:${Buffer.alloc(32, 55).toString('base64')}`;
  const app = await buildRoutesApp(TMP);
  expect(errorsOf(app.result)).toEqual([]);
  host = await startHost(join(app.dir, 'luxel.config.json'), 0);
  origin = `http://localhost:${host.port}`;
});
test.afterAll(async () => {
  await host?.close();
  rmSync(TMP, { recursive: true, force: true });
});

test('C5: with JavaScript disabled, links between clean paths work, from a nested path and back', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  const go = async (name, pathname, heading) => {
    await page.locator('a.nav-link', { hasText: name }).click();
    await expect(page.locator('h1')).toHaveText(heading);
    expect(new URL(page.url()).pathname).toBe(pathname);
  };
  await page.goto(`${origin}/`);
  await expect(page.locator('h1')).toHaveText('Home');
  expect(new URL(page.url()).pathname).toBe('/');
  await expect(page.locator('a.nav-link', { hasText: 'Getting started' })).toHaveAttribute('href', '/docs/getting-started');
  await go('Getting started', '/docs/getting-started', 'Getting started');
  // From the nested path: an absolute address, not "/docs/pricing".
  await go('Pricing', '/pricing', 'Pricing');
  await go('Getting started', '/docs/getting-started', 'Getting started');
  // A screen with no path keeps its id address, and links back to the paths.
  await go('Status', '/dom/status', 'Status');
  await go('Home', '/', 'Home');
  // The private page: without a session the link ends at the sign-in address.
  await page.locator('a.nav-link', { hasText: 'Account' }).click();
  await expect(page.locator('h1')).toHaveText('Sign in');
  expect(new URL(page.url()).pathname).toBe('/sign-in');
  await context.close();
});

test('C5: an address outside the table is a 404 in the browser too; a trailing slash lands on the address', async ({ page }) => {
  expect((await page.goto(`${origin}/docs`)).status()).toBe(404);
  expect((await page.goto(`${origin}/Pricing`)).status()).toBe(404);
  expect((await page.goto(`${origin}/docs/getting-started/`)).status()).toBe(200);
  expect(new URL(page.url()).pathname).toBe('/docs/getting-started');
});

test('C5: signing in and out moves between clean paths (navigate() by view id, the runtime unchanged)', async ({ page }) => {
  await page.goto(`${origin}/account`);
  expect(new URL(page.url()).pathname).toBe('/sign-in');
  await page.getByLabel('Username').fill('demo');
  await page.getByLabel('Password').fill('demo-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('h1')).toHaveText('Account');
  expect(new URL(page.url()).pathname).toBe('/account');
  await expect(page.getByText('Signed in as u-demo')).toBeVisible();
  // The admin-only screen at its clean path: this user's role is not allowed.
  expect((await page.goto(`${origin}/admin/reports`)).status()).toBe(403);
  await page.goto(`${origin}/account`);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.locator('h1')).toHaveText('Sign in');
  expect(new URL(page.url()).pathname).toBe('/sign-in');
  // Signed out: the private path redirects again.
  await page.goto(`${origin}/account`);
  expect(new URL(page.url()).pathname).toBe('/sign-in');
});
