// S1-A, owner decisions (a) and (1) of 2026-12-05: canaries for every protected value (session ids, store keys, cookie
// values, claims, bearer JWTs) put everywhere a request reaches, on luxel-host and createGateway, memory and (with
// DATABASE_URL) PostgreSQL. No 12 characters of one may reach stdout, stderr, timing or a response (a delivered
// session's own Set-Cookie excepted), and every framework line must be allowlisted.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import * as gateway from '@luxel-framework/gateway';
import { LOG_EVENTS, safeRecord } from '../../packages/gateway/dist/src/log.js';
import { parseViewKeys } from '../../packages/gateway/dist/src/view-token.js';
import { PROTOCOL_VERSION } from '../../packages/protocol/dist/src/index.js';
import { jwk, makeKeys, send, signJwt, startJwksServer } from './hosts/identity-kit.mjs';

const { createGateway, createMemorySessionStore, createRateLimiter, hashSessionId, newSessionId, startHost, storeSessions, watchSessionStore } = gateway;

// Read when the collector is first made: before anything is served.
process.env.LUXEL_SERVER_TIMING = '1';
process.env.LUXEL_ACCESS_LOG = '1';

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-gateway-s1a-logsafe');
const ISS = 'https://sso.example.test/realms/sweep';
const DATABASE_URL = process.env.DATABASE_URL;
const NAV = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
const FETCH = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };
const COOKIE = '__Host-luxel_session';

const rnd = (n) => randomBytes(n).toString('base64url');
const sidCanary = (tag) => `${tag}${rnd(40)}`.slice(0, 43);
const C = {
  carried: sidCanary('CnyCarried'),
  ghost: sidCanary('CnyGhost'),
  cookie: `CnyCookie${rnd(24)}`,
  claim: `CnyClaim${rnd(18)}`,
  forged: `eyJhbGciOiJSUzI1NiJ9.eyJDbnkiOiJGb3JnZWQ${rnd(12)}In0.CnySig${rnd(40)}`,
};
const canaries = new Set(Object.values(C));
const sessionIds = new Set([C.carried, C.ghost]);
const delivered = new Set();
const seen = (id) => {
  if (typeof id === 'string' && id.length >= 16) sessionIds.add(id);
};

/** The store records every id and, on demand, fails AFTER it acted, quoting the id, its key and a cookie. */
const lab = { fail: new Set(), loadFails: null, lastOpened: null };
globalThis[Symbol.for('luxel.test.logsafe')] = lab;
const watched = (store) =>
  watchSessionStore(store, {
    before(call) {
      for (const arg of call.args) {
        if (typeof arg === 'string') seen(arg);
        if (arg && typeof arg === 'object' && typeof arg.id === 'string') {
          seen(arg.id);
          lab.lastOpened = arg.id;
        }
      }
    },
    after(call, answer) {
      if (answer && typeof answer === 'object' && typeof answer.id === 'string') seen(answer.id);
      if (!lab.fail.has(call.method)) return;
      const id = (answer && typeof answer.id === 'string' && answer.id) || call.args.find((a) => typeof a === 'string') || lab.lastOpened || '';
      throw new Error(`store ${call.method} failed sid${id}x key${hashSessionId(id)}x cookie${C.cookie}`);
    },
  });

const written = [];
const original = { out: process.stdout.write.bind(process.stdout), err: process.stderr.write.bind(process.stderr) };
const tap = (stream) => (chunk, ...rest) => {
  written.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
  return original[stream](chunk, ...rest);
};
process.stdout.write = tap('out');
process.stderr.write = tap('err');
const answered = [];
async function hit(origin, path, options = {}) {
  const response = await send(origin, path, options);
  const cookies = [response.headers['set-cookie'] ?? []].flat();
  const scanned = { ...response.headers, 'set-cookie': cookies.filter((c) => !(response.status < 400 && c.startsWith(`${COOKIE}=`))) };
  for (const c of cookies) if (response.status < 400 && c.startsWith(`${COOKIE}=`)) delivered.add(c.slice(COOKIE.length + 1).split(';')[0]);
  answered.push(`${response.status} ${JSON.stringify(scanned)} ${response.text}`);
  return response;
}

/** A value in a path: whole, split, percent-encoded, interleaved, truncated, in a query. */
const pathForms = (value) => {
  const pieces = value.match(/.{1,8}/g) ?? [];
  return [
    `/_luxel/x/${value}`,
    `/_luxel/x/${pieces.join('/')}`,
    `/_luxel/x/${pieces.join('-')}`,
    `/dom/${[...value].map((ch) => `%${ch.charCodeAt(0).toString(16).padStart(2, '0')}`).join('')}`,
    `/dom/${value.slice(0, 12)}/part/${value.slice(12, 24)}/part/${value.slice(24)}`,
    `/dom/${value.slice(0, 15)}`,
    `/_luxel/view/${value.slice(0, 20).toLowerCase().replace(/[^a-z0-9]/g, 'a')}`,
    `/dom/contacts?sid=${encodeURIComponent(value)}&t=${value}`,
  ];
};
const probeHeaders = (value) => ({ 'X-Probe': value, Referer: `https://x.example/${value}`, 'X-Forwarded-For': '203.0.113.9', 'User-Agent': `sweep ${value}` });

const keys = makeKeys();
const now = () => Math.floor(Date.now() / 1000);
let subjects = 0;
const tokenFor = (extra = {}) => {
  const token = signJwt({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1' }, { iss: ISS, sub: `sweep-${++subjects}-${C.claim}`, aud: 'account', azp: 'luxel-sweep', iat: now() - 5, exp: now() + 3600, email: `${C.claim}@x.example`, ...extra }, keys.rsa.privateKey);
  canaries.add(token);
  return token;
};
const BINDINGS = `
import { createRateLimiter, jsonLogger } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
if (process.env.LUXEL_SWEEP_LOAD_FAILS) throw new Error('bindings refused ' + process.env.LUXEL_SWEEP_LOAD_FAILS);
const lab = globalThis[Symbol.for('luxel.test.logsafe')];
export const sessionStore = lab.hostStore;
export const identityPrincipal = async (claims) => {
  // App code: a span and a logger field named after claims.
  const timing = globalThis[Symbol.for('luxel.server-timing')];
  await timing.span('db.' + claims.email, async () => 1);
  if (claims.groups?.length === 300) lab.heavy = true;
  jsonLogger('info', 'luxel.request', { ['sid' + claims.email + 'x']: 1, route: claims.email, reason: claims.sub, status: claims.email });
  if (lab.mapFails) throw new Error('mapping refused ' + claims.sub + ' ' + claims.email + ' ' + lab.mapFails);
  return { userId: 'kc-' + claims.sub, roles: ['user'] };
};
export const rateLimiter = createRateLimiter({ capacity: 100000, refillPerSecond: 100000 });
export const eventStore = createMemoryEventStore();
export const formatMoney = (cents) => String(cents);
export const scopes = { contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids) };
`;
const PAGE_BEFORE = '  page(userId, page, size) {\n    const book = bookOf(userId);';
const PAGE_AFTER = "  page(userId, page, size) {\n    const fail = globalThis[Symbol.for('luxel.test.logsafe')]?.loadFails?.();\n    if (fail) throw fail;\n    const book = bookOf(userId);";

let jwks;
let pool;
const closers = [];

async function hostApp() {
  mkdirSync(TMP, { recursive: true });
  const app = mkdtempSync(join(TMP, 'app-'));
  cpSync(FIXTURE, app, { recursive: true });
  const configTs = join(app, 'luxel.config.ts');
  const config = readFileSync(configTs, 'utf8');
  assert.ok(config.includes("  home: '/dom/contacts',"), 'control: the fixture config has the line this test patches');
  writeFileSync(configTs, config.replace("  home: '/dom/contacts',", `  home: '/dom/contacts',\n  identity: { mode: 'gateway-jwt', issuer: '${ISS}', audience: 'account', authorizedParty: 'luxel-sweep', jwksUrl: 'http://127.0.0.1:9/jwks' },`));
  writeFileSync(join(app, 'server', 'bindings.mjs'), BINDINGS);
  const contacts = readFileSync(join(app, 'server', 'contacts.mjs'), 'utf8');
  assert.ok(contacts.includes(PAGE_BEFORE), 'control: the fixture backend has the function this test patches');
  writeFileSync(join(app, 'server', 'contacts.mjs'), contacts.replace(PAGE_BEFORE, PAGE_AFTER));
  const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: app, encoding: 'utf8' });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  const built = JSON.parse(readFileSync(join(app, 'luxel.config.json'), 'utf8'));
  writeFileSync(join(app, 'luxel.config.json'), JSON.stringify({ ...built, identity: { ...built.identity, jwksUrl: jwks.url, jwksMinRefreshSeconds: 1 } }));
  return join(app, 'luxel.config.json');
}

async function sweepHost(kind, inner) {
  lab.hostStore = watched(inner);
  await inner.createAnonymous({ id: C.carried });
  const host = await startHost(await hostApp(), 0);
  closers.push(() => host.close());
  const origin = `http://127.0.0.1:${host.port}`;
  const cookies = [`${COOKIE}=${C.carried}; other=${C.cookie}`, `${COOKIE}=${C.ghost}; other=${C.cookie}`, `${COOKIE}=${C.carried}`];
  // 300 claim values (they used to fill the old 256-value registry).
  const groups = [C.claim, ...Array.from({ length: 299 }, (_, i) => `grp${i}`)];
  const bearers = () => [`Bearer ${tokenFor()}`, `Bearer ${tokenFor({ groups })}`, `Bearer ${C.forged}`, `Bearer ${tokenFor({ exp: now() - 600 })}`];
  const paths = ['/dom/contacts', '/_luxel/view/contacts', '/dom/login', '/healthz', ...Object.values(C).flatMap(pathForms), ...pathForms(tokenFor())];
  for (const path of paths) {
    for (const [i, cookie] of cookies.entries()) {
      const authorization = bearers()[i % 4];
      await hit(origin, path, { headers: { ...NAV, ...probeHeaders(C.cookie), Cookie: cookie, Authorization: authorization } });
    }
  }
  const failures = [
    ['the gate open fails after the store opened the session', () => lab.fail.add('rotate')],
    ['a visitor open fails after the store opened it', () => lab.fail.add('createAnonymous')],
    ['a resolve fails quoting the carried id', () => lab.fail.add('resolve')],
    ['a close fails quoting the id', () => {
      lab.fail.add('logout');
      lab.fail.add('abandon');
    }],
    ['the app mapping throws quoting claims', () => (lab.mapFails = C.cookie)],
    ['the load throws an Error quoting the new id', () => (lab.loadFails = () => new Error(`backend refused sid${lab.lastOpened}x key${hashSessionId(lab.lastOpened ?? '')}x`))],
    ['the load throws a string', () => (lab.loadFails = () => `refused ${lab.lastOpened} ${C.cookie}`)],
    ['the load throws an object with a hostile toJSON', () => (lab.loadFails = () => ({ toJSON: () => lab.lastOpened, message: C.cookie, code: C.claim }))],
  ];
  for (const [, arm] of failures) {
    arm();
    for (const path of ['/dom/contacts', '/_luxel/view/contacts', '/_luxel/logout', `/_luxel/x/${C.carried}`]) {
      for (const cookie of cookies) {
        const method = path === '/_luxel/logout' ? 'POST' : 'GET';
        const headers = { ...(path.startsWith('/_luxel/') ? { ...FETCH, Origin: origin, 'X-CSRF-Token': C.cookie } : NAV), Cookie: cookie, Authorization: `Bearer ${tokenFor({ groups })}` };
        await hit(origin, path, { method, headers });
      }
    }
    lab.fail.clear();
    lab.mapFails = undefined;
    lab.loadFails = null;
  }
  await hit(origin, '/_luxel/event', { method: 'POST', headers: { ...FETCH, Origin: origin, 'Content-Type': 'application/json', Avt: C.forged, 'X-CSRF-Token': C.carried, Cookie: cookies[0], Authorization: `Bearer ${tokenFor()}` }, body: JSON.stringify([PROTOCOL_VERSION, C.carried, 0, C.ghost, 1, [C.cookie, C.claim]]) });
  await hit(origin, '/__luxel_timing');
  // Review r1: a redirect logs the key it matched ("/"), never its destination; a store close that fails is logged.
  await hit(origin, '/', { headers: NAV });
  if (kind === 'host/memory') {
    lab.fail.add('close');
    await host.shutdown(0, 0);
    lab.fail.clear();
  }
  return kind;
}

const gatewayKeys = parseViewKeys(`sw:${Buffer.alloc(32, 9).toString('base64')}`);
const zones = [
  { zoneId: 'amount', kind: 'input', input: { inputType: 'text', maxLength: 64, required: true } },
  { zoneId: 'go', kind: 'action', action: { event: 'acct.pay' } },
  { zoneId: 'result', kind: 'status' },
];
const manifest = (viewId, events) => ({ vsa: PROTOCOL_VERSION, type: 'StaticManifest', manifestVersion: '1.0.0', viewId, title: viewId, requires: [{ name: 'zone.text', version: '^1.0.0' }], optional: [], trustDomain: 'app', dataClass: 'internal', zones, events, addresses: zones.map((z) => z.zoneId) });
const MANIFESTS = {
  pub: manifest('pub', [{ event: 'acct.pay', fields: [{ name: 'amount', type: 'text' }], read: true }]),
  login: manifest('login', [{ event: 'acct.pay', fields: [{ name: 'amount', type: 'text' }], read: true }]),
};

async function sweepGateway(kind, inner) {
  const store = watched(inner);
  const sessions = storeSessions(store);
  let behaviour = 'refuse';
  let carriedId;
  const reached = new Set();
  const adapter = (viewId) => ({
    viewId,
    public: true,
    async load(session) {
      if (behaviour === 'load-throws') throw new Error(`load failed sid${session.id}x key${hashSessionId(session.id)}x`);
      return { stateVersion: 1, zones: { result: { text: 'hello' } } };
    },
    async handleEvent(session) {
      reached.add(behaviour);
      if (behaviour === 'throws') throw new Error(`handler failed sid${session.id}x key${hashSessionId(session.id)}x ${C.cookie}`);
      if (behaviour === 'signIn') return { ok: true, stateVersion: 1, ops: [], replayed: false, signIn: { userId: `u-${C.claim}` } };
      // Each refusal quotes a protected value of its own request.
      const quoted = { refuse: session.id, key: hashSessionId(session.id), cookie: C.cookie, carried: carriedId, carriedKey: hashSessionId(carriedId ?? ''), bearer: C.forged, list: [session.id], object: { toJSON: () => `x${session.id}` } }[behaviour];
      return { ok: false, code: 'VALIDATION', message: typeof quoted === 'string' ? `no: ${quoted}` : quoted, recovery: 'none' };
    },
  });
  const gateway = createGateway({
    views: [adapter('pub'), adapter('login')],
    manifests: (id) => MANIFESTS[id],
    resolveSession: sessions.resolveSession,
    startSession: sessions.startSession,
    staticViews: (id) => (id === 'login' ? {} : undefined),
    signIn: async (previous, principal) => (await sessions.login(previous?.id || null, principal, { id: newSessionId() })).setCookie,
    endSession: async (session) => sessions.logout(session.id),
    viewKeys: gatewayKeys,
    rateLimiter: createRateLimiter({ capacity: 100000, refillPerSecond: 100000 }),
    sessionStartLimiter: createRateLimiter({ capacity: 100000, refillPerSecond: 100000 }),
    anonymousRateLimiter: createRateLimiter({ capacity: 100000, refillPerSecond: 100000 }),
    publicRateLimiter: createRateLimiter({ capacity: 100000, refillPerSecond: 100000 }),
    logger: (level, event, fields) => process.stdout.write(`${JSON.stringify({ ts: 'app', level, msg: event, ...fields })}\n`),
  });
  const server = createServer((req, res) => {
    if (!gateway.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  closers.push(() => new Promise((done) => {
    server.closeAllConnections();
    server.close(() => done());
  }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let last;
  for (let i = 0; i < 300; i += 1) {
    const r = await hit(origin, '/_luxel/view/pub', { headers: FETCH });
    last = /__Host-luxel_session=([^;]+)/.exec([r.headers['set-cookie'] ?? []].flat().join(';'))?.[1];
  }
  assert.ok(last, 'control: a visitor session was delivered');
  const carriedSession = await store.createAnonymous({ id: C.carried });
  assert.equal(carriedSession.id, C.carried);
  for (const cookie of [`${COOKIE}=${C.carried}; other=${C.cookie}`, `${COOKIE}=${last}; other=${C.cookie}`, `${COOKIE}=${C.ghost}; other=${C.cookie}`]) {
    carriedId = /__Host-luxel_session=([^;]+)/.exec(cookie)?.[1];
    const state = await hit(origin, '/_luxel/view/pub', { headers: { ...FETCH, Cookie: cookie } });
    const csrf = state.headers['x-luxel-csrf'];
    const token = JSON.parse(state.text).viewToken;
    for (const mode of ['refuse', 'key', 'cookie', 'carried', 'carriedKey', 'bearer', 'list', 'object', 'throws', 'load-throws']) {
      behaviour = mode;
      const r = await hit(origin, '/_luxel/event', { method: 'POST', headers: { ...FETCH, Origin: origin, 'Content-Type': 'application/json', Avt: token ?? 'x'.repeat(20), 'X-CSRF-Token': csrf ?? C.cookie, Cookie: cookie, Authorization: `Bearer ${C.forged}` }, body: JSON.stringify([PROTOCOL_VERSION, 'pub', 0, 1, [C.cookie.slice(0, 20)]]) });
      if (mode !== 'load-throws' && csrf) assert.ok([400, 401, 500].includes(r.status), `${kind} ${mode}: refused (${r.status})`);
      await hit(origin, '/_luxel/view/pub', { headers: { ...FETCH, Cookie: cookie } });
    }
  }
  assert.equal(reached.size, 10, `${kind}: every adapter refusal ran (${[...reached]})`);
  // A sign-in whose rotation fails after the store opened the new session.
  behaviour = 'signIn';
  lab.fail.add('rotate');
  const form = JSON.parse((await send(origin, '/_luxel/view/login', { headers: FETCH })).text).viewToken;
  const signIn = await hit(origin, '/_luxel/event', { method: 'POST', headers: { ...FETCH, Origin: origin, 'Content-Type': 'application/json', Avt: form, Cookie: `${COOKIE}=${C.carried}` }, body: JSON.stringify([PROTOCOL_VERSION, 'login', 0, 1, ['x']]) });
  lab.fail.clear();
  assert.equal(signIn.status, 500, `${kind}: the failed rotation is the generic 500`);
  for (const path of Object.values(C).flatMap(pathForms)) await hit(origin, path, { headers: { ...FETCH, ...probeHeaders(C.ghost), Cookie: `${COOKIE}=${C.carried}; other=${C.cookie}`, Authorization: `Bearer ${C.forged}` } });
  return kind;
}

const swept = [];
before(async () => {
  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_ENV', 'LUXEL_STREAM', 'LUXEL_HOSTS']) delete process.env[key];
  process.env.LUXEL_VIEW_KEYS = `sweep:${Buffer.alloc(32, 21).toString('base64')}`;
  process.env.LUXEL_OPEN_DELIVERY_MS = '300';
  process.env.LUXEL_OPEN_CLOCK_MARGIN_MS = '0';
  process.env.LUXEL_OPEN_CONFIRM_MS = '200';
  jwks = await startJwksServer([jwk(keys.rsa.publicKey, 'rsa-1')]);
  swept.push(await sweepHost('host/memory', createMemorySessionStore()));
  swept.push(await sweepGateway('gateway/memory', createMemorySessionStore()));
  if (DATABASE_URL) {
    const { createPgSessionStore } = await import('@luxel-framework/postgres');
    const pg = (await import('../../examples/node_modules/pg/lib/index.js')).default;
    pool = new pg.Pool({ connectionString: DATABASE_URL, max: 4 });
    const table = () => `sweep_${randomBytes(4).toString('hex')}`;
    swept.push(await sweepHost('host/postgres', createPgSessionStore({ pool, table: table() })));
    swept.push(await sweepGateway('gateway/postgres', createPgSessionStore({ pool, table: table() })));
  }
});
after(async () => {
  for (const close of closers.reverse()) await close();
  await jwks?.close();
  await pool?.end();
  process.stdout.write = original.out;
  process.stderr.write = original.err;
  rmSync(TMP, { recursive: true, force: true });
});

test('decisions (a) and (1): no canary, nor any 12-character piece of one, reaches any sink (stdout, stderr, access log, timing, responses)', () => {
  assert.ok(swept.includes('host/memory') && swept.includes('gateway/memory'), `swept: ${swept.join(', ')}`);
  for (const id of sessionIds) {
    if (!delivered.has(id)) canaries.add(id);
    canaries.add(hashSessionId(id));
  }
  for (const id of delivered) canaries.add(id);
  assert.ok(sessionIds.size > 300, `control: the stores saw the sweep's sessions (${sessionIds.size})`);
  const sinks = { 'stdout and stderr': written.join(''), responses: answered.join('\n') };
  assert.ok(/"msg":"luxel\.access"|\{"access":/.test(sinks['stdout and stderr']), 'control: the access log was captured');
  assert.ok(sinks['stdout and stderr'].includes('"msg":"luxel.failure"') || sinks['stdout and stderr'].includes('"msg":"luxel.page"'), 'control: failures were logged');
  assert.ok(sinks.responses.includes('"spans"'), 'control: the timing endpoint was read');
  // Every 12-character piece of every canary (the shared JWT header excepted).
  const pieces = new Set();
  for (const canary of canaries) {
    const from = canary.startsWith('eyJ') ? canary.indexOf('.') + 1 : 0;
    for (let at = from; at + 12 <= canary.length; at += 1) pieces.add(canary.slice(at, at + 12));
  }
  for (const [sink, text] of Object.entries(sinks)) {
    for (let at = 0; at + 12 <= text.length; at += 1) {
      const piece = text.slice(at, at + 12);
      if (pieces.has(piece)) assert.fail(`${sink}: a piece of a protected value appears: ${text.slice(Math.max(0, at - 160), at + 40).replaceAll(piece, '<HERE>')}`);
    }
  }
});

test('decision (1): every framework line is an event of the closed set with allowlisted fields of their kind, nothing else', () => {
  const lines = written.join('').split('\n').filter((line) => line.startsWith('{"ts":'));
  assert.ok(lines.length > 100, `control: lines were written (${lines.length})`);
  for (const line of lines) {
    const { ts, level, msg, ...fields } = JSON.parse(line);
    assert.equal(typeof ts, 'string', line);
    assert.ok(['info', 'warn', 'error'].includes(level), line);
    assert.ok(LOG_EVENTS.includes(msg), line);
    const { dropped, ...kept } = fields;
    assert.ok(dropped === undefined || Number.isSafeInteger(dropped), line);
    assert.deepEqual(safeRecord(kept), kept, `only allowlisted fields of their kind: ${line}`);
  }
  assert.ok(lines.some((line) => line.includes('"dropped":')), 'control: the app line lost its fields');
  assert.ok(lab.heavy, 'control: a claim-heavy token was verified and mapped');
  assert.ok(lines.some((line) => line.includes('"msg":"luxel.access"') && line.includes('"route":"/"')), 'a redirect is logged by its own key');
  assert.ok(!lines.some((line) => line.includes('"msg":"luxel.access"') && line.includes('"route":"/dom/contacts"') && line.includes('"status":302')), 'never by its destination');
  assert.ok(lines.some((line) => line.includes('"reason":"close-failed"') && line.includes('"error":"uncoded"')), 'a failed store close at shutdown is logged by code');
});

test('decision (1): luxel-host refusing to start reports a failing bindings module by code and reference, never its message', async () => {
  const config = await hostApp();
  const secret = `${C.carried} ${hashSessionId(C.carried)} ${C.claim}`;
  const run = spawnSync(process.execPath, [join(ROOT, 'packages', 'gateway', 'dist', 'src', 'cli.js'), config], {
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, PORT: '0', LUXEL_ENV: 'development', LUXEL_SWEEP_LOAD_FAILS: secret },
  });
  assert.equal(run.status, 1, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stderr, /luxel-host: not starting: LUXEL-S030 \(bindings-invalid\); see docs\/guide\/reference\/start-up-codes\.md/);
  for (const value of secret.split(' ')) for (let at = 0; at + 12 <= value.length; at += 1) assert.ok(!`${run.stdout}${run.stderr}`.includes(value.slice(at, at + 12)), run.stderr);
});
