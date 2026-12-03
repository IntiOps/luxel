// Shared by the end-to-end tests: sign in as a development user and land on a view.
import { expect } from '@playwright/test';

export async function signInTo(page, view, { username = 'demo', password = 'demo-password' } = {}) {
  await page.goto(`/dom/${view}`);
  await expect(page).toHaveURL(/\/dom\/login$/);
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  // The login navigates to the contacts view; then open the view under test.
  await expect(page).toHaveURL(/\/dom\/contacts$/);
  await page.goto(`/dom/${view}`);
  await expect(page).toHaveURL(new RegExp(`/dom/${view}$`));
}

/** Clicks and waits for the server's answer to that event. */
export async function clickAndWait(page, locator) {
  await Promise.all([page.waitForResponse((r) => r.url().endsWith('/_aegis/event')), locator.click()]);
}
