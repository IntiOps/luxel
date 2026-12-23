// ADR-071, on the network: a read that the page gives up is cancelled, in every engine.
//
// The transport gives fetch one signal made of two: the caller's (a newer read, a write, the context
// unmounting) and the request's timeout. In WebKit a signal made with AbortSignal.any() that nothing else holds
// and nobody listens to can be collected while the request is pending, and its abort is then lost: the request
// stays open until the server answers. The page paints nothing wrong (the answer is discarded), so the only
// place to see it is the network. This spec therefore puts a small proxy between the browser and the host: a
// held request never reaches the host, and the proxy records when the browser closed it.
//
//   superseded   REPEAT reads, each superseded by a newer one while it is held: every one is closed by the browser
//   timeout      held reads that nothing supersedes: each is closed by the browser when the transport's timeout
//                (15 s) passes, and the page reports a network error
//
// The loss is probabilistic, hence the repetition. Runs in Chromium with the E2E suite and in Firefox and WebKit
// with playwright.engines.config.mjs (WebKit behind the TLS front of tls-front.mjs, as every spec that signs in).
//
// The WebKit front offers HTTP/1.1 only. Playwright's WebKit on Linux does not reset an HTTP/2 stream when a
// fetch is aborted, whatever signal the page gave it (measured with a page without Luxel: 0 of 8 aborts with the
// controller's own signal reach a held request over HTTP/2; 15 of 15 over HTTP/1.1). That is the engine's
// network layer on Linux, not this defect, and over HTTP/2 there this spec could observe nothing.
import { randomBytes } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { spawnLuxel } from './luxel-host.mjs';
import { port } from './ports.mjs';
import { originFor } from './tls-front.mjs';

const EXAMPLES = join(import.meta.dirname, '..', '..', 'examples');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const SCHEMA = `e2e_cancel_${randomBytes(3).toString('hex')}`;
const PORT = port(176);
const PROXY_PORT = port(177);
const REPEAT = Number(process.env.LUXEL_E2E_CANCEL_REPEAT ?? 24);
const TIMEOUT_PAGES = 4;
/** The runtime's request timeout (packages/runtime/src/transport/http.ts, DEFAULT_TIMEOUT_MS). */
const TRANSPORT_TIMEOUT_MS = 15_000;
let ORIGIN;
let front;
let host;
let proxy;
let db;

/** The requests the proxy holds: { heldAt, closedAt } (closedAt: when the browser closed it; null while open). */
const held = [];
let holdNext = false;
const hold = () => {
  holdNext = true;
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browserName }) => {
  db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  host = spawnLuxel(process.execPath, ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'], {
    cwd: EXAMPLES,
    env: { ...process.env, PORT: String(PORT), DATABASE_URL, LUXEL_PG_SCHEMA: SCHEMA, LUXEL_PG_POOL: '5', LUXEL_VIEW_KEYS: `cancel:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 100; i += 1) {
    try {
      if ((await fetch(`http://127.0.0.1:${PORT}/healthz`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  // Every request goes to the host as it came, except an event request while `holdNext` is set: that one is
  // kept open and never forwarded. Its response closing before the proxy ended it means the browser closed it.
  proxy = createServer((req, res) => {
    if (holdNext && req.method === 'POST' && new URL(req.url, 'http://x').pathname === '/_luxel/event') {
      holdNext = false;
      const entry = { heldAt: Date.now(), closedAt: null, res };
      held.push(entry);
      req.resume();
      res.on('close', () => {
        if (!res.writableEnded) entry.closedAt = Date.now();
      });
      return;
    }
    const upstream = httpRequest({ host: '127.0.0.1', port: PORT, method: req.method, path: req.url, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    upstream.on('error', () => res.destroy());
    req.pipe(upstream);
  });
  await new Promise((done) => proxy.listen(PROXY_PORT, done));
  front = await originFor(browserName, PROXY_PORT, port(178), 'h1');
  ORIGIN = front.origin;
});

test.afterAll(async () => {
  for (const entry of held) entry.res.destroy();
  front?.stop();
  proxy?.closeAllConnections();
  proxy?.close();
  host?.kill();
  await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await db.end();
});

/** A signed-in page on the agencies table. */
async function agencies(browser) {
  const context = await browser.newContext({ ...front.contextOptions });
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/dom/login`);
  await page.locator('input[name=username]').fill('demo');
  await page.locator('input[name=password]').fill('luxel-demo');
  await page.locator('input[name=password]').press('Enter');
  await page.waitForURL(/secure-transfer$/);
  await page.goto(`${ORIGIN}/dom/agencies`);
  await expect(page.locator('[data-luxel-context]').first()).toHaveAttribute('data-luxel-phase', 'mounted');
  return {
    context,
    page,
    summary: page.locator('[data-zone="summary"]'),
    pages: page.locator('.pager'),
    pager: (label) => page.locator('.pager button', { hasText: label }),
  };
}

/** Waits until the browser closed the held request, at most `ms`. */
async function closed(entry, ms) {
  const until = Date.now() + ms;
  while (entry.closedAt === null && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
  return entry.closedAt !== null;
}

test('ADR-071 on the network: every superseded read is cancelled by the browser', async ({ browser }) => {
  test.setTimeout(240_000);
  const { context, summary, pager } = await agencies(browser);
  await expect(summary).toHaveText('32 agencias · página 1 de 4');
  const first = held.length;
  let current = 1;
  let cancelled = 0;
  for (let i = 0; i < REPEAT; i += 1) {
    const older = (current % 4) + 1;
    const newer = (older % 4) + 1;
    hold();
    await pager(String(older)).click();
    await expect.poll(() => held.length, 'the older read is held').toBe(first + i + 1);
    // A change of mind: the newer read is sent at once and shown; the older one is given up.
    await pager(String(newer)).click();
    await expect(summary).toHaveText(`32 agencias · página ${newer} de 4`);
    if (await closed(held[first + i], 3000)) cancelled += 1;
    current = newer;
  }
  expect(cancelled, `superseded reads cancelled on the network, of ${REPEAT}`).toBe(REPEAT);
  await context.close();
});

test("ADR-071 on the network: a read nobody answers is cancelled by the transport's timeout, and the page says so", async ({ browser }) => {
  test.setTimeout(240_000);
  const first = held.length;
  const opened = [];
  for (let i = 0; i < TIMEOUT_PAGES; i += 1) {
    const view = await agencies(browser);
    hold();
    await view.pager('2').click();
    await expect.poll(() => held.length, 'the read is held').toBe(first + i + 1);
    await expect(view.pages).toHaveAttribute('aria-busy', 'true');
    opened.push(view);
  }
  let cancelled = 0;
  for (let i = 0; i < TIMEOUT_PAGES; i += 1) {
    const entry = held[first + i];
    if (!(await closed(entry, Math.max(0, entry.heldAt + TRANSPORT_TIMEOUT_MS + 6000 - Date.now())))) continue;
    cancelled += 1;
    const after = entry.closedAt - entry.heldAt;
    expect(after, 'closed when the timeout passed, not before').toBeGreaterThan(TRANSPORT_TIMEOUT_MS - 1500);
  }
  expect(cancelled, `timed-out reads cancelled on the network, of ${TIMEOUT_PAGES}`).toBe(TIMEOUT_PAGES);
  // The page reports a network error, the collection is no longer busy and the page shown is unchanged.
  for (const view of opened) {
    await expect(view.page.locator('[data-zone="result"] [role="alert"]')).toHaveCount(1);
    await expect(view.pages).toHaveAttribute('aria-busy', 'false');
    await expect(view.summary).toHaveText('32 agencias · página 1 de 4');
    await view.context.close();
  }
});
