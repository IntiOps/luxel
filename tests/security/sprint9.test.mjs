// SEC-S9 (docs/criteria-phase2a.md), Sprint 9: what is new does not open a hole.
//   - VSA 0.8 (ADR-042): the page's context in headers. The attack matrix: the Avt header (0.8.1; X-Luxel-View in 0.8.0)
//     absent, from another page, from another session, put in the URL, duplicated, reflected; a
//     cross-origin preflight is never granted; a 0.7 request is INCOMPATIBLE;
//   - logout (ADR-039): it needs Origin, Fetch Metadata and the CSRF header; afterwards the cookie
//     opens nothing (page, state, event) and the cleared cookie is sent;
//   - tombstones (ADR-043): see the H-TOMBSTONE cases below (another scope's key is refused).
// Each attack is sent with a valid session and every other part valid, so the refusal is the one
// the attack is about; and no attack has an effect (no movement booked).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { loginLuxel } from '../../examples/bench/luxel-login.mjs';

const EXAMPLES = join(import.meta.dirname, '..', '..', 'examples');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const SCHEMA = `s9sec_${randomBytes(3).toString('hex')}`;
const PORT = 9700 + Math.floor(Math.random() * 80);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const KEYS = `s9:${randomBytes(32).toString('base64')}`;
const RESULTS = join(import.meta.dirname, '.results', 'sprint9.json');
const results = { attacks: {} };
let host;
let db;
let log = '';

before(async () => {
  db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  host = spawn(process.execPath, ['node_modules/@luxel-framework/gateway/dist/src/cli.js', '03-luxel/luxel.config.json'], {
    cwd: EXAMPLES,
    env: { ...process.env, PORT: String(PORT), DATABASE_URL, LUXEL_PG_SCHEMA: SCHEMA, LUXEL_PG_POOL: '4', LUXEL_VIEW_KEYS: KEYS, LOGIN_LATENCY_MS: '0', TRANSFER_LATENCY_MS: '0', LUXEL_RATE_CAPACITY: '1000', LUXEL_RATE_REFILL: '1000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  host.stdout.on('data', (c) => (log += c));
  host.stderr.on('data', (c) => (log += c));
  for (let i = 0; i < 150; i += 1) {
    try {
      if ((await fetch(`${ORIGIN}/healthz`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
});

after(async () => {
  host?.kill('SIGKILL');
  await db?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`).catch(() => {});
  await db?.end();
  mkdirSync(join(import.meta.dirname, '.results'), { recursive: true });
  writeFileSync(RESULTS, `${JSON.stringify(results, null, 2)}\n`);
});

const page = async (cookie, view) => {
  const response = await fetch(`${ORIGIN}/dom/${view}`, { headers: { Cookie: cookie }, redirect: 'manual' });
  if (response.status !== 200) return { status: response.status };
  const resume = JSON.parse(/id="luxel-resume">(.*?)<\/script>/s.exec(await response.text())[1]);
  return { status: 200, version: resume.v, token: resume.t, csrf: resume.c };
};
const movements = async () => Number((await db.query(`SELECT count(*) FROM ${SCHEMA}.luxel_movements`).catch(() => ({ rows: [{ count: 0 }] }))).rows[0].count);
const transferBody = (p, eventId = randomBytes(16).toString('base64url')) => JSON.stringify([PROTOCOL_VERSION, 'secure-transfer', 0, eventId, p.version, ['Proveedor Uno', '1.00']]);

/** Sends one event; `headers` replace the defaults (a null value drops the header). */
async function send(cookie, p, { headers = {}, body = transferBody(p), path = '/_luxel/event', method = 'POST' } = {}) {
  const base = { Origin: ORIGIN, Cookie: cookie, 'X-CSRF-Token': p.csrf, 'Avt': p.token, 'Content-Type': 'application/json' };
  const merged = Object.fromEntries(Object.entries({ ...base, ...headers }).filter(([, v]) => v !== null));
  const response = await fetch(`${ORIGIN}${path}`, { method, headers: merged, body: method === 'POST' ? body : undefined, redirect: 'manual' });
  const text = await response.text();
  return { status: response.status, text, headers: Object.fromEntries(response.headers), code: (() => { try { return JSON.parse(text).e; } catch { return null; } })() };
}

async function attack(name, run, expect) {
  const before = await movements();
  const r = await run();
  const after = await movements();
  results.attacks[name] = { status: r.status, code: r.code, effect: after - before };
  assert.equal(r.status, expect.status, `${name}: ${r.status} ${r.text.slice(0, 200)}`);
  if (expect.code) assert.equal(r.code, expect.code, name);
  assert.equal(after, before, `${name}: no effect`);
  return r;
}

test('SEC-S9: the view token in a header — absent, foreign, in the URL, duplicated, legacy', async () => {
  const alice = await loginLuxel(ORIGIN);
  const bob = await loginLuxel(ORIGIN, { username: 'demo2', password: 'luxel-demo-2' });
  const p = await page(alice, 'secure-transfer');
  const other = await page(alice, 'device-panel');
  const bobs = await page(bob, 'secure-transfer');
  assert.equal(p.status, 200);
  // The valid request first (it has an effect): the attacks below differ from it in one part.
  const valid = await send(alice, p);
  assert.equal(valid.status, 200, valid.text);
  await attack('header absent', () => send(alice, p, { headers: { 'Avt': null } }), { status: 400, code: 'VALIDATION' });
  await attack('header empty', () => send(alice, p, { headers: { 'Avt': '' } }), { status: 400, code: 'VALIDATION' });
  await attack("header from another page (the session's device-panel token)", () => send(alice, p, { headers: { 'Avt': other.token } }), { status: 403, code: 'TOKEN_INVALID' });
  await attack("header from another session's page", () => send(alice, p, { headers: { 'Avt': bobs.token } }), { status: 403, code: 'TOKEN_INVALID' });
  await attack('header duplicated (two values)', () => send(alice, p, { headers: { 'Avt': `${p.token}, ${p.token}` } }), { status: 400, code: 'VALIDATION' });
  await attack('token in the URL, no header', () => send(alice, p, { headers: { 'Avt': null }, path: `/_luxel/event?viewToken=${encodeURIComponent(p.token)}` }), { status: 400, code: 'VALIDATION' });
  await attack('token in the URL and a valid header', () => send(alice, p, { path: `/_luxel/event?viewToken=${encodeURIComponent(p.token)}` }), { status: 400, code: 'VALIDATION' });
  await attack('token in the body (0.7 position), no header', () => send(alice, p, { headers: { 'Avt': null }, body: JSON.stringify([PROTOCOL_VERSION, 'secure-transfer', 0, randomBytes(16).toString('base64url'), p.version, p.token, ['Proveedor Uno', '1.00']]) }), { status: 400, code: 'VALIDATION' });
  await attack('a 0.7 request (token in the body)', () => send(alice, p, { headers: { 'Avt': null }, body: JSON.stringify(['0.7.1', 'secure-transfer', 0, randomBytes(16).toString('base64url'), p.version, p.token, ['Proveedor Uno', '1.00']]) }), { status: 400, code: 'INCOMPATIBLE' });
  await attack('a valid header without the CSRF header', () => send(alice, p, { headers: { 'X-CSRF-Token': null } }), { status: 403, code: 'FORBIDDEN' });
  await attack('a valid header from another origin', () => send(alice, p, { headers: { Origin: 'https://evil.example' } }), { status: 403, code: 'FORBIDDEN' });
  await attack('a valid header, cross-site fetch metadata', () => send(alice, p, { headers: { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' } }), { status: 403, code: 'FORBIDDEN' });
});

test('SEC-S9: the headers are never reflected, logged or granted to another origin', async () => {
  const alice = await loginLuxel(ORIGIN);
  const p = await page(alice, 'secure-transfer');
  const answers = [await send(alice, p), await send(alice, p, { headers: { 'Avt': `${p.token.slice(0, -2)}AA` } }), await send(alice, p, { body: '["x"]' })];
  for (const a of answers) {
    const all = `${a.text}\n${JSON.stringify(a.headers)}`;
    assert.ok(!all.includes(p.token), 'the view token is not reflected');
    assert.ok(!all.includes(p.csrf), 'the CSRF token is not reflected');
    assert.ok(!Object.keys(a.headers).some((h) => h.startsWith('access-control-')), 'no CORS header');
  }
  // A cross-origin preflight for the custom header is never granted.
  const preflight = await fetch(`${ORIGIN}/_luxel/event`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,avt,x-csrf-token' } });
  await preflight.text();
  assert.ok(!preflight.headers.get('access-control-allow-origin'), 'no Access-Control-Allow-Origin');
  assert.ok(!preflight.headers.get('access-control-allow-headers'), 'no Access-Control-Allow-Headers');
  assert.ok(preflight.status >= 400, `the preflight is refused (${preflight.status})`);
  await new Promise((r) => setTimeout(r, 200));
  for (const [what, value] of Object.entries({ 'view token': p.token, 'view token MAC': p.token.split('.').at(-1), 'CSRF token': p.csrf, 'session id': alice.split('=')[1] })) assert.ok(!log.includes(value), `the log carries the ${what}`);
  results.reflection = { answers: answers.map((a) => a.status), preflight: preflight.status };
});

test('SEC-S9: logout needs Origin, fetch metadata and CSRF; afterwards the cookie opens nothing', async () => {
  const alice = await loginLuxel(ORIGIN);
  const p = await page(alice, 'dashboard');
  const logout = (headers) => send(alice, p, { path: '/_luxel/logout', headers, body: '' });
  await attack('logout without CSRF', () => logout({ 'X-CSRF-Token': null }), { status: 403 });
  await attack('logout from another origin', () => logout({ Origin: 'https://evil.example' }), { status: 403 });
  await attack('logout cross-site', () => logout({ 'Sec-Fetch-Site': 'cross-site' }), { status: 403 });
  await attack('logout with GET', () => send(alice, p, { path: '/_luxel/logout', method: 'GET' }), { status: 405 });
  assert.equal((await page(alice, 'dashboard')).status, 200, 'the refused logouts ended nothing');
  const done = await logout({});
  assert.equal(done.status, 204);
  assert.match(done.headers['set-cookie'] ?? '', /^__Host-luxel_session=; Path=\/; Max-Age=0; HttpOnly; Secure; SameSite=Strict/);
  assert.equal((await page(alice, 'dashboard')).status, 302, 'the page redirects to the login');
  const state = await fetch(`${ORIGIN}/_luxel/view/dashboard`, { headers: { Cookie: alice } });
  assert.equal(state.status, 401, 'the state is refused');
  const event = await send(alice, p, { body: JSON.stringify([PROTOCOL_VERSION, 'dashboard', 0, randomBytes(16).toString('base64url'), p.version, []]) });
  assert.equal(event.status, 401, 'an event of the old page is refused');
  results.logout = { refusedAttempts: 4, afterLogout: { page: 302, state: state.status, event: event.status } };
});

test("SEC-S9: tombstones of another scope — annulling or correcting another user's movement is refused, with no effect", async () => {
  const alice = await loginLuxel(ORIGIN);
  const bob = await loginLuxel(ORIGIN, { username: 'demo2', password: 'luxel-demo-2' });
  const own = await page(alice, 'corrections');
  const theirs = await page(bob, 'corrections');
  const html = await (await fetch(`${ORIGIN}/dom/corrections`, { headers: { Cookie: bob } })).text();
  const bobKey = /data-key="(mv-\d+)"/.exec(html)?.[1];
  assert.ok(bobKey, "one of bob's movements");
  const ledger = async (key) => (await db.query(`SELECT voided_version, (SELECT count(*) FROM ${SCHEMA}.luxel_ledger WHERE corrects = $1::bigint)::int AS corrections FROM ${SCHEMA}.luxel_ledger WHERE id = $1::bigint`, [key.slice(3)])).rows[0];
  const before = await ledger(bobKey);
  const event = (index, inputs) => JSON.stringify([PROTOCOL_VERSION, 'corrections', index, randomBytes(16).toString('base64url'), own.version, inputs, bobKey]);
  const voidOther = await send(alice, own, { body: event(0, []) });
  const correctOther = await send(alice, own, { body: event(1, ['1.00']) });
  // The same id that does not exist: answered the same way (S7-7: another scope looks like nothing).
  const unknown = await send(alice, own, { body: JSON.stringify([PROTOCOL_VERSION, 'corrections', 0, randomBytes(16).toString('base64url'), own.version, [], 'mv-999999999']) });
  for (const [name, r] of Object.entries({ voidOther, correctOther, unknown })) {
    assert.equal(r.status, 400, `${name}: ${r.text}`);
    assert.equal(r.code, 'VALIDATION', name);
  }
  assert.equal(voidOther.text, unknown.text, 'another scope answers like an unknown id');
  assert.deepEqual(await ledger(bobKey), before, "bob's movement is untouched");
  // Bob himself may annul it (the control: the event works for its owner).
  const mine = await send(bob, theirs, { body: JSON.stringify([PROTOCOL_VERSION, 'corrections', 0, randomBytes(16).toString('base64url'), theirs.version, [], bobKey]) });
  assert.equal(mine.status, 200, mine.text);
  assert.notEqual((await ledger(bobKey)).voided_version, null);
  results.tombstoneScope = { voidOther: voidOther.status, correctOther: correctOther.status, unknown: unknown.status, ownerControl: mine.status };
});

test('Early send (ADR-041): off by default — a failure answers 500 with no detail; on for one view in luxel.config, that view streams', async () => {
  const { readFileSync, writeFileSync: write, mkdtempSync, cpSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  // A copy of the app's host config with early send on for the dashboard only.
  const dir = mkdtempSync(join(tmpdir(), 'luxel-stream-'));
  const app = join(EXAMPLES, '03-luxel');
  const config = JSON.parse(readFileSync(join(app, 'luxel.config.json'), 'utf8'));
  config.views.dashboard.stream = true;
  // Paths stay relative to the app: the copy lives next to it (same directory, other name).
  const file = join(app, `luxel.config.stream-${randomBytes(3).toString('hex')}.json`);
  write(file, JSON.stringify(config));
  const port2 = PORT + 100;
  const streamed = spawn(process.execPath, ['node_modules/@luxel-framework/gateway/dist/src/cli.js', file], {
    cwd: EXAMPLES,
    env: { ...process.env, PORT: String(port2), DATABASE_URL, LUXEL_PG_SCHEMA: SCHEMA, LUXEL_PG_POOL: '4', LUXEL_VIEW_KEYS: KEYS, LOGIN_LATENCY_MS: '0', LUXEL_GATEWAY_LOG: '0' },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  try {
    for (let i = 0; i < 150; i += 1) {
      try {
        if ((await fetch(`http://127.0.0.1:${port2}/healthz`)).ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    // Each host keeps its own sessions (memory): one login per host.
    const cookies = { [ORIGIN]: await loginLuxel(ORIGIN), [`http://127.0.0.1:${port2}`]: await loginLuxel(`http://127.0.0.1:${port2}`) };
    const get = async (origin, view) => {
      const r = await fetch(`${origin}/dom/${view}`, { headers: { Cookie: cookies[origin] }, redirect: 'manual' });
      return { status: r.status, chunked: !r.headers.get('content-length'), body: await r.text() };
    };
    // Healthy: the default host sends a whole page (Content-Length); the configured view streams.
    const plain = await get(ORIGIN, 'dashboard');
    const early = await get(`http://127.0.0.1:${port2}`, 'dashboard');
    const other = await get(`http://127.0.0.1:${port2}`, 'transactions');
    assert.equal(plain.status, 200);
    assert.equal(plain.chunked, false, 'default: no early send');
    assert.equal(early.chunked, true, 'stream: true in the config → early send for that view');
    assert.equal(other.chunked, false, 'only the configured view');
    // A failure while reading the data.
    await db.query(`ALTER TABLE ${SCHEMA}.luxel_ledger RENAME TO luxel_ledger_gone`);
    let failedPlain;
    let failedEarly;
    try {
      failedPlain = await get(ORIGIN, 'dashboard');
      failedEarly = await get(`http://127.0.0.1:${port2}`, 'dashboard');
    } finally {
      await db.query(`ALTER TABLE ${SCHEMA}.luxel_ledger_gone RENAME TO luxel_ledger`);
    }
    assert.equal(failedPlain.status, 500, 'early send off: a failure answers 500, as before Sprint 8');
    assert.ok(!/luxel_ledger|does not exist|relation|stack|Error:/.test(failedPlain.body), 'no detail');
    assert.equal(failedEarly.status, 200, 'early send on: the status left with the first byte');
    assert.match(failedEarly.body, /role="alert"/, 'the compiled generic error state');
    results.earlySend = { default: { healthy: 'whole page', failure: failedPlain.status }, perView: { healthy: 'streamed', otherView: 'whole page', failure: failedEarly.status } };
  } finally {
    streamed.kill('SIGKILL');
    (await import('node:fs')).rmSync(file, { force: true });
    void dir;
    void cpSync;
  }
});
