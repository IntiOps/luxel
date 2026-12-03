// Sprint 11 (Step 9, the internal pilot's adoption report): a form with two buttons sends the event of
// the button that was clicked, not always the first; Enter sends the first, as the browser chooses.
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { CLI, classicApp } from '../helpers/template-app.mjs';
import { port } from './ports.mjs';

const PORT = port(199);
const ORIGIN = `http://127.0.0.1:${PORT}`;
let app;
let host;
const edit = (file, from, to) => {
  const path = join(app.dir, file);
  const text = readFileSync(path, 'utf8');
  if (!text.includes(from)) throw new Error(`${file}: ${from}`);
  writeFileSync(path, text.replace(from, to));
};

test.beforeAll(async () => {
  app = classicApp({ build: false });
  edit('server/contract.ts', "      'contacts.page': allow(USER, { effect: 'read', refs: { param: LOCAL } }),", "      'contacts.page': allow(USER, { effect: 'read', refs: { param: LOCAL } }),\n      'contacts.check': allow(USER, { effect: 'read' }),");
  edit('src/views/contacts.view.tsx', '            Add\n          </Action>', '            Add\n          </Action>\n          <Action id="check" event="contacts.check" status="result" className="button">\n            Check\n          </Action>');
  edit('server/events.ts', "export const contactAdd = defineEvent(", "export const contactsCheck = defineEvent(events.contactsCheck, async (_input, ctx) => ctx.set('contacts.summary', 'checked' as never));\n\nexport const contactAdd = defineEvent(");
  const built = spawnSync(process.execPath, [CLI, 'build'], { cwd: app.dir, encoding: 'utf8' });
  if (built.status !== 0) throw new Error(built.stderr);
  host = spawn(process.execPath, [join(app.dir, 'node_modules', '@luxel-framework', 'gateway', 'dist', 'src', 'cli.js'), 'luxel.config.json'], {
    cwd: app.dir,
    env: { ...process.env, PORT: String(PORT), LUXEL_VIEW_KEYS: `s11:${Buffer.alloc(32, 9).toString('base64')}`, LUXEL_GATEWAY_LOG: '0' },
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

test('a form with two buttons sends the clicked one; Enter sends the first', async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/dom/login`);
  await expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');
  await page.locator('input[name=username]').fill('demo');
  await page.locator('input[name=password]').fill('demo-password');
  await page.locator('input[name=password]').press('Enter');
  await page.waitForURL(/contacts$/);
  await expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');
  const events = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/_luxel/event')) events.push(r.postDataJSON()[2]);
  });
  const manifest = await (await page.request.get(`${ORIGIN}${await page.locator('[data-luxel-context]').first().getAttribute('data-luxel-manifest')}`)).json();
  const index = (name) => manifest.events.findIndex((e) => e.event === name);
  const answers = [];
  // Kept for the failure message only; a body still unread when the page closes is skipped.
  page.on('response', (r) => {
    if (r.url().endsWith('/_luxel/event')) r.text().then((t) => answers.push(t), () => {});
  });
  // Both buttons send the form's fields (required here), so fill them first.
  await page.locator('input[name=name]').fill('Ana');
  await page.locator('input[name=email]').fill('ana@example.com');
  await page.locator('button[data-zone=check]').click();
  await expect.poll(() => events.length).toBe(1);
  expect(events, JSON.stringify(answers)).toEqual([index('contacts.check')]);
  await expect(page.locator('.summary')).toHaveText('checked');
  await page.locator('input[name=email]').press('Enter');
  await expect.poll(() => events.length).toBe(2);
  expect(events[1]).toBe(index('contact.add'));
  await context.close();
});
