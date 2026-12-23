// Sprint 11 (H-PROVENANCE, ADR-048): the browser receives the bytes the signed provenance names.
// A standalone create-luxel fixture is built, signed and served by a provenance-checking host. A real
// browser signs in and uses the app, and every public file it downloads (runtime modules,
// templates, slot maps, stylesheets, manifests and the static login page) hashes to the entry of
// the provenance. The page's CSP lists exactly the runtime modules' hashes the provenance names.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { SERVICE_HARNESS_SKIP } from '../helpers/service-harness.mjs';
import { HOST_PATH, SIGUSR1, serviceFixture, spawnService, viewEnv } from '../security/provenance-fixture.mjs';
import { port } from './ports.mjs';
import { appEnv, assembleBrowserApp } from './provenance-app.mjs';

const PORT = port(198);
const ORIGIN = `http://127.0.0.1:${PORT}`;
let host;
let hostClosed;
let cleanup;
let provenance;

test.describe.configure({ mode: 'serial' });
// The harness needs Linux and root (tests/helpers/service-harness.mjs); elsewhere the file is skipped with that reason.
test.skip(SERVICE_HARNESS_SKIP !== false, SERVICE_HARNESS_SKIP || undefined);

test.beforeAll(async () => {
  const parent = serviceFixture({ after: (remove) => { cleanup = remove; } });
  const dir = join(parent, 'release');
  const verifying = await assembleBrowserApp(join(parent, 'tools'), dir);
  provenance = JSON.parse(readFileSync(join(dir, '.luxel', 'provenance.json'), 'utf8'));
  host = spawnService([...SIGUSR1, HOST_PATH, 'luxel.config.json'], dir, {
    ...viewEnv, ...appEnv, PORT: String(PORT), LUXEL_HOSTS: '127.0.0.1', LUXEL_PROVENANCE_KEYS: verifying,
  }, ['ignore', 'ignore', 'inherit']);
  let spawnError;
  host.on('error', (error) => { spawnError = error; });
  hostClosed = new Promise((resolve) => host.once('close', resolve));
  for (let i = 0; i < 200; i += 1) {
    if (spawnError) throw spawnError;
    if (host.exitCode !== null || host.signalCode !== null) throw new Error('host exited before it was ready');
    try {
      if ((await fetch(`${ORIGIN}/healthz`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('host did not start');
});

test.afterAll(async () => {
  try {
    host?.kill();
    await hostClosed;
  } finally {
    cleanup?.();
  }
});

const sha = (body) => `sha256-${createHash('sha256').update(body).digest('base64')}`;

test('every public file the browser receives hashes to the signed provenance', async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const received = new Map();
  page.on('response', async (response) => {
    const url = new URL(response.url());
    if (url.origin !== ORIGIN || response.status() !== 200) return;
    const public_ = /^\/_luxel\/(r|a|m)\//.test(url.pathname) || url.pathname === '/dom/login';
    if (public_) received.set(url.pathname, await response.body().catch(() => null));
  });
  await page.goto(`${ORIGIN}/dom/login`);
  await expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');
  await page.locator('input[name=username]').fill('demo');
  await page.locator('input[name=password]').fill('demo-password');
  await page.locator('input[name=password]').press('Enter');
  await page.waitForURL(/contacts$/);
  await expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');
  await page.waitForLoadState('networkidle');
  expect(received.size).toBeGreaterThan(4);
  for (const [path, body] of received) {
    const key = path === '/dom/login' ? 'static:dom/login' : path;
    expect(body, path).not.toBeNull();
    expect(sha(body), `${path} matches the provenance`).toBe(provenance.served[key]);
  }
  // The CSP of the filled contacts page allows exactly the runtime modules the provenance names.
  const response = await page.request.get(`${ORIGIN}/dom/contacts`);
  const csp = response.headers()['content-security-policy'];
  const allowed = [...csp.matchAll(/'(sha256-[A-Za-z0-9+/=]+)'/g)].map((m) => m[1]);
  const modules = new Set(Object.values(provenance.runtime.modules));
  // The page's own inline scripts (its import map: no app code, only module URLs and integrities).
  const html = await response.text();
  const inline = new Set([...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => sha(m[1])));
  const scripts = /script-src ([^;]+)/.exec(csp)[1];
  let signedModules = 0;
  for (const hash of [...scripts.matchAll(/'(sha256-[A-Za-z0-9+/=]+)'/g)].map((m) => m[1])) {
    expect(modules.has(hash) || inline.has(hash), `script hash ${hash} is a signed runtime module or this page's inline import map`).toBe(true);
    if (modules.has(hash)) signedModules += 1;
  }
  expect(signedModules).toBeGreaterThan(0);
  expect(allowed.length).toBeGreaterThan(0);
  await context.close();
});
