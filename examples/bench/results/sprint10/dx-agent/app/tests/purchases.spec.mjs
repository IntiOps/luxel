// The purchases chart: 12 monthly totals and their scale from the server, the same values as text,
// and a year switch answered by the server.
import { expect, test } from '@playwright/test';
import { clickAndWait, signInTo } from './helpers.mjs';

const Y2025 = [1250000, 980050, 1430000, 1105075, 1620000, 1875000, 1540025, 1390000, 1710000, 2015050, 1830000, 2250000];
const Y2026 = [1480000, 1325000, 1690050, 1550000, 1905000, 2120075, 1980000, 1765000, 2045000, 2310000, 2190025, 2640000];

async function expectChart(page, values) {
  const chart = page.getByRole('img', { name: 'Monthly purchases' });
  await expect(chart).toBeVisible();
  // The scale is the server's: the SVG's height in cents is the year's largest month.
  await expect(chart).toHaveAttribute('viewBox', `0 0 12 ${Math.max(...values)}`);
  const columns = chart.locator('rect');
  await expect(columns).toHaveCount(12);
  for (let i = 0; i < 12; i++) await expect(columns.nth(i)).toHaveAttribute('height', String(values[i]));
}

test('purchases: chart and values from the server, switch between 2025 and 2026', async ({ page }) => {
  await signInTo(page, 'purchases');
  // The Collection's `label` is not written as an accessible name, so locate by class.
  const values = page.locator('ul.values');
  const years = page.locator('.pager');

  // 2026 by default.
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Monthly purchases, 2026');
  await expectChart(page, Y2026);
  await expect(values.getByRole('listitem')).toHaveCount(12);
  await expect(values.getByRole('listitem').first()).toHaveText('January: S/ 14,800.00');
  await expect(values.getByRole('listitem').last()).toHaveText('December: S/ 26,400.00');
  await expect(page.locator('.total__value')).toHaveText('S/ 230,001.50');
  await expect(years.getByRole('button', { name: '2026' })).toBeDisabled();

  // The server sends 2025: title, columns, scale, texts and total all change.
  await clickAndWait(page, years.getByRole('button', { name: '2025' }));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Monthly purchases, 2025');
  await expectChart(page, Y2025);
  await expect(values.getByRole('listitem').nth(1)).toHaveText('February: S/ 9,800.50');
  await expect(values.getByRole('listitem').last()).toHaveText('December: S/ 22,500.00');
  await expect(page.locator('.total__value')).toHaveText('S/ 189,952.00');
  await expect(years.getByRole('button', { name: '2025' })).toBeDisabled();
  await expect(years.getByRole('button', { name: '2026' })).toBeEnabled();

  // And back.
  await clickAndWait(page, years.getByRole('button', { name: '2026' }));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Monthly purchases, 2026');
  await expectChart(page, Y2026);
});

test('purchases: anonymous visitors are sent to the sign-in page', async ({ page }) => {
  await page.goto('/dom/purchases');
  await expect(page).toHaveURL(/\/dom\/login$/);
});
