// Sprint 13.5, S1-A (b): the logout cookie. Ninth decision set (docs/sprints/13.5-owner-decisions-2026-12-04-set9.md,
// item 2 (b)) over the seventh (13.5-owner-decisions-2026-12-04-set7.md, items 3 and 5), and review S1v:
//
//   - blocker (item 5): an early sign-out refusal whose closes of the session all fail must still clear the cookie.
//     Every refusal of the sign-out route, of the sign-out form and of an event that signs out goes through the
//     cookie-clearing writer; a close that was not acknowledged after its retries fails closed AND clears the cookie;
//   - major: the close of an existing session was an unbounded store call. It is bounded in time (the close's
//     deadline: luxel-host's LUXEL_OPEN_CONFIRM_MS, 400 ms here) and in calls (3 calls of logout, then 1 abandon), and
//     a store that hangs cannot hold the request past that deadline.
//
// The real luxel-host (the screen-app fixture built with identity.mode "gateway-jwt" and one extra screen, `probe`,
// with an event that signs out), over the memory session store wrapped (watchSessionStore) so a test can make the
// store's `logout` and `abandon` fail or hang for ONE session. A real PostgreSQL store is tests/sessions; the bounded close itself is also
// tested at unit level (packages/gateway/test/identity.test.ts).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createMemorySessionStore, hashSessionId, watchSessionStore } from '@luxel-framework/gateway';
import { encodeEventRequest } from '@luxel-framework/protocol';
import { clearsSession, jwk, makeKeys, sessionCookieOf, signJwt, startJwksServer } from './hosts/identity-kit.mjs';
import { hostsWithJwksClock, jwksCacheSeconds } from './hosts/jwks-clock.mjs';

const timedHosts = hostsWithJwksClock();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-gateway-s1a-logout');
const ISS = 'https://sso.example.test/realms/s1a';
/** The close's deadline of this file's host (LUXEL_OPEN_CONFIRM_MS: the default of identity's closeWaitMs). */
const CLOSE_WAIT_MS = 400;
/** How long a client waits for an answer before it gives up (a request held by a store that hangs). */
const CLIENT_WAIT_MS = 6_000;
const keys = makeKeys();
const nowSeconds = () => Math.floor(Date.now() / 1000);
const token = (sub, exp = nowSeconds() + 3600) => signJwt({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1' }, { iss: ISS, sub, aud: 'account', azp: 'luxel-pilot', iat: nowSeconds() - 5, exp, name: `Name of ${sub}` }, keys.rsa.privateKey);
/** A token that verifies now and stops holding about two seconds from now (the host's skew is 0 here). */
const shortToken = (sub) => {
  const exp = nowSeconds() + 2;
  return { token: token(sub, exp), expiresAt: exp * 1000 + 150 };
};
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const NAV = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
const api = (o) => ({ Origin: o, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' });
/** The sign-out form of a `<Logout>`: a same-origin navigation the browser submits by itself (no CSRF header). */
const FORM = (o) => ({ Origin: o, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' });
let subjects = 0;
const sub = (name) => `${name}-${++subjects}`;

const LAB = Symbol.for('luxel.test.s1a-logout');
const lab = { store: null, limiter: null, event: null };
globalThis[LAB] = lab;
const BINDINGS = `
import { createRateLimiter } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
const lab = globalThis[Symbol.for('luxel.test.s1a-logout')];
export const sessionStore = lab.store;
export const identityPrincipal = (claims) => ({ userId: 'kc-' + claims.sub, roles: ['user'], displayName: String(claims.name ?? '') });
const inner = createRateLimiter({ capacity: 100000, refillPerSecond: 100000 });
// The test may hold a request in its session's bucket (the sign-out's wait before the end).
export const rateLimiter = { kind: 'memory', shared: false, async take(key) { if (lab.limiter) await lab.limiter(key); return inner.take(key); } };
export const eventStore = createMemoryEventStore();
export const formatMoney = (cents) => String(cents);
export const scopes = { contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids) };
`;
const PROBE = `import { allow, input, screen, text } from '@luxel-framework/server/screen';
import { Action, Field, Stack, Status, Text, View } from '@luxel-framework/ui';
import login from './login.screen.js';
const s = screen({ state: { line: text() } });
const lab = () => (globalThis as any)[Symbol.for('luxel.test.s1a-logout')];
export default s.define({ subject: 'none',
  route: { loginView: login },
  lockScope: 'user',
  load: s.load(allow(['user']), async (ctx: any) => ctx.snapshot(1, { line: 'secret-' + ctx.session.userId })),
  events: {
    leave: s.event({ target: 'own', policy: allow(['user']), inputs: { reason: input({ maxLength: 60, required: true }) } }, async ({ reason }: any, ctx: any) => {
      if (lab().event) await lab().event(ctx);
      return ctx.update({ line: 'bye-secret-' + reason }).signOut().navigate('contacts');
    }),
  },
  view: ({ state, events }: any) => (
    <View title="Probe" dataClass="internal">
      <Text id="line" bind={state.line} />
      <Stack as="form">
        <Field for={events.leave.inputs.reason} label="Leave" />
        <Action id="leave" event={events.leave} status="result">Leave</Action>
      </Stack>
      <Status id="result" />
    </View>
  ),
});
`;

/**
 * The memory store, wrapped with watchSessionStore (stage S1-A: the one wrapper luxel-host admits under gateway-jwt,
 * docs/guide/support-matrix.md): `faults[op]` = { id, mode: 'fail' | 'hang', during? } makes every call of that op for
 * that session fail before the store runs (with an error that QUOTES the id and its key, as a driver may) or never
 * answer. `calls` records every call of `logout` and `abandon`.
 */
function faulty(inner) {
  const calls = [];
  const faults = {};
  const store = watchSessionStore(inner, {
    before({ method: op, args: [id] }) {
      if (op !== 'logout' && op !== 'abandon') return;
      calls.push({ op, id });
      const fault = faults[op];
      if (!fault || fault.id !== id) return;
      if (fault.mode === 'hang') return new Promise(() => {});
      const failure = () => Promise.reject(new Error(`the store is down (${op} of ${id}, key ${hashSessionId(id)})`));
      // `during(n)`: awaited inside the n-th failing call of this op (e.g. the key set fails while the store answers).
      if (fault.during) {
        fault.count = (fault.count ?? 0) + 1;
        return fault.during(fault.count).then(failure);
      }
      return failure();
    },
  });
  return { calls, faults, store };
}

let host;
let origin;
let jwks;
let manifest;
const inner = createMemorySessionStore();
const wrapped = faulty(inner);
const logs = [];
const env = {};
const output = { out: process.stdout.write.bind(process.stdout), err: process.stderr.write.bind(process.stderr) };
const capture = (stream) => (chunk, ...rest) => {
  const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
  if (text.startsWith('{"ts":') || text.startsWith('{"access":')) {
    logs.push(text);
    return true;
  }
  return output[stream](chunk, ...rest);
};

before(async () => {
  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_ENV', 'LUXEL_STREAM', 'LUXEL_OPEN_CONFIRM_MS', 'LUXEL_OPEN_DELIVERY_MS', 'LUXEL_OPEN_CLOCK_MARGIN_MS']) {
    env[key] = process.env[key];
    delete process.env[key];
  }
  process.env.LUXEL_VIEW_KEYS = `s1a:${Buffer.alloc(32, 14).toString('base64')}`;
  jwks = await startJwksServer([jwk(keys.rsa.publicKey, 'rsa-1')]);
  mkdirSync(TMP, { recursive: true });
  const app = mkdtempSync(join(TMP, 'app-'));
  cpSync(FIXTURE, app, { recursive: true });
  const configTs = join(app, 'luxel.config.ts');
  writeFileSync(configTs, readFileSync(configTs, 'utf8').replace("  home: '/dom/contacts',", `  home: '/dom/contacts',\n  identity: { mode: 'gateway-jwt', issuer: '${ISS}', audience: 'account', authorizedParty: 'luxel-pilot', jwksUrl: 'http://127.0.0.1:9/jwks' },`));
  writeFileSync(join(app, 'server', 'bindings.mjs'), BINDINGS);
  writeFileSync(join(app, 'src', 'screens', 'probe.screen.tsx'), PROBE);
  const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: app, encoding: 'utf8' });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  const built = JSON.parse(readFileSync(join(app, 'luxel.config.json'), 'utf8'));
  manifest = JSON.parse(readFileSync(join(app, built.views.probe.manifest), 'utf8'));
  // The sign-out form answers 303 to the (static, public) sign-in page; the token's time is judged without skew.
  writeFileSync(join(app, 'luxel.config.json'), JSON.stringify({ ...built, logout: '/dom/login', identity: { ...built.identity, jwksUrl: jwks.url, jwksMinRefreshSeconds: 1, jwksCacheSeconds, clockSkewSeconds: 0 } }));
  lab.store = wrapped.store;
  process.env.LUXEL_OPEN_CONFIRM_MS = String(CLOSE_WAIT_MS);
  process.stdout.write = capture('out');
  process.stderr.write = capture('err');
  host = await timedHosts.start(join(app, 'luxel.config.json'), 0);
  delete process.env.LUXEL_OPEN_CONFIRM_MS;
  origin = `http://127.0.0.1:${host.port}`;
});
after(async () => {
  process.stdout.write = output.out;
  process.stderr.write = output.err;
  await host?.close();
  await jwks?.close();
  delete globalThis[LAB];
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(TMP, { recursive: true, force: true });
});

/** One request on its own connection; `{ status: undefined, held: true }` when no answer came within CLIENT_WAIT_MS. */
function call(path, { method = 'GET', headers = {}, body } = {}) {
  const url = new URL(`${origin}${path}`);
  const sentAt = Date.now();
  return new Promise((resolve) => {
    const r = request({ host: url.hostname, port: url.port, path: url.pathname, method, headers: { ...headers, ...(body === undefined ? {} : { 'Content-Length': Buffer.byteLength(body) }) }, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => {
        clearTimeout(timer);
        resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8'), cookies: [res.headers['set-cookie'] ?? []].flat(), ms: Date.now() - sentAt });
      });
    });
    const timer = setTimeout(() => {
      r.destroy();
      resolve({ status: undefined, headers: {}, text: '', cookies: [], ms: Date.now() - sentAt, held: true });
    }, CLIENT_WAIT_MS);
    r.on('error', () => {});
    r.end(body);
  });
}
const idOf = (cookie) => cookie.slice(cookie.indexOf('=') + 1);

/** A signed-in session (the probe page with a token), and its state's CSRF and view tokens. */
async function signIn(subject, t = token(subject)) {
  const page = await call('/dom/probe', { headers: { ...NAV, ...auth(t) } });
  assert.equal(page.status, 200, `the sign-in page: ${page.status} ${page.text.slice(0, 120)}`);
  const cookie = sessionCookieOf(page);
  assert.ok(cookie, 'the sign-in page delivers a session');
  const state = await call('/_luxel/view/probe', { headers: { ...api(origin), ...auth(t), Cookie: cookie } });
  assert.equal(state.status, 200, `the state: ${state.status} ${state.text.slice(0, 120)}`);
  return { cookie, id: idOf(cookie), token: t, csrf: state.headers['x-luxel-csrf'], viewToken: JSON.parse(state.text).viewToken, stateVersion: JSON.parse(state.text).stateVersion };
}
/** The three ways a session ends at its user's request. */
const WAYS = {
  'the sign-out route': (s, { csrf = s.csrf } = {}) => call('/_luxel/logout', { method: 'POST', headers: { ...api(origin), ...auth(s.token), Cookie: s.cookie, 'X-CSRF-Token': csrf } }),
  'the sign-out form': (s) => call('/_luxel/logout', { method: 'POST', headers: { ...FORM(origin), ...auth(s.token), Cookie: s.cookie } }),
  'an event that signs out': (s) =>
    call('/_luxel/event', {
      method: 'POST',
      body: encodeEventRequest(manifest, { event: 'leave', eventId: randomUUID(), stateVersion: s.stateVersion, payload: { reason: 'done' } }),
      headers: { ...api(origin), 'Content-Type': 'application/json', ...auth(s.token), Cookie: s.cookie, 'X-CSRF-Token': s.csrf, Avt: s.viewToken },
    }),
};
const reset = () => {
  for (const key of Object.keys(wrapped.faults)) delete wrapped.faults[key];
  lab.limiter = null;
  lab.event = null;
};
/** The store's close calls for one session since `from`. */
const closesOf = (id, from) => wrapped.calls.slice(from).filter((entry) => entry.id === id).map((entry) => entry.op);
/** A refusal: nothing of the view, the answer, or the session; no session cookie (a clearing one is checked apart). */
function assertRefusal(where, answer, status) {
  assert.equal(answer.held, undefined, `${where}: answered (not held by the store)`);
  assert.equal(answer.status, status, `${where}: ${answer.status} ${answer.text.slice(0, 120)}`);
  assert.ok(!/secret-|"ops"|"navigate"|"viewToken"|"zones"/.test(answer.text), `${where}: no data`);
  assert.deepEqual(answer.cookies.filter((cookie) => /^__Host-luxel_session=[^;]/.test(cookie)), [], `${where}: no session cookie`);
  assert.equal(answer.headers.location, undefined, `${where}: no redirect of a successful sign-out`);
}
/** Item 6: no log line since `from` holds the session id or its store key (the store's errors quote both). */
function assertNotLogged(where, id, from) {
  for (const line of logs.slice(from)) assert.ok(!line.includes(id) && !line.includes(hashSessionId(id)), `${where}: a log line holds the session id or its key`);
}

test('S1-A (b), set 7 item 5: a user\'s own end of the session whose closes ALL fail (3 calls of logout, then the abandon) fails closed and CLEARS THE COOKIE: the generic 503, no data, no redirect, through the sign-out route, the sign-out form and an event that signs out; control: the same end acknowledged is the ordinary success', async () => {
  for (const [way, send] of Object.entries(WAYS)) {
    try {
      const s = await signIn(sub('all-fail'));
      wrapped.faults.logout = { id: s.id, mode: 'fail' };
      wrapped.faults.abandon = { id: s.id, mode: 'fail' };
      const from = wrapped.calls.length;
      const fromLogs = logs.length;
      const answer = await send(s);
      assertRefusal(way, answer, 503);
      assert.ok(clearsSession(answer), `${way}: a Set-Cookie that clears the session cookie`);
      assert.deepEqual(closesOf(s.id, from), ['logout', 'logout', 'logout', 'abandon'], `${way}: three calls of the close, then the abandon, once`);
      assert.ok(await inner.resolve(s.id), `${way}: the session stays in the store (the recorded gap); the browser's cookie is cleared`);
      assertNotLogged(way, s.id, fromLogs);
      reset();
      await inner.logout(s.id);
    } finally {
      reset();
    }
  }
  // Controls: the same requests, nothing failing.
  for (const [way, send] of Object.entries(WAYS)) {
    const s = await signIn(sub('control'));
    const answer = await send(s);
    assert.equal(answer.status, { 'the sign-out route': 204, 'the sign-out form': 303, 'an event that signs out': 200 }[way], `${way}, control: ${answer.status} ${answer.text.slice(0, 120)}`);
    assert.ok(clearsSession(answer), `${way}, control: the cookie is cleared`);
    assert.equal(await inner.resolve(s.id), null, `${way}, control: the session is ended`);
  }
});

test('S1-A (b), set 7 item 5: the close fails and the abandon is acknowledged: the session is ended and the request still fails closed (503, no data); the old cookie names nothing (no cookie needed, as the adversarial class X requires)', async () => {
  for (const [way, send] of Object.entries(WAYS)) {
    try {
      const s = await signIn(sub('abandoned'));
      wrapped.faults.logout = { id: s.id, mode: 'fail' };
      const from = wrapped.calls.length;
      const answer = await send(s);
      assertRefusal(way, answer, 503);
      assert.deepEqual(answer.cookies, [], `${way}: no cookie of any kind`);
      assert.deepEqual(closesOf(s.id, from), ['logout', 'logout', 'logout', 'abandon'], `${way}: three calls, then the abandon`);
      assert.equal(await inner.resolve(s.id), null, `${way}: the session is ended`);
    } finally {
      reset();
    }
  }
});

test('S1-A (b), S1v major: a store whose logout and abandon never answer cannot hold the request past the close\'s deadline: the answer is the fail-closed 503 with the clearing cookie, within the bound (sign-out route, form, event; and the gate\'s close of a previous session on the sign-out route)', async () => {
  const BOUND = CLOSE_WAIT_MS + 1_500;
  for (const [way, send] of Object.entries(WAYS)) {
    try {
      const s = await signIn(sub('hang'));
      wrapped.faults.logout = { id: s.id, mode: 'hang' };
      wrapped.faults.abandon = { id: s.id, mode: 'hang' };
      const from = wrapped.calls.length;
      const answer = await send(s);
      assertRefusal(way, answer, 503);
      assert.ok(answer.ms < BOUND, `${way}: answered within the bound (${answer.ms} ms, bound ${BOUND} ms)`);
      assert.ok(clearsSession(answer), `${way}: the cookie is cleared`);
      // The first logout call never answers: no other is sent after the deadline; the abandon is sent once.
      assert.deepEqual(closesOf(s.id, from), ['logout', 'abandon'], `${way}: one logout (it hung until the deadline), then the abandon`);
    } finally {
      reset();
    }
  }
  // The identity gate's close of the session a request carries (a token of another subject on the sign-out route).
  try {
    const s = await signIn(sub('hang-previous'));
    wrapped.faults.logout = { id: s.id, mode: 'hang' };
    wrapped.faults.abandon = { id: s.id, mode: 'hang' };
    const answer = await call('/_luxel/logout', { method: 'POST', headers: { ...api(origin), ...auth(token(sub('next'))), Cookie: s.cookie, 'X-CSRF-Token': s.csrf } });
    assertRefusal('another subject on the sign-out route', answer, 503);
    assert.ok(answer.ms < BOUND, `the gate's close: within the bound (${answer.ms} ms)`);
    assert.ok(clearsSession(answer), 'the gate\'s close: the cookie is cleared');
  } finally {
    reset();
  }
});

test('S1-A (b), the S1v blocker: an EARLY sign-out refusal (the credential stopped holding while the route waited, before the end) whose close of the session all fail goes through the cookie-clearing writer: the 401 carries the clearing cookie; the same for an early refusal of another kind (a wrong CSRF token, answered by the response gate) and for an event that signs out refused at its commit', async () => {
  const cases = [
    // mayEnd: the sign-out route's check right before the end (live() closes the session, which fails).
    ['the sign-out route, the check before the end', (s) => WAYS['the sign-out route'](s), 's:'],
    ['the sign-out form, the check before the end', (s) => WAYS['the sign-out form'](s), 's:'],
    // An early refusal written by the route (a wrong CSRF token): the response gate's check closes the session.
    ['the sign-out route, a wrong CSRF token', (s) => WAYS['the sign-out route'](s, { csrf: 'x'.repeat(s.csrf.length) }), 's:'],
    // The event's handler outlives the token: the commit's check refuses, the response gate closes the session.
    ['an event that signs out, refused at its commit', (s) => WAYS['an event that signs out'](s), 'event'],
  ];
  for (const [where, send, holdAt] of cases) {
    try {
      const subject = sub('early');
      const { token: t, expiresAt } = shortToken(subject);
      const s = await signIn(subject, t);
      wrapped.faults.logout = { id: s.id, mode: 'fail' };
      wrapped.faults.abandon = { id: s.id, mode: 'fail' };
      let armed = true;
      const hold = async () => {
        if (!armed) return;
        armed = false;
        await sleep(Math.max(0, expiresAt - Date.now()));
      };
      if (holdAt === 'event') lab.event = hold;
      else lab.limiter = (key) => (key.startsWith(holdAt) ? hold() : undefined);
      const from = wrapped.calls.length;
      const fromLogs = logs.length;
      const answer = await send(s);
      assertRefusal(where, answer, 401);
      assert.ok(clearsSession(answer), `${where}: the refusal clears the cookie (the session may still be in the store)`);
      assert.deepEqual(closesOf(s.id, from).slice(0, 4), ['logout', 'logout', 'logout', 'abandon'], `${where}: the close was retried, then abandoned (control: the refusal came from a failed close)`);
      assert.ok(await inner.resolve(s.id), `${where}: control: the session is still in the store`);
      assertNotLogged(where, s.id, fromLogs);
      reset();
      await inner.logout(s.id);
    } finally {
      reset();
    }
  }
  // Control: the same early refusal with the close acknowledged is the 401, and the session is gone (its cookie names
  // nothing; no clearing cookie is required then).
  const subject = sub('early-control');
  const { token: t, expiresAt } = shortToken(subject);
  const s = await signIn(subject, t);
  lab.limiter = (key) => (key.startsWith('s:') ? sleep(Math.max(0, expiresAt - Date.now())) : undefined);
  const answer = await WAYS['the sign-out route'](s);
  reset();
  assertRefusal('control', answer, 401);
  assert.equal(await inner.resolve(s.id), null, 'control: the session is closed');
});

test('S1-A (b), round 1 blocker, set 7 item 5: a key set outage that begins during the FINAL failed call of the close (the third logout) stops the close (no abandon during an outage) and the request fails closed WITH the clearing cookie: the generic 503, no data, through the sign-out route, the sign-out form and an event that signs out; the session may stay in the store, but the browser drops its cookie', async () => {
  const BOUND = CLOSE_WAIT_MS + 1_500;
  /** The held keys expire and the provider fails their refresh. */
  const outage = async () => {
    jwks.state.fail = true;
    timedHosts.expire(host.port);
    const unknownKid = signJwt({ alg: 'RS256', typ: 'JWT', kid: 'rsa-gone' }, { iss: ISS, sub: 'nobody', aud: 'account', azp: 'luxel-pilot', iat: nowSeconds() - 5, exp: nowSeconds() + 60 }, keys.rsa.privateKey);
    const probe = await call('/_luxel/view/probe', { headers: { ...api(origin), ...auth(unknownKid) } });
    assert.equal(probe.status, 503, 'the key set is unusable now (its fetch failed)');
  };
  for (const [way, send] of Object.entries(WAYS)) {
    try {
      const s = await signIn(sub('outage-final'));
      wrapped.faults.logout = { id: s.id, mode: 'fail', during: (n) => (n === 3 ? outage() : Promise.resolve()) };
      wrapped.faults.abandon = { id: s.id, mode: 'fail' };
      const from = wrapped.calls.length;
      const fromLogs = logs.length;
      const answer = await send(s);
      assertRefusal(way, answer, 503);
      assert.ok(answer.ms < BOUND, `${way}: within the bound (${answer.ms} ms)`);
      assert.ok(clearsSession(answer), `${way}: the 503 carries the clearing cookie (the session may still be in the store)`);
      assert.deepEqual(closesOf(s.id, from), ['logout', 'logout', 'logout'], `${way}: three calls, and nothing more asked of the store during the outage`);
      assert.ok(await inner.resolve(s.id), `${way}: control: the session is still in the store (the recorded gap)`);
      assertNotLogged(way, s.id, fromLogs);
      reset();
      await inner.logout(s.id);
    } finally {
      reset();
      jwks.state.fail = false;
      // The next fetch (after the cool-down) works again.
      await sleep(1_100);
    }
  }
});
