// The suppliers table: paged and searched on the server, row actions, and object authorization.
import { expect, test } from '@playwright/test';
import { clickAndWait, signInTo } from './helpers.mjs';

// The other user's view is used only by this file, so its 23 demo suppliers are untouched by the
// other tests (which run as "demo" in parallel).
const OTHER = { username: 'other', password: 'other-password' };

test('suppliers: paging, search kept by the pager, toggle and delete', async ({ page }) => {
  await signInTo(page, 'suppliers', OTHER);
  const summary = page.locator('.summary');
  const rows = page.locator('tbody tr[data-key]:not(template tr)');
  const pager = page.locator('.pager');

  await expect(summary).toHaveText('23 suppliers · page 1 of 5');
  await expect(rows).toHaveCount(5);
  await expect(page.getByRole('columnheader', { name: 'Credit limit' })).toBeVisible();
  const first = rows.first();
  await expect(first.locator('td').nth(0)).toHaveText('Andes Trading');
  await expect(first.locator('td').nth(1)).toHaveText(/^\d{11}$/);
  await expect(first.locator('td').nth(2)).toHaveText('S/ 1,250.50');
  await expect(first.locator('.badge')).toHaveText('Active');

  // Server-side paging.
  await clickAndWait(page, pager.getByRole('button', { name: '5', exact: true }));
  await expect(summary).toHaveText('23 suppliers · page 5 of 5');
  await expect(rows).toHaveCount(3);
  await expect(pager.getByRole('button', { name: 'Next' })).toBeDisabled();
  await clickAndWait(page, pager.getByRole('button', { name: 'Previous' }));
  await expect(summary).toHaveText('23 suppliers · page 4 of 5');

  // Search: case-insensitive "name contains", on the server; the pager keeps it.
  await page.getByLabel('Search by name').fill('CO');
  await clickAndWait(page, page.getByRole('button', { name: 'Search' }));
  // "CO" matches Cusco Coffee Co, Piura Cotton, Moquegua Copper and Ucayali Cocoa.
  await expect(summary).toHaveText('4 suppliers · page 1 of 1');
  await expect(rows.locator('td:first-child')).toHaveText(['Cusco Coffee Co', 'Piura Cotton', 'Moquegua Copper', 'Ucayali Cocoa']);

  await page.getByLabel('Search by name').fill('a');
  await clickAndWait(page, page.getByRole('button', { name: 'Search' }));
  const [, total, pages] = /^(\d+) suppliers · page 1 of (\d+)$/.exec(await summary.textContent());
  expect(Number(pages)).toBeGreaterThan(1);
  await clickAndWait(page, pager.getByRole('button', { name: '2', exact: true }));
  await expect(summary).toHaveText(`${total} suppliers · page 2 of ${pages}`);
  for (const name of await rows.locator('td:first-child').allTextContents()) expect(name.toLowerCase()).toContain('a');

  await page.getByLabel('Search by name').fill('zzz-nothing');
  await clickAndWait(page, page.getByRole('button', { name: 'Search' }));
  await expect(summary).toHaveText('No suppliers match "zzz-nothing".');
  await expect(rows).toHaveCount(0);

  await page.getByLabel('Search by name').fill('');
  await clickAndWait(page, page.getByRole('button', { name: 'Search' }));
  await expect(summary).toHaveText('23 suppliers · page 1 of 5');

  // Toggle: Lima Hardware starts inactive.
  const lima = rows.filter({ hasText: 'Lima Hardware' });
  await expect(lima.locator('.badge')).toHaveText('Inactive');
  await expect(lima.locator('.badge')).toHaveClass(/badge--off/);
  await clickAndWait(page, lima.getByRole('button', { name: 'Activate', exact: true }));
  await expect(page.getByText('Supplier Lima Hardware activated.')).toBeVisible();
  await expect(lima.locator('.badge')).toHaveText('Active');
  await expect(lima.locator('.badge')).toHaveClass(/badge--on/);
  // Only the action that applies is shown.
  await expect(lima.getByRole('button', { name: 'Activate', exact: true })).toBeHidden();
  await expect(lima.getByRole('button', { name: 'Deactivate', exact: true })).toBeVisible();
  await clickAndWait(page, lima.getByRole('button', { name: 'Deactivate', exact: true }));
  await expect(page.getByText('Supplier Lima Hardware deactivated.')).toBeVisible();
  await expect(lima.locator('.badge')).toHaveText('Inactive');

  // Delete.
  await clickAndWait(page, rows.filter({ hasText: 'Pacific Foods' }).getByRole('button', { name: 'Delete' }));
  await expect(page.getByText('Supplier Pacific Foods deleted.')).toBeVisible();
  await expect(summary).toHaveText('22 suppliers · page 1 of 5');
  await expect(rows.filter({ hasText: 'Pacific Foods' })).toHaveCount(0);

  // The state is the server's: a reload shows the same.
  await page.reload();
  await expect(summary).toHaveText('22 suppliers · page 1 of 5');
  await expect(rows.filter({ hasText: 'Lima Hardware' }).locator('.badge')).toHaveText('Inactive');
});

test("suppliers: another user's supplier id is refused", async ({ page, browser }) => {
  // Read one of "other"'s supplier ids in a separate browser context.
  const otherContext = await browser.newContext();
  const otherPage = await otherContext.newPage();
  await signInTo(otherPage, 'suppliers', OTHER);
  const foreignId = await otherPage.locator('tbody tr[data-key]').first().getAttribute('data-key');
  expect(foreignId).toMatch(/^s[0-9a-f]+$/);
  await otherContext.close();

  // As "demo", send a real event for one of demo's own rows, but rewrite its param to the other
  // user's id on the way out (what a tampered client would send).
  await signInTo(page, 'suppliers');
  const summary = page.locator('.summary');
  const before = await summary.textContent();
  const row = page.locator('tbody tr[data-key]').first();
  const ownId = await row.getAttribute('data-key');
  const ownName = await row.locator('td').first().textContent();
  await page.route('**/_aegis/event', (route) => {
    const body = JSON.parse(route.request().postData());
    if (body.at(-1) === ownId) body[body.length - 1] = foreignId;
    return route.continue({ postData: JSON.stringify(body) });
  });
  for (const label of ['Delete', /^(Activate|Deactivate)$/]) {
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/_aegis/event')),
      row.getByRole('button', { name: label }).click(),
    ]);
    expect(response.status()).toBe(400);
    await expect(page.locator('.notice--error')).toBeVisible();
  }
  await expect(page.getByText(/deleted|activated|deactivated/)).toHaveCount(0);
  await page.unroute('**/_aegis/event');

  // Nothing changed for demo…
  await page.reload();
  await expect(summary).toHaveText(before);
  await expect(page.locator('tbody tr[data-key]').first().locator('td').first()).toHaveText(ownName);
  // …nor for the other user: the foreign supplier is still there.
  const check = await browser.newContext();
  const checkPage = await check.newPage();
  await signInTo(checkPage, 'suppliers', OTHER);
  await expect(checkPage.locator(`tbody tr[data-key="${foreignId}"]`)).toHaveCount(1);
  await check.close();
});

test('suppliers: a supplier registered in the form appears in the table', async ({ page }) => {
  await signInTo(page, 'supplier-form', OTHER);
  await page.getByLabel('Name').fill('Zeta Registered SAC');
  await page.getByLabel('Tax ID').fill('20555555555');
  await page.getByLabel('Email').fill('zeta@example.com');
  await page.getByLabel('Credit limit').fill('1500.5');
  await clickAndWait(page, page.getByRole('button', { name: 'Register' }));
  await expect(page.getByText('Supplier Zeta Registered SAC registered.')).toBeVisible();

  await page.goto('/dom/suppliers');
  await page.getByLabel('Search by name').fill('zeta registered');
  await clickAndWait(page, page.getByRole('button', { name: 'Search' }));
  await expect(page.locator('.summary')).toHaveText('1 supplier · page 1 of 1');
  const row = page.locator('tbody tr[data-key]').first();
  await expect(row.locator('td').nth(1)).toHaveText('20555555555');
  await expect(row.locator('td').nth(2)).toHaveText('S/ 1,500.50');
  await expect(row.locator('.badge')).toHaveText('Active');
});

test('suppliers: anonymous visitors are sent to the sign-in page', async ({ page }) => {
  await page.goto('/dom/suppliers');
  await expect(page).toHaveURL(/\/dom\/login$/);
});
