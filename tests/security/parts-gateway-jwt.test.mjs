// ADR-072 (0.3.0), owner decision 3: an answer in parts under `identity.mode: "gateway-jwt"`, on the REAL host
// (startHost over a built app, the shipped gate, real RS256 tokens, a JWKS server, the kit's instrumented memory
// session store). tests/security/parts-guard.test.mjs proves the same rules on the gateway with the gate's hooks
// stubbed; this file proves them end to end through public interfaces only:
//   - a read in parts passes the gate: the first line leaves before the pending value settles;
//   - the session revoked between parts, the token expired between parts, and a key-set outage between parts each
//     send NO further state: one terminal refusal line and the end;
//   - after the head, the store is only READ (one read per later line): nothing is opened, confirmed or ended;
//   - a request that opens a session never answers in parts (the 200 case is in parts-guard, hooks stubbed);
//   - a pending value that holds the request's token is refused at its line;
//   - no token appears in any line or log.
// The app is a copy of tests/fixtures/screen-app with one extra screen whose read gives `ctx.update` a value that
// is still pending (the authoring form of ADR-072 in the screen API). The harness follows adv-s1-*.test.mjs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { hashSessionId } from '@luxel-framework/gateway';
import { encodeEventRequest } from '@luxel-framework/protocol';
import { startMemorySessionBackend } from './hosts/identity-kit.mjs';
import { hostsWithJwksClock, jwksCacheSeconds } from './hosts/jwks-clock.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const ISS = 'https://sso.example.test/realms/parts';
const VIEW_KEYS = `parts:${Buffer.alloc(32, 7).toString('base64')}`;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const nowS = () => Math.floor(Date.now() / 1000);
const b64u = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

/* ── keys and tokens ── */
const KEY = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ISSUED = new Set();
function token(sub, { ttl = 300, exp = nowS() + ttl } = {}) {
  const input = `${b64u({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1' })}.${b64u({ iss: ISS, sub, aud: 'account', azp: 'luxel-pilot', iat: nowS() - 5, exp, name: `Name of ${sub}`, email: `${sub}@mail.example.test` })}`;
  const out = `${input}.${sign('sha256', Buffer.from(input), KEY.privateKey).toString('base64url')}`;
  ISSUED.add(out);
  return out;
}
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
function assertNoToken(where, text) {
  for (const t of ISSUED) {
    assert.ok(!text.includes(t), `${where}: holds a token`);
    assert.ok(!text.includes(t.split('.')[2]), `${where}: holds a token's signature`);
  }
}

async function startJwks() {
  const state = { fail: false, lastFetchAt: 0 };
  const keys = [{ ...KEY.publicKey.export({ format: 'jwk' }), kid: 'rsa-1', use: 'sig' }];
  const server = createServer((req, res) => {
    state.lastFetchAt = Date.now();
    if (state.fail || req.url !== '/jwks') return res.writeHead(503).end();
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ keys }));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    state,
    url: `http://127.0.0.1:${server.address().port}/jwks`,
    close: () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

/* ── the app ── */
const BINDINGS = `
import { createRateLimiter } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
export const sessionStore = globalThis[Symbol.for('luxel.test.kit.stores')].get(process.env.PARTS_STORE);
export const identityPrincipal = async (claims) => ({ userId: 'kc-' + String(claims.sub), roles: ['user'], displayName: 'User' });
export const rateLimiter = createRateLimiter({ capacity: 1000000, refillPerSecond: 1000000 });
export const eventStore = createMemoryEventStore();
export const formatMoney = (cents) => String(cents);
export const scopes = { contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids) };
`;
// `ctx.update({ total: <promise> })`: the settled line now, the total when the test lets it settle.
const BOARD = `import { allow, screen, text } from '@luxel-framework/server/screen';
import { Action, Status, Text, View } from '@luxel-framework/ui';
import login from './login.screen.js';
const s = screen({ state: { line: text(), total: text(), other: text() } });
const hooks = () => ((globalThis as any).__parts ??= {}) as any;
export default s.define({ subject: 'none',
  route: { loginView: login },
  lockScope: 'user',
  load: s.load(allow(['user']), async (ctx) => ctx.snapshot(1, { line: 'loaded-' + ctx.session.userId, total: '', other: '' })),
  events: {
    refresh: s.event({ policy: allow(['user'], { effect: 'read' }) }, async (_input, ctx) => {
      const h = hooks();
      h.signals = [...(h.signals ?? []), ctx.signal];
      const pending = h.pending(ctx.session.identity?.token);
      return ctx.update({ line: 'settled-' + ctx.session.userId, total: pending.total, ...(pending.other ? { other: pending.other } : {}) });
    }),
    // Review finding 5: values the screen API refuses (a key that is not in the state), holding a value that fails later.
    stray: s.event({ policy: allow(['user'], { effect: 'read' }) }, async (_input, ctx: any) =>
      ctx.update({ line: 'never shown', nope: new Promise((_resolve, reject) => setTimeout(() => reject(new Error('stray failure')), 30)) })),
  },
  view: ({ state, events }) => (
    <View title="Board" dataClass="internal">
      <Text id="line" bind={state.line} />
      <Text id="total" bind={state.total} />
      <Text id="other" bind={state.other} />
      <Action id="refresh" event={events.refresh} status="result">Refresh</Action>
      <Action id="stray" event={events.stray} status="result">Stray</Action>
      <Status id="result" />
    </View>
  ),
});
`;

/* ── logs ── */
const LOGS = [];
const ORIGINAL_WRITE = { out: process.stdout.write.bind(process.stdout), err: process.stderr.write.bind(process.stderr) };
const captureTo = (stream) => (chunk, ...rest) => {
  const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
  if (text.startsWith('{"ts":') || text.startsWith('{"access":')) {
    LOGS.push(text);
    return true;
  }
  return ORIGINAL_WRITE[stream](chunk, ...rest);
};

/* ── the lab ── */
const LAB = { app: null, base: null, jwks: null, backend: null, hosts: [], env: {}, failure: null, manifest: null, tmp: null };
const timedHosts = hostsWithJwksClock();
let hostCount = 0;
const hooks = () => (globalThis.__parts ??= {});

before(async () => {
  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_ENV', 'LUXEL_STREAM', 'LUXEL_ACCESS_LOG', 'LUXEL_TRUST_PROXY', 'LUXEL_PARTS', 'LUXEL_PARTS_MAX', 'LUXEL_PART_MS', 'LUXEL_PARTS_TOTAL_MS', 'PARTS_STORE']) {
    LAB.env[key] = process.env[key];
    delete process.env[key];
  }
  process.env.LUXEL_VIEW_KEYS = VIEW_KEYS;
  LAB.jwks = await startJwks();
  LAB.backend = await startMemorySessionBackend({ clock: () => 0 });
  process.env.PARTS_STORE = LAB.backend.url;
  LAB.tmp = join(import.meta.dirname, '.tmp-parts-gateway-jwt');
  mkdirSync(LAB.tmp, { recursive: true });
  try {
    const app = mkdtempSync(join(LAB.tmp, 'app-'));
    cpSync(FIXTURE, app, { recursive: true });
    const configTs = join(app, 'luxel.config.ts');
    const identityTs = `identity: { mode: 'gateway-jwt', issuer: '${ISS}', audience: 'account', authorizedParty: 'luxel-pilot', jwksUrl: 'http://127.0.0.1:9/jwks' },`;
    writeFileSync(configTs, readFileSync(configTs, 'utf8').replace("  home: '/dom/contacts',", `  home: '/dom/contacts',\n  ${identityTs}`));
    writeFileSync(join(app, 'server', 'bindings.mjs'), BINDINGS);
    writeFileSync(join(app, 'src', 'screens', 'board.screen.tsx'), BOARD);
    const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: app, encoding: 'utf8' });
    if (run.status !== 0) throw new Error(`build failed:\n${run.stdout}\n${run.stderr}`);
    LAB.app = app;
    LAB.base = JSON.parse(readFileSync(join(app, 'luxel.config.json'), 'utf8'));
    LAB.manifest = JSON.parse(readFileSync(join(app, LAB.base.views.board.manifest), 'utf8'));
    process.stdout.write = captureTo('out');
    process.stderr.write = captureTo('err');
  } catch (error) {
    LAB.failure = String(error?.stack ?? error);
  }
});
after(async () => {
  process.stdout.write = ORIGINAL_WRITE.out;
  process.stderr.write = ORIGINAL_WRITE.err;
  for (const h of LAB.hosts) await h.close().catch(() => {});
  await LAB.jwks?.close();
  await LAB.backend?.close();
  for (const [key, value] of Object.entries(LAB.env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  globalThis.__parts = undefined;
  if (LAB.tmp) rmSync(LAB.tmp, { recursive: true, force: true });
});
async function startLabHost(env = {}) {
  assert.equal(LAB.failure, null, LAB.failure ?? '');
  const file = join(LAB.app, `luxel.config.h${++hostCount}.json`);
  writeFileSync(file, JSON.stringify({ ...LAB.base, identity: { ...LAB.base.identity, jwksUrl: LAB.jwks.url, jwksMinRefreshSeconds: 1, jwksCacheSeconds, clockSkewSeconds: 0 } }));
  const saved = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
    const started = await timedHosts.start(file, 0);
    LAB.hosts.push(started);
    return `http://127.0.0.1:${started.port}`;
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/* ── requests ── */
const NAV = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
const api = (o) => ({ Origin: o, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' });
/** One request. `onLine(line, index)` runs as each whole line of the body arrives; `lines` are those lines. */
function send(origin, path, { method = 'GET', headers = {}, body, onLine } = {}) {
  const url = new URL(`${origin}${path}`);
  return new Promise((resolve) => {
    const r = httpRequest({ host: url.hostname, port: url.port, path: `${url.pathname}${url.search}`, method, headers: { ...headers, ...(body !== undefined ? { 'Content-Length': Buffer.byteLength(body) } : {}) } }, (res) => {
      let text = '';
      let held = '';
      const lines = [];
      res.setEncoding('utf8');
      res.on('data', (d) => {
        text += d;
        held += d;
        for (let at = held.indexOf('\n'); at >= 0; at = held.indexOf('\n')) {
          const line = held.slice(0, at);
          held = held.slice(at + 1);
          lines.push({ line, at: Date.now() });
          onLine?.(line, lines.length - 1);
        }
      });
      const done = (cut) => resolve({ status: res.statusCode, headers: res.headers, text, lines, rest: held, cut });
      res.on('end', () => done(false));
      res.on('error', () => done(true));
    });
    r.on('error', (error) => resolve({ status: 0, headers: {}, text: '', lines: [], error }));
    r.end(body);
  });
}
const sessionCookie = (r) => [r.headers?.['set-cookie'] ?? []].flat().find((c) => /^__Host-luxel_session=[A-Za-z0-9_-]{43};/.test(c))?.split(';')[0];
async function signIn(origin, sub, t = token(sub)) {
  const page = await send(origin, '/dom/board', { headers: { ...NAV, ...bearer(t) } });
  assert.equal(page.status, 200, `sign-in page for ${sub}: ${page.status} ${page.text.slice(0, 160)}`);
  const cookie = sessionCookie(page);
  assert.ok(cookie, `sign-in page for ${sub}: a session cookie`);
  return { cookie, token: t, key: hashSessionId(cookie.split('=')[1]), userId: `kc-${sub}` };
}
async function boardState(origin, s, t = s.token) {
  const r = await send(origin, '/_luxel/view/board', { headers: { ...api(origin), ...bearer(t), ...(s.cookie ? { Cookie: s.cookie } : {}) } });
  assert.equal(r.status, 200, `board state: ${r.status} ${r.text.slice(0, 160)}`);
  const body = JSON.parse(r.text);
  return { csrf: r.headers['x-luxel-csrf'], viewToken: body.viewToken, stateVersion: body.stateVersion, cookie: sessionCookie(r) };
}
const READ = () => LAB.manifest.events.find((e) => e.read && /refresh/.test(e.event)).event;
function refresh(origin, s, st, { t = s.token, onLine } = {}) {
  const body = encodeEventRequest(LAB.manifest, { event: READ(), stateVersion: st.stateVersion, payload: {} });
  return send(origin, '/_luxel/event', { method: 'POST', body, onLine, headers: { ...api(origin), 'Content-Type': 'application/json', ...bearer(t), Cookie: s.cookie, 'X-CSRF-Token': st.csrf, Avt: st.viewToken } });
}
/** A pending value the test settles when it chooses. */
function pendingValue() {
  let settle;
  let fail;
  const promise = new Promise((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  return { promise, settle, fail };
}
test('gateway-jwt, real host: a read in parts passes the gate; the first line does not wait; the store is only read after the head', async () => {
  const origin = await startLabHost();
  const s = await signIn(origin, 'alice');
  const st = await boardState(origin, s);
  const total = pendingValue();
  hooks().pending = () => ({ total: total.promise });
  const logMark = LOGS.length;
  let storeMark;
  let firstAt = 0;
  const r = await refresh(origin, s, st, {
    onLine: (_line, index) => {
      if (index !== 0) return;
      firstAt = Date.now();
      storeMark = LAB.backend.mark();
      setTimeout(() => total.settle('41 contacts'), 150);
    },
  });
  assert.equal(r.status, 200, r.text.slice(0, 200));
  assert.match(String(r.headers['content-type']), /^application\/x-ndjson/);
  assert.equal(r.headers['x-luxel-parts'], '1');
  assert.equal(r.headers['content-encoding'], undefined, 'a response in parts is not compressed');
  assert.equal(r.lines.length, 2, r.text);
  assert.equal(r.rest, '');
  assert.ok(r.lines[1].at - firstAt >= 120, `the first line left before the pending value settled (${r.lines[1].at - firstAt} ms apart)`);
  assert.ok(r.lines[0].line.includes(`settled-${s.userId}`), 'line 1: the settled state');
  assert.ok(r.lines[0].line.includes('{"t":"","s":"p"}'), `line 1: the pending zone is empty and marked processing (wire "s":"p"): ${r.lines[0].line}`);
  assert.ok(r.lines[1].line.includes('"s":"i"'), 'line 2: the zone is idle again');
  assert.ok(!r.lines[0].line.includes('41 contacts'));
  assert.ok(r.lines[1].line.includes('41 contacts'), 'line 2: the late value');
  // What replaces "no store calls after the head" (ADR-072 decision 9): exactly one read of the session for the one
  // later line (the gate's check); nothing is opened, confirmed, ended or written.
  assert.deepEqual(LAB.backend.since(storeMark).map((o) => o.op), ['validate'], 'after the head: one session read for the one later line, and nothing else');
  assert.ok(await LAB.backend.live(s.key), 'the session is untouched');
  await sleep(20);
  assert.equal(hooks().signals.at(-1).aborted, true, 'ctx.signal aborts when the response has ended');
  const logged = LOGS.slice(logMark).join('');
  assert.match(logged, /"luxel\.parts"/, 'the response is logged as luxel.parts');
  assertNoToken('the body', r.text);
  assertNoToken('the logs', logged);
});

test('gateway-jwt, real host: the user revoked between parts receives no further state', async () => {
  const origin = await startLabHost();
  const s = await signIn(origin, 'bob');
  const st = await boardState(origin, s);
  const total = pendingValue();
  hooks().pending = () => ({ total: total.promise });
  const r = await refresh(origin, s, st, {
    onLine: async (_line, index) => {
      if (index !== 0) return;
      await LAB.backend.revokeUser(s.userId);
      total.settle('secret-total-of-bob');
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.lines.length, 2, r.text);
  assert.ok(!r.text.includes('secret-total-of-bob'), 'the late value was not sent');
  assert.ok(r.lines[1].line.includes('UNAUTHENTICATED'), r.lines[1].line);
  assert.equal(await LAB.backend.live(s.key), false);
  assertNoToken('the body', r.text);
});

test('gateway-jwt, real host: a token that expires between parts receives no further state', async () => {
  const origin = await startLabHost();
  const s = await signIn(origin, 'carol');
  const st = await boardState(origin, s);
  const exp = nowS() + 2;
  const short = token('carol', { exp });
  const total = pendingValue();
  hooks().pending = () => ({ total: total.promise });
  const r = await refresh(origin, s, st, {
    t: short,
    onLine: async (_line, index) => {
      if (index !== 0) return;
      await sleep(Math.max(0, exp * 1000 + 300 - Date.now()));
      total.settle('secret-total-of-carol');
    },
  });
  assert.equal(r.status, 200, r.text.slice(0, 200));
  assert.equal(r.lines.length, 2, r.text);
  assert.ok(!r.text.includes('secret-total-of-carol'), 'the late value was not sent');
  assert.ok(r.lines[1].line.includes('UNAUTHENTICATED'), r.lines[1].line);
  assertNoToken('the body', r.text);
});

test('gateway-jwt, real host: a key-set outage between parts receives no further state (retry)', async () => {
  const origin = await startLabHost();
  const s = await signIn(origin, 'dave');
  const st = await boardState(origin, s);
  const total = pendingValue();
  hooks().pending = () => ({ total: total.promise });
  const r = await refresh(origin, s, st, {
    onLine: async (_line, index) => {
      if (index !== 0) return;
      // The held keys expire and their refresh fails, through a concurrent request (as adv-s1-outage does).
      LAB.jwks.state.fail = true;
      timedHosts.expire(Number(new URL(origin).port));
      const trigger = await send(origin, '/dom/board', { headers: { ...NAV, ...bearer(token('outage-trigger')) } });
      assert.equal(trigger.status, 503, `the concurrent request whose key set refresh fails: ${trigger.status}`);
      total.settle('secret-total-of-dave');
    },
  });
  LAB.jwks.state.fail = false;
  assert.equal(r.status, 200, r.text.slice(0, 200));
  assert.equal(r.lines.length, 2, r.text);
  assert.ok(!r.text.includes('secret-total-of-dave'), 'the late value was not sent');
  assert.ok(r.lines[1].line.includes('INTERNAL'), r.lines[1].line);
  assert.ok(await LAB.backend.live(s.key), 'an outage ends no session');
});

// The 200 case of "the response that delivers a session is sent whole" is proven with the gate's hooks in
// parts-guard.test.mjs ("held whole, as before"). NOT REACHED here through public interfaces: on this host a read
// sent with a token but without the session's cookie opens a new session, and the view token of the other session
// is refused before any handler runs. What is asserted is that such a request never answers in parts.
test('gateway-jwt, real host: a read whose request opens a session (token, no cookie) is answered whole, never in parts', async () => {
  const origin = await startLabHost();
  const s = await signIn(origin, 'erin');
  const st = await boardState(origin, s);
  let asked = 0;
  hooks().pending = () => {
    asked += 1;
    return { total: Promise.resolve('40 contacts') };
  };
  const body = encodeEventRequest(LAB.manifest, { event: READ(), stateVersion: st.stateVersion, payload: {} });
  const r = await send(origin, '/_luxel/event', { method: 'POST', body, headers: { ...api(origin), 'Content-Type': 'application/json', ...bearer(s.token), 'X-CSRF-Token': st.csrf, Avt: st.viewToken } });
  assert.equal(r.headers['x-luxel-parts'], undefined, `no parts header (status ${r.status})`);
  assert.doesNotMatch(String(r.headers['content-type']), /ndjson/);
  assert.equal(r.status, 401, r.text.slice(0, 200));
  assert.equal(asked, 0, 'the handler did not run');
  assert.ok(!r.text.includes('40 contacts'));
  assertNoToken('the body', r.text);
});

test('gateway-jwt, real host: a late value that holds the request\'s token is refused at its line', async () => {
  const origin = await startLabHost();
  const s = await signIn(origin, 'frank');
  const st = await boardState(origin, s);
  hooks().pending = (tokenOfRequest) => ({ total: sleep(50).then(() => `echo ${tokenOfRequest}`) });
  const r = await refresh(origin, s, st);
  assert.equal(r.status, 200);
  assert.equal(r.lines.length, 2, r.text);
  assert.ok(r.lines[1].line.includes('INTERNAL'), r.lines[1].line);
  assertNoToken('the body', r.text);
});

test('gateway-jwt, real host: LUXEL_PARTS=0 answers whole through the gate, as 0.2.3', async () => {
  const origin = await startLabHost({ LUXEL_PARTS: '0' });
  const s = await signIn(origin, 'gina');
  const st = await boardState(origin, s);
  hooks().pending = () => ({ total: sleep(60).then(() => '39 contacts') });
  const r = await refresh(origin, s, st);
  assert.equal(r.status, 200, r.text.slice(0, 200));
  assert.equal(r.headers['x-luxel-parts'], undefined);
  assert.match(String(r.headers['content-type']), /^application\/json/);
  assert.ok(r.text.includes('39 contacts') && r.text.includes(`settled-${s.userId}`));
  assert.ok(!r.text.includes('"processing"'));
});

test('gateway-jwt, real host (review 5): values the screen API refuses are consumed: a pending value that fails later does not end the host', async () => {
  const origin = await startLabHost();
  const s = await signIn(origin, 'hugo');
  const st = await boardState(origin, s);
  const unhandled = [];
  const listener = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', listener);
  try {
    const stray = LAB.manifest.events.filter((e) => e.read).map((e) => e.event).find((name) => /stray/.test(name));
    assert.ok(stray, 'the stray read is in the manifest');
    const body = encodeEventRequest(LAB.manifest, { event: stray, stateVersion: st.stateVersion, payload: {} });
    const r = await send(origin, '/_luxel/event', { method: 'POST', body, headers: { ...api(origin), 'Content-Type': 'application/json', ...bearer(s.token), Cookie: s.cookie, 'X-CSRF-Token': st.csrf, Avt: st.viewToken } });
    assert.equal(r.status, 500, r.text.slice(0, 160));
    assert.ok(!r.text.includes('never shown'));
    await sleep(120);
    assert.deepEqual(unhandled, [], 'the value that failed after the refusal was consumed');
    // The host still answers.
    hooks().pending = () => ({ total: Promise.resolve('still here') });
    const again = await refresh(origin, s, await boardState(origin, s));
    assert.equal(again.status, 200);
    assert.ok(again.text.includes('still here'));
  } finally {
    process.off('unhandledRejection', listener);
  }
});
