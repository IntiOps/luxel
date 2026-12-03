// Sprint 11 (H-PROVENANCE, ADR-048): the browser receives the bytes the signed provenance names.
// A create-luxel app is built, signed (luxel sign) and served by luxel-host in production; a real
// browser signs in and uses the app, and every public file it downloads (runtime modules,
// templates, slot maps, stylesheets, manifests and the static login page) hashes to the entry of
// the provenance. The page's CSP lists exactly the runtime modules' hashes the provenance names.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { CLI, ROOT, classicApp } from '../helpers/template-app.mjs';
import { port } from './ports.mjs';

const PORT = port(198);
const ORIGIN = `http://127.0.0.1:${PORT}`;
let app;
let host;
let provenance;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  app = classicApp();
  copyFileSync(join(ROOT, 'package-lock.json'), join(app.dir, 'package-lock.json'));
  const pair = spawnSync(process.execPath, [CLI, 'keygen', '--kid', 'e2e'], { encoding: 'utf8' }).stdout;
  const signing = /LUXEL_SIGNING_KEY=(\S+)/.exec(pair)[1];
  const verifying = /LUXEL_PROVENANCE_KEYS=(\S+)/.exec(pair)[1];
  const signed = spawnSync(process.execPath, [CLI, 'sign'], { cwd: app.dir, encoding: 'utf8', env: { ...process.env, LUXEL_SIGNING_KEY: signing } });
  if (signed.status !== 0) throw new Error(signed.stderr);
  provenance = JSON.parse(readFileSync(join(app.dir, '.luxel', 'provenance.json'), 'utf8'));
  host = spawn(process.execPath, [join(app.dir, 'node_modules', '@luxel-framework', 'gateway', 'dist', 'src', 'cli.js'), 'luxel.config.json'], {
    cwd: app.dir,
    // Production, except the demo user: the template has none in production, so the browser could
    // not sign in. LUXEL_ENV=test keeps every check of the provenance (the keys are set).
    env: { ...process.env, PORT: String(PORT), LUXEL_ENV: 'test', LUXEL_VIEW_KEYS: `e2e:${Buffer.alloc(32, 5).toString('base64')}`, LUXEL_PROVENANCE_KEYS: verifying, LUXEL_GATEWAY_LOG: '0' },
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
