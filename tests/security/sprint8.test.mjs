// H-STREAM-SAFE (docs/criteria-phase1e.md), Sprint 8 Step 2: the early send of filled pages does
// not weaken security.
//   - headers and CSP: the same with and without early send, page by page;
//   - before the data query only public bytes leave: the early part is byte-identical for two users
//     and carries no token and no data;
//   - a failure after the first byte ends the page with the view's compiled, generic error state:
//     no detail reaches the browser (no SQL, no stack), no resume block, no runtime; it is logged;
//   - without a valid session not one byte of the view's template is sent (a redirect, empty).
// CLS and the screenshots at first paint and at the end are in tests/e2e/sprint8.spec.mjs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { loginLuxel } from '../../examples/bench/luxel-login.mjs';

const EXAMPLES = join(import.meta.dirname, '..', '..', 'examples');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const SCHEMA = `s8sec_${randomBytes(3).toString('hex')}`;
const BASE = 9600 + Math.floor(Math.random() * 80);
const STREAM = BASE;
const PLAIN = BASE + 100;
const SLOW = BASE + 200;
const KEYS = `s8:${randomBytes(32).toString('base64')}`;
const RESULTS = join(import.meta.dirname, '.results', 'sprint8.json');
const results = {};
const hosts = [];
const logs = { [STREAM]: '', [PLAIN]: '', [SLOW]: '' };
let db;

function startHost(port, env) {
  const child = spawn(process.execPath, ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'], {
    cwd: EXAMPLES,
    env: { ...process.env, PORT: String(port), DATABASE_URL, LUXEL_PG_SCHEMA: SCHEMA, LUXEL_PG_POOL: '4', LUXEL_VIEW_KEYS: KEYS, LUXEL_GATEWAY_LOG: '0', LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0', ...env },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderr.on('data', (chunk) => {
    logs[port] += chunk;
  });
  hosts.push(child);
}
async function healthy(port) {
  for (let i = 0; i < 150; i += 1) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/healthz`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`host :${port} did not start`);
}

before(async () => {
  db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  startHost(STREAM, { LUXEL_STREAM: '1' });
  await healthy(STREAM); // the first host migrates and seeds the schema
  startHost(PLAIN, { LUXEL_STREAM: '0' });
  startHost(SLOW, { LUXEL_STREAM: '1', LUXEL_DATA_LATENCY_MS: '400' });
  await healthy(PLAIN);
  await healthy(SLOW);
});

after(async () => {
  for (const h of hosts) h.kill();
  await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await db.end();
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(RESULTS, JSON.stringify(results, null, 2));
});

/** A raw GET (identity encoding): status, headers, each body chunk with its arrival time. */
function raw(port, path, cookie) {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const chunks = [];
    http
      .get({ host: '127.0.0.1', port, path, headers: cookie ? { Cookie: cookie } : {} }, (res) => {
        res.on('data', (c) => chunks.push({ at: performance.now() - t0, text: c.toString('utf8') }));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, chunks, body: chunks.map((c) => c.text).join('') }));
      })
      .on('error', reject);
  });
}

const FRAMING = new Set(['date', 'content-length', 'transfer-encoding', 'connection', 'keep-alive']);
const securityHeaders = (headers) => Object.fromEntries(Object.entries(headers).filter(([k]) => !FRAMING.has(k) && k !== 'set-cookie').sort(([a], [b]) => (a < b ? -1 : 1)));

test('headers and CSP are the same with and without early send, page by page', async () => {
  // Single-node hosts keep sessions in memory: one login per host.
  const cookieStream = await loginLuxel(`http://127.0.0.1:${STREAM}`);
  const cookiePlain = await loginLuxel(`http://127.0.0.1:${PLAIN}`);
  const compared = [];
  for (const path of ['/dom/secure-transfer', '/dom/device-panel', '/dom/guide', '/dom/agencies', '/dom/cobranza', '/dom/cobranza-en', '/dom/dashboard', '/dom/transactions', '/dom/multi', '/dom/login']) {
    const streamed = await raw(STREAM, path, path === '/dom/login' ? undefined : cookieStream);
    const plain = await raw(PLAIN, path, path === '/dom/login' ? undefined : cookiePlain);
    assert.equal(streamed.status, 200, path);
    assert.equal(plain.status, 200, path);
    assert.deepEqual(securityHeaders(streamed.headers), securityHeaders(plain.headers), `${path}: headers differ`);
    assert.ok(streamed.headers['content-security-policy'], `${path}: has a CSP`);
    compared.push({ path, framing: { streamed: streamed.headers['transfer-encoding'] ?? 'length', plain: plain.headers['content-length'] ? 'length' : 'chunked' } });
  }
  results.headers = { pages: compared, ignored: [...FRAMING, 'set-cookie (a new anonymous session id on /dom/login)'] };
});

test('before the data query only public bytes leave: the early part is the same for two users and carries no token', async () => {
  const origin = `http://127.0.0.1:${SLOW}`;
  const a = await loginLuxel(origin, { username: 'demo', password: 'luxel-demo' });
  const b = await loginLuxel(origin, { username: 'demo2', password: 'luxel-demo-2' });
  const checked = [];
  for (const path of ['/dom/dashboard', '/dom/transactions', '/dom/agencies', '/dom/secure-transfer']) {
    const ra = await raw(SLOW, path, a);
    const rb = await raw(SLOW, path, b);
    // With a 400 ms read, the first chunk leaves well before the data (the early part).
    assert.ok(ra.chunks.length >= 2 && ra.chunks[1].at - ra.chunks[0].at > 200, `${path}: the early part left before the data (${ra.chunks.map((c) => Math.round(c.at)).join(', ')} ms)`);
    assert.equal(ra.chunks[0].text, rb.chunks[0].text, `${path}: the early part is the same for both users`);
    const resumeA = JSON.parse(/id="luxel-resume">(.*?)<\/script>/s.exec(ra.body)[1]);
    for (const secret of [resumeA.t, resumeA.c]) assert.ok(!ra.chunks[0].text.includes(secret), `${path}: no token in the early part`);
    assert.ok(!ra.chunks[0].text.includes('luxel-resume'), `${path}: no resume block in the early part`);
    checked.push({ path, earlyBytes: Buffer.byteLength(ra.chunks[0].text), firstChunkMs: Math.round(ra.chunks[0].at), restMs: Math.round(ra.chunks[1].at) });
  }
  results.earlyPart = checked;
});

test('a failure after the first byte: the compiled generic error state, no detail, no resume block, no runtime; logged on the server', async () => {
  const cookie = await loginLuxel(`http://127.0.0.1:${STREAM}`);
  await db.query(`ALTER TABLE ${SCHEMA}.luxel_ledger RENAME TO luxel_ledger_gone`);
  let page;
  try {
    page = await raw(STREAM, '/dom/dashboard', cookie);
  } finally {
    await db.query(`ALTER TABLE ${SCHEMA}.luxel_ledger_gone RENAME TO luxel_ledger`);
  }
  assert.equal(page.status, 200, 'the status was sent with the first byte');
  assert.match(page.body, /<p role="alert"[^>]*>Ocurrió un error inesperado\. Vuelve a cargar la página\.<\/p>/, 'the view’s compiled error message');
  assert.ok(!/luxel_ledger|does not exist|relation|stack|Error:/.test(page.body), 'no detail of the failure');
  assert.ok(!page.body.includes('luxel-resume'), 'no resume block');
  assert.ok(!/<script\b[^>]*src=/.test(page.body), 'no runtime');
  assert.match(page.body, /<\/html>\s*$/, 'a complete document');
  await new Promise((r) => setTimeout(r, 100));
  assert.match(logs[STREAM], /"msg":"luxel\.page\.stream".*"ref":"e-[0-9a-f]{16}".*"error":"uncoded"/, 'the failure is logged on the server, by reference');
  assert.doesNotMatch(logs[STREAM], /luxel_ledger/, 'never its detail');
  results.failureAfterFirstByte = { status: page.status, errorState: true, detailInPage: false, logged: true };
});

test('without a valid session not one byte of the view’s template is sent', async () => {
  const anonymous = (await fetch(`http://127.0.0.1:${STREAM}/_luxel/view/login`)).headers.getSetCookie()[0].split(';')[0];
  const cases = { none: undefined, invalid: '__Host-luxel_session=not-a-session', anonymous };
  const outcome = {};
  for (const [name, cookie] of Object.entries(cases)) {
    for (const path of ['/dom/dashboard', '/dom/transactions', '/dom/secure-transfer']) {
      const r = await raw(STREAM, path, cookie);
      assert.equal(r.status, 302, `${name} ${path}`);
      assert.equal(r.body, '', `${name} ${path}: empty body`);
      assert.match(r.headers.location, /\/dom\/login$/);
      outcome[`${name} ${path}`] = { status: r.status, bodyBytes: r.body.length };
    }
  }
  results.withoutSession = outcome;
});
