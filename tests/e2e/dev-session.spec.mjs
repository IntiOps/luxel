// Sprint 12.3, D13: under `luxel dev`, a session survives the new host process that a handler edit
// starts. The template in its older form (tests/fixtures/classic-app; memory session store, as generated), a browser, one edit.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { CLI, classicApp } from '../helpers/template-app.mjs';

test('D13: signed in, a handler is edited, the host restarts with the new code and the session is still signed in', async ({ page }) => {
  const app = classicApp({ build: false });
  const child = spawn(process.execPath, [CLI, 'dev', '--port', '0'], { cwd: app.dir, env: { ...process.env, LUXEL_GATEWAY_LOG: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => {
    out += d;
  });
  child.stderr.on('data', (d) => {
    out += d;
  });
  const printed = async (pattern, from = 0) => {
    await expect.poll(() => pattern.test(out.slice(from)), { timeout: 30_000, message: `luxel dev printed ${pattern}; output so far:\n${out}` }).toBe(true);
    return pattern.exec(out.slice(from));
  };
  try {
    const origin = `http://localhost:${(await printed(/on http:\/\/localhost:(\d+)/))[1]}`;
    await page.goto(`${origin}/dom/contacts`);
    await expect(page).toHaveURL(/\/dom\/login$/);
    await page.getByLabel('Username').fill('demo');
    await page.getByLabel('Password').fill('demo-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/dom\/contacts$/);
    await page.getByLabel('Name').fill('Ada Lovelace');
    await page.getByLabel('Email').fill('ada@example.com');
    await page.getByRole('button', { name: 'Add' }).click();
    await expect(page.getByText('Contact Ada Lovelace added.')).toBeVisible();
    const cookieBefore = (await page.context().cookies()).find((c) => c.name.startsWith('__Host-'))?.value;
    expect(cookieBefore).toBeTruthy();

    // The edit: the handler now accepts names of at most 3 characters. A server file changed, so
    // `luxel dev` starts a new host process ("host restarted"), not a reload in the same one.
    const handlers = join(app.dir, 'server', 'events.ts');
    const source = readFileSync(handlers, 'utf8');
    expect(source).toContain('cleanName.length > 60');
    const mark = out.length;
    writeFileSync(handlers, source.replace('cleanName.length > 60', 'cleanName.length > 3'));
    await printed(/built in \d+ ms .*host restarted\)/, mark);

    // Still signed in: the contacts screen answers, with no redirect to the login.
    // `luxel dev` reloads the open page after the rebuild. On a slow machine that reload can start while
    // this navigation is in flight; Playwright then rejects the goto as interrupted by a navigation to
    // the same address. Both end on the same page, and every assertion below reads that page.
    await page.goto(`${origin}/dom/contacts`).catch((error) => {
      if (!/interrupted by another navigation/.test(String(error))) throw error;
    });
    await page.waitForLoadState('load');
    await expect(page).toHaveURL(/\/dom\/contacts$/);
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    expect((await page.context().cookies()).find((c) => c.name.startsWith('__Host-'))?.value).toBe(cookieBefore);
    // The new code is what runs, and the session's CSRF token is still accepted: an event answers
    // with the edited handler's validation (a refused session or token would not reach it).
    await page.getByLabel('Name').fill('Grace Hopper');
    await page.getByLabel('Email').fill('grace@example.com');
    await page.getByRole('button', { name: 'Add' }).click();
    await expect(page.getByText('Enter a name of 1 to 60 characters.')).toBeVisible();
    await page.getByLabel('Name').fill('Bo');
    await page.getByLabel('Email').fill('bo@example.com');
    await page.getByRole('button', { name: 'Add' }).click();
    await expect(page.getByText('Contact Bo added.')).toBeVisible();

    // Signing out still ends it, after the restart too.
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/dom\/login$/);
    await page.goto(`${origin}/dom/contacts`);
    await expect(page).toHaveURL(/\/dom\/login$/);
  } finally {
    child.kill();
    app.remove();
  }
});
