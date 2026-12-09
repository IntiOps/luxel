// E4 x E6 review fix (Codex r1, finding 2), on the PostgreSQL store: two hosts that share the session table, each with
// its clock proven within the clock margin (E4, 5 s by default) of the database's, may differ from each other by twice
// the margin. The orphan sweep (E6, purgeExpired) of the faster host must never delete a session the slower host has
// confirmed and is still delivering (its check after confirm is the read that clears the unused mark).
//
// The setup: one database clock; host S (luxel-host, gateway-jwt, PostgreSQL store) runs 4 s behind it (its E4 check
// proves it: /healthz 200); host F (a store on the same table, the one that runs the schedule's purgeExpired) runs 4 s
// ahead of it, so 8 s ahead of S. Delivery lifetime 1 s, unusedMs 1 s. F sweeps between S's confirmation and S's check
// after confirm. The sign-in is served (200, cookie) and the session is kept. Controls: the session is then never swept
// for being unused; an orphan (confirmed, never read) is still swept once F's clock passes its deadline plus twice the
// margin plus unusedMs, and kept 1 ms before.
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
const TABLE = `luxel_session_skew_${randomBytes(4).toString('hex')}`;
const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-pg-orphan-skew');
const ISS = 'https://sso.example.test/realms/orphan-skew';
const keys = makeKeys();
const nowSeconds = () => Math.floor(Date.now() / 1000);
const token = (sub) => signJwt({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1' }, { iss: ISS, sub, aud: 'account', azp: 'luxel-matrix', iat: nowSeconds() - 5, exp: nowSeconds() + 3600 }, keys.rsa.privateKey);
const NAV = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };

/** The default clock margin (LUXEL_OPEN_CLOCK_MARGIN_MS unset) and the offsets, all within it. */
const MARGIN_MS = 5_000;
/** The database clock, relative to this process's clock (host S's). */
const DB_AHEAD_MS = 4_000;
/** Host F's clock, relative to host S's: 4 s ahead of the database. */
const F_AHEAD_MS = 8_000;
const DELIVERY_MS = 1_000;
const UNUSED_MS = 1_000;

const REGISTRY = Symbol.for('luxel.test.pg-orphan-skew');
const handedOver = [];
globalThis[REGISTRY] = { take: () => handedOver.shift() };
const BINDINGS = `
import { createRateLimiter } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
export const sessionStore = globalThis[Symbol.for('luxel.test.pg-orphan-skew')]?.take();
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
  process.env.LUXEL_VIEW_KEYS = `pgskew:${Buffer.alloc(32, 23).toString('base64')}`;
  process.env.LUXEL_GATEWAY_LOG = '0';
  process.env.LUXEL_OPEN_DELIVERY_MS = String(DELIVERY_MS);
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

function hostApp(store, name = 'host-s') {
  // One copy of the built app per host: each imports its own bindings module, which takes this host's store.
  const dir = join(TMP, name);
  cpSync(app, dir, { recursive: true });
  writeFileSync(join(dir, 'luxel.config.json'), JSON.stringify({ ...built, identity: { ...built.identity, jwksUrl: jwks.url, jwksMinRefreshSeconds: 1 } }));
  handedOver.length = 0;
  handedOver.push(store);
  return join(dir, 'luxel.config.json');
}

/**
 * Host S's pool: the database clock it reads is DB_AHEAD_MS ahead of this process (host S runs behind the database),
 * and `between(sql)` is awaited after each statement has committed, before its answer is given back.
 */
const hostSPool = (between) => ({
  connect: () => pool.connect(),
  async query(text, values) {
    const result = await pool.query(text, values);
    if (/clock_timestamp\(\)/.test(text) && result.rows.length === 1 && 'now' in result.rows[0]) return { ...result, rows: [{ now: Number(result.rows[0].now) + DB_AHEAD_MS }] };
    await between(text.replace(/\s+/g, ' ').trim());
    return result;
  },
});

const has = async (id) => (await pool.query(`SELECT 1 FROM ${TABLE} WHERE id_hash = $1`, [hashSessionId(id)])).rowCount === 1;

test('E4 x E6 (PostgreSQL, two hosts within the margin): the faster host\'s orphan sweep between the slower host\'s confirmation and its check after confirm does not take the session: the sign-in is served and the session kept; controls: an unread orphan is still swept at its widened bound', async () => {
  // Host F: the same table, its clock 8 s ahead of host S (4 s ahead of the database: within the margin).
  const fClock = () => Date.now() + F_AHEAD_MS;
  const hostF = createPgSessionStore({ pool, table: TABLE, now: fClock, unusedMs: UNUSED_MS });
  const sweeps = [];
  let armed = false;
  const between = async (sql) => {
    // Right after host S's confirmation committed (pending_until cleared) and before S reads the session again.
    if (!armed || !/^UPDATE \S+ SET pending_until = NULL /.test(sql)) return;
    armed = false;
    sweeps.push(await hostF.purgeExpired());
  };
  const storeS = createPgSessionStore({ pool: hostSPool(between), table: TABLE, unusedMs: UNUSED_MS });
  const host = await startHost(hostApp(storeS), 0);
  hosts.push(host);
  const origin = `http://127.0.0.1:${host.port}`;
  // Both hosts are within the margin of the database clock: S by its own E4 check, F by construction (read here).
  const health = await fetch(`${origin}/healthz`);
  assert.equal(health.status, 200, 'host S: ready (its clock proven within the margin)');
  assert.equal((await health.json()).status, 'ok');
  const dbNow = await storeS.now();
  assert.ok(Math.abs(fClock() - dbNow) <= MARGIN_MS - 500, `host F: within the margin of the database clock (${fClock() - dbNow} ms)`);
  assert.ok(Math.abs(Date.now() - dbNow) <= MARGIN_MS - 500, `host S: within the margin of the database clock (${Date.now() - dbNow} ms)`);
  assert.ok(fClock() - Date.now() > DELIVERY_MS + UNUSED_MS, 'and F is ahead of S by more than the delivery lifetime plus unusedMs');

  armed = true;
  const page = await send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token('skew-1')}` } });
  assert.equal(sweeps.length, 1, 'host F swept between the confirmation and the check after confirm');
  assert.equal(page.status, 200, `the sign-in is served: ${page.text.slice(0, 160)}`);
  assert.deepEqual(sweeps, [0], 'and its sweep took nothing');
  const cookie = sessionCookieOf(page);
  assert.ok(cookie, 'with its session cookie');
  const id = /^__Host-luxel_session=([^;]+)/.exec(cookie)?.[1];
  assert.ok(id && (await has(id)), 'the delivered session is in the store');
  // Control: delivered, its mark is cleared: F's sweep never takes it for being unused, even hours later.
  assert.equal(await hostF.purgeExpired(fClock() + 3 * 3_600_000), 0);
  assert.ok(await has(id), 'kept: only its ordinary expiry or a revocation ends it');
  const again = await send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token('skew-1')}`, Cookie: cookie } });
  assert.equal(again.status, 200, 'and its cookie is served');

  // Control: an orphan opened by S with its margin (confirmed, never read) is still swept by F, at its deadline plus
  // twice the margin plus unusedMs; kept 1 ms before.
  const orphan = newSessionId();
  const deadline = Date.now() + DELIVERY_MS;
  await storeS.rotate(null, { userId: 'kc-orphan' }, { id: orphan, pendingUntil: deadline, clockMarginMs: MARGIN_MS });
  assert.equal(await storeS.confirm(orphan), true);
  const bound = deadline + 2 * MARGIN_MS + UNUSED_MS;
  assert.equal(await hostF.purgeExpired(bound - 1), 0);
  assert.ok(await has(orphan), 'kept before the widened bound');
  assert.equal(await hostF.purgeExpired(bound), 1);
  assert.equal(await has(orphan), false, 'swept at it');
  // Control: an open given no margin keeps E6's bound (its deadline plus unusedMs).
  const plain = newSessionId();
  const plainDeadline = Date.now() + DELIVERY_MS;
  await storeS.rotate(null, { userId: 'kc-plain' }, { id: plain, pendingUntil: plainDeadline });
  assert.equal(await storeS.confirm(plain), true);
  assert.equal(await hostF.purgeExpired(plainDeadline + UNUSED_MS - 1), 0);
  assert.equal(await hostF.purgeExpired(plainDeadline + UNUSED_MS), 1);
  await assert.rejects(storeS.rotate(null, { userId: 'kc-x' }, { id: newSessionId(), pendingUntil: Date.now(), clockMarginMs: -1 }), /clock margin/);
});

// E4 x E6 (r2 review, major 1): one delivery cutoff for the sweep and the response gate. The session's deadline (host
// S's clock) is the cutoff: S delivers the session only if the confirmation's answer and its final read are both back
// before it, and no host within the margin sweeps the confirmed, unread row before S's clock has passed it. Here the
// confirmation commits in time but its REPLY reaches S late (held after the commit):
//   1. past the cutoff, no sweep meanwhile: refused (503, no cookie) and the session ended. Before the fix S read the
//      session after the late reply and served it (200 with its cookie): the answer depended on whether F had swept.
//   2. past the cutoff, and F (8 s ahead of S) sweeps the row meanwhile once its clock passes the bound: the same
//      refusal (503, no cookie), never a 401 for a valid sign-in.
//   3. control: a late reply that is still back before the cutoff, with F sweeping at that moment: served (200, cookie),
//      the sweep takes nothing.
test('E4 x E6 (PostgreSQL, two hosts within the margin): a confirmation whose reply comes back after the delivery cutoff is refused (503, no cookie, session ended) whether or not the faster host swept meanwhile; control: a delayed reply before the cutoff is served', async () => {
  const fClock = () => Date.now() + F_AHEAD_MS;
  const hostF = createPgSessionStore({ pool, table: TABLE, now: fClock, unusedMs: UNUSED_MS });
  /** What to do after S's next confirmation committed and before its reply is given back to S. */
  let held = null;
  /** The deadline of S's last provisional open (its clock), read from the INSERT that opened it. */
  let deadline = 0;
  const between = async (sql) => {
    if (/^WITH gone AS \(DELETE FROM \S+ WHERE id_hash = \$7\) INSERT INTO /.test(sql)) deadline = Date.now() + DELIVERY_MS;
    if (!held || !/^UPDATE \S+ SET pending_until = NULL /.test(sql)) return;
    const act = held;
    held = null;
    await act();
  };
  const waitUntil = async (at) => {
    while (Date.now() < at) await new Promise((r) => setTimeout(r, Math.min(50, Math.max(1, at - Date.now()))));
  };
  const storeS = createPgSessionStore({ pool: hostSPool(between), table: TABLE, unusedMs: UNUSED_MS });
  const host = await startHost(hostApp(storeS, 'host-s-cutoff'), 0);
  hosts.push(host);
  const origin = `http://127.0.0.1:${host.port}`;
  const health = await fetch(`${origin}/healthz`);
  assert.equal(health.status, 200, 'host S: ready (its clock proven within the margin)');
  await health.text();
  const dbNow = await storeS.now();
  assert.ok(Math.abs(fClock() - dbNow) <= MARGIN_MS - 500, `host F: within the margin of the database clock (${fClock() - dbNow} ms)`);
  assert.ok(Math.abs(Date.now() - dbNow) <= MARGIN_MS - 500, `host S: within the margin of the database clock (${Date.now() - dbNow} ms)`);
  const liveOf = async (userId) => (await pool.query(`SELECT count(*)::int AS n FROM ${TABLE} WHERE user_id = $1 AND NOT abandoned`, [userId])).rows[0].n;

  // 1. The reply comes back after the cutoff; nobody swept.
  held = () => waitUntil(deadline + 150);
  const late = await send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token('cutoff-late')}` } });
  assert.equal(held, null, 'the confirmation was held');
  assert.equal(late.status, 503, `refused past the cutoff: ${late.text.slice(0, 160)}`);
  assert.equal(sessionCookieOf(late), undefined, 'no session cookie');
  assert.equal(await liveOf('kc-cutoff-late'), 0, 'the session was ended (no live row of its user)');

  // 2. The same, and F sweeps while the reply is held, once F's clock has passed the bound (S's deadline plus twice
  // the margin plus unusedMs, F 8 s ahead of S: S's deadline plus 3 s).
  const sweeps = [];
  held = async () => {
    await waitUntil(deadline + 2 * MARGIN_MS + UNUSED_MS - F_AHEAD_MS + 100);
    sweeps.push(await hostF.purgeExpired());
  };
  const swept = await send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token('cutoff-swept')}` } });
  assert.deepEqual(sweeps, [1], 'F swept the confirmed, unread row while the reply was held');
  assert.equal(swept.status, 503, `refused past the cutoff, not a 401: ${swept.text.slice(0, 160)}`);
  assert.equal(sessionCookieOf(swept), undefined, 'no session cookie');
  assert.equal(await liveOf('kc-cutoff-swept'), 0);

  // 3. Control: the reply is delayed but back before the cutoff, and F sweeps right then: served, nothing swept.
  held = async () => {
    await waitUntil(deadline - 500);
    sweeps.push(await hostF.purgeExpired());
  };
  const served = await send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token('cutoff-in-time')}` } });
  assert.deepEqual(sweeps, [1, 0], 'control: F swept before the cutoff and took nothing');
  assert.equal(served.status, 200, `control: served: ${served.text.slice(0, 160)}`);
  assert.ok(sessionCookieOf(served), 'control: with its session cookie');
  assert.equal(await liveOf('kc-cutoff-in-time'), 1, 'control: the delivered session is live');
});
