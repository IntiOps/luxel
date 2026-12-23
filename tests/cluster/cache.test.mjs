// SEC-CACHE (docs/criteria-phase1e.md), Sprint 8 Step 8: a shared, CDN-like cache (nginx
// proxy_cache, default key: no cookie) in front of the 3-node cluster. Users A (demo, zone norte)
// and B (demo2, zone sur) load the same URLs, alternating:
//   - B never receives A's filled page, state or answer (A's data, CSRF token or view token);
//   - every response that carries data is private and not storable (no-store), never a cache HIT;
//   - manifests use private revalidation and never hit the shared cache;
//   - hashed public files (runtime modules, templates, CSS) are immutable and cached.
// Then, informative, the cache misconfigured on purpose: (1) ignoring Cache-Control and Expires,
// (2) also ignoring Vary and Set-Cookie. What leaks is recorded as it is, and so is which defence
// stops the leaked tokens from being used.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { loginLuxel } from '../../examples/bench/luxel-login.mjs';
import { startCluster, startNginx, waitHealthy } from './infra.mjs';
import { eventRequest } from './wire.mjs';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const SCHEMA = `cache_${randomBytes(3).toString('hex')}`;
const CLUSTER_PORT = Number(process.env.CACHE_CLUSTER_PORT ?? 11_871);
const CACHE_PORT = Number(process.env.CACHE_PORT ?? 11_881);
const ORIGIN = `http://127.0.0.1:${CACHE_PORT}`;
const RESULTS = join(import.meta.dirname, '.results', 'cache.json');
const results = { pages: [], misconfigured: {} };
let cluster;
let cache;
let db;

const PAGES = ['/dom/dashboard', '/dom/transactions', '/dom/secure-transfer', '/dom/agencies', '/dom/cobranza', '/dom/device-panel'];

before(async () => {
  cluster = await startCluster({
    listen: CLUSTER_PORT,
    bridge: true, // nginx, when it runs from its image, reaches this Caddy from another container (infra.mjs)
    env: { DATABASE_URL, LUXEL_PG_SCHEMA: SCHEMA, LUXEL_PG_POOL: '6', LUXEL_VIEW_KEYS: `c:${randomBytes(32).toString('base64')}`, LUXEL_GATEWAY_LOG: '0', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0' },
  });
  db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
});

after(async () => {
  cache?.stop();
  await cluster?.stop();
  await db?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await db?.end();
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(RESULTS, JSON.stringify(results, null, 2));
});

async function withCache(mode) {
  cache?.stop();
  cache = startNginx({ listen: CACHE_PORT, upstreamPort: CLUSTER_PORT, mode });
  await waitHealthy(ORIGIN);
  results.cache = cache.kind;
}

const get = async (path, cookie) => {
  const r = await fetch(`${ORIGIN}${path}`, { headers: cookie ? { Cookie: cookie } : {}, redirect: 'manual' });
  return { status: r.status, cache: r.headers.get('x-cache-status'), cacheControl: r.headers.get('cache-control'), vary: r.headers.get('vary'), body: await r.text(), csrfHeader: r.headers.get('x-luxel-csrf') };
};
const resumeOf = (html) => {
  const m = /id="luxel-resume">(.*?)<\/script>/s.exec(html);
  return m ? JSON.parse(m[1]) : null;
};
/** What only user A's responses contain: A's tokens and A's own data. */
async function markersOfA(cookieA) {
  const dashboard = await get('/dom/dashboard', cookieA);
  const agencies = await get('/dom/agencies', cookieA);
  const r1 = resumeOf(dashboard.body);
  const r2 = resumeOf(agencies.body);
  const income = /data-zone="income"[^>]*>([^<]+)</.exec(dashboard.body)?.[1];
  // demo sees zone norte (odd agency numbers); demo2 sees sur (even).
  return { tokens: [r1.c, r1.t, r2.t], data: [income, 'AG-001'], income };
}
const leaks = (body, a) => [...a.tokens, ...a.data].filter((m) => m && body.includes(m));

test('correct shared cache: B never gets A’s page, state or answer; data responses are never stored; public files are', async () => {
  await withCache('correct');
  const cookieA = await loginLuxel(ORIGIN, { username: 'demo', password: 'luxel-demo' });
  const cookieB = await loginLuxel(ORIGIN, { username: 'demo2', password: 'luxel-demo-2' });
  const a = await markersOfA(cookieA);
  const incomeB = /data-zone="income"[^>]*>([^<]+)</.exec((await get('/dom/dashboard', cookieB)).body)?.[1];
  assert.notEqual(a.income, incomeB, 'the two users have different data (else the test proves nothing)');
  for (let round = 0; round < 2; round += 1) {
    for (const path of [...PAGES, '/_luxel/view/dashboard', '/_luxel/view/agencies']) {
      const ra = await get(path, cookieA);
      const rb = await get(path, cookieB);
      results.pages.push({ round, path, a: { status: ra.status, cache: ra.cache, cacheControl: ra.cacheControl }, b: { status: rb.status, cache: rb.cache, cacheControl: rb.cacheControl }, bGotFromA: leaks(rb.body + (rb.csrfHeader ?? ''), a) });
      assert.equal(rb.status, 200, path);
      assert.deepEqual(leaks(rb.body + (rb.csrfHeader ?? ''), a), [], `${path}: B received something of A`);
      for (const r of [ra, rb]) {
        assert.match(r.cacheControl ?? '', /no-store/, `${path}: a response with data is not storable`);
        assert.notEqual(r.cache, 'HIT', `${path}: never served from the shared cache`);
      }
    }
  }
  // Events (and their deltas): POST, never stored.
  const page = resumeOf((await get('/dom/dashboard', cookieA)).body);
  const event = await fetch(`${ORIGIN}/_luxel/event`, { method: 'POST', ...eventRequest(ORIGIN, cookieA, { version: page.v, token: page.t, csrf: page.c }, 'dashboard', 0, randomBytes(16).toString('base64url'), []) });
  results.event = { status: event.status, cache: event.headers.get('x-cache-status'), cacheControl: event.headers.get('cache-control') };
  assert.equal(event.status, 200);
  assert.match(event.headers.get('cache-control') ?? '', /no-store/);
  assert.notEqual(event.headers.get('x-cache-status'), 'HIT');
  const html = (await get('/dom/dashboard', cookieA)).body;
  // Manifests are private and require revalidation.
  const manifestPath = /data-luxel-manifest="([^"]+)"/.exec(html)[1];
  const manifestFirst = await get(manifestPath);
  const manifestSecond = await get(manifestPath);
  results.manifest = { path: manifestPath, first: manifestFirst.cache, second: manifestSecond.cache, cacheControl: manifestSecond.cacheControl };
  assert.equal(manifestSecond.cacheControl, 'private, no-cache');
  assert.notEqual(manifestSecond.cache, 'HIT', 'a manifest is never served from the shared cache');
  // Hashed public files are immutable and hit the shared cache on the second request.
  const publicFiles = [/src="(\/_luxel\/r\/luxel-core\.[^"]+)"/.exec(html)[1], /src="(\/_luxel\/r\/luxel-poll\.[^"]+)"/.exec(html)[1]];
  results.publicFiles = [];
  for (const path of publicFiles) {
    const first = await get(path);
    const second = await get(path);
    results.publicFiles.push({ path, first: first.cache, second: second.cache, cacheControl: second.cacheControl });
    assert.match(second.cacheControl ?? '', /immutable/);
    assert.equal(second.cache, 'HIT', `${path} is served from the shared cache`);
  }
});

for (const mode of ['ignore-cache-control', 'ignore-all']) {
  test(`informative: a cache misconfigured on purpose (${mode}) — what leaks, and what still stops the leaked tokens`, async () => {
    await withCache(mode);
    // Logging in through the misconfigured cache (the login view's state is a GET): recorded.
    const cookieA = await loginLuxel(ORIGIN, { username: 'demo', password: 'luxel-demo' });
    const loginB = await loginLuxel(ORIGIN, { username: 'demo2', password: 'luxel-demo-2' }).then(
      (cookie) => ({ ok: true, cookie }),
      (error) => ({ ok: false, error: String(error.message).slice(0, 160) }),
    );
    // Cookies are not port-specific: a session started at the cluster also works through the cache.
    const cookieB = loginB.ok ? loginB.cookie : await loginLuxel(`http://127.0.0.1:${CLUSTER_PORT}`, { username: 'demo2', password: 'luxel-demo-2' });
    const a = await markersOfA(cookieA); // A's requests fill the cache first
    const observed = [];
    for (const path of [...PAGES, '/_luxel/view/dashboard']) {
      await get(path, cookieA);
      const rb = await get(path, cookieB);
      observed.push({ path, b: { status: rb.status, cache: rb.cache }, bGotFromA: leaks(rb.body + (rb.csrfHeader ?? ''), a) });
    }
    // If B received A's dashboard, try to use what leaked, as B.
    const leakedPage = await get('/dom/dashboard', cookieB);
    const leaked = resumeOf(leakedPage.body);
    const own = resumeOf((await fetch(`http://127.0.0.1:${CLUSTER_PORT}/dom/dashboard`, { headers: { Cookie: cookieB } }).then((r) => r.text())));
    const attempt = async (csrf, token) => {
      const r = await fetch(`${ORIGIN}/_luxel/event`, { method: 'POST', ...eventRequest(ORIGIN, cookieB, { version: leaked.v, token, csrf }, 'dashboard', 0, randomBytes(16).toString('base64url'), []) });
      return { status: r.status, code: (await r.json()).e ?? null };
    };
    const useOfLeakedTokens = leaked.c === own.c ? 'nothing leaked: B got its own page' : { withLeakedCsrf: await attempt(leaked.c, leaked.t), withOwnCsrfAndLeakedViewToken: await attempt(own.c, leaked.t) };
    results.misconfigured[mode] = { config: cache.config, loginOfBThroughTheCache: loginB.ok ? 'ok' : loginB.error, observed, useOfLeakedTokens };
    // S8-1 (docs/security/CHANGELOG.md): a cache that ignores Cache-Control but honours Vary gets
    // `Vary: Cookie` on every response with data (pages and the view state), so nothing leaks.
    if (mode === 'ignore-cache-control') for (const o of observed) assert.deepEqual(o.bGotFromA, [], `${o.path} leaked although the cache honours Vary`);
    // The defences that do not depend on the cache must hold whatever leaked.
    if (typeof useOfLeakedTokens === 'object') {
      assert.equal(useOfLeakedTokens.withLeakedCsrf.status, 403, 'a leaked CSRF token is refused for another session');
      assert.notEqual(useOfLeakedTokens.withOwnCsrfAndLeakedViewToken.status, 200, 'a leaked view token is refused for another session');
    }
  });
}
