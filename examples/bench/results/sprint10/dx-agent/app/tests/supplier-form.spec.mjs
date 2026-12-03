// The supplier registration form: every rule is checked by the server and shown in the status zone.
import { expect, test } from '@playwright/test';
import { signInTo } from './helpers.mjs';

test('supplier form: private, validated on the server, clears on success', async ({ page }) => {
  await signInTo(page, 'supplier-form');
  await expect(page.getByRole('heading', { name: 'Register a supplier' })).toBeVisible();

  const name = page.getByLabel('Name');
  const taxId = page.getByLabel('Tax ID');
  const email = page.getByLabel('Email');
  const credit = page.getByLabel('Credit limit');
  const register = page.getByRole('button', { name: 'Register' });
  const fill = async (n, t, e, c) => {
    await name.fill(n);
    await taxId.fill(t);
    await email.fill(e);
    await credit.fill(c);
    // Wait for the server's answer, so a message left by the previous attempt cannot pass the check.
    await Promise.all([page.waitForResponse((r) => r.url().endsWith('/_aegis/event')), register.click()]);
  };

  await fill('A', '20123456789', 'a@example.com', '100');
  await expect(page.getByText('Enter a name of 2 to 80 characters.')).toBeVisible();
  await fill('X'.repeat(81), '20123456789', 'a@example.com', '100');
  await expect(page.getByText('Enter a name of 2 to 80 characters.')).toBeVisible();

  await fill('Acme Peru', '2012345678', 'a@example.com', '100');
  await expect(page.getByText('Enter a tax ID of exactly 11 digits.')).toBeVisible();
  await fill('Acme Peru', '2012345678a', 'a@example.com', '100');
  await expect(page.getByText('Enter a tax ID of exactly 11 digits.')).toBeVisible();

  await fill('Acme Peru', '20123456789', 'not-an-email', '100');
  await expect(page.getByText('Enter a valid email address.')).toBeVisible();

  for (const bad of ['0', '0.00', '100000.01', '12.345', 'abc', '-5']) {
    await fill('Acme Peru', '20123456789', 'sales@acme.pe', bad);
    await expect(page.getByText(/Enter a credit limit greater than 0/)).toBeVisible();
  }
  // Nothing was cleared by a refusal.
  await expect(name).toHaveValue('Acme Peru');

  await fill('  Acme Peru  ', '20123456789', 'Sales@Acme.pe', '1500.50');
  await expect(page.getByText('Supplier Acme Peru registered.')).toBeVisible();
  await expect(name).toHaveValue('');
  await expect(taxId).toHaveValue('');
  await expect(email).toHaveValue('');
  await expect(credit).toHaveValue('');

  // The upper bound is inclusive.
  await fill('Max Credit SAC', '20999999999', 'max@example.com', '100000.00');
  await expect(page.getByText('Supplier Max Credit SAC registered.')).toBeVisible();
});

test('supplier form: anonymous visitors are sent to the sign-in page', async ({ page }) => {
  await page.goto('/dom/supplier-form');
  await expect(page).toHaveURL(/\/dom\/login$/);
});
