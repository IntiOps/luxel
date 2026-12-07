// Sprint 13.5, ninth owner set (stage S1-A, docs/guide/support-matrix.md): gateway identity on the bundled PostgreSQL
// session store is a SUPPORTED combination. The real luxel-host, built with identity.mode "gateway-jwt", starts on
// createPgSessionStore over a real PostgreSQL and serves: a first page with a valid token opens a session that is
// confirmed in the table before the response, and the next request reuses it. The same host asking for streamed pages
// does not start (LUXEL-M001, stage S1-B). The memory store and the refused combinations are
// tests/security/s13-5-gateway-matrix.test.mjs.
//
// Needs a PostgreSQL: DATABASE_URL (default: the lab's, 127.0.0.1:54329). The run uses tables of its own, dropped at
// the end.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { hashSessionId, startHost, watchSessionStore } from '@luxel-framework/gateway';
import { createPgSessionStore } from '@luxel-framework/postgres';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { jwk, makeKeys, send, sessionCookieOf, signJwt, startJwksServer } from '../security/hosts/identity-kit.mjs';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const TABLE = `luxel_session_matrix_${randomBytes(4).toString('hex')}`;
const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-pg-identity-matrix');
const ISS = 'https://sso.example.test/realms/matrix-pg';
const keys = makeKeys();
const nowSeconds = () => Math.floor(Date.now() / 1000);
const token = (sub) => signJwt({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1' }, { iss: ISS, sub, aud: 'account', azp: 'luxel-matrix', iat: nowSeconds() - 5, exp: nowSeconds() + 3600 }, keys.rsa.privateKey);
const NAV = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };

const REGISTRY = Symbol.for('luxel.test.pg-matrix');
const handedOver = [];
globalThis[REGISTRY] = { take: () => handedOver.shift() };
const BINDINGS = `
import { createRateLimiter } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
export const sessionStore = globalThis[Symbol.for('luxel.test.pg-matrix')]?.take();
export const identityPrincipal = (claims) => ({ userId: 'kc-' + claims.sub, roles: ['user'] });
export const rateLimiter = createRateLimiter({ capacity: 100000, refillPerSecond: 100000 });
export const eventStore = createMemoryEventStore();
export const formatMoney = (cents) => String(cents);
export const scopes = { contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids) };
`;

let pool;
let jwks;
let app;
let built;
const env = {};
const hosts = [];

before(async () => {
  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_ENV', 'LUXEL_STREAM']) {
    env[key] = process.env[key];
    delete process.env[key];
  }
  process.env.LUXEL_VIEW_KEYS = `pgmatrix:${Buffer.alloc(32, 22).toString('base64')}`;
  process.env.LUXEL_GATEWAY_LOG = '0';
  pool = new pg.Pool({ connectionString: DATABASE_URL, max: 4 });
  jwks = await startJwksServer([jwk(keys.rsa.publicKey, 'rsa-1')]);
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
  await pool?.query(`DROP TABLE IF EXISTS ${TABLE}`);
  await pool?.query(`DROP TABLE IF EXISTS ${TABLE}_revocation`);
  await pool?.query(`DROP SEQUENCE IF EXISTS ${TABLE}_rseq`);
  await pool?.end();
  delete globalThis[REGISTRY];
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(TMP, { recursive: true, force: true });
});

let count = 0;
function hostApp(store, patch = (config) => config) {
  const dir = join(TMP, `host-${++count}`);
  cpSync(app, dir, { recursive: true });
  writeFileSync(join(dir, 'luxel.config.json'), JSON.stringify(patch({ ...built, identity: { ...built.identity, jwksUrl: jwks.url, jwksMinRefreshSeconds: 1 } })));
  handedOver.length = 0;
  handedOver.push(store);
  return join(dir, 'luxel.config.json');
}

test('supported (stage S1-A): gateway-jwt with complete responses on the bundled PostgreSQL store starts, opens a session confirmed in the table before the response, and reuses it', async () => {
  const store = createPgSessionStore({ pool, table: TABLE });
  assert.equal(store.kind, 'postgres');
  const host = await startHost(hostApp(store), 0);
  hosts.push(host);
  const origin = `http://127.0.0.1:${host.port}`;
  const first = await send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token('pg-alice')}` } });
  assert.equal(first.status, 200, first.text.slice(0, 120));
  assert.ok(first.headers['content-length'], 'a complete (non-streamed) response');
  const cookie = sessionCookieOf(first);
  assert.ok(cookie, 'the session cookie');
  const id = cookie.slice(cookie.indexOf('=') + 1);
  const { rows } = await pool.query(`SELECT user_id, pending_until FROM ${TABLE} WHERE id_hash = $1`, [hashSessionId(id)]);
  assert.equal(rows.length, 1, 'the session is a row of the table');
  assert.equal(rows[0].user_id, 'kc-pg-alice');
  assert.equal(rows[0].pending_until, null, 'confirmed (no deadline left)');
  const again = await send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token('pg-alice')}`, Cookie: cookie } });
  assert.equal(again.status, 200);
  assert.equal(sessionCookieOf(again), undefined, 'the session is reused (no new cookie)');
});

test('LUXEL-M001: the same PostgreSQL-backed gateway-jwt host asking for streamed pages does not start (stage S1-B), before its bindings are loaded', async () => {
  const store = createPgSessionStore({ pool, table: TABLE });
  await assert.rejects(startHost(hostApp(store, (config) => ({ ...config, stream: true })), 0), (error) => error.code === 'LUXEL-M001' && /^LUXEL-M001 \([a-z-]+-stage-S1-B\) source=app$/.test(error.message));
  assert.equal(handedOver.length, 1, 'the bindings were not loaded');
});

// Review of S1-A (c), round 1, finding 1: the PostgreSQL store is admitted by the factory that made it
// (isPgSessionStore of the @luxel-framework/postgres the bindings resolve), never by its kind.
test('LUXEL-M002 by provenance (PostgreSQL): the store createPgSessionStore made, watched with watchSessionStore, starts and serves; a copy of it ({ ...store }, kind "postgres" kept), a proxy of it and one with a method replaced or added are refused at start (stage S1-C)', async () => {
  const made = createPgSessionStore({ pool, table: TABLE });
  const seen = [];
  const host = await startHost(hostApp(watchSessionStore(made, { before: ({ method }) => void seen.push(method) })), 0);
  hosts.push(host);
  const answer = await send(`http://127.0.0.1:${host.port}`, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token('pg-watched')}` } });
  assert.equal(answer.status, 200, answer.text.slice(0, 120));
  assert.ok(sessionCookieOf(answer), 'the session cookie');
  assert.ok(seen.includes('rotate') && seen.includes('confirm'), `the watcher saw the open and its confirmation (${seen.join(', ')})`);
  const replaced = createPgSessionStore({ pool, table: TABLE });
  replaced.confirm = async () => true;
  const added = createPgSessionStore({ pool, table: TABLE });
  added.flush = async () => undefined;
  for (const [name, store] of [['a copy', { ...createPgSessionStore({ pool, table: TABLE }) }], ['a proxy', new Proxy(createPgSessionStore({ pool, table: TABLE }), {})], ['a method replaced', replaced], ['a method added', watchSessionStore(added, {})]]) {
    assert.equal(store.kind, 'postgres', `${name} says "postgres"`);
    await assert.rejects(startHost(hostApp(store), 0), (error) => error.code === 'LUXEL-M002' && error.message === 'LUXEL-M002 (session-backend-needs-stage-S1-C) store=postgres', name);
  }
});

// Review of S1-A (c), round 2, finding 1: a layer made while the store's methods were others, put back afterwards,
// passed (only the store under it was judged); and nothing kept an admitted store from being altered later.
test('LUXEL-M002, round 2 (PostgreSQL): a store createPgSessionStore made, watched while its confirm was another function and put back after, is refused at start; an admitted one is frozen, so no method can be replaced while the host runs', async () => {
  const made = createPgSessionStore({ pool, table: TABLE });
  const { confirm } = made;
  made.confirm = async () => true;
  const watched = watchSessionStore(made, {});
  made.confirm = confirm;
  await assert.rejects(startHost(hostApp(watched), 0), (error) => error.code === 'LUXEL-M002' && /^LUXEL-M002 \([a-z-]+-stage-S1-C\)/.test(error.message), 'watched while altered');
  assert.equal(Object.isFrozen(made), false, 'a refused store is left as it was');
  const kept = createPgSessionStore({ pool, table: TABLE });
  hosts.push(await startHost(hostApp(watchSessionStore(kept, {})), 0));
  assert.ok(Object.isFrozen(kept), 'the admitted store is frozen');
  assert.throws(() => Object.assign(kept, { confirm: async () => true }), TypeError, 'confirm cannot be replaced');
});
