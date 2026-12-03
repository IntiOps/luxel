// The generated app, end to end: the static login (no cookie before signing in), the server's
// validation, adding and paging contacts, the security headers and sign-out.
import { expect, test } from '@playwright/test';

test('static login, server validation, contacts, paging and sign-out', async ({ page, request }) => {
  // The login page is the same for everyone: no session cookie, cacheable as public.
  const login = await request.get('/sign-in');
  expect(login.status()).toBe(200);
  expect(login.headers()['set-cookie']).toBeUndefined();
  expect(login.headers()['cache-control']).toBe('public, no-cache');
  expect(login.headers()['content-security-policy']).toContain("require-trusted-types-for 'script'");

  // The contacts screen is the home page; without a session it sends the visitor to /sign-in.
  await page.goto('/');
  await expect(page).toHaveURL('/sign-in');
  await page.getByLabel('Username').fill('demo');
  await page.getByLabel('Password').fill('wrong-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Wrong username or password.')).toBeVisible();
  await page.getByLabel('Password').fill('demo-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL('/');
  await expect(page.getByText('No contacts yet.')).toBeVisible();

  // The server validates; the page only shows its message.
  await page.getByLabel('Name').fill('Ada Lovelace');
  await page.getByLabel('Email').fill('not-an-email');
  await page.getByRole('button', { name: 'Add' }).click();
  await expect(page.getByText('Enter a valid email address.')).toBeVisible();

  for (let i = 1; i <= 6; i++) {
    await page.getByLabel('Name').fill(`Contact ${i}`);
    await page.getByLabel('Email').fill(`contact${i}@example.com`);
    await page.getByRole('button', { name: 'Add' }).click();
    await expect(page.getByText(`Contact Contact ${i} added.`)).toBeVisible();
  }
  await expect(page.getByText('6 contacts · page 1 of 2')).toBeVisible();
  await page.getByRole('button', { name: '2', exact: true }).click();
  await expect(page.getByText('6 contacts · page 2 of 2')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Contact 1', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Remove' }).first().click();
  await expect(page.getByText('Contact removed.')).toBeVisible();
  await expect(page.getByText('5 contacts · page 1 of 1')).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/sign-in');
  await page.goto('/');
  await expect(page).toHaveURL('/sign-in');
});
