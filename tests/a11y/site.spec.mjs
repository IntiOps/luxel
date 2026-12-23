// Sprint 12 (H-DOCS-SITE): the documentation site built with Luxel (site/), served by luxel-host.
// Needs `npm run site:build` first. For a sample of pages: the security headers of H-DEFAULTS and no
// cookie; ASEF = 0 in the browser (the only scripts are the shipped runtime modules); the page's
// language, title, one h1 and landmarks; text contrast; keyboard reach, visible focus and moving to
// another page with Enter (a plain link since Sprint 12.1); reflow at 320 px; no console error.
// Sprint 12.1 (H-LINK): navigation with JavaScript disabled, and a crawler that runs no JavaScript
// reaches every page and every view from the home page. Any failure fails the test (unlike the Phase 0 checklist, which records findings).
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { contrast, parseColor, ROOT, tabTo } from './helpers.mjs';

const SITE = join(ROOT, 'site');
const PORT = 4610 + Math.floor(Math.random() * 300);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PAGES = [
  { id: 'home', lang: 'en', h1: 'Zero app JavaScript. The server decides.' },
  { id: 'getting-started', lang: 'en' },
  { id: 'primeros-pasos', lang: 'es' },
  { id: 'guide', lang: 'en', h1: 'Guide' },
  { id: 'claims', lang: 'en' },
  { id: 'reference', lang: 'en' },
  { id: 'security', lang: 'en' },
  { id: 'not', lang: 'en' },
];
const HEADER_CHECKS = {
  CSP: (h) => (h['content-security-policy'] ?? '') !== '',
  'Trusted Types': (h) => /require-trusted-types-for\s+'script'/.test(h['content-security-policy'] ?? ''),
  COOP: (h) => /^same-origin/.test(h['cross-origin-opener-policy'] ?? ''),
  CORP: (h) => Boolean(h['cross-origin-resource-policy']),
  nosniff: (h) => (h['x-content-type-options'] ?? '').toLowerCase() === 'nosniff',
  'frame-ancestors': (h) => /frame-ancestors\s+'none'|frame-ancestors\s+'self'/.test(h['content-security-policy'] ?? ''),
  'Referrer-Policy': (h) => Boolean(h['referrer-policy']),
};
const runtime = JSON.parse(readFileSync(join(ROOT, 'packages', 'runtime', 'dist', 'runtime-manifest.json'), 'utf8'));
const SHIPPED = new Map(Object.values(runtime.modules).map((m) => [m.file, m.sha256]));

let host;
test.beforeAll(async () => {
  host = spawn(process.execPath, [join(ROOT, 'packages', 'gateway', 'dist', 'src', 'cli.js'), 'luxel.config.json'], {
    cwd: SITE,
    env: { ...process.env, PORT: String(PORT), LUXEL_VIEW_KEYS: `site:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', LUXEL_ENV: 'development' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  host.stdout.on('data', (d) => (output += d));
  host.stderr.on('data', (d) => (output += d));
  for (let i = 0; i < 100; i += 1) {
    try {
      if ((await fetch(`${ORIGIN}/healthz`)).status === 200) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`the site did not start: ${output}`);
});
test.afterAll(() => host?.kill());

for (const p of PAGES) {
  test(`site ${p.id}: headers, no cookie, ASEF, language, title, one h1, landmarks, contrast, reflow, no console error`, async ({ page }) => {
    const response = await fetch(`${ORIGIN}/dom/${p.id}`);
    expect(response.status).toBe(200);
    const h = Object.fromEntries(response.headers);
    for (const [name, check] of Object.entries(HEADER_CHECKS)) expect(check(h), name).toBe(true);
    expect(response.headers.getSetCookie(), 'a static page sets no cookie').toEqual([]);

    const scripts = [];
    const errors = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('response', async (r) => {
      if (r.request().resourceType() === 'script') scripts.push({ url: new URL(r.url()).pathname, body: await r.body().catch(() => Buffer.alloc(0)) });
    });
    await page.goto(`${ORIGIN}/dom/${p.id}`, { waitUntil: 'networkidle' });
    for (const s of scripts) {
      const file = s.url.split('/').pop();
      expect(s.url.startsWith('/_luxel/r/'), `${s.url}: only runtime modules`).toBe(true);
      expect(SHIPPED.get(file), `${file} is a shipped module`).toBe(createHash('sha256').update(s.body).digest('hex'));
    }
    expect(await page.getAttribute('html', 'lang')).toBe(p.lang);
    expect((await page.title()).length).toBeGreaterThan(0);
    expect(await page.locator('h1').count()).toBe(1);
    if (p.h1) expect(await page.locator('h1').innerText()).toBe(p.h1);
    for (const landmark of ['header', 'main', 'footer']) expect(await page.locator(landmark).count(), landmark).toBe(1);

    const colours = await page.evaluate(() => {
      const of = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const s = getComputedStyle(el);
        let bg = s.backgroundColor;
        for (let n = el; n && /rgba\(0, 0, 0, 0\)|transparent/.test(bg); n = n.parentElement) bg = getComputedStyle(n).backgroundColor;
        if (/rgba\(0, 0, 0, 0\)|transparent/.test(bg)) bg = getComputedStyle(document.body).backgroundColor;
        return { fg: s.color, bg };
      };
      return { text: of('main p, main li, main td'), nav: of('.nav-link'), code: of('.code'), footer: of('.site-footer p') };
    });
    for (const [name, c] of Object.entries(colours)) {
      if (!c) continue;
      expect(contrast(parseColor(c.fg), parseColor(c.bg)), `${name} contrast`).toBeGreaterThanOrEqual(4.5);
    }

    await page.setViewportSize({ width: 320, height: 800 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, 'no horizontal scrolling at 320 px (code and tables scroll inside their box)').toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  });
}

test('site: the navigation is reachable by keyboard, its focus is visible, and Enter moves to the page (a link)', async ({ page }) => {
  await page.goto(`${ORIGIN}/dom/home`, { waitUntil: 'networkidle' });
  const reached = await tabTo(page, (d) => d?.text?.trim() === 'Getting started');
  expect(reached.reached, JSON.stringify(reached.element)).toBe(true);
  const outline = await page.evaluate(() => {
    const s = getComputedStyle(document.activeElement);
    return { style: s.outlineStyle, width: Number.parseFloat(s.outlineWidth) };
  });
  expect(outline.style).not.toBe('none');
  expect(outline.width).toBeGreaterThanOrEqual(2);
  await Promise.all([page.waitForURL(/\/dom\/getting-started$/), page.keyboard.press('Enter')]);
  await expect(page.locator('h1')).toHaveText('Getting started');
});

/* ── Sprint 12.1 (H-LINK) ───────────────────────────────────────────── */

const config = JSON.parse(readFileSync(join(SITE, 'luxel.config.json'), 'utf8'));
const VIEWS = Object.keys(config.views);
/** A page's first view has the page's id; its other parts are "<page>-<n>" (site/scripts/generate.mjs). */
const PAGE_IDS = VIEWS.filter((id) => !(/-\d+$/.test(id) && VIEWS.includes(id.replace(/-\d+$/, ''))));
/**
 * The pages the site must have, from the generator's inputs and not from its output (site/scripts/generate.mjs):
 * its eight fixed pages and one "guide-<topic>" page per topic file of docs/guide. A count pinned here went
 * stale with every new guide topic (it said 22 when the site had 32 pages).
 */
const GUIDE_INDEX_FILES = ['README.md', 'getting-started.md', 'getting-started.es.md'];
const EXPECTED_PAGE_IDS = [
  'home',
  'getting-started',
  'primeros-pasos',
  'guide',
  'reference',
  'claims',
  'security',
  'not',
  ...readdirSync(join(ROOT, 'docs', 'guide'))
    .filter((f) => f.endsWith('.md') && !GUIDE_INDEX_FILES.includes(f))
    .map((f) => `guide-${basename(f, '.md').replace(/\./g, '-')}`),
].sort();

test('site: with JavaScript disabled, a link moves to its page (H-LINK)', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/`);
  expect(new URL(page.url()).pathname).toBe('/dom/home');
  const link = page.locator('a.nav-link', { hasText: 'Getting started' });
  await expect(link).toHaveAttribute('href', 'getting-started');
  await Promise.all([page.waitForURL(/\/dom\/getting-started$/), link.click()]);
  await expect(page.locator('h1')).toHaveText('Getting started');
  await context.close();
});

test(`site: a crawler that runs no JavaScript reaches all ${PAGE_IDS.length} pages and all ${VIEWS.length} views from the home page (H-LINK)`, async () => {
  // The built site holds exactly the pages its sources call for: none missing, none left over.
  expect([...PAGE_IDS].sort()).toEqual(EXPECTED_PAGE_IDS);
  const seen = new Set();
  const queue = [`${ORIGIN}/`];
  let fetched = 0;
  while (queue.length) {
    const url = queue.shift();
    let res;
    for (let attempt = 0; ; attempt += 1) {
      res = await fetch(url, { headers: { 'user-agent': 'luxel-site-crawler (test)' } });
      fetched += 1;
      // RT-6: page loads take a rate-limit token per address; a crawler waits as told.
      if (res.status !== 429 || attempt > 20) break;
      await new Promise((r) => setTimeout(r, 1000 * Number(res.headers.get('retry-after') ?? 1)));
    }
    expect(res.status, url).toBe(200);
    const path = new URL(res.url).pathname;
    if (seen.has(path)) continue;
    seen.add(path);
    const html = await res.text();
    // A crawler reads hrefs from the markup; it does not run the page's scripts.
    for (const [, href] of html.matchAll(/<a\s[^>]*href="([^"]*)"/g)) {
      const next = new URL(href, res.url);
      if (next.origin === ORIGIN && !seen.has(next.pathname) && !queue.includes(next.href)) queue.push(next.href);
    }
  }
  const reached = new Set([...seen].map((p) => p.replace(/^\/dom\//, '')));
  expect(PAGE_IDS.filter((id) => !reached.has(id))).toEqual([]);
  expect(VIEWS.filter((id) => !reached.has(id))).toEqual([]);
  expect(fetched).toBeGreaterThanOrEqual(VIEWS.length);
});
