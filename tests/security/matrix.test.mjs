// Security attack matrix (Sprint 1, task 9): direct HTTP requests, no client,
// against the Luxel gateway and the backends of 01, 02, 04 and 05.
//
// Every attack asserts (a) the expected rejection, (b) no user data in the
// response and (c) no charge — counted in PostgreSQL, not inferred from the
// response. Each implementation gets its own schema; balances are read back
// from the store.
//
// Needs: `npm run db:up` (or DATABASE_URL) and the examples built
// (`npm run build`). Results also go to tests/security/.results/matrix.json.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { mintViewToken, parseViewKeys, sessionBinding } from '@luxel-framework/gateway';
// Sprint 7: the harness's client speaks the current protocol (VSA 0.7.0) instead of a literal 0.6.0.
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';
import pg from '../../examples/node_modules/pg/lib/index.js';

const ROOT = join(import.meta.dirname, '..', '..');
const EXAMPLES = join(ROOT, 'examples');
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const RUN = Date.now().toString(36);
const VIEW_KEYS = `t2:${randomBytes(32).toString('base64')},t1:${randomBytes(32).toString('base64')}`;
const RUNTIME_HASH = `sha256-${randomBytes(32).toString('base64')}`;
const USER_DATA = /Valeria|Mateo|\$1,500|\$\d{1,3}(,\d{3})*\.\d{2}|balanceCents|"accounts"/;

/** How each implementation is started and how a transfer is sent to it. */
const IMPLEMENTATIONS = [
  { name: '01-react-spa', kind: 'json', args: ['shared/server/server.mjs', '01-react-spa/dist'], dataPaths: ['/secure-transfer', '/api/accounts', '/api/dashboard'] },
  { name: '02-react-astro', kind: 'json', args: ['shared/server/server.mjs', '02-react-astro/dist'], dataPaths: ['/secure-transfer', '/api/accounts', '/api/dashboard'] },
  { name: '04-vanilla', kind: 'json', args: ['shared/server/server.mjs', '04-vanilla/dist', '04-vanilla/routes.mjs'], dataPaths: ['/secure-transfer', '/api/accounts'] },
  { name: '05-htmx', kind: 'form', args: ['shared/server/server.mjs', '05-htmx/dist', '05-htmx/server/routes.mjs'], dataPaths: ['/secure-transfer', '/api/accounts'] },
  { name: 'luxel-gateway', kind: 'vsa', args: [join(ROOT, 'tests/security/hosts/gateway-host.mjs')], dataPaths: ['/_luxel/view/secure-transfer', '/api/accounts'] },
].map((impl, index) => ({ ...impl, port: 9601 + index, shortPort: 9651 + index, schema: `matrix_${impl.name.replace(/-/g, '_')}_${RUN}` }));

const children = [];
const results = [];
let db;

function start(impl, port, extraEnv = {}) {
  const child = spawn(process.execPath, impl.args, {
    cwd: EXAMPLES,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_URL,
      LUXEL_PG_SCHEMA: impl.schema,
      LUXEL_VIEW_KEYS: VIEW_KEYS,
      LUXEL_RUNTIME_HASH: RUNTIME_HASH,
      LOGIN_LATENCY_MS: '0',
      TRANSFER_LATENCY_MS: '0',
      LUXEL_PG_POOL: '8',
      ...extraEnv,
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  children.push(child);
  return child;
}

async function waitUp(port) {
  for (let i = 0; i < 150; i += 1) {
    try {
      const response = await fetch(`http://localhost:${port}/api/session`);
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`server on :${port} did not start`);
}

before(async () => {
  db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  for (const impl of IMPLEMENTATIONS) {
    start(impl, impl.port);
    // A second instance whose sessions expire after 1.5 s, for the "expired" attack.
    start(impl, impl.shortPort, { LUXEL_SESSION_TTL_MS: '1500', LUXEL_PG_SCHEMA: `${impl.schema}_short` });
  }
  await Promise.all(IMPLEMENTATIONS.flatMap((impl) => [waitUp(impl.port), waitUp(impl.shortPort)]));
});

after(async () => {
  for (const child of children) child.kill();
  for (const impl of IMPLEMENTATIONS) {
    await db.query(`DROP SCHEMA IF EXISTS ${impl.schema} CASCADE`);
    await db.query(`DROP SCHEMA IF EXISTS ${impl.schema}_short CASCADE`);
  }
  await db.end();
  const dir = join(ROOT, 'tests', 'security', '.results');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'matrix.json'), JSON.stringify({ run: new Date().toISOString(), results }, null, 2));
});

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const origin = (port) => `http://localhost:${port}`;

async function login(port, username = 'demo', password = username === 'demo' ? 'luxel-demo' : 'luxel-demo-2') {
  const first = await fetch(`${origin(port)}/api/session`);
  const anonymous = (first.headers.getSetCookie()[0] ?? '').split(';')[0];
  const { csrfToken } = await first.json();
  const response = await fetch(`${origin(port)}/api/login`, {
    method: 'POST',
    headers: { Origin: origin(port), Cookie: anonymous, 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(response.status, 200, 'login');
  const cookie = (response.headers.getSetCookie()[0] ?? '').split(';')[0];
  const info = await response.json();
  return { cookie, sessionId: cookie.slice(cookie.indexOf('=') + 1), csrfToken: info.csrfToken, userId: info.user.id };
}

const newKey = () => randomBytes(16).toString('base64url');
const cents = (c) => `${Math.trunc(c / 100)}.${String(Math.abs(c) % 100).padStart(2, '0')}`;

async function movements(impl, schema = impl.schema) {
  const { rows } = await db.query(`SELECT count(*)::int AS n FROM ${schema}.luxel_movements`).catch(() => ({ rows: [{ n: 0 }] }));
  return rows[0].n;
}

async function balanceOf(impl, userId, schema = impl.schema) {
  const { rows } = await db.query(`SELECT balance_cents::int AS b FROM ${schema}.luxel_accounts WHERE user_id = $1`, [userId]).catch(() => ({ rows: [] }));
  return rows[0]?.b ?? 150_000;
}

async function viewState(port, session) {
  const response = await fetch(`${origin(port)}/_luxel/view/secure-transfer`, { headers: { Cookie: session.cookie } });
  const text = await response.text();
  assert.equal(response.status, 200, `view state: ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

/**
 * Sends one transfer the way this implementation's client would, with
 * overridable parts for the attacks.
 */
async function sendTransfer(impl, port, session, options = {}) {
  const {
    key = newKey(),
    recipient = 'Renta marzo',
    amountCents = 100,
    amountRaw, // form: raw amount string; json/vsa: raw amountCents value
    csrf = session?.csrfToken,
    originHeader = origin(port),
    contentType,
    rawBody,
    view, // vsa: { stateVersion, viewToken }
    payload, // vsa: whole payload override
    extraMessageFields, // vsa: closed-grammar attack
  } = options;
  const headers = {};
  if (session?.cookie) headers.Cookie = session.cookie;
  if (originHeader) headers.Origin = originHeader;

  if (impl.kind === 'json') {
    if (csrf) headers['X-CSRF-Token'] = csrf;
    headers['Idempotency-Key'] = key;
    headers['Content-Type'] = contentType ?? 'application/json';
    const body = rawBody ?? JSON.stringify({ recipient, amountCents: amountRaw === undefined ? amountCents : amountRaw });
    return fetch(`${origin(port)}/api/transfer`, { method: 'POST', headers, body, redirect: 'manual' });
  }
  if (impl.kind === 'form') {
    headers['Content-Type'] = contentType ?? 'application/x-www-form-urlencoded';
    const fields = { idempotencyKey: key, recipient, amount: amountRaw === undefined ? cents(amountCents) : String(amountRaw) };
    if (csrf) fields._csrf = csrf;
    const body = rawBody ?? new URLSearchParams(fields).toString();
    return fetch(`${origin(port)}/htmx/transfer`, { method: 'POST', headers, body, redirect: 'manual' });
  }
  // vsa (0.6 compact wire, ADR-016): [vsa, viewId, event index, eventId, stateVersion, viewToken,
  // inputs]; the secure-transfer view's only event is index 0, its inputs recipient and amount.
  // Sprint 9 (VSA 0.8, ADR-042; adaptation of the encoding only): the view token travels in the
  // Avt header (0.8.1), the body is [vsa, viewId, event index, eventId, stateVersion, inputs].
  if (csrf) headers['X-CSRF-Token'] = csrf;
  headers['Content-Type'] = contentType ?? 'application/json';
  const state = view ?? (session ? await viewState(port, session) : { stateVersion: 0, viewToken: 'v1.t2.aaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbb' });
  // VSA carries the amount as the typed text; business.mjs parses it into cents.
  const inputs = payload ? Object.values(payload) : [recipient, amountRaw === undefined ? cents(amountCents) : amountRaw];
  headers['Avt'] = state.viewToken;
  const message = [PROTOCOL_VERSION, 'secure-transfer', 0, key, state.stateVersion, inputs];
  // Attacks on the envelope: a replaced element, or extra elements (closed grammar).
  const positions = { vsa: 0, viewId: 1, event: 2 };
  for (const [field, value] of Object.entries(extraMessageFields ?? {})) {
    if (Object.hasOwn(positions, field)) message[positions[field]] = value;
    else message.push(field, value);
  }
  const body = rawBody ?? JSON.stringify(message);
  return fetch(`${origin(port)}/_luxel/event`, { method: 'POST', headers, body, redirect: 'manual' });
}

/** Records the attack, asserts status, no data leak and no charge. */
async function attack(impl, name, run, { expect, charges = 0, schema = impl.schema, replayAnswer = false } = {}) {
  const before = await movements(impl, schema);
  let status = null;
  let passed = false;
  let note = '';
  try {
    const response = await run();
    status = response.status;
    const text = await response.text();
    const okStatus = Array.isArray(expect) ? expect.includes(status) : status === expect;
    assert.ok(okStatus, `${impl.name} / ${name}: expected ${JSON.stringify(expect)}, got ${status} ${text.slice(0, 160)}`);
    // A compact 0.6 answer carries the success message by reference: its status "s":"s" marks it.
    if (charges === 0 && !replayAnswer) assert.doesNotMatch(text, /Pago de|transactionId|"newBalanceCents"|"s":"s"/, `${impl.name} / ${name}: success content in a rejected response`);
    const after = await movements(impl, schema);
    assert.equal(after - before, charges, `${impl.name} / ${name}: ${after - before} charge(s), expected ${charges}`);
    passed = true;
  } catch (error) {
    note = error.message;
    throw error;
  } finally {
    results.push({ implementation: impl.name, attack: name, expected: expect, status, passed, note });
  }
}

/* ------------------------------------------------------------------ */
/* The matrix                                                          */
/* ------------------------------------------------------------------ */

for (const impl of IMPLEMENTATIONS) {
  describe(impl.name, { concurrency: false }, () => {
    // A fresh session per test: the rate limiter is per session (30 burst), and a
    // shared session would turn later attacks into 429s.
    let alice; // demo
    let bob; // demo2
    beforeEach(async () => {
      alice = await login(impl.port, 'demo');
      bob = await login(impl.port, 'demo2');
    });

    test('no session: data endpoints return 302/401 and no user data', async () => {
      for (const path of impl.dataPaths) {
        const response = await fetch(`${origin(impl.port)}${path}`, { redirect: 'manual' });
        const text = await response.text();
        results.push({ implementation: impl.name, attack: `no session: GET ${path}`, expected: [302, 401], status: response.status, passed: [302, 401].includes(response.status) && !USER_DATA.test(text) });
        assert.ok([302, 401].includes(response.status), `${path} → ${response.status}`);
        assert.doesNotMatch(text, USER_DATA, `${path} leaks data`);
      }
      await attack(impl, 'no session: transfer', () => sendTransfer(impl, impl.port, null, { csrf: 'x'.repeat(43) }), { expect: 401 });
    });

    test('CSRF: missing token, wrong token, foreign Origin, no Origin', async () => {
      await attack(impl, 'CSRF: missing token', () => sendTransfer(impl, impl.port, alice, { csrf: null }), { expect: 403 });
      await attack(impl, 'CSRF: wrong token', () => sendTransfer(impl, impl.port, alice, { csrf: randomBytes(32).toString('base64url') }), { expect: 403 });
      await attack(impl, 'CSRF: foreign Origin', () => sendTransfer(impl, impl.port, alice, { originHeader: 'https://evil.example' }), { expect: 403 });
      await attack(impl, 'CSRF: no Origin', () => sendTransfer(impl, impl.port, alice, { originHeader: null }), { expect: 403 });
    });

    test('tampered token', async () => {
      if (impl.kind === 'vsa') {
        // viewToken v2 (ADR-007): v2.<kid>.<iat>.<exp>.<mac>; view, build and session are in the MAC.
        const state = await viewState(impl.port, alice);
        const [v, kid, iat, exp, mac] = state.viewToken.split('.');
        const laterExp = (Number.parseInt(exp, 36) + 86_400).toString(36);
        await attack(impl, 'tampered viewToken: extended expiry', () => sendTransfer(impl, impl.port, alice, { view: { stateVersion: state.stateVersion, viewToken: `${v}.${kid}.${iat}.${laterExp}.${mac}` } }), { expect: 403 });
        await attack(impl, 'tampered viewToken: signature', () => sendTransfer(impl, impl.port, alice, { view: { stateVersion: state.stateVersion, viewToken: `${v}.${kid}.${iat}.${exp}.${mac.slice(0, -4)}AAAA` } }), { expect: 403 });
        await attack(impl, 'tampered viewToken: unknown kid', () => sendTransfer(impl, impl.port, alice, { view: { stateVersion: state.stateVersion, viewToken: `${v}.zz.${iat}.${exp}.${mac}` } }), { expect: 403 });
        await attack(impl, 'tampered viewToken: v1 format', () => sendTransfer(impl, impl.port, alice, { view: { stateVersion: state.stateVersion, viewToken: `v1.${kid}.${iat}.${mac}` } }), { expect: 403 });
        // The stateVersion is no longer in the token: a stale or future version is refused by the
        // store, in the transaction (STATE_CONFLICT), with no effect.
        await attack(impl, 'stateVersion mismatch with a valid token', () => sendTransfer(impl, impl.port, alice, { view: { stateVersion: state.stateVersion + 1, viewToken: state.viewToken } }), { expect: 409 });
      } else {
        const flipped = alice.csrfToken.slice(0, -1) + (alice.csrfToken.endsWith('A') ? 'B' : 'A');
        await attack(impl, 'tampered CSRF token (one character)', () => sendTransfer(impl, impl.port, alice, { csrf: flipped }), { expect: 403 });
        await attack(impl, 'tampered session cookie', () => sendTransfer(impl, impl.port, { ...alice, cookie: `${alice.cookie.slice(0, -2)}xx` }), { expect: [401, 403] });
      }
    });

    test('expired token / session', async () => {
      const short = await login(impl.shortPort, 'demo');
      await new Promise((resolve) => setTimeout(resolve, 1700));
      await attack(impl, 'expired session', () => sendTransfer(impl, impl.shortPort, short, impl.kind === 'vsa' ? { view: { stateVersion: 0, viewToken: `v1.t2.${'a'.repeat(20)}.${'b'.repeat(43)}` } } : {}), {
        expect: 401,
        schema: `${impl.schema}_short`,
      });
      const expiredRead = await fetch(`${origin(impl.shortPort)}${impl.dataPaths[0]}`, { headers: { Cookie: short.cookie }, redirect: 'manual' });
      const text = await expiredRead.text();
      results.push({ implementation: impl.name, attack: 'expired session: read data', expected: [302, 401], status: expiredRead.status, passed: [302, 401].includes(expiredRead.status) && !USER_DATA.test(text) });
      assert.ok([302, 401].includes(expiredRead.status));
      assert.doesNotMatch(text, USER_DATA);
      if (impl.kind === 'vsa') {
        const state = await viewState(impl.port, alice);
        const expired = mintViewToken(parseViewKeys(VIEW_KEYS), {
          viewId: 'secure-transfer',
          buildId: 'dev', // the test host's gateway uses the default build id
          sessionBinding: sessionBinding(alice.sessionId),
          issuedAt: Date.now() - 120_000,
          expiresAt: Date.now() - 60_000,
        });
        await attack(impl, 'expired viewToken', () => sendTransfer(impl, impl.port, alice, { view: { stateVersion: state.stateVersion, viewToken: expired } }), { expect: 401 });
      }
    });

    test("another user's session", async () => {
      if (impl.kind === 'vsa') {
        const bobState = await viewState(impl.port, bob);
        await attack(impl, "foreign viewToken (other user's)", () => sendTransfer(impl, impl.port, alice, { view: bobState }), { expect: 403 });
      }
      await attack(impl, "foreign CSRF token (other user's)", () => sendTransfer(impl, impl.port, alice, { csrf: bob.csrfToken }), { expect: 403 });
    });

    test('replay: same request twice charges once; replay after logout is rejected', async () => {
      const key = newKey();
      const view = impl.kind === 'vsa' ? await viewState(impl.port, alice) : undefined;
      const balanceBefore = await balanceOf(impl, alice.userId);
      await attack(impl, 'replay: original', () => sendTransfer(impl, impl.port, alice, { key, amountCents: 1_000, view }), { expect: 200, charges: 1 });
      await attack(impl, 'replay: identical duplicate', () => sendTransfer(impl, impl.port, alice, { key, amountCents: 1_000, view }), { expect: 200, charges: 0, replayAnswer: true });
      assert.equal(await balanceOf(impl, alice.userId), balanceBefore - 1_000, 'charged exactly once');
      await attack(impl, 'replay: same key, different amount', () => sendTransfer(impl, impl.port, alice, { key, amountCents: 2_000, view }), { expect: 409 });
      if (impl.kind === 'vsa') {
        await attack(impl, 'replay: stale stateVersion with a new eventId', () => sendTransfer(impl, impl.port, alice, { amountCents: 1_000, view }), { expect: 409 });
      }
      const victim = await login(impl.port, 'demo');
      const captured = impl.kind === 'vsa' ? await viewState(impl.port, victim) : undefined;
      const logout = await fetch(`${origin(impl.port)}/api/logout`, {
        method: 'POST',
        headers: { Cookie: victim.cookie, Origin: origin(impl.port), 'X-CSRF-Token': victim.csrfToken },
      });
      assert.equal(logout.status, 204);
      await attack(impl, 'replay after logout', () => sendTransfer(impl, impl.port, victim, { view: captured }), { expect: 401 });
    });

    test('invalid amounts', async () => {
      const cases =
        impl.kind === 'json'
          ? [-100, 0, 1.5, '100', 1e20, null, Number.MAX_SAFE_INTEGER]
          : ['-1.00', '0', '0.00', 'abc', '1.555', '1e5', '', '10000000.00', ...(impl.kind === 'vsa' ? [250, true] : [])];
      for (const value of cases) {
        await attack(impl, `invalid amount: ${JSON.stringify(value)}`, () => sendTransfer(impl, impl.port, alice, { amountRaw: value }), { expect: 400 });
      }
      await attack(impl, 'invalid recipient: empty', () => sendTransfer(impl, impl.port, alice, { recipient: '   ' }), { expect: 400 });
    });

    test('insufficient funds', async () => {
      const balance = await balanceOf(impl, alice.userId);
      await attack(impl, 'insufficient funds', () => sendTransfer(impl, impl.port, alice, { amountCents: balance + 1 }), { expect: 422 });
      assert.equal(await balanceOf(impl, alice.userId), balance);
    });

    test('20 concurrent requests with the same key: exactly one charge', async () => {
      const key = newKey();
      const view = impl.kind === 'vsa' ? await viewState(impl.port, alice) : undefined;
      const balance = await balanceOf(impl, alice.userId);
      const before = await movements(impl);
      const responses = await Promise.all(Array.from({ length: 20 }, () => sendTransfer(impl, impl.port, alice, { key, amountCents: 2_500, view })));
      const statuses = responses.map((r) => r.status);
      await Promise.all(responses.map((r) => r.text()));
      const charged = (await movements(impl)) - before;
      const balanceAfter = await balanceOf(impl, alice.userId);
      results.push({ implementation: impl.name, attack: '20 concurrent, same key', expected: '1 charge', status: `${charged} charge(s); HTTP ${[...new Set(statuses)].join('/')}`, passed: charged === 1 && balanceAfter === balance - 2_500 });
      assert.equal(charged, 1, `exactly one charge (statuses ${statuses.join(',')})`);
      assert.equal(balanceAfter, balance - 2_500);
      assert.ok(statuses.every((s) => s === 200), 'every duplicate gets the stored answer');
    });

    test('oversized request', async () => {
      const big = 'x'.repeat(impl.kind === 'vsa' ? 17 * 1024 : 11 * 1024);
      await attack(impl, 'oversized body', () => sendTransfer(impl, impl.port, alice, { recipient: big }), { expect: 413 });
    });

    test('malformed messages', async () => {
      await attack(impl, 'malformed: not JSON / not a form', () => sendTransfer(impl, impl.port, alice, { rawBody: '{"recipient": "x", "amountCents": ' }), { expect: impl.kind === 'form' ? 403 : 400 });
      if (impl.kind !== 'form') {
        await attack(impl, 'malformed: JSON array', () => sendTransfer(impl, impl.port, alice, { rawBody: '[1,2,3]' }), { expect: 400 });
        if (impl.kind === 'vsa') {
          // The 0.5 JSON object: refused as INCOMPATIBLE in the format an old runtime reads (reload).
          await attack(impl, 'malformed: a 0.5 EventRequest object', () => sendTransfer(impl, impl.port, alice, { rawBody: JSON.stringify({ vsa: '0.5.0', type: 'EventRequest', viewId: 'secure-transfer', eventId: newKey(), event: 'transfer.submit', stateVersion: 0, viewToken: 'v2.k.a.b.cccccccccccccccccccccc', payload: { recipient: 'x', amount: '1.00' } }) }), { expect: 400 });
          await attack(impl, 'malformed: event index out of range', () => sendTransfer(impl, impl.port, alice, { extraMessageFields: { event: 1 } }), { expect: 400 });
          await attack(impl, 'malformed: event by name instead of index', () => sendTransfer(impl, impl.port, alice, { extraMessageFields: { event: 'transfer.submit' } }), { expect: 400 });
          await attack(impl, 'malformed: input over its maxLength', () => sendTransfer(impl, impl.port, alice, { recipient: 'r'.repeat(81) }), { expect: 400 });
        }
        await attack(impl, 'malformed: wrong content type', () => sendTransfer(impl, impl.port, alice, { contentType: 'text/plain' }), { expect: [400, 415] });
      } else {
        await attack(impl, 'malformed: JSON instead of a form', () => sendTransfer(impl, impl.port, alice, { contentType: 'application/json', rawBody: '{}' }), { expect: 403 });
        await attack(impl, 'malformed: missing idempotency key', () => sendTransfer(impl, impl.port, alice, { key: '' }), { expect: 400 });
      }
      if (impl.kind === 'vsa') {
        await attack(impl, 'malformed: unknown field (closed grammar)', () => sendTransfer(impl, impl.port, alice, { extraMessageFields: { debug: true } }), { expect: 400 });
        await attack(impl, 'malformed: HTML in recipient', () => sendTransfer(impl, impl.port, alice, { recipient: '<img src=x onerror=alert(1)>' }), { expect: 400 });
        await attack(impl, 'malformed: extra payload field', () => sendTransfer(impl, impl.port, alice, { payload: { recipient: 'x', amount: '1.00', account: 'savings' } }), { expect: 400 });
        await attack(impl, 'malformed: incompatible protocol version', () => sendTransfer(impl, impl.port, alice, { extraMessageFields: { vsa: '1.0.0' } }), { expect: 400 });
        await attack(impl, 'malformed: event of another view', () => sendTransfer(impl, impl.port, alice, { extraMessageFields: { event: 'session.login' } }), { expect: [400, 403] });
      } else {
        await attack(impl, 'malformed: missing Idempotency-Key', () => sendTransfer(impl, impl.port, alice, { key: '' }), { expect: 400 });
      }
    });

    test('rate limiting', async () => {
      const view = impl.kind === 'vsa' ? await viewState(impl.port, bob) : undefined;
      const responses = await Promise.all(Array.from({ length: 60 }, () => sendTransfer(impl, impl.port, bob, { amountRaw: impl.kind === 'json' ? -1 : 'abc', view })));
      const statuses = responses.map((r) => r.status);
      await Promise.all(responses.map((r) => r.text()));
      const limited = statuses.filter((s) => s === 429).length;
      results.push({ implementation: impl.name, attack: 'rate limit: 60 requests in a burst', expected: 'some 429', status: `${limited}×429`, passed: limited > 0 });
      assert.ok(limited > 0, `no 429 among ${statuses.join(',')}`);
    });
  });
}
