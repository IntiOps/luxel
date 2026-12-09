// Sprint 12.6, phase 1, item E4 (the clock margin, inventory item 17), on the PostgreSQL store: the store's reference
// clock (`SessionStore.now()`) is the database's, and luxel-host compares its own clock with it once at start. Under
// gateway identity on the bundled PostgreSQL store (a combination stage S1-A supports), a database clock within the
// margin changes nothing; one beyond it (simulated by a pool that shifts the answer to the clock read) logs LUXEL-C001
// and fails readiness (/healthz 503 "clock-skew") while the host still starts. The host-level cases on other stores
// are tests/security/e4-clock-margin.test.mjs.
//
// Needs a PostgreSQL: DATABASE_URL (default: the lab's, 127.0.0.1:54329). The run uses tables of its own, dropped at
// the end.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { startHost, watchSessionStore } from '@luxel-framework/gateway';
import { createPgSessionStore } from '@luxel-framework/postgres';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { jwk, makeKeys, send, sessionCookieOf, signJwt, startJwksServer } from '../security/hosts/identity-kit.mjs';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const TABLE = `luxel_session_clock_${randomBytes(4).toString('hex')}`;
const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-pg-clock-margin');
const ISS = 'https://sso.example.test/realms/clock-pg';
const keys = makeKeys();
const nowSeconds = () => Math.floor(Date.now() / 1000);
const token = (sub) => signJwt({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1' }, { iss: ISS, sub, aud: 'account', azp: 'luxel-matrix', iat: nowSeconds() - 5, exp: nowSeconds() + 3600 }, keys.rsa.privateKey);
const NAV = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };

const REGISTRY = Symbol.for('luxel.test.pg-clock');
const handedOver = [];
globalThis[REGISTRY] = { take: () => handedOver.shift() };
const BINDINGS = `
import { createRateLimiter } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
export const sessionStore = globalThis[Symbol.for('luxel.test.pg-clock')]?.take();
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
  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_ENV', 'LUXEL_STREAM', 'LUXEL_OPEN_CLOCK_MARGIN_MS']) {
    env[key] = process.env[key];
    delete process.env[key];
  }
  process.env.LUXEL_VIEW_KEYS = `pgclock:${Buffer.alloc(32, 22).toString('base64')}`;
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


/** Starts the host on `store`; returns it, its /healthz answer and the clock lines it logged. */
async function startWith(store) {
  const lines = [];
  const write = process.stderr.write;
  process.stderr.write = function (chunk, ...rest) {
    for (const line of String(chunk).split('\n')) {
      try {
        lines.push(JSON.parse(line));
      } catch {}
    }
    return write.call(this, chunk, ...rest);
  };
  let host;
  try {
    host = await startHost(hostApp(store), 0);
  } finally {
    process.stderr.write = write;
  }
  hosts.push(host);
  const origin = `http://127.0.0.1:${host.port}`;
  const health = await fetch(`${origin}/healthz`);
  return { host, origin, health: { status: health.status, state: (await health.json()).status }, clock: lines.filter((l) => typeof l.msg === 'string' && l.msg.startsWith('luxel.clock.')) };
}

/** The pool, except that the store's read of the database clock answers `shiftMs` later (a database clock that is off). */
const shiftedPool = (shiftMs) => ({
  connect: () => pool.connect(),
  async query(text, values) {
    const result = await pool.query(text, values);
    if (/clock_timestamp\(\)/.test(text) && result.rows.length === 1 && 'now' in result.rows[0]) return { ...result, rows: [{ now: Number(result.rows[0].now) + shiftMs }] };
    return result;
  },
});

test('E4 (PostgreSQL): the store\'s reference clock is the database\'s: now() answers epoch milliseconds, within a second of this host on the same machine', async () => {
  const store = createPgSessionStore({ pool, table: TABLE, now: () => 0 });
  assert.equal(typeof store.now, 'function');
  const before = Date.now();
  const at = await store.now();
  const after = Date.now();
  assert.equal(typeof at, 'number');
  assert.ok(Number.isFinite(at));
  assert.ok(at >= before - 1_000 && at <= after + 1_000, `the database clock, not the injected one (${at - before} ms)`);
});

test('E4 (PostgreSQL, gateway-jwt, stage S1-A): a database clock within the margin: the host reads it at start (watched), /healthz 200, no clock warning, and it serves', async () => {
  const seen = [];
  const { origin, health, clock } = await startWith(watchSessionStore(createPgSessionStore({ pool, table: TABLE }), { before: ({ method }) => void seen.push(method) }));
  assert.ok(seen.includes('now'), `the host read the reference clock (${seen.join(', ')})`);
  assert.equal(health.status, 200);
  assert.equal(health.state, 'ok');
  assert.deepEqual(clock, []);
  const page = await send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token('pg-clock-ok')}` } });
  assert.equal(page.status, 200, page.text.slice(0, 120));
  assert.ok(sessionCookieOf(page));
});

test('E4 (PostgreSQL, gateway-jwt, stage S1-A): a database clock 60 s ahead: the host starts, logs LUXEL-C001 and fails readiness (/healthz 503 "clock-skew")', async () => {
  const { health, clock } = await startWith(createPgSessionStore({ pool: shiftedPool(60_000), table: TABLE }));
  assert.equal(health.status, 503);
  assert.equal(health.state, 'clock-skew');
  const warning = clock.find((l) => l.msg === 'luxel.clock.skew');
  assert.equal(warning?.code, 'LUXEL-C001', JSON.stringify(clock));
  assert.equal(warning.store, 'postgres');
  assert.equal(warning.marginMs, 5_000);
  assert.ok(warning.skewMs > 55_000, String(warning.skewMs));
});

test('E4 (PostgreSQL, round 1, finding 2): a database clock 60 s behind whose read takes 3.5 s (longer than the start waits): /healthz is 503 "clock-unmeasured" at once, never 200, and turns "clock-skew" when the late answer is judged', async () => {
  const slow = {
    connect: () => pool.connect(),
    async query(text, values) {
      if (!/clock_timestamp\(\)/.test(text)) return pool.query(text, values);
      await new Promise((done) => setTimeout(done, 3_500));
      const result = await pool.query(text, values);
      return { ...result, rows: [{ now: Number(result.rows[0].now) - 60_000 }] };
    },
  };
  const { origin, health } = await startWith(createPgSessionStore({ pool: slow, table: TABLE }));
  assert.equal(health.status, 503, 'not ready while the database clock has not answered');
  assert.equal(health.state, 'clock-unmeasured');
  const until = Date.now() + 8_000;
  let last;
  do {
    await new Promise((done) => setTimeout(done, 100));
    const answer = await fetch(`${origin}/healthz`);
    last = { status: answer.status, state: (await answer.json()).status };
    assert.notEqual(last.status, 200, 'never ready');
  } while (last.state !== 'clock-skew' && Date.now() < until);
  assert.equal(last.state, 'clock-skew');
});
