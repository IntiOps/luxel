// SEC-S10 (Sprint 10, ADR-046): static public views and the short context header.
//   - A static login page is the same bytes for everyone, cacheable as public, and opens no session
//     and sets no cookie before a login succeeds.
//   - Its form, without a session: no Origin, no or wrong Fetch Metadata, no Avt header, a form
//     token that is expired, reused, of another form or build, tampered, or a session view token
//     → refused, with no effect and no session.
//   - No session fixation (a new id after login; the id the request carried stops resolving).
//   - No user enumeration (same answer, similar time, for an unknown user and a wrong password).
//   - The login rate limit per address and per account, and global across 3 nodes with a shared
//     limiter.
//   - The 0.8.0 header (X-Luxel-View) refused on static and on session views.
// Against the template in its older form (tests/fixtures/classic-app: what create-luxel gave until 12.3), its host started in this process so the
// session store can be observed. The 3-node case uses three gateways over one PostgreSQL limiter.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildApp, buildDigest, createGateway, mintFormToken, mintViewToken, parseViewKeys, readHostConfig, sessionBinding, startHost } from '@luxel-framework/gateway';
import { createPgRateLimiter } from '@luxel-framework/postgres';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { CLI, ROOT, classicApp } from '../helpers/template-app.mjs';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const KEYS = `s10:${Buffer.alloc(32, 7).toString('base64')}`;
const EID = () => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');

let app;
let host;
let origin;
let bindings;
let buildOf;
const created = { anonymous: 0, rotate: 0 };

before(async () => {
  process.env.LUXEL_VIEW_KEYS = KEYS;
  process.env.LUXEL_GATEWAY_LOG = '0';
  // Each request below names its own client address (X-Forwarded-For), so the per-address bucket
  // of one case does not spend another's.
  process.env.LUXEL_TRUST_PROXY = '1';
  app = classicApp();
  const configPath = join(app.dir, 'luxel.config.json');
  host = await startHost(configPath, 0);
  origin = `http://127.0.0.1:${host.port}`;
  bindings = await import(pathToFileURL(join(app.dir, 'server', 'bindings.mjs')).href);
  const store = bindings.sessionStore;
  const createAnonymous = store.createAnonymous.bind(store);
  const rotate = store.rotate.bind(store);
  store.createAnonymous = (...a) => {
    created.anonymous++;
    return createAnonymous(...a);
  };
  store.rotate = (...a) => {
    created.rotate++;
    return rotate(...a);
  };
  const { config, dir } = readHostConfig(configPath);
  const built = buildApp(config, dir);
  // Sprint 11 (ADR-048): the host's build id is the manifest hash and the build digest.
  buildOf = (viewId) => `${/\.([0-9a-f]{12})\.json$/.exec(built.manifests.get(viewId)?.url ?? '')?.[1]}.${buildDigest(dir).slice(0, 16)}`;
});

after(async () => {
  await host?.close();
  app?.remove();
});

let address = 0;
const nextAddress = () => `203.0.113.${(address++ % 250) + 1}`;

/** A fresh form token from the gateway (as the runtime asks for one). */
async function formToken(headers = {}) {
  const res = await fetch(`${origin}/_luxel/view/login`, { headers: { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', 'X-Forwarded-For': nextAddress(), ...headers } });
  assert.equal(res.status, 200);
  return { res, state: await res.json() };
}

/** POST /_luxel/event for the login form. `headers` values of null are removed. */
async function sendLogin({ token, username = 'demo', password = 'demo-password', headers = {}, path = '/_luxel/event', view = 'login' } = {}) {
  const base = { Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', 'Content-Type': 'application/json', 'X-Forwarded-For': nextAddress(), ...(token ? { Avt: token } : {}) };
  for (const [k, v] of Object.entries(headers)) {
    if (v === null) delete base[k];
    else base[k] = v;
  }
  // Sprint 11 (VSA 0.9, ADR-050; encoding only): the login is a read event, which carries no event id.
  const res = await fetch(`${origin}${path}`, { method: 'POST', headers: base, body: JSON.stringify([PROTOCOL_VERSION, view, 0, 0, [username, password]]) });
  const text = await res.text();
  return { status: res.status, body: text, json: text ? JSON.parse(text) : null, cookies: res.headers.getSetCookie() };
}

const results = {};
async function refused(name, run, expect) {
  const before = { ...created };
  const answer = await run();
  results[name] = { status: answer.status, code: answer.json?.e };
  assert.equal(answer.status, expect.status, `${name}: status`);
  if (expect.code) assert.equal(answer.json?.e, expect.code, `${name}: code`);
  assert.deepEqual(answer.cookies, [], `${name}: no cookie`);
  assert.deepEqual(created, before, `${name}: no session created`);
}

test('H-PUBLIC-STATIC: the login page is static: same bytes for everyone, public cache, no cookie, no session', async () => {
  const before = { ...created };
  const a = await fetch(`${origin}/dom/login`);
  const b = await fetch(`${origin}/dom/login`, { headers: { Cookie: '__Host-luxel_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } });
  const [bodyA, bodyB] = [await a.text(), await b.text()];
  assert.equal(a.status, 200);
  assert.equal(bodyA, bodyB, 'the same bytes with and without a cookie');
  assert.equal(a.headers.get('cache-control'), 'public, no-cache');
  assert.ok(a.headers.get('etag'));
  assert.equal(a.headers.get('set-cookie'), null);
  assert.doesNotMatch(a.headers.get('vary') ?? '', /cookie/i, 'not varied by cookie');
  assert.match(a.headers.get('content-security-policy') ?? '', /require-trusted-types-for 'script'/);
  assert.match(bodyA, /"c":""/, 'no CSRF token in the page');
  assert.doesNotMatch(bodyA, /"t":"(v2|f1)\./, 'no usable token in the page');
  const revalidated = await fetch(`${origin}/dom/login`, { headers: { 'If-None-Match': a.headers.get('etag') } });
  assert.equal(revalidated.status, 304);
  // The form token: fresh each time, no cookie, no CSRF header, never stored by a cache.
  const first = await formToken();
  const second = await formToken();
  assert.match(first.state.viewToken, /^f1\./);
  assert.notEqual(first.state.viewToken, second.state.viewToken);
  assert.equal(first.res.headers.get('set-cookie'), null);
  assert.equal(first.res.headers.get('x-luxel-csrf'), null);
  assert.match(first.res.headers.get('cache-control') ?? '', /no-store/);
  assert.deepEqual(created, before, 'no session opened by the page, the token or a revalidation');
});

test('SEC-S10: no session fixation: a new id after login, and the id the request carried stops working', async () => {
  const login = async (cookie) => sendLogin({ token: (await formToken()).state.viewToken, headers: cookie ? { Cookie: cookie } : {} });
  const before = { ...created };
  const first = await login();
  assert.equal(first.status, 200, first.body);
  assert.equal(first.cookies.length, 1);
  assert.match(first.cookies[0], /^__Host-luxel_session=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Strict$/);
  assert.equal(created.anonymous, before.anonymous, 'no anonymous session at any point');
  assert.equal(created.rotate, before.rotate + 1, 'one session, opened on success');
  const cookieA = first.cookies[0].split(';')[0];
  const state = await fetch(`${origin}/_luxel/view/contacts`, { headers: { Cookie: cookieA } });
  assert.equal(state.status, 200);
  // Signing in again while carrying A: a new id; A is dropped.
  const second = await login(cookieA);
  assert.equal(second.status, 200);
  const cookieB = second.cookies[0].split(';')[0];
  assert.notEqual(cookieB, cookieA);
  assert.equal((await fetch(`${origin}/_luxel/view/contacts`, { headers: { Cookie: cookieA } })).status, 401, 'the carried id no longer resolves');
  assert.equal((await fetch(`${origin}/_luxel/view/contacts`, { headers: { Cookie: cookieB } })).status, 200);
  // An id the attacker made up (planted cookie) is never adopted.
  const planted = `__Host-luxel_session=${'P'.repeat(43)}`;
  const third = await login(planted);
  assert.equal(third.status, 200);
  assert.notEqual(third.cookies[0].split(';')[0], planted);
  // The old header is refused on a session view too.
  const page = await (await fetch(`${origin}/_luxel/view/contacts`, { headers: { Cookie: cookieB } })).json();
  const csrf = (await fetch(`${origin}/_luxel/view/contacts`, { headers: { Cookie: cookieB } })).headers.get('x-luxel-csrf');
  const old = await fetch(`${origin}/_luxel/event`, { method: 'POST', headers: { Origin: origin, Cookie: cookieB, 'X-CSRF-Token': csrf, 'X-Luxel-View': page.viewToken, 'Content-Type': 'application/json' }, body: JSON.stringify([PROTOCOL_VERSION, 'contacts', 1, EID(), page.stateVersion, []]) });
  assert.equal(old.status, 400);
  assert.equal((await old.json()).e, 'INCOMPATIBLE');
  results.fixation = { newIdAfterLogin: true, carriedIdDropped: true, plantedIdIgnored: true };
});

test('SEC-S10: no user enumeration: the same answer and a similar time for an unknown user and a wrong password', async () => {
  const attempt = async (username) => {
    const token = (await formToken()).state.viewToken;
    const started = performance.now();
    const answer = await sendLogin({ token, username, password: 'not-the-password' });
    return { ms: performance.now() - started, status: answer.status, body: answer.body, cookies: answer.cookies };
  };
  const known = [];
  const unknown = [];
  // Alternate, 7 each: the account bucket of "demo" allows 10 and the fixation case used 3.
  for (let i = 0; i < 7; i++) {
    known.push(await attempt('demo'));
    unknown.push(await attempt(`nobody-${i}`));
  }
  for (const a of [...known, ...unknown]) {
    assert.equal(a.status, 400);
    assert.deepEqual(a.cookies, []);
  }
  assert.equal(new Set([...known, ...unknown].map((a) => a.body)).size, 1, 'byte-identical answers');
  const median = (list) => list.map((a) => a.ms).sort((x, y) => x - y)[Math.floor(list.length / 2)];
  const [k, u] = [median(known), median(unknown)];
  results.enumeration = { knownMedianMs: Math.round(k * 10) / 10, unknownMedianMs: Math.round(u * 10) / 10, body: known[0].body };
  // Similar: both run scrypt once. Allowed gap: 25 % of the slower, at least 15 ms (scheduler noise).
  assert.ok(Math.abs(k - u) <= Math.max(15, 0.25 * Math.max(k, u)), `medians ${k.toFixed(1)} vs ${u.toFixed(1)} ms`);
});

test('SEC-S10: the static form without a session refuses every malformed or replayed request', async () => {
  const fresh = async () => (await formToken()).state.viewToken;
  await refused('no Origin', async () => sendLogin({ token: await fresh(), headers: { Origin: null } }), { status: 403, code: 'FORBIDDEN' });
  await refused('Origin of another site', async () => sendLogin({ token: await fresh(), headers: { Origin: 'https://evil.example' } }), { status: 403, code: 'FORBIDDEN' });
  await refused('no Fetch Metadata', async () => sendLogin({ token: await fresh(), headers: { 'Sec-Fetch-Site': null, 'Sec-Fetch-Mode': null, 'Sec-Fetch-Dest': null } }), { status: 403, code: 'FORBIDDEN' });
  await refused('Fetch Metadata cross-site', async () => sendLogin({ token: await fresh(), headers: { 'Sec-Fetch-Site': 'cross-site' } }), { status: 403, code: 'FORBIDDEN' });
  await refused('Fetch Metadata navigate (a form post)', async () => sendLogin({ token: await fresh(), headers: { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' } }), { status: 403, code: 'FORBIDDEN' });
  await refused('no Avt header (the custom header)', async () => sendLogin({}), { status: 400, code: 'VALIDATION' });
  await refused('a text/plain body (a simple request)', async () => sendLogin({ token: await fresh(), headers: { 'Content-Type': 'text/plain' } }), { status: 415, code: 'VALIDATION' });
  const keys = parseViewKeys(KEYS);
  const nonce = Buffer.alloc(16, 1).toString('base64url');
  const expired = mintFormToken(keys, { viewId: 'login', buildId: buildOf('login'), nonce, issuedAt: Date.now() - 600_000, expiresAt: Date.now() - 1_000 });
  await refused('an expired token', async () => sendLogin({ token: expired }), { status: 401, code: 'TOKEN_EXPIRED' });
  const otherForm = mintFormToken(keys, { viewId: 'contacts', buildId: buildOf('contacts'), nonce, issuedAt: Date.now(), expiresAt: Date.now() + 60_000 });
  await refused("another form's token", async () => sendLogin({ token: otherForm }), { status: 403, code: 'TOKEN_INVALID' });
  const otherBuild = mintFormToken(keys, { viewId: 'login', buildId: 'aaaaaaaaaaaa', nonce, issuedAt: Date.now(), expiresAt: Date.now() + 60_000 });
  await refused("another build's token", async () => sendLogin({ token: otherBuild }), { status: 403, code: 'TOKEN_INVALID' });
  const otherKey = mintFormToken(parseViewKeys(`s10:${Buffer.alloc(32, 9).toString('base64')}`), { viewId: 'login', buildId: buildOf('login'), nonce, issuedAt: Date.now(), expiresAt: Date.now() + 60_000 });
  await refused('a token signed with another key', async () => sendLogin({ token: otherKey }), { status: 403, code: 'TOKEN_INVALID' });
  const good = await fresh();
  const parts = good.split('.');
  const flip = (s) => (s[0] === 'A' ? `B${s.slice(1)}` : `A${s.slice(1)}`);
  await refused('a tampered MAC', async () => sendLogin({ token: [...parts.slice(0, 5), flip(parts[5])].join('.') }), { status: 403, code: 'TOKEN_INVALID' });
  await refused('a tampered nonce', async () => sendLogin({ token: [parts[0], parts[1], flip(parts[2]), ...parts.slice(3)].join('.') }), { status: 403, code: 'TOKEN_INVALID' });
  await refused('a tampered expiry', async () => sendLogin({ token: [...parts.slice(0, 4), 'zzzzzz', parts[5]].join('.') }), { status: 403, code: 'TOKEN_INVALID' });
  const sessionToken = mintViewToken(keys, { viewId: 'login', buildId: buildOf('login'), sessionBinding: sessionBinding('x'), issuedAt: Date.now(), expiresAt: Date.now() + 60_000 });
  await refused('a session view token (v2)', async () => sendLogin({ token: sessionToken }), { status: 403, code: 'TOKEN_INVALID' });
  await refused('the placeholder token of the page', async () => sendLogin({ token: 'luxel-static-page' }), { status: 403, code: 'TOKEN_INVALID' });
  await refused('the 0.8.0 header (X-Luxel-View)', async () => sendLogin({ headers: { 'X-Luxel-View': await fresh() } }), { status: 400, code: 'INCOMPATIBLE' });
  await refused('the 0.8.0 header beside a valid Avt', async () => sendLogin({ token: await fresh(), headers: { 'X-Luxel-View': 'v2.k.a.b.cccccccccccccccccccccc' } }), { status: 400, code: 'INCOMPATIBLE' });
  await refused('a token in the URL', async () => sendLogin({ path: `/_luxel/event?token=${encodeURIComponent(await fresh())}` }), { status: 400, code: 'VALIDATION' });
  // Single use: a wrong password spends the token; using it again is refused before the handler.
  const once = await fresh();
  await refused('first use (wrong password)', async () => sendLogin({ token: once, username: 'mallory', password: 'nope' }), { status: 400, code: 'VALIDATION' });
  await refused('the same token again (reused)', async () => sendLogin({ token: once, username: 'mallory' }), { status: 403, code: 'TOKEN_INVALID' });
  // A preflight from another origin is never granted (Avt is not CORS-safelisted).
  const preflight = await fetch(`${origin}/_luxel/event`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'avt,content-type' } });
  assert.equal(preflight.headers.get('access-control-allow-origin'), null);
  assert.equal(preflight.headers.get('access-control-allow-headers'), null);
});

test('SEC-S10: the login rate limit, per address and per account', async () => {
  const tryLogin = async (username, addr) => sendLogin({ token: (await formToken()).state.viewToken, username, password: 'wrong', headers: { 'X-Forwarded-For': addr } });
  // One account from 11 addresses: the 11th is refused.
  const perAccount = [];
  for (let i = 0; i < 11; i++) perAccount.push((await tryLogin('victim', `198.51.100.${i + 1}`)).status);
  assert.deepEqual(perAccount.slice(0, 10), Array(10).fill(400));
  assert.equal(perAccount[10], 429);
  // One address, 11 accounts: the 11th is refused.
  const perAddress = [];
  for (let i = 0; i < 11; i++) perAddress.push((await tryLogin(`user-${i}`, '192.0.2.77')).status);
  assert.deepEqual(perAddress.slice(0, 10), Array(10).fill(400));
  assert.equal(perAddress[10], 429);
  results.rateLimit = { perAccount, perAddress };
});

test('SEC-S10: the login limit is global across 3 nodes with a shared limiter (PostgreSQL)', async () => {
  const schema = `s10_${process.pid}`;
  const admin = new pg.Client({ connectionString: DATABASE_URL });
  await admin.connect();
  await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE; CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 4, options: `-c search_path=${schema}` });
  const keys = parseViewKeys(KEYS);
  const shared = createPgRateLimiter({ pool, capacity: 6, refillPerSecond: 0.001, table: 'login_bucket' });
  const adapter = { viewId: 'login', public: true, load: async () => ({ stateVersion: 0, zones: {} }), handleEvent: async () => ({ ok: false, code: 'VALIDATION', message: 'Wrong username or password.', recovery: 'none' }) };
  const manifest = JSON.parse((await import('node:fs')).readFileSync(join(app.dir, 'manifests', 'login.json'), 'utf8'));
  const nodes = [];
  try {
    for (let n = 0; n < 3; n++) {
      const gateway = createGateway({
        views: [adapter],
        manifests: (id) => (id === 'login' ? manifest : undefined),
        resolveSession: () => null,
        viewKeys: keys,
        staticViews: (id) => (id === 'login' ? { identity: 'username' } : undefined),
        publicRateLimiter: shared,
        logger: () => {},
      });
      const server = createServer((req, res) => gateway.handle(req, res) || res.writeHead(404).end());
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      nodes.push(server);
    }
    const statuses = [];
    for (let i = 0; i < 12; i++) {
      const port = nodes[i % 3].address().port;
      const o = `http://127.0.0.1:${port}`;
      const state = await (await fetch(`${o}/_luxel/view/login`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).json();
      const res = await fetch(`${o}/_luxel/event`, { method: 'POST', headers: { Origin: o, Host: `127.0.0.1:${port}`, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json', Avt: state.viewToken }, body: JSON.stringify([PROTOCOL_VERSION, 'login', 0, 0, ['victim', 'x']]) }); // Sprint 11 (VSA 0.9; encoding only): a read, no event id
      statuses.push(res.status);
    }
    const accepted = statuses.filter((s) => s === 400).length;
    results.globalLimit = { nodes: 3, capacity: 6, attempts: 12, accepted, refused: statuses.filter((s) => s === 429).length };
    assert.equal(accepted, 6, `accepted ${accepted} of 12 across 3 nodes (capacity 6): ${statuses.join(',')}`);
  } finally {
    for (const s of nodes) s.close();
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  }
});

test('SEC-S10: luxel dev shows compiler errors escaped, under a closed CSP', async () => {
  const { startDev } = await import(join(ROOT, 'packages', 'cli', 'dist', 'src', 'dev.js'));
  const dev = classicApp({ build: false });
  const server = await startDev({ root: dev.dir, port: 0, log: () => {} });
  try {
    const view = join(dev.dir, 'src', 'views', 'login.view.tsx');
    const failed = server.nextBuild();
    // Hostile text in the source line and in the message: markup, a script, an attribute breakout.
    writeFileSync(view, readFileSync(view, 'utf8').replace('<Text id="title" as="h1">Sign in</Text>', `<Text id="title" as="h1" onClick={() => '</pre><script>alert(1)</script><img src=x onerror="alert(2)">'}>Sign in</Text>`));
    assert.equal(await failed, false);
    const res = await fetch(`http://127.0.0.1:${server.port}/dom/login`);
    const html = await res.text();
    assert.equal(res.status, 500);
    assert.match(html, /LUXEL-E001/);
    const body = html.replace(/<script src="\/_luxel\/dev\/reload\.js" integrity="sha256-[^"]+"><\/script><\/body>/, '</body>');
    assert.doesNotMatch(body, /<script|<img|<\/pre><script/i, 'no markup from the source reaches the page');
    assert.match(body, /&lt;\/pre&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;&lt;img src=x onerror=&quot;alert\(2\)&quot;&gt;/);
    const csp = res.headers.get('content-security-policy') ?? '';
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'sha256-[^']+'(;|$)/, 'only the reload script');
    assert.match(csp, /require-trusted-types-for 'script'/);
    results.devErrors = { status: res.status, escaped: true, csp };
  } finally {
    await server.close();
    dev.remove();
  }
});

test('SEC-S10: luxel dev refuses to start with LUXEL_ENV=production', () => {
  const run = spawnSync(process.execPath, [CLI, 'dev', '--port', '0'], { cwd: app.dir, encoding: 'utf8', env: { ...process.env, LUXEL_ENV: 'production' }, timeout: 20_000 });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /luxel dev: refused: LUXEL_ENV=production/);
  assert.doesNotMatch(run.stdout, /serving/);
  results.devInProduction = { exit: run.status, stderr: run.stderr.trim() };
});

after(async () => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const dir = join(import.meta.dirname, '.results');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'sprint10.json'), `${JSON.stringify(results, null, 2)}\n`);
});
