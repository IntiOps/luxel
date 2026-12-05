// Sprint 13.5, S1, round 21 (blind review S1u) under the owner's seventh decision set of 2026-12-04
// (docs/sprints/13.5-owner-decisions-2026-12-04-set7.md; ADR-065 §13 and §24, M-OPEN and M-GATE). One test, at
// least, for each item the tests can enforce:
//
//   1. confirm(id) and the check after it both happen BEFORE any byte of the response is written. After the head is
//      written there are NO store calls.
//   2. The check after confirm is the last one. A revocation that arrives after it applies to the next request.
//   3. If confirm fails, times out or answers ambiguously, or the last check refuses: 401/503 with no cookie, and the
//      session is closed with retries (bounded; the bound is recorded in ADR-065).
//   4. A HEAD request never opens a session.
//   5. If revoking a previous session still fails after the retries: fail closed and clear the cookie.
//   6. The id of an undelivered session is never written to logs.
//   (7. A confirmed orphan is a recorded gap. The test of item 3's bound shows that state and what is logged.)
//
// How "before the head" is observed. One counter orders everything in this process: each call of the session store
// (when it starts, when it is answered) and each head a server of this file writes. In Part A the store is the
// test's wrapper around the real one, and the head is seen at `http.ServerResponse.prototype.writeHead`, the one
// function every head of luxel-host goes through (the response gate holds a response by replacing the methods of the
// response object; what it finally calls is this one). In Part B the hooks of the gateway and the test server's own
// `writeHead` do the same.
//
// Part A: the real luxel-host (the fixture app built with identity.mode "gateway-jwt") on the memory store, and one with
// short bounds (LUXEL_OPEN_CONFIRM_MS, LUXEL_OPEN_DELIVERY_MS, LUXEL_OPEN_CLOCK_MARGIN_MS). The ninth owner set (stage
// S1-A, docs/guide/support-matrix.md) refuses at startup the two other hosts this file had: the one on the delegated
// store over HTTP (LUXEL-M002) and the one that streams its pages (LUXEL-M001). Their rows and tests are kept, set
// aside for S1-C and S1-B (DEFERRED); the test that required a store read after the head of a streamed page (it
// contradicted the seventh set, item 1) is replaced by the stage S1-A rule: no page is streamed under gateway identity.
// Part B: the gateway with stubbed session hooks, for a visitor's session (the fixture app has no dynamic public
// view). Each refusal has its control (the same request without the fault).
// A real PostgreSQL is tests/sessions; the PostgreSQL store over a fake pool is s13-5-gateway-s1t.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createDelegatedSessionStore, createGateway, createMemoryReplayGuard, createMemorySessionStore, createRateLimiter, hashSessionId, httpSessionDelegate, parseViewKeys, startHost, watchSessionStore } from '@luxel-framework/gateway';
import { PROTOCOL_VERSION } from '@luxel-framework/protocol';
import { clearsSession, DEFERRED, jwk, makeKeys, sessionCookieOf, signJwt, startJwksServer, startSessionBackend } from './hosts/identity-kit.mjs';

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
/** Waits until `check()` is true (at most `ms`). */
async function until(check, ms = 4_000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await sleep(10);
  return check();
}

/** The one counter: a store call's start and answer, and a head written, each take the next number. */
let ticks = 0;
const tick = () => ++ticks;

/**
 * One request on its own connection. `leave`: the client closes its connection with the first data ('data'), or that
 * many milliseconds after it sent the request, whatever has arrived (a number: `left` when nothing had).
 */
function call(origin, path, { method = 'GET', headers = {}, leave } = {}) {
  const url = new URL(`${origin}${path}`);
  const sentAt = Date.now();
  return new Promise((resolve, reject) => {
    const r = request({ host: url.hostname, port: url.port, path: `${url.pathname}${url.search}`, method, headers, agent: false }, (res) => {
      const headersAt = Date.now();
      const chunks = [];
      let done = false;
      const answer = (cut) => {
        if (done) return;
        done = true;
        resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8'), cookies: [res.headers['set-cookie'] ?? []].flat(), sentAt, headersAt, endAt: Date.now(), cut });
      };
      res.on('error', () => answer(true));
      res.on('data', (d) => {
        chunks.push(d);
        if (leave === 'data') {
          r.destroy();
          answer(true);
        }
      });
      res.on('end', () => answer(false));
      res.on('close', () => answer(!res.complete));
    });
    r.on('error', (error) => (typeof leave === 'number' ? undefined : reject(error)));
    if (typeof leave === 'number') {
      setTimeout(() => {
        r.destroy();
        // Resolves only when no response had arrived (a response resolves by itself).
        resolve({ status: undefined, headers: {}, text: '', cookies: [], sentAt, headersAt: undefined, endAt: Date.now(), cut: true, left: true });
      }, leave);
    }
    r.end();
  });
}

/* ════════════════════════════════════════════════════════════════════════════════════════════════════════════════
 * Part A: the real luxel-host
 * ════════════════════════════════════════════════════════════════════════════════════════════════════════════════ */

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-gateway-s1u');
const ISS = 'https://sso.example.test/realms/pilot';
const SECRET = 'test-backend-secret-0123456789abcdef-0123456789';
/** The short bounds of the host named `fast`. */
const FAST = { confirmMs: 300, deliveryMs: 1_500, marginMs: 200 };
const keys = makeKeys();
const nowSeconds = () => Math.floor(Date.now() / 1000);
const token = (sub, header = {}) => signJwt({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1', ...header }, { iss: ISS, sub, aud: 'account', azp: 'luxel-pilot', iat: nowSeconds() - 5, exp: nowSeconds() + 3600, name: `Name of ${sub}` }, keys.rsa.privateKey);
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const NAV = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
const api = (o) => ({ Origin: o, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' });
const idOf = (cookie) => cookie.slice(cookie.indexOf('=') + 1);
const cookieFor = (id) => `__Host-luxel_session=${id}`;
let subjects = 0;
/** A subject no other test uses. */
const sub = (name) => `${name}-${++subjects}`;

/** The session store of each host is the test's: the bindings take it from here when luxel-host imports them. */
const REGISTRY = Symbol.for('luxel.test.s1u');
const handedOver = [];
globalThis[REGISTRY] = { take: () => handedOver.shift() };
const BINDINGS = `
import { createRateLimiter } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
// The test's store (memory or delegated), wrapped so the test sees every call and can act while one is in flight.
export const sessionStore = globalThis[Symbol.for('luxel.test.s1u')]?.take();
export const identityPrincipal = (claims) => ({ userId: 'kc-' + claims.sub, roles: ['user'], displayName: String(claims.name ?? '') });
export const rateLimiter = createRateLimiter({ capacity: 100000, refillPerSecond: 100000 });
export const eventStore = createMemoryEventStore();
export const formatMoney = (cents) => String(cents);
export const scopes = { contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids) };
`;

/**
 * A session store that records every call of a request (its start and its answer, on the file's counter) and does
 * what a test asks. `before[op]` and `after[op]` run once around the real call; `fail[op]` calls fail before the real
 * one (a count); `lose[op]` calls are APPLIED by the real store and their answer is lost (a count); `hang[op]` holds
 * the call until the promise it holds settles. Its errors QUOTE the session id and the store's key of it, as an app's
 * store or a driver may: item 6 says no log line holds them.
 */
function recorded(inner) {
  const calls = [];
  const hooks = { before: {}, after: {}, fail: {}, lose: {}, hang: {} };
  const clear = () => {
    for (const part of Object.values(hooks)) for (const key of Object.keys(part)) delete part[key];
  };
  const quoted = (what, op, id) => new Error(`${what} (${op}${id ? ` of ${id}, key ${hashSessionId(id)}` : ''})`);
  // Ninth owner set (stage S1-A): watched with watchSessionStore, the one wrapper luxel-host admits (it admits a store
  // by the factory that made it, never by its kind): the watcher sees each call and may fail or delay it, never change
  // it. A lost answer is a call the store applied whose answer the watcher fails.
  const entries = new WeakMap();
  const idOf = (op, args) => (op === 'createAnonymous' ? args[0]?.id : op === 'rotate' ? args[2]?.id : ['resolve', 'logout', 'abandon', 'confirm'].includes(op) ? args[0] : undefined);
  const store = watchSessionStore(inner, {
    async before(call) {
      const op = call.method;
      // Not a request's call: luxel-host's own timer, and its stop.
      if (op === 'purgeExpired' || op === 'close') return;
      const id = idOf(op, call.args);
      const entry = { op, id, begin: tick(), end: null, outcome: null };
      calls.push(entry);
      entries.set(call, entry);
      const first = hooks.before[op];
      delete hooks.before[op];
      if (first) await first(id);
      if ((hooks.fail[op] ?? 0) > 0) {
        hooks.fail[op] -= 1;
        throw quoted('the store is down', op, id);
      }
      if (hooks.hang[op]) await hooks.hang[op];
    },
    async after(call, value) {
      const entry = entries.get(call);
      if (!entry) return;
      const { op } = entry;
      if (op === 'rotate' || op === 'createAnonymous') entry.id = value.id;
      if ((hooks.lose[op] ?? 0) > 0) {
        hooks.lose[op] -= 1;
        throw quoted('the answer of the store was lost', op, entry.id);
      }
      const last = hooks.after[op];
      delete hooks.after[op];
      if (last) await last(entry.id);
      entry.outcome = op === 'confirm' ? (value === true ? 'confirmed' : 'not-confirmed') : op === 'resolve' ? (value ? 'found' : 'none') : 'ok';
      entry.end = tick();
    },
    failed(call) {
      const entry = entries.get(call);
      if (!entry) return;
      entry.outcome = 'failed';
      entry.end = tick();
    },
  });
  return { store, calls, hooks, clear };
}

const labs = {};
/** Ninth owner set (stage S1-A): the hosts of this file whose combination is refused at startup, and their stage. */
const DEFERRED_HOSTS = { delegated: DEFERRED.S1C, stream: DEFERRED.S1B };
/** The labs of a list that run in this stage: a deferred host is not started (see the deferred tests at the end). */
const running = (list) => list.filter((lab) => lab !== undefined);
const hosts = [];
const logs = [];
const env = {};
let jwks;
let backend;
/** Every head a luxel-host of this file wrote: { port, method, url, status, seq }. */
const heads = [];
const ports = new Set();
/** { port, run }: called once, in the turn a head of that host is written (before the write). */
let atHead = null;
const writeHeadOfNode = ServerResponse.prototype.writeHead;
const output = { out: process.stdout.write.bind(process.stdout), err: process.stderr.write.bind(process.stderr) };
/** Every line luxel-host writes is kept (and not echoed). */
const capture = (stream) => (chunk, ...rest) => {
  const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
  if (text.startsWith('{"ts":') || text.startsWith('{"access":')) {
    logs.push(text);
    return true;
  }
  return output[stream](chunk, ...rest);
};
/** The ids of the sessions this file's requests opened and that were delivered to nobody (item 6). */
const undelivered = new Set();
const delivered = new Set();

before(async () => {
  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_ENV', 'LUXEL_STREAM', 'LUXEL_OPEN_CONFIRM_MS', 'LUXEL_OPEN_DELIVERY_MS', 'LUXEL_OPEN_CLOCK_MARGIN_MS']) {
    env[key] = process.env[key];
    delete process.env[key];
  }
  process.env.LUXEL_VIEW_KEYS = `s1u:${Buffer.alloc(32, 12).toString('base64')}`;
  jwks = await startJwksServer([jwk(keys.rsa.publicKey, 'rsa-1')]);
  backend = await startSessionBackend(SECRET);
  mkdirSync(TMP, { recursive: true });
  const app = mkdtempSync(join(TMP, 'app-'));
  cpSync(FIXTURE, app, { recursive: true });
  const configTs = join(app, 'luxel.config.ts');
  writeFileSync(configTs, readFileSync(configTs, 'utf8').replace("  home: '/dom/contacts',", `  home: '/dom/contacts',\n  identity: { mode: 'gateway-jwt', issuer: '${ISS}', audience: 'account', authorizedParty: 'luxel-pilot', jwksUrl: 'http://127.0.0.1:9/jwks' },`));
  writeFileSync(join(app, 'server', 'bindings.mjs'), BINDINGS);
  const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: app, encoding: 'utf8' });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  const built = JSON.parse(readFileSync(join(app, 'luxel.config.json'), 'utf8'));
  process.stdout.write = capture('out');
  process.stderr.write = capture('err');
  ServerResponse.prototype.writeHead = function writeHead(...args) {
    const port = this.req?.socket?.localPort;
    if (ports.has(port)) {
      heads.push({ port, method: this.req.method, url: this.req.url, status: args[0], seq: tick() });
      if (atHead && atHead.port === port) {
        const { run: act } = atHead;
        atHead = null;
        act();
      }
    }
    return writeHeadOfNode.apply(this, args);
  };
  for (const name of ['memory', 'delegated', 'stream', 'fast']) {
    // Ninth owner set (stage S1-A): these hosts no longer start (LUXEL-M002, LUXEL-M001); their tests are deferred.
    if (DEFERRED_HOSTS[name]) continue;
    // One copy of the built app per host: each imports its own bindings module, which takes this host's store.
    const dir = join(TMP, `host-${name}`);
    cpSync(app, dir, { recursive: true });
    // Sprint 12.6, E6: the memory store's rows are looked at without a read (a read after the confirmation is a use).
    const rows = new Map();
    const inner = name === 'delegated' ? createDelegatedSessionStore(httpSessionDelegate({ url: backend.url, secret: SECRET })) : createMemorySessionStore({ map: rows });
    const { store, calls, hooks, clear } = recorded(inner);
    writeFileSync(join(dir, 'luxel.config.json'), JSON.stringify({ ...built, ...(name === 'stream' ? { stream: true } : {}), identity: { ...built.identity, jwksUrl: jwks.url, jwksMinRefreshSeconds: 1 } }));
    handedOver.push(store);
    if (name === 'fast') Object.assign(process.env, { LUXEL_OPEN_CONFIRM_MS: String(FAST.confirmMs), LUXEL_OPEN_DELIVERY_MS: String(FAST.deliveryMs), LUXEL_OPEN_CLOCK_MARGIN_MS: String(FAST.marginMs) });
    const host = await startHost(join(dir, 'luxel.config.json'), 0);
    for (const key of ['LUXEL_OPEN_CONFIRM_MS', 'LUXEL_OPEN_DELIVERY_MS', 'LUXEL_OPEN_CLOCK_MARGIN_MS']) delete process.env[key];
    hosts.push(host);
    ports.add(host.port);
    labs[name] = { name, origin: `http://127.0.0.1:${host.port}`, port: host.port, inner, rows, calls, hooks, clear, backend: name === 'delegated' ? backend : null };
  }
  assert.equal(handedOver.length, 0, 'every host took its own store');
});
after(async () => {
  ServerResponse.prototype.writeHead = writeHeadOfNode;
  process.stdout.write = output.out;
  process.stderr.write = output.err;
  for (const host of hosts) await host.close();
  await jwks?.close();
  await backend?.close();
  delete globalThis[REGISTRY];
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(TMP, { recursive: true, force: true });
});

const mark = (lab) => ({ calls: lab.calls.length, heads: heads.length, logs: logs.length });
/** What happened since `m`: the store's calls of this host, the heads this host wrote, the log lines. */
const since = (lab, m) => ({ calls: lab.calls.slice(m.calls), heads: heads.slice(m.heads).filter((head) => head.port === lab.port), lines: logs.slice(m.logs) });
/** The ids of the sessions the store was asked to open since `m`. */
const openedSince = (lab, m) => lab.calls.slice(m.calls).filter((entry) => entry.op === 'rotate' || entry.op === 'createAnonymous').map((entry) => entry.id);
const said = (lines, message, pattern = /./) => lines.some((line) => line.includes(`"msg":"${message}"`) && pattern.test(line));

/**
 * Item 1. One head was written for the request since `m`; every store call since `m` was answered before it, and
 * none was made after it (the caller waits before it asks). `except`: a call the test itself holds.
 */
function assertStoreBeforeHead(name, lab, m, except) {
  const { calls, heads: written } = since(lab, m);
  assert.equal(written.length, 1, `${name}: one head was written (${written.map((head) => head.status)})`);
  const [head] = written;
  const late = calls.filter((entry) => entry !== except && (entry.end === null || entry.end > head.seq)).map((entry) => `${entry.op} ${entry.begin > head.seq ? 'made' : 'answered'} after the head`);
  assert.deepEqual(late, [], `${name}: store calls after the response head`);
  return { calls, head };
}

/** A first request with a valid token and no cookie: the gate opens a session for it. */
async function first(lab, subject, { path = '/dom/contacts', state = false, wait = 200 } = {}) {
  const m = mark(lab);
  const answer = await call(lab.origin, state ? '/_luxel/view/contacts' : path, { headers: { ...(state ? api(lab.origin) : NAV), ...auth(token(subject)) } });
  await sleep(wait);
  const cookie = sessionCookieOf(answer);
  const ids = openedSince(lab, m);
  for (const id of ids) (cookie === cookieFor(id) ? delivered : undelivered).add(id);
  return { m, answer, cookie, ids, id: ids[0] };
}

/**
 * What every refused delivery has in common (items 1 and 3): THE RESPONSE IS THE REFUSAL. A whole answer with one of
 * these statuses, no cookie of any kind, nothing of the page or of the view's state, the id of the session nowhere,
 * and (a page) the Content Security Policy with Trusted Types.
 */
function assertRefusal(name, { answer, ids }, statuses, { page = true } = {}) {
  assert.ok(statuses.includes(answer.status), `${name}: the refusal (${answer.status}: ${answer.text.slice(0, 80)})`);
  assert.equal(answer.cut, false, `${name}: a whole answer, not a cut response`);
  assert.deepEqual(answer.cookies, [], `${name}: no cookie`);
  assert.ok(!/<html|<\/html>|<body|viewToken|"zones"/i.test(answer.text), `${name}: nothing of the page or of the state`);
  assert.equal(answer.headers['x-luxel-csrf'], undefined, `${name}: no CSRF token of the session`);
  for (const id of ids) assert.ok(!JSON.stringify([answer.headers, answer.text]).includes(id), `${name}: the id of the session is nowhere in the answer`);
  if (page) assert.match(String(answer.headers['content-security-policy']), /require-trusted-types-for 'script'; trusted-types 'none'/, `${name}: the Content Security Policy with Trusted Types`);
}
/** No session the request opened is live in the store, for any reader. */
async function assertNoneLive(name, lab, ids) {
  assert.ok(ids.length >= 1, `${name}: control: a session was opened for the request`);
  for (const id of ids) {
    assert.equal(await lab.inner.resolve(id), null, `${name}: the session is not live in the ${lab.name} store`);
    assert.equal(await lab.inner.resolve(id, { provisional: true }), null, `${name}: nor for the request that opened it`);
    if (lab.backend) assert.equal(lab.backend.sessions.has(hashSessionId(id)), false, `${name}: the backend holds no such session`);
  }
}

test('set 7, item 1 (page and state; memory and delegated stores; a host that streams): confirm and the check after it are answered before the head of the response that delivers a session, and no store call follows that head; control: the session is confirmed, live and reused, and its next response makes no store call after its head either', async () => {
  for (const [name, lab, state] of [
    ['page, memory', labs.memory, false],
    ['state, memory', labs.memory, true],
    ['page, delegated', labs.delegated, false],
    ['state, delegated', labs.delegated, true],
    ['page, a host that streams', labs.stream, false],
  ].filter(([, lab]) => lab !== undefined)) {
    const subject = sub('order');
    const opened = await first(lab, subject, { state });
    assert.equal(opened.answer.status, 200, `${name}: ${opened.answer.text.slice(0, 120)}`);
    assert.equal(opened.answer.cut, false, `${name}: the whole response`);
    assert.ok(opened.cookie, `${name}: the session is delivered (its cookie)`);
    assert.deepEqual(opened.ids, [idOf(opened.cookie)], `${name}: the cookie is the one session the store opened for the request`);
    const { calls, head } = assertStoreBeforeHead(name, lab, opened.m);
    assert.equal(head.status, 200, `${name}: the head is the success`);
    const open = calls.find((entry) => entry.op === 'rotate' && entry.id === opened.id);
    const confirms = calls.filter((entry) => entry.op === 'confirm' && entry.id === opened.id);
    assert.deepEqual(confirms.map((entry) => entry.outcome), ['confirmed'], `${name}: the store confirmed the session, once`);
    assert.ok(open.end < confirms[0].begin, `${name}: confirmed after the open was answered`);
    assert.ok(confirms[0].end < head.seq, `${name}: confirm was answered before the head`);
    const afterConfirm = calls.filter((entry) => entry.begin > confirms[0].end);
    assert.ok(afterConfirm.some((entry) => entry.op === 'resolve' && entry.id === opened.id && entry.outcome === 'found' && entry.end < head.seq), `${name}: the check after confirm read the session in the store, before the head (${afterConfirm.map((entry) => entry.op)})`);
    assert.ok(afterConfirm.every((entry) => entry.op === 'resolve' || entry.op === 'revocationEpoch'), `${name}: nothing but that check's reads follows confirm (${afterConfirm.map((entry) => entry.op)})`);
    // Control: the session is an ordinary one now, and the next request reuses it.
    assert.ok(await lab.inner.resolve(opened.id), `${name}: control: the session is live for any request`);
    if (lab.backend) assert.equal(lab.backend.sessions.get(hashSessionId(opened.id))?.pendingUntil, null, `${name}: control: the backend holds it confirmed`);
    if (lab === labs.stream) {
      assert.ok(opened.answer.headers['content-length'], `${name}: the response that delivers a session is not streamed`);
      continue;
    }
    const m = mark(lab);
    const again = await call(lab.origin, state ? '/_luxel/view/contacts' : '/dom/contacts', { headers: { ...(state ? api(lab.origin) : NAV), ...auth(token(subject)), Cookie: opened.cookie } });
    await sleep(150);
    assert.equal(again.status, 200, `${name}: ${again.text.slice(0, 120)}`);
    assert.equal(sessionCookieOf(again), undefined, `${name}: control: the session is reused (no new cookie)`);
    assert.deepEqual(openedSince(lab, m), [], `${name}: control: nothing is opened for it`);
    assertStoreBeforeHead(`${name}, the next request`, lab, m);
  }
});

test('set 7, items 1 and 2: a revocation that lands while the store confirms (before the confirmation is applied; applied and not yet answered) is refused by the check after confirm: a whole 401, no cookie, no data, the session closed before the head; one that lands after that check (as the head is written) leaves the response whole and applies to the next request', async () => {
  for (const lab of running([labs.memory, labs.delegated])) {
    try {
      for (const when of ['before', 'after']) {
        const name = `${lab.name}, revoked ${when} the confirmation was applied`;
        const subject = sub('revoked');
        let ran = false;
        lab.hooks[when].confirm = async () => {
          await lab.inner.revokeUser(`kc-${subject}`);
          ran = true;
        };
        const refused = await first(lab, subject);
        assert.ok(ran, `${name}: control: the revocation ran while the store confirmed`);
        assertRefusal(name, refused, [401]);
        assertStoreBeforeHead(name, lab, refused.m);
        await assertNoneLive(name, lab, refused.ids);
        assert.ok(said(since(lab, refused.m).lines, 'luxel.session.check', /"level":"warn".*"reason":"closed-again-refused"/), `${name}: logged`);
      }

      // After the last check: the revocation starts in the turn the head is written.
      const name = `${lab.name}, revoked as the head is written`;
      const subject = sub('late');
      let revoked = false;
      atHead = { port: lab.port, run: () => void lab.inner.revokeUser(`kc-${subject}`).then(() => (revoked = true)) };
      const served = await first(lab, subject);
      assert.equal(atHead, null, `${name}: control: the revocation was started at the head`);
      assert.equal(served.answer.status, 200, `${name}: ${served.answer.text.slice(0, 120)}`);
      assert.equal(served.answer.cut, false, `${name}: the response is sent whole (the check after confirm was the last one)`);
      assert.ok(served.answer.text.includes('</html>'), `${name}: the page`);
      assert.equal(served.cookie, cookieFor(served.id), `${name}: with its cookie`);
      assertStoreBeforeHead(name, lab, served.m);
      assert.ok(await until(() => revoked), `${name}: control: the revocation was applied`);
      assert.equal(await lab.inner.resolve(served.id), null, `${name}: the revocation ended the session`);
      // The next request: the revoked session is not served. With a token that is still valid a new one is opened.
      const next = await call(lab.origin, '/dom/contacts', { headers: { ...NAV, ...auth(token(subject)), Cookie: served.cookie } });
      const cookie = sessionCookieOf(next);
      assert.ok(next.status !== 200 || (cookie && cookie !== served.cookie), `${name}: the next request is not served with the revoked session (${next.status})`);
      const state = await call(lab.origin, '/_luxel/view/contacts', { headers: { ...api(lab.origin), Cookie: served.cookie } });
      assert.equal(state.status, 401, `${name}: and without a token its cookie is no session`);
      assert.ok(!state.text.includes('viewToken'), `${name}: no state`);
    } finally {
      atHead = null;
      lab.clear();
    }
  }
});

test('set 7, item 3: a confirmation that fails on every call, one that is applied while every answer is lost, and one the store answers "not confirmed": a whole 503 or 401, no cookie, no data, and the session closed with retries (the first close fails) before the head; no store call after it', async () => {
  for (const lab of running([labs.memory, labs.delegated])) {
    try {
      for (const [name, arrange, confirmed] of [
        ['every call of the confirmation fails', () => (lab.hooks.fail.confirm = 99), false],
        ['the confirmation is applied and every answer is lost', () => (lab.hooks.lose.confirm = 99), true],
        // The session ended in the store meanwhile (here: by the store's own logout): confirm answers false.
        ['the store answers that nothing was confirmed', () => (lab.hooks.before.confirm = (id) => lab.inner.logout(id)), false],
      ]) {
        const where = `${lab.name}, ${name}`;
        lab.clear();
        arrange();
        lab.hooks.fail.abandon = 1;
        let liveAtClose = null;
        lab.hooks.before.abandon = async (id) => {
          liveAtClose = Boolean(await lab.inner.resolve(id));
        };
        const refused = await first(lab, sub('confirm'));
        assertRefusal(where, refused, [401, 503]);
        const { calls, head } = assertStoreBeforeHead(where, lab, refused.m);
        const confirms = calls.filter((entry) => entry.op === 'confirm' && entry.id === refused.id);
        assert.ok(confirms.length >= 1 && confirms.every((entry) => entry.outcome !== 'confirmed'), `${where}: control: the confirmation was asked and never answered "confirmed" (${confirms.map((entry) => entry.outcome)})`);
        assert.equal(liveAtClose, confirmed, `${where}: control: the store ${confirmed ? 'had applied the confirmation (the session was an ordinary, live one)' : 'held no confirmed session'}`);
        const closes = calls.filter((entry) => entry.op === 'abandon' && entry.id === refused.id);
        assert.deepEqual(closes.map((entry) => entry.outcome), ['failed', 'ok'], `${where}: the close was retried until the store acknowledged it`);
        assert.ok(closes.every((entry) => entry.end < head.seq), `${where}: before the head of the refusal`);
        await assertNoneLive(where, lab, refused.ids);
      }
    } finally {
      lab.clear();
    }
  }
});

// S1v blocker "an ambiguous confirm followed by true is accepted" (delegated): out of stage S1-A's scope, its combination
// is refused at startup (LUXEL-M002; s13-5-gateway-matrix). Deferred to S1-C (a strict confirm schema).
test('set 7, item 3 (the delegated store over HTTP): a backend that applies the confirmation and answers ambiguously ({}, an empty 200, an empty 204, null, a text, a number) is never taken for "confirmed" nor for "not confirmed": a whole 503, no cookie, and the session, confirmed in the backend, is closed before the head', { skip: DEFERRED.S1C }, async () => {
  const lab = labs.delegated;
  try {
    for (const [name, reply] of [
      ['{}', { body: '{}' }],
      ['an empty 200', { body: '' }],
      ['an empty 204', { status: 204, body: '' }],
      ['null', { body: 'null' }],
      ['confirmed: "true"', { body: '{"confirmed":"true"}' }],
      ['confirmed: 1', { body: '{"confirmed":1}' }],
    ]) {
      const where = `the backend answers ${name}`;
      backend.refuse.confirmReply = reply;
      let confirmedAtClose = null;
      lab.hooks.before.abandon = (id) => {
        confirmedAtClose = backend.sessions.get(hashSessionId(id))?.pendingUntil === null;
      };
      const opsMark = backend.ops.length;
      const refused = await first(lab, sub('ambiguous'));
      assertRefusal(where, refused, [503]);
      const { calls, head } = assertStoreBeforeHead(where, lab, refused.m);
      assert.ok(calls.filter((entry) => entry.op === 'confirm').every((entry) => entry.outcome === 'failed'), `${where}: the store reports the answer as a failure, never as a boolean`);
      assert.equal(confirmedAtClose, true, `${where}: control: the backend had applied the confirmation`);
      const closes = calls.filter((entry) => entry.op === 'abandon' && entry.id === refused.id);
      assert.ok(closes.length >= 1 && closes.at(-1).outcome === 'ok' && closes.at(-1).end < head.seq, `${where}: the session was closed, acknowledged before the head`);
      assert.ok(backend.ops.slice(opsMark).some((entry) => entry.op === 'abandon' && entry.key === hashSessionId(refused.id)), `${where}: the backend was asked to abandon it`);
      await assertNoneLive(where, lab, refused.ids);
    }
    // Control: the same backend answering { confirmed: true }.
    backend.refuse.confirmReply = undefined;
    const ok = await first(lab, sub('unambiguous'));
    assert.equal(ok.answer.status, 200, ok.answer.text.slice(0, 120));
    assert.ok(ok.cookie, 'control: delivered');
  } finally {
    backend.refuse.confirmReply = undefined;
    lab.clear();
  }
});

test('set 7, item 3 (LUXEL_OPEN_CONFIRM_MS): a confirmation that does not settle within its bound is a refusal at that bound (503, no cookie), sent after the session was closed; when the confirmation lands afterwards it confirms nothing', async () => {
  const lab = labs.fast;
  let release = () => {};
  try {
    lab.hooks.hang.confirm = new Promise((done) => (release = done));
    const started = Date.now();
    const refused = await first(lab, sub('unsettled'));
    assertRefusal('unsettled', refused, [503]);
    const waited = refused.answer.headersAt - started;
    assert.ok(waited >= FAST.confirmMs - 20 && waited < FAST.deliveryMs - 200, `refused at the bound of the confirmation (${waited} ms), not at the session's deadline`);
    const hung = lab.calls.slice(refused.m.calls).find((entry) => entry.op === 'confirm');
    assert.ok(hung && hung.end === null, 'control: the confirmation had not settled');
    const { calls, head } = assertStoreBeforeHead('unsettled', lab, refused.m, hung);
    assert.equal(calls.filter((entry) => entry.op === 'confirm').length, 1, 'no second confirmation is sent while the first is in flight');
    const closes = calls.filter((entry) => entry.op === 'abandon' && entry.id === refused.id);
    assert.ok(closes.length >= 1 && closes.at(-1).outcome === 'ok' && closes.at(-1).end < head.seq, 'the session was closed, acknowledged before the head');
    assert.ok(said(since(lab, refused.m).lines, 'luxel.identity.session.confirm', /"reason":"confirm-unsettled"/), 'logged');
    // The confirmation lands now: it finds the tombstone.
    release();
    assert.ok(await until(() => hung.end !== null), 'control: the late confirmation was answered');
    assert.equal(hung.outcome, 'not-confirmed', 'the late confirmation confirms nothing');
    await assertNoneLive('unsettled', lab, refused.ids);
  } finally {
    release();
    lab.clear();
  }
});

test('set 7, items 3 and 7 (the bound of the close): a session that was confirmed, then refused, and whose close the store never acknowledges is retried until its deadline plus the clock margin; then the refusal is sent (503, no cookie), nothing more is asked of the store, and the session, live in the store, is reported as an orphan whose id was delivered to nobody', async () => {
  const lab = labs.fast;
  try {
    // The store fails in the check after confirm, and refuses every close from then on.
    lab.hooks.after.confirm = () => Object.assign(lab.hooks.fail, { resolve: 1, abandon: Number.POSITIVE_INFINITY });
    const started = Date.now();
    const subject = sub('orphan');
    const refused = await first(lab, subject, { wait: 600 });
    assertRefusal('orphan', refused, [503]);
    const waited = refused.answer.headersAt - started;
    const bound = FAST.deliveryMs + FAST.marginMs;
    assert.ok(waited >= bound - 100 && waited < bound + 1_500, `the refusal was held for the bound of the close (${waited} ms; the bound is ${bound} ms after the open), not for ever`);
    const { calls, head } = assertStoreBeforeHead('orphan', lab, refused.m);
    assert.deepEqual(calls.filter((entry) => entry.op === 'confirm').map((entry) => entry.outcome), ['confirmed'], 'control: the store had confirmed the session');
    const closes = calls.filter((entry) => entry.op === 'abandon' && entry.id === refused.id);
    assert.ok(closes.length >= 3 && closes.every((entry) => entry.outcome === 'failed'), `the close was retried (${closes.length} calls), never acknowledged`);
    assert.ok(closes.every((entry) => entry.end < head.seq), 'every call of the close was answered before the head: none is left running');
    const { lines } = since(lab, refused.m);
    assert.ok(said(lines, 'luxel.identity.session.orphan', /"level":"error"/), 'the orphan is reported (error)');
    assert.ok(said(lines, 'luxel.session.check', /"closure":"unacknowledged"/), 'and the refusal says how the close ended');
    // The recorded gap (GAPS; set 7, item 7): the session stays in the store, confirmed, with an id nobody holds.
    lab.clear();
    assert.ok(await lab.inner.resolve(refused.id), 'the orphan: live in the store until it expires or its user is revoked');
    for (const line of lines) assert.ok(!line.includes(refused.id) && !line.includes(hashSessionId(refused.id)), 'no log line holds its id or its key');
    // What ends it: its expiry, or its user's revocation.
    assert.equal(await lab.inner.revokeUser(`kc-${subject}`), 1, 'a revocation of its user ends it');
    assert.equal(await lab.inner.resolve(refused.id), null);
  } finally {
    lab.clear();
  }
});

// Sprint 12.6, E6 (r2 review, minor 4: the sweep case kept apart from the revocation case above). The same orphan
// (confirmed, refused, its close never acknowledged) is never read after its confirmation, so the store's expiry sweep
// removes it unusedMs after its delivery deadline, not before; a session the same host delivered is not swept.
test('E6: the confirmed orphan of set 7, items 3 and 7, never read after its confirmation, is removed by the store\'s sweep unusedMs after its delivery deadline and not before; control: a delivered session whose cookie has not come back is not swept', async () => {
  const lab = labs.fast;
  try {
    lab.hooks.after.confirm = () => Object.assign(lab.hooks.fail, { resolve: 1, abandon: Number.POSITIVE_INFINITY });
    const started = Date.now();
    const subject = sub('orphan-swept');
    const refused = await first(lab, subject, { wait: 600 });
    assertRefusal('orphan-swept', refused, [503]);
    const { calls } = assertStoreBeforeHead('orphan-swept', lab, refused.m);
    assert.deepEqual(calls.filter((entry) => entry.op === 'confirm').map((entry) => entry.outcome), ['confirmed'], 'control: the store had confirmed the session');
    const { lines } = since(lab, refused.m);
    assert.ok(said(lines, 'luxel.identity.session.orphan', /"level":"error"/), 'the orphan is reported (error)');
    lab.clear();
    // Looked at in the rows, not read: a read after the confirmation is a use of the session (E6).
    const key = hashSessionId(refused.id);
    assert.ok(lab.rows.has(key), 'the orphan: in the store');
    for (const line of lines) assert.ok(!line.includes(refused.id) && !line.includes(key), 'no log line holds its id or its key');
    const UNUSED_MS = 30 * 60_000;
    await lab.inner.purgeExpired(started + FAST.deliveryMs + UNUSED_MS - 1);
    assert.ok(lab.rows.has(key), 'kept by a sweep before the bound');
    await lab.inner.purgeExpired(Date.now() + FAST.deliveryMs + UNUSED_MS);
    assert.equal(lab.rows.has(key), false, 'removed by the sweep at the bound: it was never read after its confirmation');
    assert.equal(await lab.inner.revokeUser(`kc-${subject}`), 0, 'nothing of its user is left for a revocation to end');
    // Control: a session delivered by the same host (its check after confirm answered) whose cookie has not come back
    // yet, hours later, is not removed by that sweep: only its ordinary expiry (8 hours) or a revocation ends it.
    const reader = sub('delivered-idle');
    const served = await first(lab, reader);
    assert.equal(served.answer.status, 200, served.answer.text.slice(0, 120));
    assert.ok(served.cookie, 'control: delivered');
    await lab.inner.purgeExpired(Date.now() + FAST.deliveryMs + UNUSED_MS + 6 * 3_600_000);
    assert.ok(lab.rows.has(hashSessionId(served.id)), 'a delivered session is not swept for not having come back');
    assert.equal(await lab.inner.revokeUser(`kc-${reader}`), 1, 'it is live until its expiry or a revocation of its user');
  } finally {
    lab.clear();
  }
});

test('set 7, item 4: a HEAD request never opens a session (a private page and a state with a valid token; a public page with and without one): no open in the store, no session cookie, no body; a private page answers as it does for a request without a session; control: the same GET opens one, and a HEAD with a delivered session is served with it', async () => {
  for (const lab of running([labs.memory, labs.delegated])) {
    for (const [name, path, headers] of [
      ['a private page, a valid token', '/dom/contacts', () => ({ ...NAV, ...auth(token(sub('head'))) })],
      ['a state, a valid token', '/_luxel/view/contacts', () => ({ ...api(lab.origin), ...auth(token(sub('head'))) })],
      ['a public page, a valid token', '/dom/login', () => ({ ...NAV, ...auth(token(sub('head'))) })],
      ['a public page, no token', '/dom/login', () => NAV],
    ]) {
      const where = `${lab.name}, HEAD of ${name}`;
      const m = mark(lab);
      const opsMark = backend.ops.length;
      const answer = await call(lab.origin, path, { method: 'HEAD', headers: headers() });
      await sleep(100);
      assert.deepEqual(openedSince(lab, m), [], `${where}: the store was asked to open nothing (${answer.status})`);
      if (lab.backend) assert.deepEqual(backend.ops.slice(opsMark).filter((entry) => entry.op === 'open'), [], `${where}: nor was the backend`);
      assert.deepEqual(answer.cookies.filter((cookie) => /^__Host-luxel_session=[^;]/.test(cookie)), [], `${where}: no session cookie`);
      assert.equal(answer.text, '', `${where}: no body`);
      assert.ok(answer.status < 500, `${where}: not an error of the host (${answer.status})`);
    }
    // A private page: the answer of a request without a session.
    const withToken = await call(lab.origin, '/dom/contacts', { method: 'HEAD', headers: { ...NAV, ...auth(token(sub('head'))) } });
    const without = await call(lab.origin, '/dom/contacts', { method: 'HEAD', headers: NAV });
    assert.equal(withToken.status, without.status, `${lab.name}: a HEAD of a private page with a valid token and no session answers as one without a session`);
    assert.deepEqual([withToken.headers.location, withToken.cookies], [without.headers.location, without.cookies]);
    // Controls: the GET opens a session; a HEAD with that session is served with it and opens nothing.
    const subject = sub('get');
    const opened = await first(lab, subject);
    assert.equal(opened.answer.status, 200);
    assert.equal(opened.ids.length, 1, `${lab.name}: control: GET opens a session`);
    const m = mark(lab);
    const head = await call(lab.origin, '/dom/contacts', { method: 'HEAD', headers: { ...NAV, ...auth(token(subject)), Cookie: opened.cookie } });
    await sleep(100);
    assert.equal(head.status, 200, `${lab.name}: control: a HEAD with its session is served`);
    assert.equal(head.text, '');
    assert.deepEqual(openedSince(lab, m), [], `${lab.name}: and opens nothing`);
    assertStoreBeforeHead(`${lab.name}, HEAD with a session`, lab, m);
  }
});

test('set 7, item 5: a token of another subject on a session whose close the store refuses on every call: the close is retried (3 calls), the abandon is tried once, and the request fails closed: 503, no data, no session opened for the second subject, and a Set-Cookie that clears the cookie (page and state); when the abandon is acknowledged the session is ended and no cookie is needed; controls: a close acknowledged at a retry, or at once, is the 401 with the clearing cookie', async () => {
  for (const lab of running([labs.memory, labs.delegated])) {
    try {
      for (const state of [false, true]) {
        const where = `${lab.name}, ${state ? 'state' : 'page'}`;
        const previous = await first(lab, sub('previous'));
        assert.ok(previous.cookie, `${where}: control: the first subject has a session`);
        lab.hooks.fail.logout = Number.POSITIVE_INFINITY;
        lab.hooks.fail.abandon = Number.POSITIVE_INFINITY;
        const m = mark(lab);
        const answer = await call(lab.origin, state ? '/_luxel/view/contacts' : '/dom/contacts', { headers: { ...(state ? api(lab.origin) : NAV), ...auth(token(sub('next'))), Cookie: previous.cookie } });
        await sleep(200);
        lab.clear();
        assert.equal(answer.status, 503, `${where}: fails closed (${answer.status}: ${answer.text.slice(0, 80)})`);
        assert.equal(answer.cut, false, `${where}: a whole answer`);
        assert.ok(clearsSession(answer), `${where}: a Set-Cookie that clears the session cookie`);
        assert.deepEqual(answer.cookies.filter((cookie) => /^__Host-luxel_session=[^;]/.test(cookie)), [], `${where}: and no session cookie`);
        assert.ok(!/<html|<body|viewToken|"zones"/i.test(answer.text), `${where}: no data`);
        assertStoreBeforeHead(where, lab, m);
        const { calls, lines } = since(lab, m);
        assert.deepEqual(calls.filter((entry) => entry.id === previous.id && entry.op !== 'resolve').map((entry) => `${entry.op} ${entry.outcome}`), ['logout failed', 'logout failed', 'logout failed', 'abandon failed'], `${where}: three calls of the close, then the abandon, once`);
        assert.deepEqual(openedSince(lab, m), [], `${where}: nothing is opened for the second subject`);
        assert.ok(said(lines, 'luxel.identity.session.close', /"level":"error".*"calls":3.*"abandoned":false/), `${where}: logged`);
        assert.ok(said(lines, 'luxel.identity.refused', /"reason":"close-failed"/), `${where}: and the refusal`);
        for (const line of lines) assert.ok(!line.includes(previous.id) && !line.includes(hashSessionId(previous.id)), `${where}: no log line holds the session id or its key (the store's errors quote both)`);
        // What is left (GAPS): the previous session, in the store; the browser's cookie is cleared.
        assert.ok(await lab.inner.resolve(previous.id), `${where}: the previous session stays in the store (recorded as a gap)`);
        await lab.inner.logout(previous.id);
      }

      // The close fails, the abandon is acknowledged: the session is ended; the request still fails closed.
      const ended = await first(lab, sub('previous'));
      lab.hooks.fail.logout = Number.POSITIVE_INFINITY;
      let m = mark(lab);
      let answer = await call(lab.origin, '/dom/contacts', { headers: { ...NAV, ...auth(token(sub('next'))), Cookie: ended.cookie } });
      await sleep(100);
      lab.clear();
      assert.equal(answer.status, 503, `${lab.name}, abandoned: fails closed`);
      assert.deepEqual(answer.cookies, [], `${lab.name}, abandoned: no cookie (the old one names no session)`);
      assert.deepEqual(since(lab, m).calls.filter((entry) => entry.id === ended.id && entry.op !== 'resolve').map((entry) => `${entry.op} ${entry.outcome}`), ['logout failed', 'logout failed', 'logout failed', 'abandon ok']);
      assert.equal(await lab.inner.resolve(ended.id), null, `${lab.name}, abandoned: the session is ended`);
      assert.deepEqual(openedSince(lab, m), [], `${lab.name}, abandoned: nothing is opened for the second subject`);

      // Controls: acknowledged at the second call, and at once.
      for (const failures of [1, 0]) {
        const control = await first(lab, sub('previous'));
        lab.hooks.fail.logout = failures;
        m = mark(lab);
        answer = await call(lab.origin, '/dom/contacts', { headers: { ...NAV, ...auth(token(sub('next'))), Cookie: control.cookie } });
        await sleep(100);
        lab.clear();
        assert.equal(answer.status, 401, `${lab.name}, ${failures} failed calls: the ordinary refusal`);
        assert.ok(clearsSession(answer), `${lab.name}, ${failures} failed calls: with the clearing cookie`);
        assert.equal(since(lab, m).calls.filter((entry) => entry.op === 'logout' && entry.id === control.id).length, failures + 1, `${lab.name}: ${failures + 1} calls of the close`);
        assert.equal(since(lab, m).calls.filter((entry) => entry.op === 'abandon').length, 0, `${lab.name}: no abandon`);
        assert.equal(await lab.inner.resolve(control.id), null, `${lab.name}: the session is closed`);
        assertStoreBeforeHead(`${lab.name}, ${failures} failed calls`, lab, m);
      }
    } finally {
      lab.clear();
    }
  }
});

// S1v blocker "an existing-session streamed page reads the store after the head": the test that stood here REQUIRED that
// read (one read of the session after the public head of a streamed page), against the seventh set, item 1 (no store
// call after the head). Replaced by the stage S1-A rule (ninth owner set): no page is streamed under gateway identity.
// A host that asks for it does not start (LUXEL-M001: the former `stream` host of this file; s13-5-gateway-matrix);
// streaming under gateway identity, with all session work before the head, is stage S1-B.
// Review of S1-A (c), round 1: a LUXEL_STREAM=1 set after the start is refused (503, LUXEL-M001), never served
// buffered (the ninth set's no-degradation rule).
test('the scope of item 1 (ninth set, stage S1-A): no page is streamed under gateway identity, and none is buffered in its place: with LUXEL_STREAM=1 set after the start, every request (the page of a session delivered EARLIER, its state, /healthz) is refused 503 with LUXEL-M001 before any store call, and logged once; once unset, the page is a complete response whose store calls are all answered before its head; a revocation that lands as that head is written leaves it whole and applies to the next request', async () => {
  const lab = labs.memory;
  const DATA = /No contacts yet/;
  try {
    const subject = sub('streamless');
    const opened = await first(lab, subject);
    assert.equal(opened.answer.status, 200, opened.answer.text.slice(0, 120));
    assert.ok(opened.cookie, 'control: the session is delivered');

    // Streaming asked after the start: refused, not degraded to a buffered page.
    process.env.LUXEL_STREAM = '1';
    let m = mark(lab);
    const refused = await call(lab.origin, '/dom/contacts', { headers: { ...NAV, ...auth(token(subject)), Cookie: opened.cookie } });
    const state = await call(lab.origin, '/_luxel/view/contacts', { headers: { ...api(lab.origin), ...auth(token(subject)), Cookie: opened.cookie } });
    const health = await call(lab.origin, '/healthz');
    await sleep(50);
    for (const [name, answer] of [['the page', refused], ['its state', state], ['/healthz', health]]) {
      assert.equal(answer.status, 503, `${name}: refused (${answer.status} ${answer.text.slice(0, 80)})`);
      assert.match(answer.text, /LUXEL-M001/, `${name}: with the code`);
      assert.doesNotMatch(answer.text, DATA, `${name}: no data`);
      assert.equal(sessionCookieOf(answer), undefined, `${name}: no cookie`);
    }
    assert.deepEqual(since(lab, m).calls, [], 'no store call: refused before any work');
    assert.equal(since(lab, m).lines.filter((line) => line.includes('luxel.matrix.refused') && line.includes('LUXEL-M001')).length, 1, 'logged once');
    delete process.env.LUXEL_STREAM;

    // The page of that session: complete, every store call before its head.
    m = mark(lab);
    const page = await call(lab.origin, '/dom/contacts', { headers: { ...NAV, ...auth(token(subject)), Cookie: opened.cookie } });
    await sleep(150);
    assert.equal(page.status, 200, page.text.slice(0, 120));
    assert.ok(page.headers['content-length'], 'a complete response: nothing is streamed under gateway identity');
    assert.equal(page.cut, false, 'the whole page');
    assert.match(page.text, DATA, 'control: its data');
    assert.equal(sessionCookieOf(page), undefined, 'it delivers no session');
    const { calls } = assertStoreBeforeHead('the page of a session delivered earlier', lab, m);
    assert.ok(calls.some((entry) => entry.op === 'resolve' && entry.id === opened.id && entry.outcome === 'found'), 'control: the session was read in the store, before the head');
    assert.deepEqual(openedSince(lab, m), [], 'nothing is opened');

    // A revocation that lands as the head is written (after the last check): the page leaves whole (item 2).
    m = mark(lab);
    let revoked = false;
    atHead = { port: lab.port, run: () => void lab.inner.revokeUser(`kc-${subject}`).then(() => (revoked = true)) };
    const whole = await call(lab.origin, '/dom/contacts', { headers: { ...NAV, ...auth(token(subject)), Cookie: opened.cookie } });
    assert.equal(atHead, null, 'control: the revocation was started at the head');
    assert.equal(whole.status, 200);
    assert.equal(whole.cut, false, 'the response is sent whole (the check before the head was the last one)');
    assert.ok(whole.headers['content-length'], 'not streamed');
    assertStoreBeforeHead('the page whose session is revoked as its head is written', lab, m);
    assert.ok(await until(() => revoked), 'control: the revocation was applied');
    // The next request: the revoked session is not served. With a token that is still valid a new one is opened.
    const next = await call(lab.origin, '/dom/contacts', { headers: { ...NAV, ...auth(token(subject)), Cookie: opened.cookie } });
    const cookie = sessionCookieOf(next);
    assert.ok(next.status !== 200 || (cookie && cookie !== opened.cookie), `the next request is not served with the revoked session (${next.status})`);
    const stale = await call(lab.origin, '/_luxel/view/contacts', { headers: { ...api(lab.origin), Cookie: opened.cookie } });
    assert.equal(stale.status, 401, 'and without a token its cookie is no session');
  } finally {
    delete process.env.LUXEL_STREAM;
    atHead = null;
    lab.clear();
  }
});

// Ninth owner set (stage S1-A): the rows of the tests above that ran on a host this stage refuses at startup. The code
// stays in those tests (`running`, the filtered rows); their hosts come back with their stage.
test('set 7, items 1, 2, 3 and 5 on the delegated store over HTTP (the "delegated" rows of the tests above)', { skip: DEFERRED.S1C }, () => {});
test('set 7, item 1 on a host that streams its pages (the "a host that streams" row of the first test)', { skip: DEFERRED.S1B }, () => {});

test('set 7, item 6: the id of an undelivered session (nor the store\'s key of it) is in no log line: a client that leaves while the store confirms, and every refused delivery of this file (confirm failing, lost, ambiguous or unsettled; a revocation; a close never acknowledged; store errors that quote the id and the key)', async () => {
  const lab = labs.memory;
  try {
    // One more undelivered session: the client leaves while the store confirms; nothing was written to it.
    lab.hooks.before.confirm = () => sleep(300);
    const m = mark(lab);
    const left = await call(lab.origin, '/dom/contacts', { headers: { ...NAV, ...auth(token(sub('left'))) }, leave: 100 });
    assert.equal(left.left, true, 'control: the client left before anything arrived');
    assert.ok(await until(() => lab.calls.slice(m.calls).some((entry) => entry.op === 'abandon' && entry.outcome === 'ok')), 'the session is closed again');
    const [id] = openedSince(lab, m);
    assert.equal(await lab.inner.resolve(id), null, 'not live');
    assert.deepEqual(since(lab, m).heads, [], 'nothing was written to the client that left');
    assert.ok(said(since(lab, m).lines, 'luxel.session.check', /"reason":"client-left"/), 'logged');
    undelivered.add(id);

    // The open itself: applied by the store while its answer is lost, and failed outright. The store's error quotes
    // the id and the key; the answer is an error with no cookie, and the session is not left live.
    for (const how of ['lose', 'fail']) {
      lab.hooks[how].rotate = 1;
      const opening = mark(lab);
      const answer = await call(lab.origin, '/dom/contacts', { headers: { ...NAV, ...auth(token(sub('open'))) } });
      await sleep(150);
      lab.clear();
      assert.ok(answer.status >= 500, `the open ${how === 'lose' ? 'whose answer was lost' : 'that failed'}: an error (${answer.status})`);
      assert.deepEqual(answer.cookies, [], 'no cookie');
      const chosen = lab.calls.slice(opening.calls).find((entry) => entry.op === 'rotate')?.id;
      assert.ok(chosen, 'control: the store was asked to open a session under a chosen id');
      assert.equal(await lab.inner.resolve(chosen, { provisional: true }), null, 'no session is left under that id');
      assert.ok(!JSON.stringify([answer.headers, answer.text]).includes(chosen), 'the id is nowhere in the answer');
      undelivered.add(chosen);
    }

    // Stage S1-A: 10 or more on the memory hosts (15 or more with the delegated host, deferred to S1-C).
    assert.ok(undelivered.size >= 10, `control: the file left undelivered sessions (${undelivered.size})`);
    assert.ok(delivered.size >= 10, `control: and delivered ones (${delivered.size})`);
    for (const message of ['luxel.identity.session.undone', 'luxel.identity.session.undo', 'luxel.identity.session.orphan', 'luxel.identity.session.confirm', 'luxel.session.check', 'luxel.identity.session.close']) {
      assert.ok(said(logs, message), `control: ${message} was logged`);
    }
    const keysOfUndelivered = new Set([...undelivered].map((known) => hashSessionId(known)));
    const leaks = [];
    for (const line of logs) {
      for (const candidate of line.match(/[A-Za-z0-9_-]{16,}/g) ?? []) {
        if (undelivered.has(candidate)) leaks.push(`the id of an undelivered session: ${line.replaceAll(candidate, '<id>').slice(0, 160)}`);
        else if (keysOfUndelivered.has(candidate)) leaks.push(`the store's key of an undelivered session: ${line.replaceAll(candidate, '<key>').slice(0, 160)}`);
        else if (delivered.has(candidate)) leaks.push(`the id of a delivered session: ${line.replaceAll(candidate, '<id>').slice(0, 160)}`);
      }
    }
    assert.deepEqual(leaks, []);
  } finally {
    lab.clear();
  }
});

/* ════════════════════════════════════════════════════════════════════════════════════════════════════════════════
 * Part B: the gateway with stubbed session hooks: a visitor's session
 * ════════════════════════════════════════════════════════════════════════════════════════════════════════════════ */

const LIFETIME = 600;
const MARGIN = 200;
const CONFIRM_WAIT = 250;
const manifest = (viewId) => ({
  vsa: PROTOCOL_VERSION,
  type: 'StaticManifest',
  manifestVersion: '1.0.0',
  viewId,
  title: viewId,
  requires: [{ name: 'zone.text', version: '^1.0.0' }],
  optional: [],
  trustDomain: 'app',
  dataClass: 'internal',
  zones: [{ zoneId: 'result', kind: 'status' }],
  events: [],
  addresses: ['result'],
});
const ALICE = { id: 'a'.repeat(43), userId: 'u-alice', csrfToken: 'csrf-alice-0123456789' };
const fresh = () => ({
  live: true,
  /** What was asked of the session hooks (the store) and what left, in order: [what, id?]. */
  order: [],
  starts: [],
  lines: [],
  /** How many of the next closes the store refuses. */
  abandonFails: 0,
  /** null, or what the confirmation does: 'hang' (never answers), 'throw', 'false', or a function run when it is applied. */
  confirm: null,
  atHead: null,
  /** The model of the store: id → { confirmed }. A row exists from the open until the store acknowledged an abandon. */
  rows: new Map(),
});
const g = fresh();
const reset = () => Object.assign(g, fresh());
const stub = createGateway({
  views: [{ viewId: 'pub', public: true, load: async () => ({ stateVersion: 1, zones: { result: { text: 'hello' } } }), handleEvent: async () => ({ ok: true, stateVersion: 2, ops: [], replayed: false }) }],
  manifests: () => manifest('pub'),
  resolveSession: (cookie) => {
    g.order.push(['resolve']);
    return /sid=alice/.test(cookie ?? '') ? ALICE : null;
  },
  startSession: async (options) => {
    g.order.push(['start', options.id]);
    g.starts.push({ id: options.id, pendingUntil: options.pendingUntil, at: Date.now() });
    g.rows.set(options.id, { confirmed: false });
    return { session: { id: options.id, userId: null, csrfToken: `csrf-${options.id.slice(0, 8)}` }, setCookie: `sid=v-${options.id.slice(0, 6)}; Path=/; HttpOnly` };
  },
  endSession: async () => 'sid=; Max-Age=0',
  abandonSession: async (session) => {
    if (g.abandonFails > 0) {
      g.abandonFails -= 1;
      g.order.push(['abandon-failed', session.id]);
      throw new Error(`the store is down (abandon of ${session.id})`);
    }
    g.rows.delete(session.id);
    g.order.push(['abandoned', session.id]);
  },
  confirmSession: async (session) => {
    g.order.push(['confirm', session.id]);
    if (g.confirm === 'hang') await new Promise(() => {});
    if (g.confirm === 'throw') throw new Error(`the store is down (confirm of ${session.id})`);
    if (g.confirm === 'false') return false;
    const row = g.rows.get(session.id);
    if (row) row.confirmed = true;
    if (typeof g.confirm === 'function') await g.confirm();
    g.order.push(['confirmed', session.id]);
    return Boolean(row);
  },
  openDelivery: { lifetimeMs: LIFETIME, marginMs: MARGIN, confirmWaitMs: CONFIRM_WAIT },
  sessionLive: async () => {
    g.order.push(['live']);
    return g.live;
  },
  sessionsFrozen: () => false,
  credentialNow: () => 'holds',
  viewKeys: parseViewKeys(`u1:${Buffer.alloc(32, 9).toString('base64')}`),
  viewTokenTtlMs: 900_000,
  buildId: (id) => `build-${id}`,
  rateLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  sessionStartLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  publicRateLimiter: createRateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }),
  replayGuard: createMemoryReplayGuard(),
  logger: (level, message, fields) => g.lines.push({ level, message, ...fields }),
});

const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': "default-src 'none'; script-src 'sha256-c2hhLW9mLXRoZS1ydW50aW1l'; require-trusted-types-for 'script'; trusted-types 'none'",
  'X-Content-Type-Options': 'nosniff',
};
let server;
let origin;
before(async () => {
  server = createServer((req, res) => {
    /** A route that fails shows in the test (a cut connection), never as an unhandled rejection. */
    const failed = (error) => {
      g.lines.push({ level: 'test', message: 'route failed', reason: String(error) });
      res.destroy();
    };
    const writeHead = res.writeHead;
    res.writeHead = (...args) => {
      g.order.push(['head', args[0]]);
      const act = g.atHead;
      g.atHead = null;
      if (act) act();
      return writeHead.apply(res, args);
    };
    const end = res.end;
    res.end = (...args) => {
      g.order.push(['end']);
      return end.apply(res, args);
    };
    if (req.url === '/direct') {
      // A response of a session delivered earlier (the cookie names it).
      stub.guard(req, res);
      stub.carry(req, ALICE);
      res.writeHead(200, PAGE_HEADERS);
      res.end('<p>alice private data</p>');
      return;
    }
    if (req.url === '/open-page' || req.url === '/open-stream') {
      // A page for which a visitor session is opened, as luxel-host opens one (and answers a HEAD without one).
      stub.guard(req, res);
      void stub.pageSession(undefined, ['pub'], null, undefined, req).then((access) => {
        if ('headOnly' in access) return void res.writeHead(200, PAGE_HEADERS).end();
        stub.holdOpen(req, res, { session: access.session, setCookie: access.setCookie, open: access.open });
        stub.carry(req, access.session);
        res.writeHead(200, { ...PAGE_HEADERS, 'X-Luxel-CSRF': access.session.csrfToken });
        // '/open-stream' never ends by itself: its client leaves in the middle of the body.
        if (req.url === '/open-stream') res.write('<p>the first part</p>');
        else res.end('<p>the page of the new session</p>');
      }, failed);
      return;
    }
    if (!stub.handle(req, res)) res.writeHead(599).end('not mine');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

const meta = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
const what = () => g.order.map(([name]) => name);
const stubSaid = (message, pattern, level) => g.lines.some((line) => line.message === message && (level === undefined || line.level === level) && pattern.test(String(line.reason ?? '')));

test('set 7, item 1 (a visitor\'s session; state and page): the open, its confirmation and the check after it come before the head, and nothing is asked of the session hooks after it, also when the client leaves in the middle of the body (the session, delivered and confirmed, is kept)', async () => {
  try {
    for (const [name, path] of [
      ['state', '/_luxel/view/pub'],
      ['page', '/open-page'],
    ]) {
      reset();
      const answer = await call(origin, path, { headers: meta });
      await sleep(200);
      assert.equal(answer.status, 200, `${name}: ${answer.text}`);
      assert.equal(answer.cut, false, `${name}: the whole response`);
      assert.equal(answer.cookies.filter((cookie) => cookie.startsWith('sid=v-')).length, 1, `${name}: the cookie of the session`);
      const order = what();
      const head = order.indexOf('head');
      const confirmed = order.indexOf('confirmed');
      assert.deepEqual(order.slice(head), ['head', 'end'], `${name}: nothing is asked of the store after the head (${order})`);
      assert.ok(order.indexOf('start') > -1 && order.indexOf('start') < order.indexOf('confirm') && order.indexOf('confirm') < confirmed && confirmed < head, `${name}: opened, then confirmed, then the head (${order})`);
      assert.ok(order.slice(confirmed + 1, head).includes('live'), `${name}: the check after confirm reads the session before the head (${order})`);
      assert.deepEqual([...g.rows.values()], [{ confirmed: true }], `${name}: control: the session is live and confirmed`);
    }

    // The client leaves in the middle of the body of the response that delivered the session.
    reset();
    const part = await call(origin, '/open-stream', { headers: meta, leave: 'data' });
    assert.equal(part.status, 200);
    assert.equal(part.cookies.filter((cookie) => cookie.startsWith('sid=v-')).length, 1, 'the cookie was delivered with the head');
    await sleep(300);
    const order = what();
    assert.deepEqual(order.slice(order.indexOf('head') + 1), [], `after the head nothing is asked of the store, whatever becomes of the body (${order})`);
    assert.deepEqual([...g.rows.values()], [{ confirmed: true }], 'the session, delivered and confirmed, is kept');
    assert.deepEqual(g.lines.filter((line) => line.level === 'error'), [], 'and nothing failed');
  } finally {
    reset();
  }
});

test('set 7, items 2 and 3 (a visitor\'s session and a session delivered earlier): a session gone at the check after confirm is a whole 401 with no cookie and no data, closed before the head; one that goes as the head is written is served whole, nothing is asked of the store for it, and the next request is refused', async () => {
  try {
    // Gone while the store confirms: the check after confirm refuses.
    reset();
    g.confirm = () => (g.live = false);
    const refused = await call(origin, '/_luxel/view/pub', { headers: meta });
    await sleep(100);
    assert.equal(refused.status, 401, refused.text);
    assert.equal(refused.cut, false, 'a whole refusal');
    assert.deepEqual(refused.cookies, [], 'no cookie');
    assert.ok(!refused.text.includes('hello') && !refused.text.includes('viewToken'), 'no data');
    let order = what();
    assert.ok(order.indexOf('abandoned') > order.indexOf('confirmed') && order.indexOf('abandoned') < order.indexOf('head'), `the session was closed after its confirmation and before the head (${order})`);
    assert.deepEqual(order.slice(order.indexOf('head')), ['head', 'end'], `nothing after the head (${order})`);
    assert.equal(g.rows.size, 0, 'no session left');

    // Gone as the head is written (after the last check): this response is whole; the next request is refused.
    reset();
    g.atHead = () => (g.live = false);
    const served = await call(origin, '/direct', { headers: { ...meta, Cookie: 'sid=alice' } });
    await sleep(100);
    assert.equal(served.status, 200);
    assert.equal(served.cut, false);
    assert.ok(served.text.includes('alice private data'), 'the response whose last check passed is sent whole');
    order = what();
    assert.deepEqual(order.slice(order.indexOf('head')), ['head', 'end'], `nothing is asked of the store after the head (${order})`);
    g.order.length = 0;
    const next = await call(origin, '/direct', { headers: { ...meta, Cookie: 'sid=alice' } });
    assert.equal(next.status, 401, 'the next request is refused');
    assert.ok(!next.text.includes('alice private data'), 'with no data');
  } finally {
    reset();
  }
});

test('set 7, items 3 and 7 (a visitor\'s session; openDelivery.confirmWaitMs): confirm never answers, fails, or answers false: a whole refusal with no cookie after the session was closed with retries; a close the store never acknowledges ends at the deadline plus the margin: the refusal is sent then, nothing more is asked, and the confirmed session left in the store is reported as an orphan, without its id', async () => {
  try {
    for (const [name, confirm, least, most] of [
      ['the confirmation never answers', 'hang', CONFIRM_WAIT - 20, LIFETIME],
      ['every call of the confirmation fails', 'throw', 0, LIFETIME + MARGIN],
      ['the store answers that nothing was confirmed', 'false', 0, LIFETIME + MARGIN],
    ]) {
      reset();
      g.confirm = confirm;
      g.abandonFails = 2;
      const refused = await call(origin, '/_luxel/view/pub', { headers: meta });
      await sleep(100);
      assert.ok(refused.status === 503 || refused.status === 401, `${name}: a refusal (${refused.status}: ${refused.text})`);
      assert.equal(refused.cut, false, `${name}: a whole answer`);
      assert.deepEqual(refused.cookies, [], `${name}: no cookie`);
      assert.ok(!refused.text.includes('hello') && !refused.text.includes('viewToken'), `${name}: no data`);
      const waited = refused.headersAt - g.starts[0].at;
      assert.ok(waited >= least && waited < most, `${name}: answered ${waited} ms after the open (from ${least} to ${most})`);
      const order = what();
      assert.deepEqual(order.filter((entry) => entry.startsWith('abandon')), ['abandon-failed', 'abandon-failed', 'abandoned'], `${name}: the close was retried until the store acknowledged it (${order})`);
      assert.deepEqual(order.slice(order.indexOf('abandoned') + 1), ['head', 'end'], `${name}: and only then the refusal; nothing after its head (${order})`);
      assert.equal(g.rows.size, 0, `${name}: no session left`);
    }

    // The close is never acknowledged: bounded.
    reset();
    g.confirm = () => (g.live = false);
    g.abandonFails = Number.POSITIVE_INFINITY;
    const refused = await call(origin, '/_luxel/view/pub', { headers: meta });
    assert.equal(refused.status, 401, refused.text);
    assert.equal(refused.cut, false, 'a whole refusal');
    assert.deepEqual(refused.cookies, [], 'no cookie');
    assert.ok(!refused.text.includes('hello'), 'no data');
    const { id, pendingUntil } = g.starts[0];
    assert.ok(refused.headersAt >= pendingUntil + MARGIN - 20 && refused.headersAt < pendingUntil + MARGIN + 1_500, `the refusal left ${refused.headersAt - pendingUntil - MARGIN} ms after the deadline plus the margin: the close is bounded`);
    const closes = what().filter((entry) => entry === 'abandon-failed').length;
    assert.ok(closes >= 3, `the close was retried until then (${closes} calls)`);
    await sleep(500);
    assert.equal(what().filter((entry) => entry === 'abandon-failed').length, closes, 'no call of the close after the refusal');
    assert.deepEqual(what().slice(what().indexOf('head')), ['head', 'end'], 'nothing is asked of the store after the head');
    assert.deepEqual([...g.rows.entries()], [[id, { confirmed: true }]], 'the confirmed orphan: left in the store (GAPS; set 7, item 7)');
    assert.ok(stubSaid('luxel.session.orphan', /./, 'error'), 'reported');
    assert.ok(!JSON.stringify([g.lines, refused.headers, refused.text]).includes(id), 'its id is in no log line and nowhere in the answer (the store\'s error quotes it)');
  } finally {
    reset();
  }
});

test('set 7, item 4 (a visitor\'s session): a HEAD request opens nothing: the page answers its head without a session or a cookie, the state route does not exist for HEAD; control: the same GET opens one', async () => {
  try {
    reset();
    const page = await call(origin, '/open-page', { method: 'HEAD', headers: meta });
    await sleep(50);
    assert.equal(page.status, 200, 'the page\'s head, as it is for everyone');
    assert.deepEqual(page.cookies, [], 'no cookie');
    assert.equal(page.headers['x-luxel-csrf'], undefined, 'no CSRF token');
    assert.deepEqual(g.starts, [], 'nothing was opened');
    assert.deepEqual(what().filter((entry) => entry === 'start' || entry === 'confirm' || entry.startsWith('abandon')), [], `nothing was opened, confirmed or closed (${what()})`);
    assert.deepEqual(what().slice(what().indexOf('head')), ['head', 'end'], `and nothing is asked of the store after the head (${what()})`);

    reset();
    const state = await call(origin, '/_luxel/view/pub', { method: 'HEAD', headers: meta });
    await sleep(50);
    assert.equal(state.status, 405);
    assert.deepEqual(state.cookies, [], 'no cookie');
    assert.deepEqual(g.starts, [], 'nothing was opened');

    reset();
    const get = await call(origin, '/open-page', { headers: meta });
    assert.equal(get.status, 200);
    assert.equal(g.starts.length, 1, 'control: GET opens a session');
    assert.equal(get.cookies.filter((cookie) => cookie.startsWith('sid=v-')).length, 1, 'control: and delivers it');
  } finally {
    reset();
  }
});
