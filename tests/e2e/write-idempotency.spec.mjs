import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { encodeEventResponse, PROTOCOL_VERSION } from '@luxel-framework/protocol';
import { CLI, ROOT, TEMPLATE } from '../helpers/template-app.mjs';
import { port } from './ports.mjs';

const runtimeDir = new URL('../../packages/runtime/dist/', import.meta.url);
const { modules } = JSON.parse(readFileSync(new URL('runtime-manifest.json', runtimeDir), 'utf8'));
const origin = 'http://luxel.test';
const token = 'v1.k1.eyJ2IjoidCJ9.c2lnbmF0dXJlLXBsYWNlaG9sZGVy';
const write = { event: 'record.add', fields: [] };
const manifest = JSON.stringify({
  vsa: PROTOCOL_VERSION,
  type: 'StaticManifest',
  manifestVersion: '1.0.0',
  viewId: 'records',
  title: 'Records',
  trustDomain: 'self',
  dataClass: 'internal',
  requires: [{ name: 'zone.text', version: '^1.0.0' }],
  optional: [],
  zones: [
    { zoneId: 'count', kind: 'text' },
    { zoneId: 'add', kind: 'action', label: 'Add', action: { event: write.event, statusZone: 'result' } },
    { zoneId: 'result', kind: 'status' },
  ],
  events: [write],
});
const integrity = createHash('sha256').update(manifest).digest('base64');

function script({ file, integrity: sri }) {
  return `<script type="module" src="/${file}" integrity="${sri}"></script>`;
}

async function serve(page) {
  const requested = Promise.withResolvers();
  const release = Promise.withResolvers();
  const writes = [];
  const stored = new Map();
  const body = `<!doctype html>
    ${script(modules.core)}
    <main data-luxel-context data-luxel-view="records" data-luxel-manifest="/manifest.json"
          data-luxel-manifest-integrity="sha256-${integrity}">
      <p data-zone="count" data-s="0">0</p>
      <button type="button" data-zone="add" data-s="1" aria-busy="false">Add</button>
      <div data-zone="result" data-s="2"></div>
      <script type="application/json" id="luxel-resume">{"v":0,"t":"${token}","c":"csrf-token-00001","z":{}}</script>
    </main>`;
  // Playwright serves the fixture and the real runtime bundle in Chromium without a listen socket.
  await page.route('**/*', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body });
    if (pathname === '/manifest.json') {
      requested.resolve();
      await release.promise;
      return route.fulfill({ contentType: 'application/json', body: manifest });
    }
    if (pathname === `/${modules.core.file}`) {
      return route.fulfill({ contentType: 'text/javascript', body: readFileSync(new URL(pathname.slice(1), runtimeDir)) });
    }
    if (pathname !== '/_luxel/event') return route.abort();

    const post = route.request().postDataJSON();
    const [, , , id] = post;
    writes.push(post);
    const answer = {
      stateVersion: stored.size + 1,
      ops: [{ op: 'set', zoneId: 'count', state: { text: String(stored.size + 1) } }],
    };
    stored.set(id, answer);
    return route.fulfill({ json: JSON.parse(encodeEventResponse(answer)) });
  });
  return { requested: requested.promise, release: release.resolve, writes, stored };
}

const mounted = (page) => expect(page.locator('main')).toHaveAttribute('data-luxel-phase', 'mounted');

test('F2: duplicate clicks before the manifest arrives send one write', async ({ page }) => {
  const { requested, release, writes, stored } = await serve(page);
  const add = page.getByRole('button', { name: 'Add' });
  try {
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await requested;
    await add.dblclick();
    expect(writes).toHaveLength(0);
  } finally {
    release();
  }
  await mounted(page);
  await expect(page.locator('[data-zone=count]')).not.toHaveText('0');
  await expect(add).toHaveAttribute('aria-busy', 'false');
  expect({ requests: writes.length, writes: stored.size }).toEqual({ requests: 1, writes: 1 });
});

const PORT = port(187);
const hostOrigin = `http://localhost:${PORT}`;
const eventUrl = `${hostOrigin}/_luxel/event`;
const pollMs = 60_000;
const handlerLog = 'add-runs.log';
const eventAnswer = (response) => response.url() === eventUrl;
const starterMounted = (page) => expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');

function buildPollingStarter(dir) {
  cpSync(TEMPLATE, dir, { recursive: true });
  const screen = join(dir, 'src/screens/contacts.screen.tsx');
  const source = readFileSync(screen, 'utf8');
  const edited = source
    .replace("route: { path: '/', loginView: login }", `route: { path: '/', loginView: login, pollMs: ${pollMs} }`)
    .replace('  events: {', `  events: {
    refresh: s.event({ policy: allow(USER, { effect: 'read' }) }, async (_input, ctx) => {
      const p = contactPage(ctx.message, ctx.session.userId, 1);
      return ctx.update(p.values).version(p.version);
    }),`)
    .replace('        <Text bind={state.summary}', `        <Action id="refresh" event={events.refresh}>Refresh</Action>
        <Action id="poll" event={events.refresh} poll>Poll</Action>
        <Text bind={state.summary}`)
    .replace('      async ({ name, email }, ctx) => {', `      async ({ name, email }, ctx) => {
        appendFileSync('${handlerLog}', 'add\\n');`);
  writeFileSync(screen, `import { appendFileSync } from 'node:fs';\n${edited}`);
  const built = spawnSync(process.execPath, [CLI, 'build'], { cwd: dir, encoding: 'utf8' });
  if (built.error) throw built.error;
  if (built.status !== 0) throw new Error(`Starter build failed:\n${built.stdout}\n${built.stderr}`);
}

test.describe('F3 against luxel-host and the starter memory store', () => {
  let dir;
  let host;
  test.beforeEach(async () => {
    dir = mkdtempSync(join(import.meta.dirname, '.tmp-write-idempotency-'));
    buildPollingStarter(dir);
    host = spawn(process.execPath, [join(ROOT, 'packages/gateway/dist/src/cli.js'), 'luxel.config.json'], {
      cwd: dir,
      env: { ...process.env, PORT: String(PORT), LUXEL_ENV: 'test', LUXEL_VIEW_KEYS: `f3:${Buffer.alloc(32, 3).toString('base64')}`, LUXEL_GATEWAY_LOG: '0' },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    for (let i = 0; i < 200 && host.exitCode === null && host.signalCode === null; i += 1) {
      try {
        if ((await fetch(`${hostOrigin}/healthz`)).ok) return;
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('luxel-host did not start');
  });
  test.afterEach(() => {
    host?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
    host = undefined;
    dir = undefined;
  });

  for (const [failure, loseAnswer, errorMessage] of [
    ['a lost answer', (route) => route.abort('failed'), 'Could not reach the server. Check your connection and try again.'],
    ['an HTML proxy 502', (route) => route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad Gateway</h1>' }),
      'Something went wrong. Reload the page.'],
  ]) {
    test(`a retry after ${failure}, a refresh and two poll ticks replays the write`, async ({ page }) => {
      await page.clock.install();
      await page.goto(hostOrigin);
      await starterMounted(page);
      await page.getByLabel('Username').fill('demo');
      await page.getByLabel('Password').fill('demo-password');
      await page.getByRole('button', { name: 'Sign in' }).click();
      await expect(page.getByRole('heading', { name: 'Contacts' })).toBeVisible();
      await starterMounted(page);
      await expect(page.locator('.summary')).toHaveText('No contacts yet. Add the first one above.');

      const writes = [];
      const reads = [];
      page.on('request', (request) => {
        if (request.url() !== eventUrl) return;
        const body = request.postDataJSON();
        // The fourth field is an event ID on writes and the version on reads.
        (typeof body[3] === 'string' ? writes : reads).push(body);
      });
      let firstAnswer;
      await page.route(eventUrl, async (route) => {
        const response = await route.fetch();
        firstAnswer = { status: response.status(), body: await response.json() };
        await loseAnswer(route);
      }, { times: 1 });

      const add = page.getByRole('button', { name: 'Add', exact: true });
      const summary = page.locator('.summary');
      await page.getByLabel('Name', { exact: true }).fill('Ada Example');
      await page.getByLabel('Email', { exact: true }).fill('ada@example.com');
      await add.click();
      await expect(page.getByRole('alert')).toHaveText(errorMessage);
      expect(firstAnswer.status).toBe(200);
      expect(firstAnswer.body[0]).toBeGreaterThan(writes[0][4]);
      await expect(summary).toHaveText('No contacts yet. Add the first one above.');

      const refresh = page.waitForResponse(eventAnswer);
      await page.getByRole('button', { name: 'Refresh' }).click();
      expect((await refresh).status()).toBe(200);
      await expect(summary).toHaveText('1 contact · page 1 of 1');

      for (const tick of [1, 2]) {
        const poll = page.waitForResponse(eventAnswer);
        await page.clock.fastForward(pollMs);
        expect((await poll).status()).toBe(200);
        await expect(add).toHaveAttribute('aria-busy', 'false');
        expect(reads).toHaveLength(tick + 1);
        expect(reads[tick][3]).toBe(firstAnswer.body[0]);
      }

      const retry = page.waitForResponse(eventAnswer);
      await add.click();
      const response = await retry;
      expect(response.status()).toBe(200);
      const body = await response.json();
      expect(writes).toHaveLength(2);
      expect(writes[1]).toEqual(writes[0]);
      expect(body[2]).toMatchObject({ r: 1 });
      expect(body.slice(0, 2)).toEqual(firstAnswer.body.slice(0, 2));
      await expect(page.getByText('Contact Ada Example added.')).toBeVisible();
      expect(readFileSync(join(dir, handlerLog), 'utf8')).toBe('add\n');

      // A fresh load reads the actual contact book, even if a replay painted a stored delta.
      await page.reload();
      await expect(summary).toHaveText('1 contact · page 1 of 1');
      await expect(page.getByRole('cell', { name: 'Ada Example', exact: true })).toHaveCount(1);
    });
  }
});
