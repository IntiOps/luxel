// 0.2.0-beta.1, gate item B4 (GAPS: "S13.5, E4 x E6 review r3", the provisional-row sweep; ADR-065 §25), on a real
// PostgreSQL: the hosts that share the session table each prove their clock within the clock margin M of the database's
// (E4, 5 s by default), so two of them may differ by up to 2M. A provisional row may be confirmed by its opener until
// its deadline P by the opener's clock; before the fix, the sweep (purgeExpired) of a host whose clock ran ahead took
// the unconfirmed row once ITS clock passed P, before the opener confirmed it, and the sign-in was refused.
//
// 1. Store level, two stores on one table with simulated clocks (opener at T, sweeper at T + d, d from -2M to 2M): the
//    sweeper never removes the unconfirmed row before the opener's cutoff and the opener's confirmation succeeds;
//    control: an unconfirmed row is swept once the sweeper's clock passes P + 2M (kept 1 ms before); a confirmation
//    after its own cutoff is refused.
// 2. Schema compatibility: a table as 0.2.0-alpha.1 left it (no pending_purge_at) with the rows it wrote; the store's
//    migration adds the column in place, and the old rows are swept at their unused mark, never at their deadline.
// 3. Through luxel-host (gateway-jwt, PostgreSQL store), host S 4 s behind the database (its E4 check proves it), host
//    F 4 s ahead of it (8 s ahead of S), delivery lifetime 1 s: F sweeps after S's open and right before S's
//    confirmation. The sign-in is served (200, cookie) and the session kept.
//
// Needs a PostgreSQL: DATABASE_URL (default: the lab's, 127.0.0.1:54329). The run uses tables of its own, dropped at
// the end.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { hashSessionId, newSessionId, startHost } from '@luxel-framework/gateway';
import { createPgSessionStore } from '@luxel-framework/postgres';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { jwk, makeKeys, send, sessionCookieOf, signJwt, startJwksServer } from '../security/hosts/identity-kit.mjs';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const SUFFIX = randomBytes(4).toString('hex');
const TABLE = `luxel_session_b4_${SUFFIX}`;
const ALPHA_TABLE = `luxel_session_b4a_${SUFFIX}`;
const HOST_TABLE = `luxel_session_b4h_${SUFFIX}`;
const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-pg-provisional-skew');
const ISS = 'https://sso.example.test/realms/provisional-skew';
const keys = makeKeys();
const nowSeconds = () => Math.floor(Date.now() / 1000);
const token = (sub) => signJwt({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1' }, { iss: ISS, sub, aud: 'account', azp: 'luxel-matrix', iat: nowSeconds() - 5, exp: nowSeconds() + 3600 }, keys.rsa.privateKey);
const NAV = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };

/** The default clock margin (LUXEL_OPEN_CLOCK_MARGIN_MS unset). */
const MARGIN_MS = 5_000;
const DELIVERY_MS = 30_000;
const UNUSED_MS = 60_000;
/** Part 3: the database clock relative to this process's clock (host S's), host F's relative to S's, and S's lifetime. */
const DB_AHEAD_MS = 4_000;
const F_AHEAD_MS = 8_000;
const HOST_DELIVERY_MS = 1_000;

const REGISTRY = Symbol.for('luxel.test.pg-provisional-skew');
const handedOver = [];
globalThis[REGISTRY] = { take: () => handedOver.shift() };
const BINDINGS = `
import { createRateLimiter } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
export const sessionStore = globalThis[Symbol.for('luxel.test.pg-provisional-skew')]?.take();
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
  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_ENV', 'LUXEL_STREAM', 'LUXEL_OPEN_CLOCK_MARGIN_MS', 'LUXEL_OPEN_DELIVERY_MS']) {
    env[key] = process.env[key];
    delete process.env[key];
  }
  process.env.LUXEL_VIEW_KEYS = `pgb4:${Buffer.alloc(32, 29).toString('base64')}`;
  process.env.LUXEL_GATEWAY_LOG = '0';
  process.env.LUXEL_OPEN_DELIVERY_MS = String(HOST_DELIVERY_MS);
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
  for (const table of [TABLE, ALPHA_TABLE, HOST_TABLE]) {
    await pool?.query(`DROP TABLE IF EXISTS ${table}`);
    await pool?.query(`DROP TABLE IF EXISTS ${table}_revocation`);
    await pool?.query(`DROP SEQUENCE IF EXISTS ${table}_rseq`);
  }
  await pool?.end();
  delete globalThis[REGISTRY];
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(TMP, { recursive: true, force: true });
});

const has = async (table, id) => (await pool.query(`SELECT 1 FROM ${table} WHERE id_hash = $1`, [hashSessionId(id)])).rowCount === 1;

/** Two hosts on one table: the opener (clock T, simulated) and the sweeper (clock T + offset). */
function twoHosts(table, offsetMs, base) {
  const clock = { now: base };
  const opener = createPgSessionStore({ pool, table, now: () => clock.now, unusedMs: UNUSED_MS });
  const sweeper = createPgSessionStore({ pool, table, now: () => clock.now + offsetMs, unusedMs: UNUSED_MS });
  return { clock, opener, sweeper };
}

test('B4 (PostgreSQL, store level): for every sweeper clock from 2M ahead of the opener to 2M behind it, the sweep never removes an unconfirmed provisional row before the opener\'s confirmation cutoff, and the opener\'s confirmation succeeds; controls: swept at the cutoff plus twice the margin by the sweeper\'s clock (kept 1 ms before), a confirmation after its cutoff refused', async () => {
  const T0 = Date.now();
  const deadline = T0 + DELIVERY_MS;
  for (const offsetMs of [2 * MARGIN_MS, 2 * MARGIN_MS - 1, MARGIN_MS, 1, 0, -MARGIN_MS, -2 * MARGIN_MS]) {
    const h = twoHosts(TABLE, offsetMs, T0);
    const id = newSessionId();
    await h.opener.rotate(null, { userId: `u-skew-${offsetMs}` }, { id, pendingUntil: deadline, clockMarginMs: MARGIN_MS });
    for (const at of [T0, deadline - MARGIN_MS, deadline - 1]) {
      h.clock.now = at;
      assert.equal(await h.sweeper.purgeExpired(), 0, `sweeper ${offsetMs} ms from the opener, opener at P${at - deadline} ms: nothing swept`);
      assert.ok(await has(TABLE, id), `sweeper ${offsetMs} ms from the opener: the unconfirmed row is still there`);
    }
    assert.equal(await h.opener.confirm(id), true, `sweeper ${offsetMs} ms from the opener: the opener confirms before its cutoff`);
    assert.ok(await h.opener.resolve(id), 'and reads it confirmed (the check after confirm)');
    h.clock.now = deadline + 2 * MARGIN_MS + UNUSED_MS + 3_600_000 - offsetMs;
    assert.equal(await h.sweeper.purgeExpired(), 0, 'a delivered session is not swept');
    assert.ok(await has(TABLE, id));
    await pool.query(`DELETE FROM ${TABLE} WHERE id_hash = $1`, [hashSessionId(id)]);
  }

  // Control: an unconfirmed row is swept once the sweeper's clock passes P + 2M; kept 1 ms before.
  const ahead = twoHosts(TABLE, 2 * MARGIN_MS, T0);
  const never = newSessionId();
  await ahead.opener.rotate(null, { userId: 'u-never' }, { id: never, pendingUntil: deadline, clockMarginMs: MARGIN_MS });
  ahead.clock.now = deadline - 1;
  assert.equal(await ahead.sweeper.purgeExpired(), 0, 'kept at the sweeper\'s P + 2M - 1');
  ahead.clock.now = deadline;
  assert.equal(await ahead.sweeper.purgeExpired(), 1, 'swept at the sweeper\'s P + 2M');
  assert.equal(await has(TABLE, never), false);

  // A confirmation after its own cutoff is still refused, while the row waits for its purge deadline.
  const behind = twoHosts(TABLE, -2 * MARGIN_MS, T0);
  const late = newSessionId();
  await behind.opener.rotate(null, { userId: 'u-late' }, { id: late, pendingUntil: deadline, clockMarginMs: MARGIN_MS });
  behind.clock.now = deadline;
  assert.equal(await behind.sweeper.purgeExpired(), 0);
  assert.ok(await has(TABLE, late), 'the row is still there');
  assert.equal(await behind.opener.confirm(late), false, 'a confirmation at its cutoff (opener\'s clock) is refused');
  assert.equal(await behind.opener.resolve(late, { provisional: true }), null, 'and its own request no longer reads it');
  behind.clock.now = deadline + 4 * MARGIN_MS;
  assert.equal(await behind.sweeper.purgeExpired(), 1, 'then swept at its purge deadline by the sweeper\'s clock');

  // The bound as stored: the deadline plus twice the margin; without a margin, the deadline itself.
  const plain = newSessionId();
  const same = twoHosts(TABLE, 0, T0);
  await same.opener.rotate(null, { userId: 'u-plain' }, { id: plain, pendingUntil: deadline });
  const stored = (await pool.query(`SELECT pending_until, pending_purge_at FROM ${TABLE} WHERE id_hash = $1`, [hashSessionId(plain)])).rows[0];
  assert.deepEqual([Number(stored.pending_until), Number(stored.pending_purge_at)], [deadline, deadline]);
  same.clock.now = deadline - 1;
  assert.equal(await same.sweeper.purgeExpired(), 0);
  same.clock.now = deadline;
  assert.equal(await same.sweeper.purgeExpired(), 1);
});

test('B4 (PostgreSQL, schema compatibility): a table as 0.2.0-alpha.1 left it is migrated in place, and the rows it wrote are swept safely: an unconfirmed one at its unused mark, never at its deadline, and its opener can still confirm one', async () => {
  // The session table as 0.2.0-alpha.1's migration leaves it (every column up to unused_until).
  await pool.query(`CREATE TABLE ${ALPHA_TABLE} (id_hash text PRIMARY KEY, user_id text, roles text[], display_name text, created_at bigint NOT NULL, expires_at bigint NOT NULL,
    identity_key text, abandoned boolean NOT NULL DEFAULT false, pending_until bigint, unused_until bigint)`);
  const T0 = Date.now();
  const deadline = T0 + DELIVERY_MS;
  const alphaRow = async (id, userId) =>
    pool.query(`INSERT INTO ${ALPHA_TABLE} (id_hash, user_id, created_at, expires_at, pending_until, unused_until) VALUES ($1, $2, $3, $4, $5, $6)`, [hashSessionId(id), userId, T0, T0 + 8 * 3_600_000, deadline, deadline + 2 * MARGIN_MS + UNUSED_MS]);
  const confirmable = newSessionId();
  const stale = newSessionId();
  await alphaRow(confirmable, 'u-alpha-1');
  await alphaRow(stale, 'u-alpha-2');
  // The sweeper 2M ahead: its clock reads P when the alpha.1 opener's reads P - 2M.
  const h = twoHosts(ALPHA_TABLE, 2 * MARGIN_MS, deadline - 2 * MARGIN_MS);
  assert.equal(await h.sweeper.purgeExpired(), 0, 'nothing swept at the alpha.1 rows\' deadline (sweeper\'s clock)');
  const columns = (await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_name = $1`, [ALPHA_TABLE])).rows.map((row) => row.column_name);
  assert.ok(columns.includes('pending_purge_at'), 'the migration added the column in place');
  const old = (await pool.query(`SELECT pending_purge_at FROM ${ALPHA_TABLE} WHERE id_hash = $1`, [hashSessionId(stale)])).rows[0];
  assert.equal(old.pending_purge_at, null, 'and left it NULL on the old rows');
  h.clock.now = deadline - 1;
  assert.equal(await h.opener.confirm(confirmable), true, 'the opener confirms an alpha.1 row before its cutoff');
  // The sweeper's clock at the unused mark (P + 2M + unusedMs) minus 1 ms, then at it.
  h.clock.now = deadline + UNUSED_MS - 1;
  assert.equal(await h.sweeper.purgeExpired(), 0, 'kept 1 ms before its unused mark');
  assert.ok(await has(ALPHA_TABLE, stale));
  h.clock.now = deadline + UNUSED_MS;
  assert.equal(await h.sweeper.purgeExpired(), 2, 'swept at it: the unconfirmed row, and the confirmed one never read (E6)');
  assert.equal(await has(ALPHA_TABLE, stale), false);
});

/**
 * Host S's pool: `dbClock()` supplies the simulated database time;
 * `beforeEach(sql)` is awaited before each statement is sent, `afterEach(sql, values)` after it committed.
 */
const hostSPool = (dbClock, beforeEach, afterEach) => ({
  connect: () => pool.connect(),
  async query(text, values) {
    const sql = text.replace(/\s+/g, ' ').trim();
    await beforeEach(sql);
    const result = await pool.query(text, values);
    if (/clock_timestamp\(\)/.test(text) && result.rows.length === 1 && 'now' in result.rows[0]) return { ...result, rows: [{ now: dbClock() }] };
    await afterEach(sql, values);
    return result;
  },
});

test('B4 (PostgreSQL, two hosts within the margin, through luxel-host): the faster host sweeps after the slower host\'s open and right before its confirmation: nothing is swept, the sign-in is served and the session kept', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const fClock = () => Date.now() + F_AHEAD_MS;
  const hostF = createPgSessionStore({ pool, table: HOST_TABLE, now: fClock, unusedMs: UNUSED_MS });
  const sweeps = [];
  let armed = false;
  let delayedOpen = false;
  let deadline;
  const sweep = async (when) => {
    const at = Date.now();
    sweeps.push([when, at < deadline, await hostF.purgeExpired(), at]);
  };
  const isOpen = (sql) => /^WITH gone AS \(DELETE FROM \S+ WHERE id_hash = \$7\) INSERT INTO /.test(sql);
  const isConfirm = (sql) => /^UPDATE \S+ SET pending_until = NULL /.test(sql);
  const readRevocationEpoch = `SELECT epoch FROM ${HOST_TABLE}_revocation WHERE user_id = $1`;
  const storeS = createPgSessionStore({
    pool: hostSPool(
      () => Date.now() + DB_AHEAD_MS,
      async (sql) => {
        if (armed && isConfirm(sql)) await sweep('before confirm');
      },
      async (sql, values) => {
        if (!armed) return;
        if (sql === readRevocationEpoch && !delayedOpen) {
          // Delay the request after send() but before the gateway chooses pending_until.
          delayedOpen = true;
          now += HOST_DELIVERY_MS + 2;
        }
        if (isOpen(sql)) {
          deadline = values[9]; // INSERT binds the gateway's pending_until as $10.
          await sweep('after open');
          now += 1;
        }
      },
    ),
    table: HOST_TABLE,
    unusedMs: UNUSED_MS,
  });
  const dir = join(TMP, 'host-s');
  cpSync(app, dir, { recursive: true });
  writeFileSync(join(dir, 'luxel.config.json'), JSON.stringify({ ...built, identity: { ...built.identity, jwksUrl: jwks.url, jwksMinRefreshSeconds: 1 } }));
  handedOver.length = 0;
  handedOver.push(storeS);
  const host = await startHost(join(dir, 'luxel.config.json'), 0);
  hosts.push(host);
  const origin = `http://127.0.0.1:${host.port}`;
  const health = await fetch(`${origin}/healthz`);
  assert.equal(health.status, 200, 'host S: ready (its clock proven within the margin)');
  assert.equal((await health.json()).status, 'ok'); // /healthz answers JSON (owner-approved 2026-12-07)

  const dbNow = await storeS.now();
  assert.ok(Math.abs(fClock() - dbNow) <= MARGIN_MS - 500, `host F: within the margin of the database clock (${fClock() - dbNow} ms)`);
  assert.ok(Math.abs(Date.now() - dbNow) <= MARGIN_MS - 500, `host S: within the margin of the database clock (${Date.now() - dbNow} ms)`);
  assert.ok(fClock() - Date.now() > HOST_DELIVERY_MS, 'and F is ahead of S by more than the delivery lifetime (F\'s clock is past S\'s deadline at once)');

  // Sample at the old estimate's location. The request advances S by more than a delivery lifetime before the
  // gateway chooses its cutoff, so both sweeps fall between that estimate and the cutoff stored by the gateway.
  const estimatedCutoff = Date.now() + HOST_DELIVERY_MS;
  armed = true;
  const page = await send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token('b4-skew')}` } });
  armed = false;
  assert.equal(sweeps[0]?.[2], 0, 'host F\'s sweep right after S\'s open took nothing');
  assert.equal(page.status, 200, `the sign-in is served: ${page.text.slice(0, 160)}`);
  assert.deepEqual(sweeps.map(([when]) => when), ['after open', 'before confirm'], 'host F swept after S\'s open and right before S\'s confirmation');
  assert.ok(sweeps.every(([, inTime]) => inTime), 'both sweeps ran before S\'s cutoff by S\'s clock');
  assert.ok(sweeps.every(([, , , at]) => at > estimatedCutoff), 'both sweeps ran after the pre-request estimate of S\'s cutoff');
  assert.deepEqual(sweeps.map(([, , , at]) => at - estimatedCutoff), [2, 3], 'only explicit clock advances affect the sweep times');
  assert.deepEqual(sweeps.map(([, , n]) => n), [0, 0], 'and neither took anything');
  const cookie = sessionCookieOf(page);
  assert.ok(cookie, 'with its session cookie');
  const id = /^__Host-luxel_session=([^;]+)/.exec(cookie)?.[1];
  assert.ok(id && (await has(HOST_TABLE, id)), 'the delivered session is in the store');
  const again = await send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token('b4-skew')}`, Cookie: cookie } });
  assert.equal(again.status, 200, 'and its cookie is served');
});
