// Sprint 13.5, ninth owner set (2026-12-04, "S1 in stages"; docs/sprints/13.5-owner-decisions-2026-12-04-set9.md,
// items 1 and 2) and docs/guide/support-matrix.md: stage S1-A supports identity.mode "gateway-jwt" with complete
// (non-streamed) responses and the bundled session stores (memory, PostgreSQL). Every other combination is REFUSED
// AT STARTUP, with a stable code that names the combination and the stage that brings it:
//
//   LUXEL-M001  gateway-jwt with streamed pages (app-wide or per-view `stream: true`, LUXEL_STREAM=1)   stage S1-B
//   LUXEL-M002  gateway-jwt with a delegated or third-party session backend                             stage S1-C
//
// The S1v blockers that only those combinations reach are out of S1-A's scope (deferred): each has a test here
// proving that its combination no longer starts. The supported combinations start and serve (memory here; the
// PostgreSQL store against a real PostgreSQL is tests/sessions/pg-identity-matrix.test.mjs).
//
// Each host is the real luxel-host (startHost) on the fixture app built with identity.mode "gateway-jwt"; its
// bindings take their session store from this file, so a test sees whether the bindings were even loaded.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createDelegatedSessionStore, createMemorySessionStore, httpSessionDelegate, readHostConfig, startFailure, startHost, watchSessionStore } from '@luxel-framework/gateway';
import { jwk, makeKeys, send, sessionCookieOf, signJwt, startJwksServer, startSessionBackend } from './hosts/identity-kit.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const HOST_CLI = join(ROOT, 'packages', 'gateway', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-gateway-matrix');
const ISS = 'https://sso.example.test/realms/matrix';
const SECRET = 'test-backend-secret-0123456789abcdef-0123456789';
const keys = makeKeys();
const nowSeconds = () => Math.floor(Date.now() / 1000);
const token = (sub) => signJwt({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1' }, { iss: ISS, sub, aud: 'account', azp: 'luxel-matrix', iat: nowSeconds() - 5, exp: nowSeconds() + 3600, name: `Name of ${sub}` }, keys.rsa.privateKey);
const NAV = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };

/** The session store each host's bindings take (in the order the hosts load their bindings). */
const REGISTRY = Symbol.for('luxel.test.matrix');
const handedOver = [];
const taken = [];
const registry = {
  take: () => {
    const store = handedOver.shift();
    taken.push(store);
    return store;
  },
  /** What a test does inside the bindings' own code while a request is served: `where` is "mapping", "load" or "limiter". */
  during: undefined,
  /** The last host's bindings: assigns their exported `sessionStore` again (a module's export is a live binding). */
  reexport: undefined,
};
globalThis[REGISTRY] = registry;
const BINDINGS = `
import { createRateLimiter } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
const matrix = globalThis[Symbol.for('luxel.test.matrix')];
export let sessionStore = matrix?.take();
if (matrix) matrix.reexport = (store) => void (sessionStore = store);
export const identityPrincipal = (claims) => (matrix?.during?.('mapping'), { userId: 'kc-' + claims.sub, roles: ['user'], displayName: String(claims.name ?? '') });
const page = contactOps.page;
contactOps.page = (...args) => (matrix?.during?.('load'), page(...args));
const limiter = createRateLimiter({ capacity: 100000, refillPerSecond: 100000 });
export const rateLimiter = { ...limiter, take: (...args) => (matrix?.during?.('limiter'), limiter.take(...args)) };
export const eventStore = createMemoryEventStore();
export const formatMoney = (cents) => String(cents);
export const scopes = { contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids) };
`;

let jwks;
let backend;
let app;
let built;
const env = {};
const hosts = [];
let hostCount = 0;

before(async () => {
  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_ENV', 'LUXEL_STREAM']) {
    env[key] = process.env[key];
    delete process.env[key];
  }
  process.env.LUXEL_VIEW_KEYS = `matrix:${Buffer.alloc(32, 21).toString('base64')}`;
  process.env.LUXEL_GATEWAY_LOG = '0';
  jwks = await startJwksServer([jwk(keys.rsa.publicKey, 'rsa-1')]);
  backend = await startSessionBackend(SECRET);
  mkdirSync(TMP, { recursive: true });
  app = mkdtempSync(join(TMP, 'app-'));
  cpSync(FIXTURE, app, { recursive: true });
  const configTs = join(app, 'luxel.config.ts');
  writeFileSync(configTs, readFileSync(configTs, 'utf8').replace("  home: '/dom/contacts',", `  home: '/dom/contacts',\n  identity: { mode: 'gateway-jwt', issuer: '${ISS}', audience: 'account', authorizedParty: 'luxel-matrix', jwksUrl: 'http://127.0.0.1:9/jwks' },`));
  writeFileSync(join(app, 'server', 'bindings.mjs'), BINDINGS);
  const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: app, encoding: 'utf8' });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  built = JSON.parse(readFileSync(join(app, 'luxel.config.json'), 'utf8'));
});
after(async () => {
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

/**
 * A copy of the built app whose luxel.config.json is `patch(config)`, and whose bindings take `store`. Returns the
 * config path. `identity: false` drops `identity` (an app without gateway identity).
 */
function hostApp(store, { patch = (config) => config, identity = true, bindingsPrefix = '' } = {}) {
  const dir = join(TMP, `host-${++hostCount}`);
  cpSync(app, dir, { recursive: true });
  if (bindingsPrefix) writeFileSync(join(dir, 'server', 'bindings.mjs'), bindingsPrefix + BINDINGS);
  const { identity: builtIdentity, ...rest } = built;
  const config = patch({ ...rest, ...(identity ? { identity: { ...builtIdentity, jwksUrl: jwks.url, jwksMinRefreshSeconds: 1 } } : {}) });
  writeFileSync(join(dir, 'luxel.config.json'), JSON.stringify(config));
  handedOver.length = 0;
  handedOver.push(store);
  return join(dir, 'luxel.config.json');
}

/** startHost must refuse with `code`; the refusal names the combination and its stage, and nothing was served. */
async function assertRefused(name, configPath, code, { combination, stage, bindingsLoaded }) {
  const takenBefore = taken.length;
  let error;
  try {
    const host = await startHost(configPath, 0);
    hosts.push(host);
  } catch (failure) {
    error = failure;
  }
  assert.ok(error instanceof Error, `${name}: the host did not start`);
  // B1: the code, its fixed name (naming the stage), parameters naming the combination, and the code reference.
  assert.equal(error.code, code, `${name}: the refusal carries its stable code (${error.message})`);
  assert.ok(error.message.startsWith(`${code} (`), `${name}: the message carries the code`);
  assert.ok(combination(error.params), `${name}: the parameters name the combination (${error.message})`);
  assert.match(error.message, new RegExp(`^${code} \\([a-z-]+-stage-${stage}\\)`), `${name}: the code's name names the stage that brings it (${stage})`);
  assert.match(startFailure(error), /; see docs\/guide\/reference\/start-up-codes\.md$/, `${name}: what is printed points to the code reference`);
  assert.equal(taken.length > takenBefore, bindingsLoaded, `${name}: the bindings were ${bindingsLoaded ? '' : 'not '}loaded before the refusal`);
  return error;
}

/** A host that must start, and serve a first page with a valid token: 200 and a session cookie. */
async function assertServes(name, configPath) {
  const host = await startHost(configPath, 0);
  hosts.push(host);
  const origin = `http://127.0.0.1:${host.port}`;
  const answer = await send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token(`subject-${hostCount}`)}` } });
  assert.equal(answer.status, 200, `${name}: the page is served (${answer.status})`);
  assert.ok(sessionCookieOf(answer), `${name}: with its session cookie`);
  assert.ok(answer.headers['content-length'], `${name}: a complete (non-streamed) response`);
  return { host, origin };
}

const STREAMED = (params) => typeof params.source === 'string';
const DELEGATED = (params) => params.store === 'delegated';
const THIRD_PARTY = (params) => typeof params.store === 'string' && params.store !== 'delegated';

test('S1v blocker "an existing-session streamed page reads the store after the head" (deferred to S1-B): a gateway-jwt host that streams its pages no longer starts: LUXEL-M001, before its bindings are loaded (app-wide stream: true, the configuration of the s1u streaming host; a view\'s stream: true; LUXEL_STREAM=1; stream: true with LUXEL_STREAM=0)', async () => {
  const appWide = await assertRefused('app-wide "stream": true', hostApp(createMemorySessionStore(), { patch: (c) => ({ ...c, stream: true }) }), 'LUXEL-M001', { combination: STREAMED, stage: 'S1-B', bindingsLoaded: false });
  assert.equal(appWide.params.source, 'app', 'the refusal says where the configuration asks for streaming');
  const perView = await assertRefused('a view\'s "stream": true', hostApp(createMemorySessionStore(), { patch: (c) => ({ ...c, views: { ...c.views, contacts: { ...c.views.contacts, stream: true } } }) }), 'LUXEL-M001', { combination: STREAMED, stage: 'S1-B', bindingsLoaded: false });
  assert.equal(perView.params.source, 'view', 'the refusal says a view asks for it (the view id is not printed)');
  process.env.LUXEL_STREAM = '1';
  try {
    const overridden = await assertRefused('LUXEL_STREAM=1', hostApp(createMemorySessionStore()), 'LUXEL-M001', { combination: STREAMED, stage: 'S1-B', bindingsLoaded: false });
    assert.equal(overridden.params.source, 'env');
    // The configuration is what ships: a measurement override that turns streaming off does not make it supported.
    process.env.LUXEL_STREAM = '0';
    await assertRefused('"stream": true with LUXEL_STREAM=0', hostApp(createMemorySessionStore(), { patch: (c) => ({ ...c, stream: true }) }), 'LUXEL-M001', { combination: STREAMED, stage: 'S1-B', bindingsLoaded: false });
  } finally {
    delete process.env.LUXEL_STREAM;
  }
  // Control: the same streaming configuration without gateway identity is outside the matrix and starts.
  await startHost(hostApp(createMemorySessionStore(), { identity: false, patch: (c) => ({ ...c, stream: true }) }), 0).then((host) => hosts.push(host));
});

// Matrix review r3 (minor): in production the early checks refuse LUXEL_STREAM before the config is read; under
// gateway identity that refusal must be the matrix's (LUXEL-M001, the S1-B explanation), never the advice to set
// "stream" per view (equally unsupported under gateway-jwt), and the other production problems are still reported.
test('LUXEL-M001 in production: LUXEL_ENV=production with LUXEL_STREAM=1 under gateway-jwt is refused with the code and the S1-B explanation, before the bindings are loaded, the other production problems kept; control: without gateway identity the generic production refusal stays', async () => {
  process.env.LUXEL_ENV = 'production';
  process.env.LUXEL_STREAM = '1';
  try {
    const refused = await assertRefused('production with LUXEL_STREAM=1', hostApp(createMemorySessionStore()), 'LUXEL-M001', { combination: STREAMED, stage: 'S1-B', bindingsLoaded: false });
    assert.equal(refused.params.source, 'env', 'the refusal names the override');
    assert.ok(!refused.refusals.some((r) => r.code === 'LUXEL-S003' && r.params.var === 'LUXEL_STREAM'), 'the refusal does not advise per-view streaming');
    assert.ok(refused.refusals.some((r) => r.code === 'LUXEL-S002' && r.params.var === 'LUXEL_HOSTS'), 'the other early production problems are still reported');
    let generic;
    try {
      hosts.push(await startHost(hostApp(createMemorySessionStore(), { identity: false }), 0));
    } catch (failure) {
      generic = failure;
    }
    assert.ok(generic instanceof Error, 'control: production with LUXEL_STREAM does not start without gateway identity either');
    assert.ok(!generic.refusals.some((r) => r.code.startsWith('LUXEL-M')), 'control: no matrix code without gateway identity');
    assert.ok(generic.refusals.some((r) => r.code === 'LUXEL-S003' && r.params.var === 'LUXEL_STREAM'), 'control: the generic production refusal');
  } finally {
    delete process.env.LUXEL_ENV;
    delete process.env.LUXEL_STREAM;
  }
});

test('LUXEL-M001 is raised by the configuration check too: readHostConfig and luxel-host --check refuse a gateway-jwt configuration that streams, with the code; luxel build refuses a screen route with stream: true under gateway-jwt (LUXEL-E024 carrying LUXEL-M001, nothing written)', async () => {
  const configPath = hostApp(createMemorySessionStore(), { patch: (c) => ({ ...c, stream: true }) });
  assert.throws(() => readHostConfig(configPath), (error) => error.code === 'LUXEL-M001' && /S1-B/.test(error.message), 'readHostConfig');
  const check = spawnSync(process.execPath, [HOST_CLI, configPath, '--check'], { encoding: 'utf8', env: { ...process.env } });
  assert.notEqual(check.status, 0, 'luxel-host --check fails');
  assert.match(check.stderr, /LUXEL-M001/, 'with the code');
  assert.doesNotMatch(check.stdout, /luxel-host: ok/);
  // Control: the same check without `stream` passes.
  const fine = spawnSync(process.execPath, [HOST_CLI, hostApp(createMemorySessionStore()), '--check'], { encoding: 'utf8', env: { ...process.env } });
  assert.equal(fine.status, 0, `control: luxel-host --check passes (${fine.stderr})`);

  // The build: a screen's route asks for streaming.
  const project = mkdtempSync(join(TMP, 'build-'));
  cpSync(app, project, { recursive: true });
  rmSync(join(project, 'luxel.config.json'));
  const screen = join(project, 'src', 'screens', 'contacts.screen.tsx');
  writeFileSync(screen, readFileSync(screen, 'utf8').replace('route: { loginView: login },', 'route: { loginView: login, stream: true },'));
  const run = spawnSync(process.execPath, [CLI, 'build', '--json'], { cwd: project, encoding: 'utf8' });
  assert.notEqual(run.status, 0, 'luxel build fails');
  assert.match(run.stdout + run.stderr, /LUXEL-E024/);
  assert.match(run.stdout + run.stderr, /LUXEL-M001/);
  assert.match(run.stdout + run.stderr, /S1-B/);
  assert.equal(existsSync(join(project, 'luxel.config.json')), false, 'nothing was written');
});

test('S1v blocker "an ambiguous confirm followed by true is accepted" (delegated; deferred to S1-C): a gateway-jwt host on the delegated store over HTTP (httpSessionDelegate, the s1u delegated host) no longer starts: LUXEL-M002, and the backend is never called', async () => {
  const opsBefore = backend.ops.length;
  const store = createDelegatedSessionStore(httpSessionDelegate({ url: backend.url, secret: SECRET }));
  await assertRefused('delegated over HTTP', hostApp(store), 'LUXEL-M002', { combination: DELEGATED, stage: 'S1-C', bindingsLoaded: true });
  assert.equal(backend.ops.length, opsBefore, 'nothing was asked of the backend');
});

test('S1v blocker "a delegated revocation after the commit hook\'s validate read" (deferred to S1-C): a gateway-jwt host on the delegated store over an in-process SessionDelegate (confirm, abandon and the revocation counter included) no longer starts: LUXEL-M002, and the delegate is never called', async () => {
  const calls = [];
  const delegate = Object.fromEntries(['open', 'validate', 'confirm', 'revoke', 'abandon', 'revokeUser', 'purge', 'revocationEpoch'].map((op) => [op, async () => void calls.push(op)]));
  await assertRefused('delegated in process', hostApp(createDelegatedSessionStore(delegate)), 'LUXEL-M002', { combination: DELEGATED, stage: 'S1-C', bindingsLoaded: true });
  assert.deepEqual(calls, [], 'nothing was asked of the delegate');
});

test('LUXEL-M002: a third-party session backend (its own kind; no kind; a kind that only looks like a bundled one) no longer starts under gateway-jwt, even with every method a bundled store has', async () => {
  const inner = createMemorySessionStore();
  const methods = Object.fromEntries(['resolve', 'createAnonymous', 'rotate', 'logout', 'revokeUser', 'revocationEpoch', 'abandon', 'confirm', 'purgeExpired'].map((op) => [op, (...args) => inner[op](...args)]));
  const named = await assertRefused('kind "redis-sessions"', hostApp({ kind: 'redis-sessions', shared: true, ...methods }), 'LUXEL-M002', { combination: THIRD_PARTY, stage: 'S1-C', bindingsLoaded: true });
  assert.doesNotMatch(named.message, /redis-sessions/, 'the message never prints the kind');
  assert.equal(named.params.store, 'custom', 'a kind the framework does not name is "custom"');
  await assertRefused('no kind', hostApp({ shared: true, ...methods }), 'LUXEL-M002', { combination: THIRD_PARTY, stage: 'S1-C', bindingsLoaded: true });
  await assertRefused('kind "Memory"', hostApp({ kind: 'Memory', shared: false, ...methods }), 'LUXEL-M002', { combination: THIRD_PARTY, stage: 'S1-C', bindingsLoaded: true });
  const odd = await assertRefused('a kind that is not a plain name', hostApp({ kind: 'postgres://user:pw@db/x', shared: true, ...methods }), 'LUXEL-M002', { combination: THIRD_PARTY, stage: 'S1-C', bindingsLoaded: true });
  assert.doesNotMatch(odd.message, /user:pw/, 'a kind that is not a plain name is not printed');
});

test('LUXEL-M001 comes first: a gateway-jwt host that streams AND has a delegated store is refused for streaming, before its bindings are loaded', async () => {
  const store = createDelegatedSessionStore(httpSessionDelegate({ url: backend.url, secret: SECRET }));
  await assertRefused('both', hostApp(store, { patch: (c) => ({ ...c, stream: true }) }), 'LUXEL-M001', { combination: STREAMED, stage: 'S1-B', bindingsLoaded: false });
});

test('supported (stage S1-A): gateway-jwt with complete responses on the bundled memory store starts and serves a session; so does the memory store watched with watchSessionStore (twice over, its watcher seeing the calls); without gateway identity the delegated store and streaming are untouched by the matrix', async () => {
  await assertServes('memory', hostApp(createMemorySessionStore()));
  const seen = [];
  const watched = watchSessionStore(watchSessionStore(createMemorySessionStore(), { before: ({ method }) => void seen.push(method) }), {});
  await assertServes('memory, watched', hostApp(watched));
  assert.ok(seen.includes('rotate') && seen.includes('confirm'), `the watcher saw the open and its confirmation (${seen.join(', ')})`);
  // `"stream": false` everywhere is a complete response: supported.
  await assertServes('memory, "stream": false', hostApp(createMemorySessionStore(), { patch: (c) => ({ ...c, stream: false, views: { ...c.views, contacts: { ...c.views.contacts, stream: false } } }) }));
  const store = createDelegatedSessionStore(httpSessionDelegate({ url: backend.url, secret: SECRET }));
  const host = await startHost(hostApp(store, { identity: false, patch: (c) => ({ ...c, stream: true }) }), 0);
  hosts.push(host);
  assert.ok(host.port > 0, 'control: an app without gateway identity starts with a delegated store and streamed pages');
});

// Review of S1-A (c), round 1, finding 1: the store is admitted by the factory that made it, never by the `kind` it
// declares. Each of these held a "memory" or "postgres" kind and passed M002 before.
test('LUXEL-M002 by provenance: a delegated store relabelled "memory" or "postgres" (its delegated methods kept), a third-party store saying either, a copy of a bundled store and an app\'s own wrapper of one are all refused, the delegate never called; a delegated store under watchSessionStore is refused like the store itself', async () => {
  const calls = [];
  const delegate = Object.fromEntries(['open', 'validate', 'confirm', 'revoke', 'abandon', 'revokeUser', 'purge', 'revocationEpoch'].map((op) => [op, async () => void calls.push(op)]));
  const inner = createMemorySessionStore();
  const methods = Object.fromEntries(['resolve', 'createAnonymous', 'rotate', 'logout', 'revokeUser', 'revocationEpoch', 'abandon', 'confirm', 'purgeExpired'].map((op) => [op, (...args) => inner[op](...args)]));
  for (const kind of ['memory', 'postgres']) {
    const factory = kind === 'memory' ? 'createMemorySessionStore' : 'createPgSessionStore';
    const says = new RegExp(`a session store that says "${kind}" but was not made by ${factory}`);
    const relabelled = await assertRefused(`delegated, relabelled "${kind}"`, hostApp({ ...createDelegatedSessionStore(delegate), kind }), 'LUXEL-M002', { combination: THIRD_PARTY, stage: 'S1-C', bindingsLoaded: true });
    assert.equal(relabelled.params.store, kind, `the refusal says the store calls itself "${kind}" (${says}: no bundled factory made it)`);
    const http = createDelegatedSessionStore(httpSessionDelegate({ url: backend.url, secret: SECRET }));
    await assertRefused(`delegated over HTTP, relabelled "${kind}" (a prototype-free copy)`, hostApp(Object.assign(Object.create(null), http, { kind })), 'LUXEL-M002', { combination: THIRD_PARTY, stage: 'S1-C', bindingsLoaded: true });
    await assertRefused(`third-party, saying "${kind}"`, hostApp({ kind, shared: kind === 'postgres', ...methods }), 'LUXEL-M002', { combination: THIRD_PARTY, stage: 'S1-C', bindingsLoaded: true });
  }
  await assertRefused('a copy of a bundled memory store ({ ...store })', hostApp({ ...createMemorySessionStore() }), 'LUXEL-M002', { combination: THIRD_PARTY, stage: 'S1-C', bindingsLoaded: true });
  await assertRefused('a proxy of a bundled memory store', hostApp(new Proxy(createMemorySessionStore(), {})), 'LUXEL-M002', { combination: THIRD_PARTY, stage: 'S1-C', bindingsLoaded: true });
  await assertRefused('an app\'s own wrapper of a bundled memory store (its kind kept)', hostApp({ kind: inner.kind, shared: inner.shared, ...methods }), 'LUXEL-M002', { combination: THIRD_PARTY, stage: 'S1-C', bindingsLoaded: true });
  await assertRefused('a delegated store under watchSessionStore', hostApp(watchSessionStore(createDelegatedSessionStore(delegate), {})), 'LUXEL-M002', { combination: DELEGATED, stage: 'S1-C', bindingsLoaded: true });
  await assertRefused('a relabelled delegated store under watchSessionStore', hostApp(watchSessionStore({ ...createDelegatedSessionStore(delegate), kind: 'memory' }, {})), 'LUXEL-M002', { combination: THIRD_PARTY, stage: 'S1-C', bindingsLoaded: true });
  assert.deepEqual(calls, [], 'nothing was asked of the delegate');
  // A bundled store altered in place does not keep its provenance: a method replaced (here by a delegated store's), a
  // method added, one removed, or its prototype changed. Watched or not.
  const delegated = createDelegatedSessionStore(delegate);
  const altered = [
    ['a method replaced', (store) => (store.confirm = delegated.confirm)],
    ['a method added', (store) => (store.resolveLocked = async () => null)],
    ['a method removed', (store) => delete store.abandon],
    ['a getter in place of a method', (store) => Object.defineProperty(store, 'resolve', { get: () => delegated.resolve })],
    ['its prototype changed', (store) => Object.setPrototypeOf(store, { resolveLocked: async () => null })],
  ];
  for (const [name, alter] of altered) {
    for (const watched of [false, true]) {
      const made = createMemorySessionStore();
      const store = watched ? watchSessionStore(made, {}) : made;
      alter(made);
      await assertRefused(`a bundled memory store with ${name}${watched ? ', watched' : ''}`, hostApp(store), 'LUXEL-M002', { combination: THIRD_PARTY, stage: 'S1-C', bindingsLoaded: true });
    }
  }
  assert.deepEqual(calls, [], 'nothing was asked of the delegate');
  assert.ok(Object.isFrozen(watchSessionStore(createMemorySessionStore(), {})), 'a watched store cannot be altered');
});

// Review of S1-A (c), round 1, finding 3: the effective configuration is checked after the bindings run (they may set
// the environment) and before listening; a LUXEL_STREAM=1 set later still refuses every request instead of buffering.
test('LUXEL-M001 after the bindings: bindings that set LUXEL_STREAM=1 (an env loader) stop the start with the code, after they were loaded and before anything listens; a LUXEL_STREAM=1 set after the start refuses every request with 503 before any store call, /healthz included, and nothing is served buffered; once unset the host serves again', async () => {
  try {
    const refused = await assertRefused('bindings that set LUXEL_STREAM=1', hostApp(createMemorySessionStore(), { bindingsPrefix: "process.env.LUXEL_STREAM = '1';\n" }), 'LUXEL-M001', { combination: STREAMED, stage: 'S1-B', bindingsLoaded: true });
    assert.equal(refused.params.source, 'env', 'the refusal names the override');
  } finally {
    delete process.env.LUXEL_STREAM;
  }
  // Control: bindings that set LUXEL_STREAM=0 start.
  try {
    await assertServes('bindings that set LUXEL_STREAM=0', hostApp(createMemorySessionStore(), { bindingsPrefix: "process.env.LUXEL_STREAM = '0';\n" }));
  } finally {
    delete process.env.LUXEL_STREAM;
  }

  const seen = [];
  const store = watchSessionStore(createMemorySessionStore(), { before: ({ method }) => void (method !== 'purgeExpired' && seen.push(method)) });
  const { origin } = await assertServes('memory, before the override', hostApp(store));
  const signedIn = await send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token('late-stream')}` } });
  const cookie = sessionCookieOf(signedIn);
  assert.ok(cookie, 'control: a session');
  process.env.LUXEL_STREAM = '1';
  try {
    const from = seen.length;
    for (const [name, path, headers] of [
      ['a page', '/dom/contacts', { ...NAV, Authorization: `Bearer ${token('late-stream')}`, Cookie: cookie }],
      ['a page that would open a session', '/dom/contacts', { ...NAV, Authorization: `Bearer ${token('late-stream-new')}` }],
      ['/healthz', '/healthz', {}],
    ]) {
      const answer = await send(origin, path, { headers });
      assert.equal(answer.status, 503, `${name}: refused (${answer.status})`);
      assert.match(answer.text, /LUXEL-M001/, `${name}: with the code`);
      assert.equal(sessionCookieOf(answer), undefined, `${name}: no cookie`);
    }
    assert.deepEqual(seen.slice(from), [], 'no store call');
  } finally {
    delete process.env.LUXEL_STREAM;
  }
  const back = await send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token('late-stream')}`, Cookie: cookie } });
  assert.equal(back.status, 200, 'once unset, the host serves again');
  assert.ok(back.headers['content-length'], 'a complete response');
});

// Review of S1-A (c), round 2, finding 1 (blocker). A watchSessionStore layer calls the functions it took when it was
// made; before this round only the store under it was judged, as it was at the start. So a memory store whose methods
// were a delegated store's while the layer was made, and put back after, passed M002 and ran on the delegate.
const delegateOf = (calls) => Object.fromEntries(['open', 'validate', 'confirm', 'revoke', 'abandon', 'revokeUser', 'purge', 'revocationEpoch'].map((op) => [op, async () => void calls.push(op)]));
test('LUXEL-M002, round 2: a bundled store watched while its methods (all, or one), its kind or its shared flag were another store\'s, and put back after, is refused, in the layer next to the store and in any layer above it, the delegate never called', async () => {
  const calls = [];
  const delegated = createDelegatedSessionStore(delegateOf(calls));
  const methodsOf = (store) => Object.keys(store).filter((key) => typeof store[key] === 'function' && typeof delegated[key] === 'function');
  /** A memory store watched while `alter` held, then exactly as the factory made it again. */
  const watchedWhile = (alter, layersAfter = 0) => {
    const made = createMemorySessionStore();
    const asMade = { ...made };
    alter(made);
    let store = watchSessionStore(made, {});
    for (const key of Object.keys(made)) if (!(key in asMade)) delete made[key];
    Object.assign(made, asMade);
    for (let layer = 0; layer < layersAfter; layer++) store = watchSessionStore(store, {});
    return store;
  };
  const cases = [
    ['every method a delegated store\'s', (made) => Object.assign(made, Object.fromEntries(methodsOf(made).map((key) => [key, delegated[key]])))],
    ['its confirm a delegated store\'s', (made) => Object.assign(made, { confirm: delegated.confirm })],
    ['its abandon and revocationEpoch a delegated store\'s', (made) => Object.assign(made, { abandon: delegated.abandon, revocationEpoch: delegated.revocationEpoch })],
    ['its shared flag true', (made) => Object.assign(made, { shared: true })],
    ['its kind "delegated"', (made) => Object.assign(made, { kind: 'delegated' })],
    ['one more method', (made) => Object.assign(made, { resolveLocked: async () => null })],
  ];
  for (const [name, alter] of cases) {
    for (const layersAfter of [0, 2]) {
      const store = watchedWhile(alter, layersAfter);
      await assertRefused(`a memory store watched while it had ${name}${layersAfter ? ', under two more layers' : ''}`, hostApp(store), 'LUXEL-M002', { combination: (params) => typeof params.store === 'string', stage: 'S1-C', bindingsLoaded: true });
    }
  }
  assert.deepEqual(calls, [], 'nothing was asked of the delegate');
  // Control: the same construction with nothing altered is the supported store.
  await assertServes('control: watched with nothing altered, under two more layers', hostApp(watchedWhile(() => {}, 2)));
});

test('LUXEL-M002, round 2: a watched store\'s method that was given an `apply` of its own (the function object is still the factory\'s) is called itself: the session is in the memory store and the delegate is never called', async () => {
  const calls = [];
  const delegated = createDelegatedSessionStore(delegateOf(calls));
  const rows = new Map();
  const made = createMemorySessionStore({ map: rows });
  for (const key of Object.keys(made)) if (typeof made[key] === 'function' && typeof delegated[key] === 'function') made[key].apply = (_self, args) => delegated[key](...args);
  await assertServes('a memory store whose methods were given an `apply`, watched', hostApp(watchSessionStore(made, {})));
  assert.deepEqual(calls, [], 'the delegate was never called');
  assert.equal(rows.size, 1, 'the session is a row of the memory store');
});

test('LUXEL-M002, round 2: an admitted store stays the one that was judged: it is frozen at the start (bare, or under watchSessionStore), so no method can be replaced, added or redefined afterwards', async () => {
  const calls = [];
  const delegated = createDelegatedSessionStore(delegateOf(calls));
  for (const watched of [false, true]) {
    const rows = new Map();
    const made = createMemorySessionStore({ map: rows });
    await assertServes(`memory${watched ? ', watched' : ''}`, hostApp(watched ? watchSessionStore(made, {}) : made));
    assert.ok(Object.isFrozen(made), 'the admitted store is frozen');
    for (const key of ['confirm', 'resolve', 'abandon', 'revocationEpoch', 'kind']) assert.throws(() => Object.assign(made, { [key]: delegated[key] }), TypeError, `${key} cannot be replaced`);
    assert.throws(() => Object.assign(made, { resolveLocked: async () => null }), TypeError, 'no method can be added');
    assert.throws(() => Object.defineProperty(made, 'confirm', { get: () => delegated.confirm }), TypeError, 'nor redefined');
  }
});

test('LUXEL-M002, round 2: the bindings are read once: a `sessionStore` export assigned again after the start (a live binding) changes nothing: the host keeps the store it judged for every call, the confirmation and the revocation counter included', async () => {
  const calls = [];
  const delegated = createDelegatedSessionStore(delegateOf(calls));
  const rows = new Map();
  const { origin } = await assertServes('memory', hostApp(createMemorySessionStore({ map: rows })));
  registry.reexport(delegated);
  const answer = await send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token('after-the-export')}` } });
  assert.equal(answer.status, 200, `a later sign-in is served (${answer.status})`);
  const cookie = sessionCookieOf(answer);
  assert.ok(cookie, 'with its cookie');
  assert.equal(rows.size, 2, 'both sessions are rows of the memory store that was judged');
  // A sign-out reads the user's revocation counter and ends the session: in that same store.
  const out = await send(origin, '/_luxel/logout', { method: 'POST', headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Bearer ${token('after-the-export')}`, Cookie: cookie } });
  assert.equal(out.status, 303, `the sign-out is served (${out.status})`);
  assert.equal(rows.size, 1, 'and ended the session in the memory store');
  assert.deepEqual(calls, [], 'the delegate was never called');
});

// Review of S1-A (c), round 2, finding 2: LUXEL_STREAM=1 set WHILE a request is served (by the bindings' own code)
// was only seen by the next request: the one in flight went on and was answered buffered, with its data and, for a
// first request, its new session cookie.
test('LUXEL-M001, round 2: LUXEL_STREAM=1 set while a request is served (inside the identity mapping, inside the page\'s load, inside the view state\'s load, while the store confirms the session) refuses that very request: 503, no cookie, no data, and the session opened for it is closed again in the store; a response the identity gate does not hold (a static public view\'s state) is refused with the code; an existing session\'s request is refused the same way and its session kept; once unset the host serves again', async () => {
  const rows = new Map();
  const seen = [];
  let onConfirm;
  const store = watchSessionStore(createMemorySessionStore({ map: rows }), {
    before: ({ method }) => {
      if (method !== 'purgeExpired') seen.push(method);
      if (method === 'confirm') onConfirm?.();
    },
  });
  const { origin } = await assertServes('memory, before the override', hostApp(store));
  const page = (sub, cookie) => send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token(sub)}`, ...(cookie ? { Cookie: cookie } : {}) } });
  const state = (sub, cookie) => send(origin, '/_luxel/view/contacts', { headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', Authorization: `Bearer ${token(sub)}`, ...(cookie ? { Cookie: cookie } : {}) } });
  const usersInStore = () => [...rows.values()].map((row) => row.principal?.userId);
  const setDuring = (where) => {
    const set = () => {
      process.env.LUXEL_STREAM = '1';
    };
    if (where === 'confirm') onConfirm = set;
    else registry.during = (at) => at === where && set();
  };
  const reset = () => {
    registry.during = undefined;
    onConfirm = undefined;
    delete process.env.LUXEL_STREAM;
  };
  const existing = await page('mid-existing');
  const cookie = sessionCookieOf(existing);
  assert.ok(cookie, 'control: a session');
  try {
    // 1. A request that opens a session.
    for (const [where, ask] of [['mapping', page], ['load', page], ['load', state], ['confirm', page], ['confirm', state]]) {
      const name = `set inside the ${where}, ${ask === page ? 'a page' : 'a view state'} that opens a session`;
      const sub = `mid-${where}-${ask === page ? 'page' : 'state'}`;
      const from = seen.length;
      setDuring(where);
      const answer = await ask(sub);
      assert.equal(process.env.LUXEL_STREAM, '1', `${name}: the override was set during the request`);
      reset();
      assert.equal(answer.status, 503, `${name}: refused (${answer.status})`);
      assert.equal(sessionCookieOf(answer), undefined, `${name}: no cookie`);
      assert.equal(answer.headers['set-cookie'], undefined, `${name}: no cookie of any kind`);
      assert.doesNotMatch(answer.text, /contacts|csrf|Name of/i, `${name}: nothing of the page or the state`);
      assert.ok(seen.slice(from).includes('rotate'), `${name}: control: a session was opened for it (${seen.slice(from).join(', ')})`);
      assert.ok(seen.slice(from).includes('abandon'), `${name}: and closed again (${seen.slice(from).join(', ')})`);
      assert.equal(seen.slice(from).includes('confirm'), where === 'confirm', `${name}: confirmed only when the override came with the confirmation`);
      assert.ok(!usersInStore().includes(`kc-${sub}`), `${name}: no session of that user is left in the store`);
    }
    // 2. A response the identity gate does not hold (a static public view's state: no token is read, no session; a
    // fresh form token): the override set while the bindings' rate limiter is asked. Refused with the code.
    setDuring('limiter');
    const publicState = await send(origin, '/_luxel/view/login', { headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' } });
    const wasSet = process.env.LUXEL_STREAM;
    reset();
    assert.equal(wasSet, '1', 'a static view\'s state: the override was set during the request');
    assert.equal(publicState.status, 503, `a static view's state: refused (${publicState.status})`);
    assert.match(publicState.text, /^unsupported configuration \(LUXEL-M001\)$/, 'with the code, and nothing else');
    assert.equal(publicState.headers['set-cookie'], undefined, 'no cookie');
    const publicControl = await send(origin, '/_luxel/view/login', { headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' } });
    assert.equal(publicControl.status, 200, 'control: the same state without the override is served');
    assert.match(publicControl.text, /viewToken/, 'control: with its form token');
    // 3. A request with a session delivered earlier: refused whole, its session untouched.
    for (const [where, ask] of [['load', page], ['load', state]]) {
      const name = `set inside the ${where}, ${ask === page ? 'a page' : 'a view state'} of an existing session`;
      setDuring(where);
      const answer = await ask('mid-existing', cookie);
      const set = process.env.LUXEL_STREAM;
      reset();
      assert.equal(set, '1', `${name}: the override was set during the request`);
      assert.equal(answer.status, 503, `${name}: refused (${answer.status})`);
      assert.equal(answer.headers['set-cookie'], undefined, `${name}: no cookie`);
      assert.doesNotMatch(answer.text, /contacts|csrf|Name of/i, `${name}: nothing of the page or the state`);
    }
  } finally {
    reset();
  }
  const back = await page('mid-existing', cookie);
  assert.equal(back.status, 200, 'once unset, the earlier session is served again');
  assert.equal(sessionCookieOf(back), undefined, 'the same session (no new cookie)');
  assert.ok(back.headers['content-length'], 'a complete response');
});
