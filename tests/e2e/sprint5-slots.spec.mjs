// Sprint 5, slot projection (docs/criteria-phase1b.md), against one luxel-host serving
// examples/03-luxel (variant /dom: projection "slots"):
//   H-RESUME   from the arrival of the HTML until `mounted`: 0 nodes created or removed, 0 texts
//              rewritten (MutationObserver installed before the page parses); CLS 0;
//   H-NO-DUP   no text of a slot appears in the resume block;
//   SEC-SLOTS  filled pages are no-store + Vary: Cookie and never reused by another user;
//              templates and slot maps carry no user data; hostile data in the store is shown
//              as text (or refused by the grammar, failing closed); no CSP violation;
//   plus: the page reads complete without JavaScript, and an update changes only the slots of
//   the zones it touches.
// Results: tests/e2e/.results/sprint5-slots.json.
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { port } from './ports.mjs';
import { spawnLuxel } from './luxel-host.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const EXAMPLES = join(ROOT, 'examples');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const PORT = port(175);
const ORIGIN = `http://localhost:${PORT}`;
const SCHEMA = `e2e_s5_${Date.now().toString(36)}`;
const RESULTS = join(import.meta.dirname, '.results', 'sprint5-slots.json');
const PAGES = ['/dom/secure-transfer', '/dom/device-panel', '/dom/multi'];
const results = { run: new Date().toISOString(), resume: {}, noDup: {}, security: {} };
let host;
let db;

/** Installed before any page script: records every mutation and CSP violation, and layout shifts. */
const INIT = () => {
  const records = { parsing: true, added: 0, removed: 0, text: 0, attributes: [], violations: [], shifts: 0 };
  window.__s5 = records;
  const observer = new MutationObserver((list) => {
    if (records.parsing) return;
    for (const m of list) {
      if (m.type === 'childList') {
        records.added += m.addedNodes.length;
        records.removed += m.removedNodes.length;
      } else if (m.type === 'characterData') records.text += 1;
      else records.attributes.push(`${m.target.nodeName.toLowerCase()}[${m.attributeName}]`);
    }
  });
  observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  // The parser's own insertions end when the document becomes interactive, before deferred
  // scripts (the runtime) run: from here on, every mutation is the runtime's.
  document.addEventListener('readystatechange', () => {
    if (document.readyState !== 'interactive') return;
    observer.takeRecords();
    records.parsing = false;
  });
  records.stop = () => {
    for (const m of observer.takeRecords()) {
      if (m.type === 'childList') {
        records.added += m.addedNodes.length;
        records.removed += m.removedNodes.length;
      } else if (m.type === 'characterData') records.text += 1;
      else records.attributes.push(`${m.target.nodeName.toLowerCase()}[${m.attributeName}]`);
    }
    observer.disconnect();
  };
  document.addEventListener('securitypolicyviolation', (e) => records.violations.push(`${e.violatedDirective} ${e.blockedURI}`));
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) if (!entry.hadRecentInput) records.shifts += entry.value;
  }).observe({ type: 'layout-shift', buffered: true });
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  host = spawnLuxel(process.execPath, ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'], {
    cwd: EXAMPLES,
    env: {
      ...process.env,
      PORT: String(PORT),
      DATABASE_URL,
      LUXEL_PG_SCHEMA: SCHEMA,
      LUXEL_PG_POOL: '5',
      LUXEL_VIEW_KEYS: `s5:${randomBytes(32).toString('base64')}`,
      LUXEL_GATEWAY_LOG: '0',
      LOGIN_LATENCY_MS: '0',
      TRANSFER_LATENCY_MS: '0',
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 100; i += 1) {
    try {
      if ((await fetch(`${ORIGIN}/healthz`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
});

test.afterAll(async () => {
  host?.kill();
  await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await db.end();
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(RESULTS, JSON.stringify(results, null, 2));
});

async function login(page, user = 'demo', password = 'luxel-demo') {
  await page.goto(`${ORIGIN}/dom/login`);
  await page.locator('input[name=username]').fill(user);
  await page.locator('input[name=password]').fill(password);
  await page.locator('input[name=password]').press('Enter');
  await page.waitForURL(/secure-transfer$/);
}

const mounted = (page, count = 1) =>
  page.waitForFunction((n) => document.querySelectorAll('[data-luxel-context][data-luxel-phase="mounted"]').length === n, count);

/* ── H-RESUME ─────────────────────────────────────────────────────── */

test('H-RESUME: the runtime creates, removes and rewrites nothing until mounted; CLS 0', async ({ browser }) => {
  const context = await browser.newContext();
  await context.addInitScript(INIT);
  const page = await context.newPage();
  await login(page);
  for (const path of [...PAGES, '/dom/login']) {
    if (path === '/dom/login') {
      await context.clearCookies();
    }
    await page.goto(`${ORIGIN}${path}`);
    await mounted(page, path === '/dom/multi' ? 2 : 1);
    const r = await page.evaluate(() => {
      window.__s5.stop();
      const { added, removed, text, attributes, violations, shifts } = window.__s5;
      return { added, removed, text, attributes, violations, shifts };
    });
    results.resume[path] = r;
    expect(r.added, `${path}: nodes created by the runtime`).toBe(0);
    expect(r.removed, `${path}: nodes removed by the runtime`).toBe(0);
    expect(r.text, `${path}: texts rewritten by the runtime`).toBe(0);
    // The only attribute the boot writes is the context's own phase marker (not a view node).
    expect(r.attributes.every((a) => a === 'div[data-luxel-phase]'), `${path}: ${r.attributes.join(', ')}`).toBe(true);
    expect(r.shifts, `${path}: CLS during mount`).toBe(0);
    expect(r.violations, `${path}: CSP violations`).toEqual([]);
  }
  await context.close();
});

test('H-RESUME: the page reads complete without JavaScript (actions need the runtime)', async ({ browser }) => {
  const withJs = await browser.newContext();
  const page = await withJs.newPage();
  await login(page);
  const cookies = await withJs.cookies();
  const noJs = await browser.newContext({ javaScriptEnabled: false });
  await noJs.addCookies(cookies);
  const plain = await noJs.newPage();
  await plain.goto(`${ORIGIN}/dom/secure-transfer`);
  await expect(plain.locator('h1')).toHaveText('Transferencia Segura');
  await expect(plain.locator('[data-zone=balance]')).toHaveText(/\d/);
  await expect(plain.getByLabel('Destinatario')).toBeVisible();
  await plain.goto(`${ORIGIN}/dom/device-panel`);
  await expect(plain.locator('[data-zone=devices] [data-key]')).toHaveCount(30);
  await expect(plain.locator('[data-zone=summary]')).not.toHaveText('');
  await expect(plain.locator('[data-zone=selected]')).not.toHaveText('');
  await withJs.close();
  await noJs.close();
});

test('updates change only the slots of the zones they touch', async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await login(page);
  await page.goto(`${ORIGIN}/dom/device-panel`);
  await mounted(page);
  await page.evaluate(() => {
    window.__touched = new Set();
    new MutationObserver((list) => {
      for (const m of list) {
        const target = m.target.nodeType === 1 ? m.target : m.target.parentElement;
        const zone = target?.closest('[data-zone]');
        window.__touched.add(zone ? `${zone.dataset.zone}${zone.dataset.key ? `#${zone.dataset.key}` : ''}` : `outside:${target?.nodeName}`);
      }
    }).observe(document.querySelector('[data-luxel-context]'), { subtree: true, childList: true, characterData: true, attributes: true });
  });
  await page.locator('[data-zone=devices][data-key=d14]').click();
  await expect(page.locator('[data-zone=devices][data-key=d14]')).toHaveText(/^✓/);
  const touched = await page.evaluate(() => [...window.__touched].sort());
  results.updateTouched = touched;
  // The selection's delta (d01, d14, selected, result) plus the busy state of interactive zones.
  // 2026-12-09 P0.2: The restart item is keyed by device.
  for (const zone of touched) expect(/^(devices(#d\d\d)?|selected|result|restart(#d\d\d)?)$/.test(zone), `unexpected mutation in ${zone}`).toBe(true);
  expect(touched.some((z) => z.startsWith('outside:')), 'mutations outside zones').toBe(false);
  expect(touched).not.toContain('title');
  expect(touched).not.toContain('summary');
  await context.close();
});

/* ── H-NO-DUP ─────────────────────────────────────────────────────── */

test('H-NO-DUP: no slot text appears in the resume block', async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await login(page);
  for (const path of PAGES) {
    await page.goto(`${ORIGIN}${path}`);
    const found = await page.evaluate(() =>
      [...document.querySelectorAll('[data-luxel-context]')].map((ctx) => {
        const block = ctx.querySelector(':scope > script[type="application/json"]');
        const texts = new Set();
        for (const el of ctx.querySelectorAll('[data-s]')) {
          if (el.matches('input')) continue;
          if (el.children.length === 0) texts.add(el.textContent);
          for (const child of el.children) texts.add(child.textContent);
        }
        const strings = [];
        const collect = (v) => (typeof v === 'string' ? strings.push(v) : v && typeof v === 'object' ? Object.values(v).forEach(collect) : null);
        const data = JSON.parse(block.textContent);
        collect(data);
        const slotTexts = [...texts].filter((t) => t.trim() !== '');
        return { view: ctx.dataset.luxelView, slotTexts: slotTexts.length, keys: Object.keys(data), dup: slotTexts.filter((t) => strings.includes(t) || block.textContent.includes(JSON.stringify(t).slice(1, -1))) };
      }),
    );
    results.noDup[path] = found;
    for (const f of found) {
      expect(f.slotTexts, `${f.view}: slots with text`).toBeGreaterThan(0);
      expect(f.dup, `${f.view}: slot texts repeated in the resume block`).toEqual([]);
    }
  }
  await context.close();
});

/* ── SEC-SLOTS ────────────────────────────────────────────────────── */

test('SEC-SLOTS: filled pages are private, never reused by another user; public files carry no user data', async ({ browser }) => {
  const a = await browser.newContext();
  const pageA = await a.newPage();
  await login(pageA);
  const b = await browser.newContext();
  const pageB = await b.newPage();
  await login(pageB, 'demo2', 'luxel-demo-2');
  const cookie = async (ctx) => (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
  const responseA = await fetch(`${ORIGIN}/dom/secure-transfer`, { headers: { cookie: await cookie(a) } });
  const responseB = await fetch(`${ORIGIN}/dom/secure-transfer`, { headers: { cookie: await cookie(b) } });
  const htmlA = await responseA.text();
  const htmlB = await responseB.text();
  for (const r of [responseA, responseB]) {
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('vary')).toMatch(/Cookie/);
    expect(r.headers.get('etag')).toBeNull();
    expect(r.headers.get('last-modified')).toBeNull();
  }
  const resume = (html) => JSON.parse(/id="luxel-resume">([^<]*)</.exec(html)[1]);
  const [ra, rb] = [resume(htmlA), resume(htmlB)];
  expect(ra.c).not.toBe(rb.c);
  expect(ra.t).not.toBe(rb.t);
  // Without a cookie there is no page to reuse: the login, never someone's data.
  const anonymous = await fetch(`${ORIGIN}/dom/secure-transfer`, { redirect: 'manual' });
  expect(anonymous.status).toBe(302);
  expect(await anonymous.text()).toBe('');
  // Public files (template, slot map, manifest) are the same bytes for everyone and contain no
  // user data: no balance, no token, no CSRF token, no device name, no user name.
  const urls = [...htmlA.matchAll(/href="(\/_luxel\/[am]\/[^"]+)"/g)].map((m) => m[1]);
  // The template and the slot map, as the served manifest references them.
  const manifestUrl = urls.find((u) => u.startsWith('/_luxel/m/'));
  const manifest = await (await fetch(`${ORIGIN}${manifestUrl}`)).json();
  const projection = manifest.extensions['projection.slots@1'];
  urls.push(projection.template, projection.map);
  expect(/\.slots\.[0-9a-f]{12}\.json$/.test(projection.map)).toBe(true);
  const balanceA = (/data-zone="balance" data-s="\d+">([^<]+)</.exec(htmlA) ?? [])[1];
  expect(balanceA).toBeTruthy();
  const config = JSON.parse((await import('node:fs')).readFileSync(join(EXAMPLES, '03-luxel', 'luxel.config.json'), 'utf8'));
  const templateUrls = [];
  for (const [name] of Object.entries(config.assets)) if (/\.(html|slots\.json)$/.test(name)) templateUrls.push(name);
  const publicBodies = [];
  for (const url of urls) {
    const one = await (await fetch(`${ORIGIN}${url}`, { headers: { cookie: await cookie(a) } })).text();
    const two = await (await fetch(`${ORIGIN}${url}`, { headers: { cookie: await cookie(b) } })).text();
    expect(one, url).toBe(two);
    publicBodies.push([url, one]);
  }
  const deviceNames = (await db.query(`SELECT name FROM ${SCHEMA}.luxel_devices LIMIT 3`).catch(() => ({ rows: [] }))).rows.map((r) => r.name);
  for (const [url, body] of publicBodies) {
    for (const secret of [ra.c, ra.t, rb.c, rb.t, balanceA, 'Valeria', 'Mateo', 'usr-1001', ...deviceNames]) expect(body.includes(secret), `${url} contains user data`).toBe(false);
  }
  results.security.publicFiles = publicBodies.map(([u]) => u);
  results.security.templatesInConfig = templateUrls.length;
  await a.close();
  await b.close();
});

const HOSTILE_VALID = [
  `"' onmouseover='alert(1)`,
  'javascript:alert(1)',
  '&lt;b&gt;entity&amp; &#x3C;script&#x3E;',
  '{{luxel:runtime}} ]]> 5 < 10 && 3 > 2',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a template-injection payload, on purpose.
  '${constructor.constructor("alert(1)")()}',
  "$' $` $& $$ (String.replace patterns)",
];

test('SEC-SLOTS: hostile data in the store is shown as text, or refused by the grammar (fails closed)', async ({ browser }) => {
  const context = await browser.newContext();
  await context.addInitScript(INIT);
  const page = await context.newPage();
  let dialogs = 0;
  page.on('dialog', async (d) => {
    dialogs += 1;
    await d.dismiss();
  });
  await login(page);
  await page.goto(`${ORIGIN}/dom/device-panel`);
  await mounted(page);
  for (const [i, name] of HOSTILE_VALID.entries()) {
    await db.query(`UPDATE ${SCHEMA}.luxel_devices SET name = $1 WHERE user_id = 'usr-1001' AND device_id = $2`, [name, `d${String(i + 2).padStart(2, '0')}`]);
  }
  await page.goto(`${ORIGIN}/dom/device-panel`);
  await mounted(page);
  for (const [i, name] of HOSTILE_VALID.entries()) {
    await expect(page.locator(`[data-zone=devices][data-key=d${String(i + 2).padStart(2, '0')}]`)).toContainText(name, { useInnerText: false });
  }
  await expect(page.locator('[data-zone=devices] [data-key], [data-zone=devices][data-key]')).toHaveCount(30);
  // Sprint 6: the import map (type="importmap", data pinned by its CSP hash) is not a script.
  expect(await page.locator('img, svg, script:not([type="application/json"]):not([type="importmap"]):not([src])').count()).toBe(0);
  const violations = await page.evaluate(() => window.__s5.violations);
  expect(violations).toEqual([]);
  // Markup is not plain text in VSA. 2026-12-07 (0.2.0, stored text never makes a page 500): the server adapter
  // replaces the WHOLE stored value with U+FFFD (LUXEL-W005) instead of failing the page for every viewer, so the
  // page serves normally; still nothing of the value reaches the document and nothing executes. (Before 0.2.0 the
  // page failed closed with the compiled error state or a 500.)
  await db.query(`UPDATE ${SCHEMA}.luxel_devices SET name = $1 WHERE user_id = 'usr-1001' AND device_id = 'd09'`, ['<img src=x onerror=alert(1)>']);
  const cookieHeader = (await context.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
  const refused = await fetch(`${ORIGIN}/dom/device-panel`, { headers: { cookie: cookieHeader } });
  const body = await refused.text();
  expect(refused.status).toBe(200);
  expect(body).toContain('\uFFFD');
  expect(body).not.toContain('onerror');
  expect(body).not.toContain('<img');
  // (The HOSTILE_VALID rows above legitimately show text such as `javascript:alert(1)` as escaped text.)
  await page.goto(`${ORIGIN}/dom/device-panel`);
  await mounted(page);
  await expect(page.locator('[data-zone=devices][data-key=d09]')).toContainText('\uFFFD', { useInnerText: false });
  await page.goto(`${ORIGIN}/dom/device-panel`).catch(() => {});
  expect(dialogs).toBe(0);
  results.security.hostileValid = HOSTILE_VALID.length;
  results.security.hostileRefusedStatus = refused.status;
  await db.query(`UPDATE ${SCHEMA}.luxel_devices SET name = 'DEV-09' WHERE user_id = 'usr-1001' AND device_id = 'd09'`);
  await context.close();
});
