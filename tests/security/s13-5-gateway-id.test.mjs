// Sprint 13.5 (SEC-GATEWAY-ID, ADR-065): identity from a trusted gateway, through the real luxel-host.
//
// The fixture app (tests/fixtures/screen-app) is built with `identity: { mode: "gateway-jwt", … }` in its
// luxel.config.ts and bindings whose session store records every operation (stage S1-A: the bundled memory store,
// identity-kit's startMemorySessionBackend; a delegated store is refused under gateway-jwt, LUXEL-M002) and
// map claims to a principal (`identityPrincipal`). Around the host: a JWKS server and the session
// backend (tests/security/hosts/identity-kit.mjs), and, where the header matters, a proxy that forwards
// the token as a gateway does.
//
// The criterion's cases, each refused with no session and no effect (the event handler does not run:
// the contact it would add never appears), each with its control (the same request with a valid token
// is served):
//   1. X-User-* or X-Actor without a JWT;
//   2. alg "none" or an algorithm not allowed (RS512; HS256 signed with the public key);
//   3. a signature from another key;
//   4. an unknown kid;
//   5. wrong iss, aud or azp;
//   6. expired or not yet valid;
//   7. another subject's token with a session's cookie;
//   8. the key set unreachable (fails closed);
//   9. no token in the logs or in a page.
// Also: the host refuses an invalid identity configuration at start; each configurable header works
// through a proxy and a token in another header is not an identity; the session follows the subject
// (kept on renewal, closed without a token); <Logout> ends the Luxel session only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID, createHmac } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { readHostConfig, startHost } from '@luxel-framework/gateway';
import { encodeEventRequest } from '@luxel-framework/protocol';
import { b64, clearsSession, jwk, makeKeys, send, sessionCookieOf, signJwt, startJwksServer, startMemorySessionBackend, startTokenProxy } from './hosts/identity-kit.mjs';
import { hostsWithJwksClock, jwksCacheSeconds } from './hosts/jwks-clock.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-gateway-id');
mkdirSync(TMP, { recursive: true });

const ISS = 'https://sso.example.test/realms/pilot';
const SECRET = 'test-backend-secret-0123456789abcdef-0123456789';
const keys = makeKeys();
/** Every token made in this file: none may appear in a log line or a page. */
const issued = new Set();

const now = () => Math.floor(Date.now() / 1000);
function token(sub, { header = {}, claims = {}, key = keys.rsa.privateKey } = {}) {
  const t = signJwt({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1', ...header }, { iss: ISS, sub, aud: 'account', azp: 'luxel-pilot', iat: now() - 5, exp: now() + 300, name: `Name of ${sub}`, ...claims }, key);
  issued.add(t);
  return t;
}

/* ── logs: every line luxel-host writes is kept (and not echoed) ──────────────────────────────────── */

const logs = [];
const original = { out: process.stdout.write.bind(process.stdout), err: process.stderr.write.bind(process.stderr) };
const capture = (stream) => (chunk, ...rest) => {
  const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
  // The host's access log lines too (S1 review round 4): every line luxel-host writes is inspected.
  if (text.startsWith('{"ts":') || text.startsWith('{"access":')) {
    logs.push(text);
    return true;
  }
  return original[stream](chunk, ...rest);
};

/* ── the app ──────────────────────────────────────────────────────────────────────────────────── */

const BINDINGS = `
import { createRateLimiter } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
// Stage S1-A: the bundled memory store (identity-kit, startMemorySessionBackend); a delegated one is refused (LUXEL-M002).
export const sessionStore = globalThis[Symbol.for('luxel.test.kit.stores')].get(process.env.LUXEL_TEST_SESSION_BACKEND);
// The identity: from the verified claims only (no request header is ever read here).
export const identityPrincipal = (claims) => {
  // Review M4: a mapping that fails with claim values in its message (they must never reach a log).
  if (String(claims.sub).startsWith('throws-')) throw new Error('no account for ' + claims.sub + ' (' + claims.name + ')');
  return claims.sub === 'refused-subject' ? null : { userId: 'kc-' + claims.sub, roles: ['user'], displayName: String(claims.name ?? '') };
};
export const rateLimiter = createRateLimiter({ capacity: 100000, refillPerSecond: 100000 });
export const eventStore = createMemoryEventStore();
export const formatMoney = (cents) => String(cents);
export const scopes = { contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids) };
`;
/** BINDINGS that may wrap the store with watchSessionStore. */
const WATCHED_BINDINGS = BINDINGS.replace("import { createRateLimiter } from '@luxel-framework/gateway';", "import { createRateLimiter, watchSessionStore } from '@luxel-framework/gateway';");
const IDENTITY_TS = `identity: { mode: 'gateway-jwt', issuer: '${ISS}', audience: 'account', authorizedParty: 'luxel-pilot', jwksUrl: 'http://127.0.0.1:9/jwks' },`;

let app;
let baseConfig;
let jwks;
let backend;
let host;
let origin;
let manifest;
const env = {};
const hosts = [];
const timedHosts = hostsWithJwksClock();

function writeConfig(name, identity, extra = {}) {
  const file = join(app, `luxel.config.${name}.json`);
  writeFileSync(file, JSON.stringify({ ...baseConfig, ...extra, identity: { ...baseConfig.identity, jwksUrl: jwks.url, jwksMinRefreshSeconds: 1, jwksCacheSeconds, ...identity } }));
  return file;
}
async function hostWith(name, identity = {}, extra = {}) {
  const started = await timedHosts.start(writeConfig(name, identity, extra), 0);
  hosts.push(started);
  return { host: started, origin: `http://127.0.0.1:${started.port}` };
}

before(async () => {
  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_TEST_SESSION_BACKEND', 'LUXEL_TEST_SESSION_SECRET', 'LUXEL_ENV']) env[key] = process.env[key];
  process.env.LUXEL_VIEW_KEYS = `gid:${Buffer.alloc(32, 7).toString('base64')}`;
  delete process.env.LUXEL_GATEWAY_LOG;
  delete process.env.LUXEL_ENV;
  jwks = await startJwksServer([jwk(keys.rsa.publicKey, 'rsa-1'), jwk(keys.ec.publicKey, 'ec-1')]);
  backend = await startMemorySessionBackend();
  process.env.LUXEL_TEST_SESSION_BACKEND = backend.url;
  process.env.LUXEL_TEST_SESSION_SECRET = SECRET;
  app = mkdtempSync(join(TMP, 'app-'));
  cpSync(FIXTURE, app, { recursive: true });
  const configTs = join(app, 'luxel.config.ts');
  writeFileSync(configTs, readFileSync(configTs, 'utf8').replace("  home: '/dom/contacts',", `  home: '/dom/contacts',\n  ${IDENTITY_TS}`));
  writeFileSync(join(app, 'server', 'bindings.mjs'), BINDINGS);
  const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: app, encoding: 'utf8' });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  baseConfig = JSON.parse(readFileSync(join(app, 'luxel.config.json'), 'utf8'));
  manifest = JSON.parse(readFileSync(join(app, baseConfig.views.contacts.manifest), 'utf8'));
  process.stdout.write = capture('out');
  process.stderr.write = capture('err');
  ({ host, origin } = await hostWith('main'));
});
after(async () => {
  process.stdout.write = original.out;
  process.stderr.write = original.err;
  for (const h of hosts) await h.close();
  await jwks?.close();
  await backend?.close();
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(TMP, { recursive: true, force: true });
});

/* ── requests ─────────────────────────────────────────────────────────────────────────────────── */

const auth = (t) => (t === undefined ? {} : { Authorization: `Bearer ${t}` });
const api = (o) => ({ Origin: o, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' });
const page = (o, headers = {}, path = '/dom/contacts') => send(o, path, { headers });
const stateOf = (o, headers = {}) => send(o, '/_luxel/view/contacts', { headers: { ...api(o), ...headers } });

/** A signed-in session opened through the gate: its cookie, CSRF token, view token and state version. */
async function signedIn(o, t, extra = {}) {
  const first = await page(o, { ...auth(t), ...extra });
  assert.equal(first.status, 200, `the page with a valid token: ${first.status}`);
  const cookie = sessionCookieOf(first);
  assert.ok(cookie, 'a session cookie');
  const state = await stateOf(o, { ...auth(t), Cookie: cookie, ...extra });
  assert.equal(state.status, 200);
  const body = JSON.parse(state.text);
  return { cookie, csrf: state.headers['x-luxel-csrf'], viewToken: body.viewToken, stateVersion: body.stateVersion, text: first.text };
}

/** The add event of the contacts screen (a write: it runs the handler, which adds a contact). */
function addContact(o, session, name, headers = {}) {
  const body = encodeEventRequest(manifest, { event: 'add', eventId: randomUUID(), stateVersion: session.stateVersion, payload: { name, email: `${name.toLowerCase()}@example.test` } });
  return send(o, '/_luxel/event', { method: 'POST', body, headers: { ...api(o), 'Content-Type': 'application/json', Cookie: session.cookie, 'X-CSRF-Token': session.csrf, Avt: session.viewToken, ...headers } });
}

/** Whether `name` is among the contacts of `sub`, read through a fresh, valid session. */
async function hasContact(sub, name) {
  const s = await signedIn(origin, token(sub));
  const state = await stateOf(origin, { ...auth(token(sub)), Cookie: s.cookie });
  return state.text.includes(name);
}

/** What the backend has opened so far: signed-in sessions, and every session (a visitor's too; S1 review round 10). */
const opens = () => ({ signed: backend.opened().length, all: backend.openedAny().length });

/** Refused: the status, no new session cookie, nothing opened in the backend (not even a visitor's), generic body. */
function assertRefused(name, answer, status, openedBefore) {
  assert.equal(answer.status, status, `${name}: ${answer.status} ${answer.text.slice(0, 80)}`);
  assert.equal(sessionCookieOf(answer) === undefined || clearsSession(answer), true, `${name}: no session cookie`);
  assert.equal(backend.opened().length, openedBefore.signed, `${name}: no session opened in the backend`);
  assert.equal(backend.openedAny().length, openedBefore.all, `${name}: no visitor session opened in the backend either`);
  assert.equal(answer.headers['cache-control'], 'no-store', name);
  for (const t of issued) assert.ok(!answer.text.includes(t), `${name}: no token in the answer`);
}

/* ── configuration ────────────────────────────────────────────────────────────────────────────── */

test('SEC-GATEWAY-ID config: the build writes identity as given; luxel-host refuses an invalid identity configuration at start', async () => {
  assert.deepEqual(baseConfig.identity, { mode: 'gateway-jwt', issuer: ISS, audience: 'account', authorizedParty: 'luxel-pilot', jwksUrl: 'http://127.0.0.1:9/jwks' });
  const refusals = [
    [{ audience: undefined, authorizedParty: undefined }, /at least one of "audience" and "authorizedParty"/],
    [{ algorithms: ['none'] }, /never hold "none" or an HS\* algorithm/],
    [{ algorithms: ['RS256', 'HS256'] }, /never hold "none" or an HS\* algorithm/],
    [{ tokenHeader: 'x-user-id' }, /"tokenHeader"/],
    [{ clockSkewSeconds: -1 }, /"clockSkewSeconds"/],
    [{ surprise: true }, /unknown field/],
  ];
  for (const [identity, pattern] of refusals) {
    // B1: the host refuses by code; readHostConfig, which it runs, names the field.
    const path = writeConfig('bad', identity);
    await assert.rejects(startHost(path, 0), (error) => error.constructor.name === 'HostStartError' && error.message === 'LUXEL-S011 (config-invalid)', JSON.stringify(identity));
    assert.throws(() => readHostConfig(path), (error) => /^identity:/.test(error.message) && pattern.test(error.message), JSON.stringify(identity));
  }
  // The key set over http: accepted outside production, refused when the config is read in production.
  assert.equal(readHostConfig(writeConfig('http', {})).config.identity.jwksUrl, jwks.url);
  process.env.LUXEL_ENV = 'production';
  try {
    assert.throws(() => readHostConfig(writeConfig('http', {})), /identity: "jwksUrl" must be https in production/);
  } finally {
    delete process.env.LUXEL_ENV;
  }
  // Bindings: identityPrincipal is required; resolveSession is not allowed with this mode.
  writeFileSync(join(app, 'server', 'bindings-noprincipal.mjs'), BINDINGS.replace(/export const identityPrincipal = \(claims\) => \{[\s\S]*?\n\};\n/, ''));
  writeFileSync(join(app, 'server', 'bindings-resolver.mjs'), `${BINDINGS}\nexport const resolveSession = () => null;\n`);
  await assert.rejects(startHost(writeConfig('nop', {}, { bindings: './server/bindings-noprincipal.mjs' }), 0), (error) => error.message === 'LUXEL-S051 (identity-needs-binding) binding=identityPrincipal');
  await assert.rejects(startHost(writeConfig('res', {}, { bindings: './server/bindings-resolver.mjs' }), 0), (error) => error.message === 'LUXEL-S052 (identity-forbidden-binding) binding=resolveSession');
});

/* ── controls: a valid token signs in, the session follows the subject ───────────────────────────── */

test('SEC-GATEWAY-ID control: a valid RS256 or ES256 token opens a session for its subject; the same subject renewed keeps it; an event runs', async () => {
  const before = backend.opened().length;
  const alice = await signedIn(origin, token('alice'));
  assert.equal(backend.opened().length, before + 1, 'one session opened in the backend');
  assert.equal(backend.opened().at(-1).userId, 'kc-alice', 'the principal the app mapped from the claims');
  const kept = [...backend.sessions.values()].find((s) => s.principal?.userId === 'kc-alice');
  assert.match(kept.principal.identityKey, /^[A-Za-z0-9_-]{43}$/, 'the session is bound (a hash, not the subject)');
  assert.ok(!JSON.stringify(kept).includes('"alice"'), 'the backend never receives the raw subject');
  // Renewed token (new iat/exp/jti), same subject: the same session, no new cookie, nothing opened.
  const renewed = token('alice', { claims: { iat: now(), exp: now() + 600, jti: randomUUID() } });
  const again = await page(origin, { ...auth(renewed), Cookie: alice.cookie });
  assert.equal(again.status, 200);
  assert.equal(sessionCookieOf(again), undefined, 'no new session');
  assert.equal(backend.opened().length, before + 1);
  // ES256, same subject, same session.
  const esToken = signJwt({ alg: 'ES256', kid: 'ec-1' }, { iss: ISS, sub: 'alice', aud: 'account', azp: 'luxel-pilot', exp: now() + 300 }, keys.ec.privateKey);
  issued.add(esToken);
  const es = await page(origin, { ...auth(esToken), Cookie: alice.cookie });
  assert.equal(es.status, 200);
  assert.equal(sessionCookieOf(es), undefined);
  // An event with a valid token runs: the contact appears.
  const added = await addContact(origin, alice, 'Control-Ada', auth(renewed));
  assert.equal(added.status, 200, added.text);
  assert.ok(await hasContact('alice', 'Control-Ada'));
  for (const t of issued) assert.ok(!alice.text.includes(t), 'no token in the page');
});

test('SEC-GATEWAY-ID control: no token closes a signed-in session (the next request is a visitor without one)', async () => {
  const alice = await signedIn(origin, token('alice'));
  const revokes = backend.ops.filter((o) => o.op === 'revoke').length;
  const without = await page(origin, { Cookie: alice.cookie });
  assert.equal(without.status, 302, 'a private page sends a visitor without a session to its sign-in view');
  assert.ok(clearsSession(without), 'the cookie is cleared');
  assert.equal(backend.ops.filter((o) => o.op === 'revoke').length, revokes + 1, 'ended in the backend');
  const after = await page(origin, { ...auth(token('alice')), Cookie: alice.cookie });
  assert.equal(after.status, 200);
  assert.ok(sessionCookieOf(after), 'a new session (the old one is gone)');
});

/* ── 1. X-User-* / X-Actor without a JWT ────────────────────────────────────────────────────────── */

test('SEC-GATEWAY-ID 1: X-User-* or X-Actor without a JWT is refused with no session and no effect, and logged without values', async () => {
  const forged = { 'X-User-Id': 'kc-alice', 'X-User-Email': 'alice-forged@example.test', 'X-User-Roles': 'user,admin', 'X-Actor': 'kc-alice' };
  const openedBefore = opens();
  const logsBefore = logs.length;
  const p = await page(origin, forged);
  assertRefused('page', p, 302, openedBefore);
  assert.equal(p.headers.location, '/dom/login');
  const s = await stateOf(origin, forged);
  assertRefused('state', s, 401, openedBefore);
  // An event with a real session's context and the forged headers, but no token: the session ends and nothing runs.
  const alice = await signedIn(origin, token('alice'));
  const opened = opens();
  const e = await addContact(origin, alice, 'Forged-Headers', forged);
  assertRefused('event', e, 401, opened);
  assert.ok(clearsSession(e), 'the session is closed');
  assert.equal(await hasContact('alice', 'Forged-Headers'), false, 'no effect');
  const lines = logs.slice(logsBefore).filter((l) => l.includes('luxel.identity.untrusted-headers'));
  assert.ok(lines.length >= 3, 'logged');
  assert.match(lines[0], /"headers":"x-actor,x-user-\*"/);
  for (const value of Object.values(forged)) assert.ok(!logs.join('').includes(value), `the value is never logged: ${value}`);
});

/* ── 2–6: invalid tokens ───────────────────────────────────────────────────────────────────────── */

/** The invalid tokens of cases 2–6, each for its own subject (`sub`), so no case spends another's limits. */
const invalid = (sub) => {
  const header = { alg: 'HS256', kid: 'rsa-1' };
  const input = `${b64(header)}.${b64({ iss: ISS, sub, aud: 'account', azp: 'luxel-pilot', exp: now() + 300 })}`;
  const confusion = `${input}.${createHmac('sha256', String(keys.rsa.publicKey.export({ type: 'spki', format: 'pem' }))).update(input).digest('base64url')}`;
  issued.add(confusion);
  const none = signJwt({ alg: 'none', kid: 'rsa-1' }, { iss: ISS, sub, aud: 'account', azp: 'luxel-pilot', exp: now() + 300 }, null);
  issued.add(none);
  return [
    ['2 alg none', none],
    ['2 alg HS256 with the public key', confusion],
    ['2 alg RS512 (not allowed)', token(sub, { header: { alg: 'RS512' } })],
    ['3 another key', token(sub, { key: keys.rsaOther.privateKey })],
    ['4 unknown kid', token(sub, { header: { kid: 'not-in-the-set' } })],
    ['5 wrong iss', token(sub, { claims: { iss: 'https://sso.example.test/realms/other' } })],
    ['5 wrong aud', token(sub, { claims: { aud: 'another-api' } })],
    ['5 wrong azp', token(sub, { claims: { azp: 'another-client' } })],
    ['6 expired', token(sub, { claims: { iat: now() - 7200, exp: now() - 3600 } })],
    ['6 not yet valid', token(sub, { claims: { nbf: now() + 3600 } })],
    ['malformed (no signature part)', token(sub).split('.').slice(0, 2).join('.')],
  ];
};
const CASES = invalid('nobody').map(([name]) => name);

test('SEC-GATEWAY-ID 2–6: alg none or not allowed, another key, unknown kid, wrong iss/aud/azp, expired or not yet valid: refused with no session and no effect', async () => {
  for (const [index, name] of CASES.entries()) {
    const sub = `frank-${index}`;
    const bad = invalid(sub)[index][1];
    const openedBefore = opens();
    assertRefused(`${name}: page`, await page(origin, auth(bad)), 401, openedBefore);
    const s = await stateOf(origin, auth(bad));
    assertRefused(`${name}: state`, s, 401, openedBefore);
    assert.deepEqual(JSON.parse(s.text), { e: 'UNAUTHENTICATED', m: 'Sign-in required.', r: 'none' }, `${name}: a generic code, no reason`);
    // With a live session's cookie and page context (the same subject): the session ends and the event does not run.
    const live = await signedIn(origin, token(sub));
    const opened = opens();
    const e = await addContact(origin, live, `Bad-${index}`, auth(bad));
    assertRefused(`${name}: event`, e, 401, opened);
    assert.ok(clearsSession(e), `${name}: the session is closed`);
    // Control: the same event with a valid token, in a new session, runs.
    const control = await signedIn(origin, token(sub));
    assert.equal((await addContact(origin, control, `Good-${index}`, auth(token(sub)))).status, 200, `${name}: control`);
    assert.equal(await hasContact(sub, `Bad-${index}`), false, `${name}: no effect`);
    assert.equal(await hasContact(sub, `Good-${index}`), true, `${name}: the control's effect`);
  }
  // The refusals are logged with a reason code only.
  assert.ok(logs.some((l) => l.includes('"msg":"luxel.identity.refused"') && l.includes('"reason":"algorithm"')));
  for (const reason of ['signature', 'kid', 'issuer', 'audience', 'authorized-party', 'expired', 'not-yet-valid', 'malformed']) assert.ok(logs.some((l) => l.includes(`"reason":"${reason}"`)), reason);
});

/* ── 7. another subject's token with a session's cookie ─────────────────────────────────────────── */

test("SEC-GATEWAY-ID 7: another subject's token with a session's cookie is refused, ends that session and has no effect", async () => {
  const alice = await signedIn(origin, token('alice'));
  const openedBefore = opens();
  const bob = token('bob');
  const p = await page(origin, { ...auth(bob), Cookie: alice.cookie });
  assertRefused('page', p, 401, openedBefore);
  assert.ok(clearsSession(p));
  // Alice's session is gone: her own token with that cookie now opens a new one.
  const back = await page(origin, { ...auth(token('alice')), Cookie: alice.cookie });
  assert.equal(back.status, 200);
  assert.ok(sessionCookieOf(back) && !clearsSession(back), 'a new session: the old one was ended');
  // Alice's page context with Bob's token: nothing runs, as Bob or as Alice.
  const alice2 = await signedIn(origin, token('alice'));
  const openedBeforeEvent = opens();
  const e = await addContact(origin, alice2, 'Cross-Subject', auth(bob));
  assertRefused('event', e, 401, openedBeforeEvent);
  assert.equal(await hasContact('alice', 'Cross-Subject'), false);
  assert.equal(await hasContact('bob', 'Cross-Subject'), false);
  // Control: Bob without Alice's cookie gets his own session.
  const own = await page(origin, auth(bob));
  assert.equal(own.status, 200);
  assert.equal(backend.opened().at(-1).userId, 'kc-bob');
});

/* ── 8. the key set unreachable ─────────────────────────────────────────────────────────────────── */

test('SEC-GATEWAY-ID 8: the key set unreachable fails closed: 503 with a generic body, no session, no effect', async () => {
  // A host whose key set URL answers nothing (a closed port), and one whose JWKS server answers 503.
  const closed = await hostWith('closed', { jwksUrl: 'http://127.0.0.1:9/jwks' });
  const openedBefore = opens();
  const t = token('carol');
  assertRefused('closed: page', await page(closed.origin, auth(t)), 503, openedBefore);
  const s = await stateOf(closed.origin, auth(t));
  assertRefused('closed: state', s, 503, openedBefore);
  assert.deepEqual(JSON.parse(s.text), { e: 'INTERNAL', m: 'Service unavailable.', r: 'retry', w: 5000 });
  jwks.state.fail = true;
  const down = await hostWith('down');
  assertRefused('503: page', await page(down.origin, auth(t)), 503, openedBefore);
  // An event with a live session of the main host's backend, on the host whose key set is down.
  const carol = await signedIn(origin, token('carol'));
  const openedBeforeEvent = opens();
  const e = await addContact(down.origin, carol, 'Jwks-Down', auth(t));
  assertRefused('503: event', e, 503, openedBeforeEvent);
  assert.equal(sessionCookieOf(e), undefined, 'the session is left as it was (the provider may come back)');
  assert.ok(logs.some((l) => l.includes('"msg":"luxel.identity.refused"') && l.includes('"reason":"unavailable"')));
  // Control: the provider is back; after the refresh interval (1 s here) the same host serves the token.
  jwks.state.fail = false;
  await new Promise((r) => setTimeout(r, 1_100));
  assert.equal((await page(down.origin, auth(t))).status, 200, 'control');
  assert.equal(await hasContact('carol', 'Jwks-Down'), false, 'no effect');
});

/* ── each configurable header, through a proxy ──────────────────────────────────────────────────── */

test('SEC-GATEWAY-ID headers: each configurable header works through a forwarding proxy; a token in another header is not an identity; forwarded X-User-Id is never read', async () => {
  for (const header of ['authorization', 'x-forwarded-access-token', 'cf-access-jwt-assertion']) {
    const h = header === 'authorization' ? { host, origin } : await hostWith(header.slice(0, 8), { tokenHeader: header });
    const sub = `dave-${header.slice(0, 4)}`;
    const t = token(sub);
    // The proxy forwards the token and the pilot's X-User-Id / X-Actor, naming someone else.
    const proxy = await startTokenProxy({ target: h.origin, header, tokenFor: () => t, userHeaders: () => ({ 'x-user-id': 'kc-mallory', 'x-actor': 'kc-mallory' }) });
    try {
      const openedBefore = backend.opened().length;
      const p = await page(proxy.origin);
      assert.equal(p.status, 200, `${header}: signed in through the proxy`);
      assert.ok(sessionCookieOf(p), header);
      assert.equal(backend.opened().length, openedBefore + 1);
      assert.equal(backend.opened().at(-1).userId, `kc-${sub}`, `${header}: the token's subject, not X-User-Id`);
      // The same token in each other header, sent directly: no identity (a private page redirects).
      for (const other of ['authorization', 'x-forwarded-access-token', 'cf-access-jwt-assertion'].filter((o) => o !== header)) {
        const before = opens();
        const direct = await page(h.origin, { [other]: other === 'authorization' ? `Bearer ${t}` : t });
        assertRefused(`${header} host, token in ${other}`, direct, 302, before);
      }
    } finally {
      await proxy.close();
    }
  }
});

/* ── sign-out ───────────────────────────────────────────────────────────────────────────────────── */

test('SEC-GATEWAY-ID sign-out: <Logout> ends the Luxel session (303 to the public view); with the gateway token still valid the next request signs in again', async () => {
  const erin = await signedIn(origin, token('erin'));
  const form = { Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', 'Content-Type': 'application/x-www-form-urlencoded' };
  const out = await send(origin, '/_luxel/logout', { method: 'POST', headers: { ...form, ...auth(token('erin')), Cookie: erin.cookie } });
  assert.equal(out.status, 303);
  assert.equal(out.headers.location, '/dom/login');
  assert.ok(clearsSession(out));
  // The sign-out route opens no session for a token without one.
  const opened = backend.opened().length;
  const again = await send(origin, '/_luxel/logout', { method: 'POST', headers: { ...form, ...auth(token('erin')) } });
  assert.equal(again.status, 303);
  assert.equal(sessionCookieOf(again), undefined);
  assert.equal(backend.opened().length, opened, 'nothing opened on the sign-out route');
  // The real sign-out is the gateway's: with its token, the next page opens a new Luxel session.
  const next = await page(origin, auth(token('erin')));
  assert.equal(next.status, 200);
  assert.ok(sessionCookieOf(next) && sessionCookieOf(next) !== erin.cookie);
});

/* ── Sprint 12.6 E5 (item 19): <Logout> to the gateway's own sign-out ─────────────────────────────── */

const SIGN_OUT_FORM = (o) => ({ Origin: o, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', 'Content-Type': 'application/x-www-form-urlencoded' });

test('E5 (item 19): with identity.signOutPath the <Logout> form ends the Luxel session first, then 303s to the gateway\'s sign-out path', async () => {
  const h = await hostWith('signout', { signOutPath: '/oauth2/logout' });
  const frank = await signedIn(h.origin, token('frank'));
  assert.equal((await backend.liveOf('kc-frank')).length, 1, 'one live session before the sign-out');
  const out = await send(h.origin, '/_luxel/logout', { method: 'POST', headers: { ...SIGN_OUT_FORM(h.origin), ...auth(token('frank')), Cookie: frank.cookie } });
  assert.equal(out.status, 303);
  assert.equal(out.headers.location, '/oauth2/logout', 'the declared gateway sign-out path, not the public view');
  assert.ok(clearsSession(out), 'the Luxel cookie is cleared in the same answer');
  assert.equal((await backend.liveOf('kc-frank')).length, 0, 'the Luxel session ended in the store before the redirect');
  // No Luxel session (only the gateway's): still the gateway's sign-out, and nothing is opened on the way.
  const opened = opens();
  const bare = await send(h.origin, '/_luxel/logout', { method: 'POST', headers: { ...SIGN_OUT_FORM(h.origin), ...auth(token('frank')) } });
  assert.equal(bare.status, 303);
  assert.equal(bare.headers.location, '/oauth2/logout');
  assert.equal(sessionCookieOf(bare), undefined);
  assert.deepEqual(opens(), opened, 'nothing opened on the sign-out route');
  // A form whose origin proof fails is refused as before: no redirect to the gateway.
  const cross = await send(h.origin, '/_luxel/logout', { method: 'POST', headers: { ...SIGN_OUT_FORM(h.origin), 'Sec-Fetch-Site': 'cross-site', ...auth(token('frank')) } });
  assert.equal(cross.status, 403);
  assert.equal(cross.headers.location, undefined);
  // Control: the host without signOutPath still redirects to the public view.
  const erin = await signedIn(origin, token('erin-control'));
  const plain = await send(origin, '/_luxel/logout', { method: 'POST', headers: { ...SIGN_OUT_FORM(origin), ...auth(token('erin-control')), Cookie: erin.cookie } });
  assert.equal(plain.status, 303);
  assert.equal(plain.headers.location, '/dom/login');
});

test('E5 (item 19): when the store does not acknowledge the end of the Luxel session, the form is not sent on to the gateway\'s sign-out', async () => {
  const h = await hostWith('signout-fail', { signOutPath: '/oauth2/logout' });
  const gina = await signedIn(h.origin, token('gina'));
  backend.hooks.set('revoke', async () => ({ status: 500 }));
  backend.hooks.set('abandon', async () => ({ status: 500 }));
  try {
    const out = await send(h.origin, '/_luxel/logout', { method: 'POST', headers: { ...SIGN_OUT_FORM(h.origin), ...auth(token('gina')), Cookie: gina.cookie } });
    assert.ok(out.status >= 500, `refused (${out.status})`);
    assert.notEqual(out.headers.location, '/oauth2/logout', 'no redirect to the gateway before the host ended its own session');
  } finally {
    backend.reset();
  }
});

test('E5 (item 19): luxel-host refuses at start a signOutPath that is not one plain path of this origin; the message never repeats the value', async () => {
  const refused = ['//evil.example/logout', '/\\evil.example/logout', 'https://evil.example/logout', 'oauth2/logout', '/', '/oauth2/logout?rd=https://evil.example', '/oauth2/logout#x', '/a/../logout', '/./logout', '/oauth2//logout', '/a%2Fb', '/a b', '/_luxel/logout', '/_luxel/view/contacts', `/${'a'.repeat(300)}`, 42, ''];
  for (const value of refused) {
    // B1: the host refuses by code and never repeats the value; readHostConfig, which it runs, names the field.
    const path = writeConfig('bad-signout', { signOutPath: value });
    assert.throws(() => readHostConfig(path), /"signOutPath"/, String(value));
    await assert.rejects(startHost(path, 0), (error) => {
      assert.equal(error.message, 'LUXEL-S011 (config-invalid)', String(value));
      if (typeof value === 'string' && value.length > 1) assert.ok(!error.message.includes(value), `${value}: not repeated`);
      return true;
    }, String(value));
  }
  // Control: the three gateways' own sign-out paths start.
  for (const value of ['/logout', '/oauth2/sign_out', '/cdn-cgi/access/logout']) {
    const { host: started } = await hostWith(`ok-signout-${value.length}`, { signOutPath: value });
    assert.ok(started.port > 0, value);
  }
});

// E5 (r2 review, major 2; S1k): a sign-out form with identity headers and no verified token is refused, never sent on
// to the gateway's sign-out path (a browser that follows it could end its gateway session). A clearing cookie the
// request earned (it carried a signed-in session's cookie, which the identity gate closed) stays on the refusal.
test('E5 (r2 review): identity headers without a JWT on the sign-out form are refused (401, no redirect to the gateway\'s sign-out), keeping the clearing cookie the request earned; control: a verified token with no Luxel session still gets the 303', async () => {
  const h = await hostWith('signout-unverified', { signOutPath: '/oauth2/logout' });
  const forged = { 'X-User-Id': 'kc-hana', 'X-Actor': 'kc-hana' };
  // No cookie, no token: only the forged headers.
  const bare = await send(h.origin, '/_luxel/logout', { method: 'POST', headers: { ...SIGN_OUT_FORM(h.origin), ...forged } });
  assert.equal(bare.status, 401, `refused (${bare.status})`);
  assert.equal(bare.headers.location, undefined, 'no redirect to the gateway\'s sign-out');
  assert.equal(sessionCookieOf(bare), undefined, 'no session opened');
  // A signed-in session's cookie with the forged headers and no token: the gate closes that session; the clearing
  // cookie stays on the refusal, and still no redirect.
  const hana = await signedIn(h.origin, token('hana'));
  assert.equal((await backend.liveOf('kc-hana')).length, 1, 'one live session before');
  const withCookie = await send(h.origin, '/_luxel/logout', { method: 'POST', headers: { ...SIGN_OUT_FORM(h.origin), ...forged, Cookie: hana.cookie } });
  assert.equal(withCookie.status, 401, `refused (${withCookie.status})`);
  assert.equal(withCookie.headers.location, undefined, 'no redirect to the gateway\'s sign-out');
  assert.ok(clearsSession(withCookie), 'the clearing cookie the request earned is kept');
  assert.equal((await backend.liveOf('kc-hana')).length, 0, 'the Luxel session it named was ended');
  // Control: a verified token and no Luxel session (only the gateway's): the 303 to the gateway's sign-out.
  const verified = await send(h.origin, '/_luxel/logout', { method: 'POST', headers: { ...SIGN_OUT_FORM(h.origin), ...auth(token('hana')) } });
  assert.equal(verified.status, 303);
  assert.equal(verified.headers.location, '/oauth2/logout');
  assert.equal(sessionCookieOf(verified), undefined);
});

test('SEC-GATEWAY-ID: the app refuses an identity (identityPrincipal returns null): 403, no session', async () => {
  const openedBefore = opens();
  assertRefused('page', await page(origin, auth(token('refused-subject'))), 403, openedBefore);
});

/* ── S1 review round 1: findings tested through the real host ───────────────────────────────────── */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The add event, sent with its headers and the first bytes of its body only; `finish()` sends the rest. */
function slowAddContact(o, session, name, headers = {}) {
  const body = encodeEventRequest(manifest, { event: 'add', eventId: randomUUID(), stateVersion: session.stateVersion, payload: { name, email: `${name.toLowerCase()}@example.test` } });
  const url = new URL(o);
  let finish;
  const done = new Promise((resolve, reject) => {
    const r = httpRequest({ host: url.hostname, port: url.port, path: '/_luxel/event', method: 'POST', headers: { ...api(o), 'Content-Type': 'application/json', Cookie: session.cookie, 'X-CSRF-Token': session.csrf, Avt: session.viewToken, 'Content-Length': Buffer.byteLength(body), ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    r.on('error', reject);
    r.write(body.slice(0, 8));
    finish = () => r.end(body.slice(8));
  });
  return { done, finish: () => finish() };
}

test('review B1: an event in flight (its body not yet read) whose session another subject ends meanwhile does not run', async () => {
  const ivy = await signedIn(origin, token('ivy'));
  const slow = slowAddContact(origin, ivy, 'In-Flight-Revoked', auth(token('ivy')));
  await sleep(300);
  // Meanwhile: another subject's token with Ivy's cookie ends her session.
  const crossed = await page(origin, { ...auth(token('mallory-b1')), Cookie: ivy.cookie });
  assert.equal(crossed.status, 401);
  slow.finish();
  const answer = await slow.done;
  assert.equal(answer.status, 401, `the event in flight is refused: ${answer.status} ${answer.text.slice(0, 80)}`);
  assert.equal(await hasContact('ivy', 'In-Flight-Revoked'), false, 'no effect');
  // Control: the same slow event, with nothing in between, runs.
  const ivy2 = await signedIn(origin, token('ivy'));
  const control = slowAddContact(origin, ivy2, 'In-Flight-Control', auth(token('ivy')));
  await sleep(300);
  control.finish();
  assert.equal((await control.done).status, 200);
  assert.equal(await hasContact('ivy', 'In-Flight-Control'), true);
});

test('review B1: an event in flight whose token expires while its body is read does not run, and the session ends', async () => {
  const skew0 = await hostWith('skew0', { clockSkewSeconds: 0 });
  const jade = await signedIn(skew0.origin, token('jade'));
  const shortLived = token('jade', { claims: { exp: now() + 2 } });
  const slow = slowAddContact(skew0.origin, jade, 'In-Flight-Expired', auth(shortLived));
  await sleep(3_200);
  const revokes = backend.ops.filter((o) => o.op === 'revoke').length;
  slow.finish();
  const answer = await slow.done;
  assert.equal(answer.status, 401, `the event in flight is refused: ${answer.status} ${answer.text.slice(0, 80)}`);
  assert.ok(clearsSession(answer), 'the cookie is cleared');
  assert.equal(backend.ops.filter((o) => o.op === 'revoke').length, revokes + 1, 'the session ended in the backend');
  assert.equal(await hasContact('jade', 'In-Flight-Expired'), false, 'no effect');
});

test('review M3: two Authorization fields through the host (Node keeps the first): refused, no session', async () => {
  const valid = token('lena');
  const url = new URL(origin);
  const openedBefore = backend.opened().length;
  const raw = (lines) =>
    new Promise((resolve, reject) => {
      // write, not end: a half-closed socket may be dropped before an async answer (Connection: close ends it).
      const socket = connect(Number(url.port), url.hostname, () => socket.write(`GET /dom/contacts HTTP/1.1\r\nHost: ${url.host}\r\n${lines.join('\r\n')}\r\nConnection: close\r\n\r\n`));
      const chunks = [];
      socket.on('data', (c) => chunks.push(c));
      socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      socket.on('error', reject);
    });
  const twice = await raw([`Authorization: Bearer ${valid}`, 'Authorization: Bearer not.a.token']);
  assert.match(twice, /^HTTP\/1\.1 401 /, twice.slice(0, 40));
  assert.doesNotMatch(twice, /Set-Cookie: __Host-luxel_session=[A-Za-z0-9_-]{20,}/i);
  assert.equal(backend.opened().length, openedBefore, 'nothing opened');
  // Control: the same token in one field.
  assert.match(await raw([`Authorization: Bearer ${valid}`]), /^HTTP\/1\.1 200 /);
});

test('review M4: identityPrincipal throwing with claim values: 500, and no claim value in any log line', async () => {
  const logsBefore = logs.length;
  const answer = await page(origin, auth(token('throws-zed-marker')));
  assert.equal(answer.status, 500);
  const text = logs.slice(logsBefore).join('');
  assert.ok(text.includes('luxel.identity.failure'), 'the failure is logged');
  assert.ok(!text.includes('throws-zed-marker'), 'not the subject (nor the name built from it)');
});

test('review M6: admission before identity: an unknown route, an event without a session, from another origin or without a CSRF token opens nothing; a valid session still acts', async () => {
  const before = backend.opened().length;
  const notFound = await page(origin, auth(token('oli')), '/dom/no-such-page');
  assert.equal(notFound.status, 404);
  const event = (o, t, headers) => send(o, '/_luxel/event', { method: 'POST', body: '[]', headers: { ...api(o), 'Content-Type': 'application/json', ...auth(t), ...headers } });
  assert.equal((await event(origin, token('nia'), { 'X-CSRF-Token': 'x', Avt: 'x' })).status, 401, 'an event with no session opens none (its CSRF could never match)');
  assert.equal((await event(origin, token('pia'), { Origin: 'https://evil.example', 'X-CSRF-Token': 'x' })).status, 403, 'another origin');
  assert.equal((await event(origin, token('quin'), {})).status, 401, 'no CSRF token');
  assert.equal(backend.opened().length, before, 'nothing opened for any of them');
  // A bad token from another origin is not even verified (no identity log line).
  const logsBefore = logs.length;
  const bad = token('pia', { key: keys.rsaOther.privateKey });
  assert.equal((await event(origin, bad, { Origin: 'https://evil.example', 'X-CSRF-Token': 'x' })).status, 403);
  assert.ok(!logs.slice(logsBefore).some((l) => l.includes('luxel.identity.')), 'refused before verification');
  // The address limit comes before verification: a host whose limiter holds 3 tokens.
  writeFileSync(join(app, 'server', 'bindings-tight.mjs'), BINDINGS.replace('capacity: 100000, refillPerSecond: 100000', 'capacity: 3, refillPerSecond: 0.001'));
  const tight = await hostWith('tight', {}, { bindings: './server/bindings-tight.mjs' });
  const forged = token('rex', { key: keys.rsaOther.privateKey });
  const statuses = [];
  // S1u (minor): what the verifier did for each request, seen in its log line (one refusal line per verified token).
  const verified = [];
  for (let i = 0; i < 5; i++) {
    const mark = logs.length;
    statuses.push((await page(tight.origin, auth(forged))).status);
    verified.push(logs.slice(mark).filter((l) => l.includes('"msg":"luxel.identity.refused"') && l.includes('"reason":"signature"')).length);
  }
  assert.deepEqual(statuses, [401, 401, 401, 429, 429]);
  assert.deepEqual(verified, [1, 1, 1, 0, 0], 'ADR-065 §15: the two throttled requests were not verified (the address limit comes before the verifier); control: each of the first three was');
  // The same for a token that would verify: over the budget it is not verified either, and nothing is opened.
  const openedBefore = backend.opened().length;
  const mark = logs.length;
  assert.equal((await page(tight.origin, auth(token('sol')))).status, 429, 'a valid token over the address budget');
  assert.ok(!logs.slice(mark).some((l) => l.includes('"msg":"luxel.identity.')), 'no identity line: not verified, nothing opened');
  assert.equal(backend.opened().length, openedBefore, 'no session was opened for it');
});

test('review M2: after a failed refresh of an expired key set, a signed-in user with a cached token is denied (503) and the session is kept until the provider is back', async () => {
  const own = await startJwksServer([jwk(keys.rsa.publicKey, 'rsa-1')]);
  try {
    const flaky = await hostWith('flaky', { jwksUrl: own.url });
    const valid = token('kim');
    const kim = await signedIn(flaky.origin, valid);
    own.state.fail = true;
    timedHosts.expire(flaky.host.port);
    // The expired set must be refreshed, and this request observes the failed fetch.
    assert.equal((await page(flaky.origin, auth(token('kim', { header: { kid: 'rotated' } })))).status, 503);
    const cached = await page(flaky.origin, { ...auth(valid), Cookie: kim.cookie });
    assert.equal(cached.status, 503, 'the cached token is denied too');
    assert.equal(sessionCookieOf(cached), undefined, 'the session is left as it was');
    own.state.fail = false;
    await sleep(1_100);
    const back = await page(flaky.origin, { ...auth(valid), Cookie: kim.cookie });
    assert.equal(back.status, 200, 'the provider is back');
    assert.equal(sessionCookieOf(back), undefined, 'the same session');
  } finally {
    await own.close();
  }
});

/* ── S1 review round 2 ─────────────────────────────────────────────────────────────────────────── */

/** A raw GET with exactly these header lines (a header can be sent twice), answered as text. */
function rawGet(o, path, lines) {
  const url = new URL(o);
  return new Promise((resolve, reject) => {
    const socket = connect(Number(url.port), url.hostname, () => socket.write(`GET ${path} HTTP/1.1\r\nHost: ${url.host}\r\n${lines.join('\r\n')}${lines.length ? '\r\n' : ''}Connection: close\r\n\r\n`));
    const chunks = [];
    socket.on('data', (c) => chunks.push(c));
    socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    socket.on('error', reject);
  });
}

test('review S1b major 4: after a failed refresh of an expired key set, a malformed token, alg none, two Authorization fields or no token with a session cookie get 503 and the session is kept', async () => {
  const own = await startJwksServer([jwk(keys.rsa.publicKey, 'rsa-1')]);
  try {
    const h = await hostWith('outage-r2', { jwksUrl: own.url });
    const valid = token('lia');
    const lia = await signedIn(h.origin, valid);
    own.state.fail = true;
    timedHosts.expire(h.host.port);
    assert.equal((await page(h.origin, auth(token('lia', { header: { kid: 'rotated' } })))).status, 503, 'the failing fetch');
    const revokes = backend.ops.filter((o) => o.op === 'revoke').length;
    const none = signJwt({ alg: 'none', kid: 'rsa-1' }, { iss: ISS, sub: 'lia', aud: 'account', azp: 'luxel-pilot', exp: now() + 300 }, null);
    issued.add(none);
    for (const [name, headers] of [
      ['malformed', { Authorization: 'Bearer not-a-token' }],
      ['alg none', auth(none)],
      ['another scheme', { Authorization: 'Basic dXNlcjpwYXNz' }],
      ['no token', {}],
    ]) {
      const answer = await page(h.origin, { ...headers, Cookie: lia.cookie });
      assert.equal(answer.status, 503, `${name}: ${answer.status}`);
      assert.equal(sessionCookieOf(answer), undefined, `${name}: the cookie is left as it is`);
    }
    const twice = await rawGet(h.origin, '/dom/contacts', [`Authorization: Bearer ${valid}`, 'Authorization: Bearer x.y.z', `Cookie: ${lia.cookie}`]);
    assert.match(twice, /^HTTP\/1\.1 503 /, 'two Authorization fields');
    assert.equal(backend.ops.filter((o) => o.op === 'revoke').length, revokes, 'no session was ended');
    // The provider is back: the same session goes on.
    own.state.fail = false;
    await sleep(1_100);
    const back = await page(h.origin, { ...auth(valid), Cookie: lia.cookie });
    assert.equal(back.status, 200);
    assert.equal(sessionCookieOf(back), undefined, 'the same session');
    // Control: now a malformed token with the cookie ends it (401).
    const ended = await page(h.origin, { Authorization: 'Bearer not-a-token', Cookie: lia.cookie });
    assert.equal(ended.status, 401);
    assert.ok(clearsSession(ended));
  } finally {
    await own.close();
  }
});

test('review S1b major 5: requests the host refuses from their headers alone are not verified (malformed manifest path, wrong content type, too large, no view token, obsolete header, HEAD on a state)', async () => {
  const bad = token('mona', { key: keys.rsaOther.privateKey });
  const logsBefore = logs.length;
  const eventHeaders = { ...api(origin), ...auth(bad), 'Content-Type': 'application/json', 'X-CSRF-Token': 'x', Avt: 'x' };
  const answers = {
    'malformed manifest path': await send(origin, '/_luxel/m/not-a-manifest', { headers: { ...api(origin), ...auth(bad) } }),
    'manifest path with a dot segment': await send(origin, '/_luxel/m/../contacts.0123456789ab.json', { headers: { ...api(origin), ...auth(bad) } }),
    'wrong content type': await send(origin, '/_luxel/event', { method: 'POST', body: '[]', headers: { ...eventHeaders, 'Content-Type': 'text/plain' } }),
    'too large': await send(origin, '/_luxel/event', { method: 'POST', body: 'x'.repeat(20_000), headers: eventHeaders }),
    'no view token': await send(origin, '/_luxel/event', { method: 'POST', body: '[]', headers: Object.fromEntries(Object.entries(eventHeaders).filter(([k]) => k !== 'Avt')) }),
    'obsolete X-Luxel-View': await send(origin, '/_luxel/event', { method: 'POST', body: '[]', headers: { ...eventHeaders, 'X-Luxel-View': 'x' } }),
    'HEAD on a state': await send(origin, '/_luxel/view/contacts', { method: 'HEAD', headers: { ...api(origin), ...auth(bad) } }),
  };
  for (const [name, answer] of Object.entries(answers)) {
    assert.ok(answer.status >= 400 && answer.status !== 503, `${name}: refused (${answer.status})`);
    assert.equal(sessionCookieOf(answer), undefined, name);
  }
  assert.equal(answers['wrong content type'].status, 415);
  assert.equal(answers['too large'].status, 413);
  assert.equal(answers['HEAD on a state'].status, 405);
  const identityLines = logs.slice(logsBefore).filter((l) => l.includes('luxel.identity.'));
  assert.deepEqual(identityLines, [], 'no token was verified for any of them');
  // Control: the same bad token on a well-formed request is verified (and refused).
  assert.equal((await stateOf(origin, auth(bad))).status, 401);
  assert.ok(logs.slice(logsBefore).some((l) => l.includes('"reason":"signature"')));
});

test('review S1b major 5: a throwing session store or rate limiter is logged with a fixed reason only (no path, no exception message)', async () => {
  // watchSessionStore: the one wrapper luxel-host admits under gateway-jwt (ninth owner set, LUXEL-M002).
  const store = WATCHED_BINDINGS.replace(
    'export const sessionStore = globalThis[',
    "const inner = globalThis[Symbol.for('luxel.test.kit.stores')].get(process.env.LUXEL_TEST_SESSION_BACKEND);\nexport const sessionStore = watchSessionStore(inner, { before: ({ method, args: [id] }) => { if (method === 'resolve') throw new Error('store-failure-marker ' + id); } });\nconst unused = globalThis[",
  );
  writeFileSync(join(app, 'server', 'bindings-throwing-store.mjs'), store);
  writeFileSync(join(app, 'server', 'bindings-throwing-limiter.mjs'), BINDINGS.replace('export const rateLimiter = createRateLimiter({ capacity: 100000, refillPerSecond: 100000 });', "export const rateLimiter = { kind: 'memory', shared: false, take: async (key) => { throw new Error('limiter-failure-marker ' + key); } };"));
  const throwingStore = await hostWith('throwing-store', {}, { bindings: './server/bindings-throwing-store.mjs' });
  const throwingLimiter = await hostWith('throwing-limiter', {}, { bindings: './server/bindings-throwing-limiter.mjs' });
  const someone = await signedIn(origin, token('nora'));
  const logsBefore = logs.length;
  const path = '/_luxel/m/contacts.0123456789ab.json';
  const a = await send(throwingStore.origin, path, { headers: { ...auth(token('nora')), Cookie: someone.cookie } });
  const b = await send(throwingLimiter.origin, path, { headers: { ...auth(token('nora')), Cookie: someone.cookie } });
  assert.equal(a.status, 500);
  assert.equal(b.status, 500);
  const lines = logs.slice(logsBefore).filter((l) => l.includes('luxel.identity.failure'));
  assert.equal(lines.length, 2, 'both failures are logged');
  for (const line of lines) {
    for (const leak of ['store-failure-marker', 'limiter-failure-marker', '0123456789ab', '/_luxel/m/', 'id:a:']) assert.ok(!line.includes(leak), `not in the log: ${leak}`);
    const { msg, ...rest } = JSON.parse(line);
    assert.equal(msg, 'luxel.identity.failure');
    assert.deepEqual(Object.keys(rest).filter((k) => !['ts', 'level'].includes(k)), ['reqId', 'ref', 'error', 'reason'], `only a fixed reason: ${line}`);
    assert.equal(rest.error, 'uncoded', line);
  }
});

/* ── 9. no token in logs or pages ───────────────────────────────────────────────────────────────── */

test('review S1c blocker 3: a token put in the request path reaches no log line (gateway log, access log)', async () => {
  const saved = process.env.LUXEL_ACCESS_LOG;
  process.env.LUXEL_ACCESS_LOG = '1';
  try {
    const h = await hostWith('path-token');
    const inPath = token('pat');
    const signature = inPath.split('.')[2];
    const before = logs.length;
    for (const path of [`/_luxel/${inPath}`, `/_luxel/view/${inPath}`, `/dom/${inPath}`, `/_luxel/m/${inPath}.json`]) {
      const answer = await send(h.origin, path, { headers: api(h.origin) });
      assert.ok(answer.status >= 400, `${path.slice(0, 20)}: ${answer.status}`);
    }
    const lines = logs.slice(before).join('\n');
    assert.ok(lines.includes('"route":"unmatched"'), 'the requests were logged, by route');
    assert.ok(logs.slice(before).some((l) => l.includes('"msg":"luxel.access"') && l.includes('"route":"unmatched"')), 'the access log was captured, by route');
    assert.ok(!lines.includes(inPath) && !lines.includes(signature), 'no token, nor its signature, in any line');
  } finally {
    if (saved === undefined) delete process.env.LUXEL_ACCESS_LOG;
    else process.env.LUXEL_ACCESS_LOG = saved;
  }
});

test('review S1c blocker 2: an event without the CSRF header (a static form\'s shape) goes through the gate: 503 during an outage even with no token, 401 for an invalid token', async () => {
  const own = await startJwksServer([jwk(keys.rsa.publicKey, 'rsa-1')]);
  try {
    const h = await hostWith('static-shape', { jwksUrl: own.url });
    const formHeaders = { ...api(h.origin), 'Content-Type': 'application/json', Avt: 'form-token' };
    const before = logs.length;
    const invalid = await send(h.origin, '/_luxel/event', { method: 'POST', body: '[]', headers: { ...formHeaders, ...auth(token('sam', { key: keys.rsaOther.privateKey })) } });
    assert.equal(invalid.status, 401, 'an invalid token is refused by the gate');
    assert.ok(logs.slice(before).some((l) => l.includes('luxel.identity.refused') && l.includes('"reason":"signature"')), 'refused by the identity gate');
    own.state.fail = true;
    timedHosts.expire(h.host.port);
    assert.equal((await page(h.origin, auth(token('sam', { header: { kid: 'rotated' } })))).status, 503, 'the failing fetch');
    for (const [name, headers] of [
      ['no token', formHeaders],
      ['a token', { ...formHeaders, ...auth(token('sam')) }],
    ]) {
      const answer = await send(h.origin, '/_luxel/event', { method: 'POST', body: '[]', headers });
      assert.equal(answer.status, 503, `${name}: ${answer.status}`);
    }
    // Control: the provider back, a token-less form-shaped event reaches the gateway (refused there: no form).
    own.state.fail = false;
    await sleep(1_100);
    const back = await send(h.origin, '/_luxel/event', { method: 'POST', body: '[]', headers: formHeaders });
    assert.notEqual(back.status, 503);
  } finally {
    await own.close();
  }
});

test('review S1e major: a session store that throws during the event recheck is logged with a fixed message only', async () => {
  // watchSessionStore: the one wrapper luxel-host admits under gateway-jwt (ninth owner set, LUXEL-M002). Its watcher
  // runs synchronously at the start of the call, so the recheck is on the stack.
  const bindings = WATCHED_BINDINGS.replace(
    "export const sessionStore = globalThis[Symbol.for('luxel.test.kit.stores')].get(process.env.LUXEL_TEST_SESSION_BACKEND);",
    `const inner = globalThis[Symbol.for('luxel.test.kit.stores')].get(process.env.LUXEL_TEST_SESSION_BACKEND);
export const sessionStore = watchSessionStore(inner, {
  // Throws only inside the recheck, once armed by the test (the host runs in this process).
  before({ method, args: [id] }) {
    if (method === 'resolve' && globalThis.__luxelRecheckFail && new Error().stack.includes('recheck')) {
      globalThis.__luxelRecheckFail = false;
      throw new Error('recheck-store-marker ' + id);
    }
  },
});`,
  );
  assert.notEqual(bindings, WATCHED_BINDINGS, 'the store was replaced');
  writeFileSync(join(app, 'server', 'bindings-late-store.mjs'), bindings);
  const h = await hostWith('late-store', {}, { bindings: './server/bindings-late-store.mjs' });
  const t = token('ona');
  const ona = await signedIn(h.origin, t);
  const before = logs.length;
  globalThis.__luxelRecheckFail = true;
  try {
    const answer = await addContact(h.origin, ona, 'Recheck', auth(t));
    assert.equal(answer.status, 500);
  } finally {
    globalThis.__luxelRecheckFail = false;
  }
  const lines = logs.slice(before);
  assert.ok(lines.some((l) => l.includes('luxel.failure') && l.includes('"error":"uncoded"')), `the failure is logged: ${lines.join('|').slice(0, 400)}`);
  assert.ok(!lines.some((l) => l.includes('recheck-store-marker')), 'not the store error text');
  assert.equal(await hasContact('ona', 'Recheck'), false, 'no effect');
});

test('review S1h blocker: during a key set outage a request without a token opens no session either (503); control: the provider back, a visitor page opens one as before', async () => {
  const own = await startJwksServer([jwk(keys.rsa.publicKey, 'rsa-1')]);
  try {
    const h = await hostWith('outage-visitor', { jwksUrl: own.url });
    const anyBefore = backend.openedAny().length;
    const visitorBefore = await page(h.origin, {}, '/dom/login');
    const visitorOpens = backend.openedAny().length - anyBefore;
    own.state.fail = true;
    timedHosts.expire(h.host.port);
    assert.equal((await page(h.origin, auth(token('rex', { header: { kid: 'rotated' } })))).status, 503, 'the failing fetch');
    const opened = backend.openedAny().length;
    for (const [name, answer] of [
      ['a page', await page(h.origin, {})],
      ['a state', await stateOf(h.origin, {})],
    ]) {
      assert.equal(answer.status, 503, `${name}: ${answer.status}`);
      assert.equal(sessionCookieOf(answer), undefined, name);
    }
    assert.equal(backend.openedAny().length, opened, 'no session opened, not even a visitor\'s');
    own.state.fail = false;
    await sleep(1_100);
    const anyBack = backend.openedAny().length;
    const back = await page(h.origin, {}, '/dom/login');
    assert.equal(back.status, visitorBefore.status, 'control: the visitor page answers as before the outage');
    assert.equal(visitorBefore.status, 200, 'control: the visitor page is served');
    assert.equal(sessionCookieOf(back) !== undefined, sessionCookieOf(visitorBefore) !== undefined, 'control: a visitor cookie as before');
    assert.equal(backend.openedAny().length - anyBack, visitorOpens, 'control: the same visitor opens as before');
    assert.equal(back.headers['content-type'], visitorBefore.headers['content-type'], 'control: the same page'); 
  } finally {
    await own.close();
  }
});

test('SEC-GATEWAY-ID 9: no token appears in any log line luxel-host wrote during this file (nor its signature part)', () => {
  assert.ok(logs.length > 20, `the host logged (${logs.length} lines)`);
  assert.ok(issued.size > 20, `tokens were sent (${issued.size})`);
  const text = logs.join('');
  for (const t of issued) {
    assert.ok(!text.includes(t), 'no whole token');
    const signature = t.split('.')[2];
    if (signature) assert.ok(!text.includes(signature), 'no signature part');
    assert.ok(!text.includes(t.split('.')[1]), 'no payload part');
  }
  for (const subject of ['"alice"', '"bob"', '"carol"', 'kc-alice']) assert.ok(!text.includes(subject), `no subject or user id: ${subject}`);
});
