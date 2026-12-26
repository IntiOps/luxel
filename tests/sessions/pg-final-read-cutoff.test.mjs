// 0.2.0-beta.1, gate item B3 (GAPS row "S13.5, E4 x E6 review r3"; ADR-065 §13 bounds table), on a real PostgreSQL:
// The response gate's final read of a sealed session is a plain SELECT. Another connection's SELECT ... FOR UPDATE
// blocks the subsequent unseal. PostgreSQL cancels the unseal with statement_timeout, so it answers false and
// luxel-host answers the generic 503 with no cookie within the bounded undo (the cutoff plus the clock margin).
// The seal makes the session unusable for every reader at the 503. When the lock is released, the undo's abandon
// lands and the session becomes a tombstone.
// Controls: no lock, and a lock released before the cutoff, deliver the session (200 with its cookie). Store level:
// resolve given `timeoutMs` on a locked row is cancelled at that bound; without it, it waits for the lock (unchanged).
//
// Needs a PostgreSQL: DATABASE_URL (default: the lab's, 127.0.0.1:54329). The run uses tables of its own, dropped at
// the end.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { hashSessionId, newSessionId, startHost, watchSessionStore } from '@luxel-framework/gateway';
import { createPgSessionStore } from '@luxel-framework/postgres';
import pg from '../../examples/node_modules/pg/lib/index.js';
import { startStallMeter } from '../helpers/stall-meter.mjs';
import { jwk, makeKeys, send, sessionCookieOf, signJwt, startJwksServer } from '../security/hosts/identity-kit.mjs';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://luxel:luxel_local_dev@127.0.0.1:54329/luxel';
const TABLE = `luxel_session_b3_${randomBytes(4).toString('hex')}`;
const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'packages', 'cli', 'dist', 'src', 'cli.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'screen-app');
const TMP = join(import.meta.dirname, '.tmp-pg-final-read');
const ISS = 'https://sso.example.test/realms/b3-pg';
const keys = makeKeys();
const nowSeconds = () => Math.floor(Date.now() / 1000);
const token = (sub) => signJwt({ alg: 'RS256', typ: 'JWT', kid: 'rsa-1' }, { iss: ISS, sub, aud: 'account', azp: 'luxel-b3', iat: nowSeconds() - 5, exp: nowSeconds() + 3600 }, keys.rsa.privateKey);
const NAV = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** The delivery cutoff (LUXEL_OPEN_DELIVERY_MS) and the clock margin (LUXEL_OPEN_CLOCK_MARGIN_MS) of the host. */
const DELIVERY_MS = 1_500;
const MARGIN_MS = 400;
/** Scheduling slack on top of a bound: this much always, plus what the machine was measured to stall meanwhile. */
const TOLERANCE_MS = 500;
/**
 * The stall of this process and of the database while a bounded operation runs (tests/helpers/stall-meter.mjs).
 * A bound is a property of the product on a machine that runs it; a loaded machine that holds the process or the
 * database back for a second does not make the product late. On an idle machine the measured stall is 0 and each
 * bound below is exactly the fixed one.
 */
let stalls;
let stallProbe;
/** `took` is at most `bound`, plus the fixed slack, plus the stall measured since `mark`. */
function assertWithin(took, bound, mark, what) {
  const stall = stalls.since(mark);
  assert.ok(took <= bound + TOLERANCE_MS + stall, `${what} (${took} ms; bound ${bound} ms, slack ${TOLERANCE_MS} ms, measured stall ${stall} ms)`);
}
/** How long the row lock is held when it is held across the cutoff (well past the cutoff plus the margin). */
const HOLD_MS = DELIVERY_MS + MARGIN_MS + 2_500;

const REGISTRY = Symbol.for('luxel.test.pg-final-read');
const handedOver = [];
globalThis[REGISTRY] = { take: () => handedOver.shift() };
const BINDINGS = `
import { createRateLimiter } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps } from './contacts.mjs';
export const sessionStore = globalThis[Symbol.for('luxel.test.pg-final-read')]?.take();
export const identityPrincipal = (claims) => ({ userId: 'kc-' + claims.sub, roles: ['user'] });
export const rateLimiter = createRateLimiter({ capacity: 100000, refillPerSecond: 100000 });
export const eventStore = createMemoryEventStore();
export const formatMoney = (cents) => String(cents);
export const scopes = { contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids) };
`;

let pool;
let jwks;
let host;
let origin;
const env = {};
/** Run once after the host's next confirmation committed, before its answer is given back (the statement's values). */
let afterConfirm = null;
/** The ids of the sessions the host opened, in order. */
const openedIds = [];
/** When the host's last open was sent to the database (its deadline is DELIVERY_MS after a moment just before). */
let openedAt = 0;
/** The stall meter's mark at that moment. */
let openedMark = null;

/** The host's pool, over a faulty one (see faultyPool below; disarmed unless a test arms it). */
const faultyHost = faultyPool();
/** The host's pool: the test sees each statement after it committed, before its answer goes back. */
const hostPool = () => ({
  connect: () => faultyHost.pool.connect(),
  async query(text, values) {
    const sql = text.replace(/\s+/g, ' ').trim();
    if (/^WITH gone AS \(DELETE FROM \S+ WHERE id_hash = \$7\) INSERT INTO /.test(sql)) {
      openedAt = Date.now();
      openedMark = stalls.mark();
    }
    const result = await faultyHost.pool.query(text, values);
    if (afterConfirm && /^UPDATE \S+ SET pending_until = NULL /.test(sql)) {
      const act = afterConfirm;
      afterConfirm = null;
      await act(values);
    }
    return result;
  },
});

before(async () => {
  for (const key of ['LUXEL_VIEW_KEYS', 'LUXEL_GATEWAY_LOG', 'LUXEL_ENV', 'LUXEL_STREAM', 'LUXEL_OPEN_CLOCK_MARGIN_MS', 'LUXEL_OPEN_DELIVERY_MS', 'LUXEL_OPEN_CONFIRM_MS']) {
    env[key] = process.env[key];
    delete process.env[key];
  }
  process.env.LUXEL_VIEW_KEYS = `pgb3:${Buffer.alloc(32, 34).toString('base64')}`;
  process.env.LUXEL_GATEWAY_LOG = '0';
  process.env.LUXEL_OPEN_DELIVERY_MS = String(DELIVERY_MS);
  process.env.LUXEL_OPEN_CLOCK_MARGIN_MS = String(MARGIN_MS);
  pool = new pg.Pool({ connectionString: DATABASE_URL, max: 8 });
  stallProbe = new pg.Client({ connectionString: DATABASE_URL });
  await stallProbe.connect();
  stalls = startStallMeter({ probe: () => stallProbe.query('SELECT 1') });
  jwks = await startJwksServer([jwk(keys.rsa.publicKey, 'rsa-1')]);
  mkdirSync(TMP, { recursive: true });
  const app = mkdtempSync(join(TMP, 'app-'));
  cpSync(FIXTURE, app, { recursive: true });
  const configTs = join(app, 'luxel.config.ts');
  writeFileSync(configTs, readFileSync(configTs, 'utf8').replace("  home: '/dom/contacts',", `  home: '/dom/contacts',\n  identity: { mode: 'gateway-jwt', issuer: '${ISS}', audience: 'account', authorizedParty: 'luxel-b3', jwksUrl: 'http://127.0.0.1:9/jwks' },`));
  writeFileSync(join(app, 'server', 'bindings.mjs'), BINDINGS);
  const run = spawnSync(process.execPath, [CLI, 'build'], { cwd: app, encoding: 'utf8' });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  const built = JSON.parse(readFileSync(join(app, 'luxel.config.json'), 'utf8'));
  writeFileSync(join(app, 'luxel.config.json'), JSON.stringify({ ...built, identity: { ...built.identity, jwksUrl: jwks.url, jwksMinRefreshSeconds: 1 } }));
  // Watched (the one wrapper luxel-host admits) to learn the id of each session the host opens.
  handedOver.push(watchSessionStore(createPgSessionStore({ pool: hostPool(), table: TABLE }), {
    before(call) {
      if (call.method === 'rotate') openedIds.push(call.args[2]?.id);
    },
  }));
  host = await startHost(join(app, 'luxel.config.json'), 0);
  origin = `http://127.0.0.1:${host.port}`;
  other = createPgSessionStore({ pool, table: TABLE });
  await other.purgeExpired(0);
  const health = await fetch(`${origin}/healthz`);
  assert.equal(health.status, 200, 'the host is ready (its clock proven within the margin of the database)');
  await health.text();
});
after(async () => {
  await stalls?.stop();
  await stallProbe?.end().catch(() => {});
  await host?.close();
  await jwks?.close();
  await pool?.query(`DROP TABLE IF EXISTS ${TABLE}`);
  await pool?.query(`DROP TABLE IF EXISTS ${TABLE}_revocation`);
  await pool?.query(`DROP SEQUENCE IF EXISTS ${TABLE}_rseq`);
  // Fix round 3 (minor): what the run still holds in the database after its teardown (checked at the end).
  const left = (await pool?.query(`SELECT c.relname FROM pg_class c WHERE left(c.relname, ${TABLE.length}) = $1 ORDER BY 1`, [TABLE]))?.rows.map((row) => row.relname);
  await pool?.end();
  delete globalThis[REGISTRY];
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(TMP, { recursive: true, force: true });
  assert.deepEqual(left, [], 'the run leaves no table, index or sequence of its own in the database');
});

/** Another connection takes the session row FOR UPDATE in an open transaction; `release()` rolls it back. */
async function lockRow(idHash) {
  const client = await pool.connect();
  await client.query('BEGIN');
  const { rowCount } = await client.query(`SELECT 1 FROM ${TABLE} WHERE id_hash = $1 FOR UPDATE`, [idHash]);
  let done = false;
  return {
    locked: rowCount === 1,
    async release() {
      if (done) return;
      done = true;
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    },
  };
}
/** Statements on the session table that are running now (waiting for a lock included), by their text. */
const running = async (pattern) => (await pool.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE state = 'active' AND query LIKE $1 AND pid <> pg_backend_pid()`, [pattern])).rows[0].n;
const rowsOf = async (userId) => (await pool.query(`SELECT * FROM ${TABLE} WHERE user_id = $1`, [userId])).rows;
const rowOf = async (idHash) => (await pool.query(`SELECT * FROM ${TABLE} WHERE id_hash = $1`, [idHash])).rows[0];
/** Whether the row becomes a tombstone within `ms` (an abandon that was waiting or held back lands). */
async function becomesTombstone(idHash, ms = 8_000) {
  for (const until = Date.now() + ms; Date.now() < until; await sleep(100)) {
    if ((await rowOf(idHash))?.abandoned === true) return true;
  }
  return false;
}
/**
 * B3 fix round 2: whether ANOTHER node can use the session `id` now. Each read is given 1 s (a read that waits for a
 * lock is 'pending'). `usable` is false only when every reader refuses it: resolve (ordinary and provisional),
 * confirm, and resolveLocked inside a transaction. `other` is made (its schema step run) in `before`: a schema step
 * waits for a transaction that holds a row of the table.
 */
let other;
async function usability(id) {
  const within = (promise) => Promise.race([promise.then((value) => ({ value }), (error) => ({ error: error.message })), sleep(1_000).then(() => 'pending')]);
  const resolved = await within(other.resolve(id));
  const provisional = await within(other.resolve(id, { provisional: true }));
  const confirmed = await within(other.confirm(id));
  const client = await pool.connect();
  let locked;
  try {
    await client.query('BEGIN');
    locked = await within(other.resolveLocked(client, id, { lock: false }));
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
  const seen = { resolve: resolved, provisional, confirm: confirmed, resolveLocked: locked };
  const usable = !(resolved.value === null && provisional.value === null && confirmed.value === false && locked.value === null);
  return { usable, seen };
}

test('B3 (PostgreSQL): a row lock cancels the unseal by the delivery cutoff, so it answers false and the gate sends 503 within the bounded undo, with no cookie; the sealed session stays unusable', async () => {
  let lock = null;
  let idHash = null;
  let releaseTimer;
  let lockWent = false;
  const cancelled = [];
  afterConfirm = async (values) => {
    idHash = values[0];
    lock = await lockRow(idHash);
    // Whatever happens, the lock goes once well past the cutoff plus the margin (an old build waits for it).
    releaseTimer = setTimeout(() => {
      lockWent = true;
      void lock.release();
    }, HOLD_MS);
  };
  faultyHost.state.onError = (sql, error) => {
    if (error.code === '57014') cancelled.push(sql.split(' WHERE ')[0]);
  };
  try {
    const page = await send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token('b3-held')}` } });
    const endAt = Date.now();
    assert.ok(lock?.locked, 'the confirmed row was locked by another connection before the final read');
    assert.equal(page.status, 503, `refused: ${page.text.slice(0, 120)}`);
    assert.equal(sessionCookieOf(page), undefined, 'no session cookie');
    assert.equal(page.headers['set-cookie'], undefined, 'no cookie at all');
    // The order, on no clock: the answer came while the other transaction still held the row. The cutoff ended the
    // wait, not the lock.
    assert.equal(lockWent, false, 'answered while the row was still locked, not when the lock went');
    // The bound: the cutoff, plus the clock margin of the undo (its abandon waits for the same lock), plus slack.
    assertWithin(endAt - openedAt, DELIVERY_MS + MARGIN_MS, openedMark, `answered within the cutoff plus the undo's margin after the open, not when the lock went (${HOLD_MS} ms)`);
    // The final SELECT can read the locked row. PostgreSQL cancels the subsequent unseal, which answers false.
    assert.deepEqual(cancelled, [`UPDATE ${TABLE} SET sealed_until = NULL, unused_until = NULL`], 'PostgreSQL cancelled the unseal statement');
    assert.equal(await running(`UPDATE ${TABLE} SET sealed_until = NULL%`), 0, 'the cancelled unseal is no longer waiting for the lock');
    assert.notEqual((await rowOf(idHash)).sealed_until, null, 'the session was never unsealed');
    // The session is still sealed and past its deadline although the row is locked and the undo's abandon waits for
    // that lock: no reader of any node can use it.
    const atRefusal = await usability(openedIds.at(-1));
    assert.equal(atRefusal.usable, false, `at the 503, with the row still locked, no reader can use the session: ${JSON.stringify(atRefusal.seen)}`);
  } finally {
    faultyHost.state.onError = null;
    clearTimeout(releaseTimer);
    await lock?.release();
  }
  // Once the lock is released: still ended, and the undo's abandon, which waited for the lock, lands (a tombstone).
  const released = await usability(openedIds.at(-1));
  assert.equal(released.usable, false, `still unusable once the lock is released: ${JSON.stringify(released.seen)}`);
  assert.ok(await becomesTombstone(idHash), 'the abandon that waited for the lock landed: a tombstone');
});

test('B3 (PostgreSQL) controls: with no lock, and with a lock released before the cutoff, the final read clears the mark and the session is delivered (200 with its cookie)', async () => {
  const free = await send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token('b3-free')}` } });
  assert.equal(free.status, 200, `served: ${free.text.slice(0, 120)}`);
  const cookie = sessionCookieOf(free);
  assert.ok(cookie, 'with its session cookie');
  const id = /^__Host-luxel_session=([^;]+)/.exec(cookie)?.[1];
  const row = await rowOf(hashSessionId(id));
  assert.ok(row && !row.abandoned && row.pending_until === null && row.unused_until === null, 'the delivered session is confirmed and read (its mark cleared)');
  assert.equal(row.sealed_until, null, 'and unsealed');
  assert.equal((await other.resolve(id))?.principal?.userId, 'kc-b3-free', 'another node resolves the delivered session');

  let lock = null;
  afterConfirm = async (values) => {
    lock = await lockRow(values[0]);
    setTimeout(() => void lock.release(), Math.floor(DELIVERY_MS / 4));
  };
  try {
    const brief = await send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token('b3-brief')}` } });
    assert.ok(lock?.locked, 'the row was locked for a moment');
    assert.equal(brief.status, 200, `served once the lock went, before the cutoff: ${brief.text.slice(0, 120)}`);
    assert.ok(sessionCookieOf(brief), 'with its session cookie');
    const [kept] = await rowsOf('kc-b3-brief');
    assert.ok(kept && !kept.abandoned && kept.unused_until === null, 'the delivered session is live and read');
  } finally {
    await lock?.release();
  }
});

test('B3 (PostgreSQL store): resolve given timeoutMs on a row another transaction holds is cancelled by the database at that bound and holds no connection; without it, the read waits for the lock and then clears the mark (unchanged)', async () => {
  const store = createPgSessionStore({ pool, table: TABLE });
  const id = newSessionId();
  await store.rotate(null, { userId: 'kc-b3-store' }, { id, pendingUntil: Date.now() + 60_000 });
  assert.equal(await store.confirm(id), true);
  const lock = await lockRow(hashSessionId(id));
  // Whatever happens, the lock goes after a while (a store that ignores the bound waits for it).
  const safety = setTimeout(() => void lock.release(), 3_000);
  try {
    assert.ok(lock.locked);
    const start = Date.now();
    const mark = stalls.mark();
    const error = await store.resolve(id, { provisional: true, timeoutMs: 300 }).then(
      () => null,
      (e) => e,
    );
    const took = Date.now() - start;
    assert.equal(error?.code, '57014', `cancelled by statement_timeout (${error?.message})`);
    assert.ok(took >= 250, `not before its bound (${took} ms)`);
    assertWithin(took, 300, mark, 'at its bound');
    assert.equal(await running(`UPDATE ${TABLE} SET unused_until = NULL%`), 0, 'nothing is left waiting for the lock');
    assert.notEqual((await rowOf(hashSessionId(id))).unused_until, null, 'the mark is kept (nothing was applied)');
    await assert.rejects(store.resolve(id, { provisional: true, timeoutMs: 0 }), /invalid timeout/);
    await assert.rejects(store.resolve(id, { provisional: true, timeoutMs: 1.5 }), /invalid timeout/);
    // Control: without a bound the read waits for the lock, then clears the mark.
    const waiting = store.resolve(id, { provisional: true });
    await sleep(300);
    assert.equal(await running(`UPDATE ${TABLE} SET unused_until = NULL%`), 1, 'control: the unbounded read waits for the lock');
    await lock.release();
    assert.ok(await waiting, 'control: and returns the session once the lock is released');
    assert.equal((await rowOf(hashSessionId(id))).unused_until, null, 'control: its mark cleared');
  } finally {
    clearTimeout(safety);
    await lock.release();
  }
});

/*
 * B3 fix round (blind review round 1): the WHOLE bounded read, not only its UPDATE. A pool around the test's real one
 * that can delay the checkout of a connection and LOSE the reply of chosen statements (the statement runs in the
 * database; its answer never reaches the store, the connection stays open), and that records what is sent on each
 * checked-out connection and how it is released (`release(error)` destroys a node-postgres connection).
 */
function faultyPool() {
  const state = { armed: false, delayMs: 0, stallMs: 0, lose: null, onLost: null, onError: null, sent: [], releases: [] };
  const lost = (text) => state.armed && state.lose?.(text.replace(/\s+/g, ' ').trim());
  /** Fix round 3: while `stallMs` is set, every statement and every checkout of this pool is held back that long. */
  const stalled = async () => {
    if (state.armed && state.stallMs > 0) await sleep(state.stallMs);
  };
  const run = (target, text, values) => {
    let answer = values === undefined ? target.query(text) : target.query(text, values);
    const onError = state.onError;
    if (onError) {
      answer = answer.catch((error) => {
        onError(text, error);
        throw error;
      });
    }
    if (!lost(text)) return answer;
    answer.catch(() => {});
    state.onLost?.(answer, text);
    return new Promise(() => {});
  };
  return {
    state,
    pool: {
      async query(text, values) {
        await stalled();
        return run(pool, text, values);
      },
      async connect() {
        await stalled();
        const client = await pool.connect();
        if (state.armed && state.delayMs > 0) await sleep(state.delayMs);
        const armed = state.armed;
        return {
          query: (text, values) => {
            if (armed) state.sent.push({ at: Date.now(), sql: text.replace(/\s+/g, ' ').trim() });
            return run(client, text, values);
          },
          release: (error) => {
            if (armed) state.releases.push({ at: Date.now(), destroyed: Boolean(error) });
            client.release(error);
          },
        };
      },
    },
  };
}
/** A confirmed session with its unused mark, on a store over `faulty` (warmed: its schema step already ran). */
async function markedSession(faulty, userId) {
  const store = createPgSessionStore({ pool: faulty.pool, table: TABLE });
  await store.purgeExpired(0);
  const id = newSessionId();
  await store.rotate(null, { userId }, { id, pendingUntil: Date.now() + 60_000 });
  assert.equal(await store.confirm(id), true);
  assert.notEqual((await rowOf(hashSessionId(id))).unused_until, null, 'the confirmed session carries its unused mark');
  return { store, id };
}
/** The outcome of `promise` if it settles within `ms`, else 'pending'. */
const settledWithin = (promise, ms) =>
  Promise.race([promise.then((value) => ({ value }), (error) => ({ error })), sleep(ms).then(() => 'pending')]);
const BUDGET_MS = 300;

test('B3 fix round, blocker 1 (PostgreSQL store): a checkout handed over after the budget sends nothing on that connection (no UPDATE after the cutoff, the mark kept), returns it to the pool, and the read is refused at the budget', async () => {
  const faulty = faultyPool();
  const { store, id } = await markedSession(faulty, 'kc-b3-checkout');
  Object.assign(faulty.state, { armed: true, delayMs: BUDGET_MS + 400 });
  const start = Date.now();
  const mark = stalls.mark();
  const outcome = await settledWithin(store.resolve(id, { provisional: true, timeoutMs: BUDGET_MS }), BUDGET_MS + 2_000);
  const took = Date.now() - start;
  assert.ok(outcome !== 'pending' && outcome.error, `the read is refused (${outcome === 'pending' ? 'still pending' : outcome.error ? outcome.error.message : 'it answered with the session'})`);
  assertWithin(took, BUDGET_MS, mark, 'at its budget');
  await sleep(BUDGET_MS + 700 - (Date.now() - start));
  faulty.state.armed = false;
  assert.deepEqual(faulty.state.sent.map((s) => s.sql.slice(0, 40)), [], 'nothing was sent on the connection handed over after the budget');
  assert.notEqual((await rowOf(hashSessionId(id))).unused_until, null, 'the unused mark was not cleared after the cutoff');
  assert.deepEqual(faulty.state.releases.map((r) => r.destroyed), [false], 'the late connection went back to the pool, unused');
});

test('B3 fix round, blocker 2 (PostgreSQL store): a lost reply to the final read\'s first SELECT does not pin its pooled connection: the read is refused at the budget and that connection is destroyed; the mark is kept', async () => {
  const faulty = faultyPool();
  const { store, id } = await markedSession(faulty, 'kc-b3-lost-select');
  Object.assign(faulty.state, { armed: true, lose: (sql) => sql.startsWith(`SELECT * FROM ${TABLE} WHERE id_hash = $1`) });
  const start = Date.now();
  const mark = stalls.mark();
  const outcome = await settledWithin(store.resolve(id, { provisional: true, timeoutMs: BUDGET_MS }), BUDGET_MS + 2_000);
  const took = Date.now() - start;
  faulty.state.armed = false;
  assert.ok(outcome !== 'pending', 'the read settled (it did not wait for the lost reply)');
  assert.ok(outcome.error, 'refused');
  assertWithin(took, BUDGET_MS, mark, 'at its budget');
  assert.deepEqual(faulty.state.releases.map((r) => r.destroyed), [true], 'the connection that lost the reply was destroyed, not returned to the pool');
  assert.notEqual((await rowOf(hashSessionId(id))).unused_until, null, 'the mark is kept');
});

test('B3 fix round (PostgreSQL store): an UPDATE applied whose reply is lost is never committed: the read is refused at the budget, the connection destroyed, the transaction rolled back (the mark kept, the row lock freed)', async () => {
  const faulty = faultyPool();
  const { store, id } = await markedSession(faulty, 'kc-b3-lost-update');
  Object.assign(faulty.state, { armed: true, lose: (sql) => sql.startsWith(`UPDATE ${TABLE} SET unused_until = NULL`) });
  const start = Date.now();
  const mark = stalls.mark();
  const outcome = await settledWithin(store.resolve(id, { provisional: true, timeoutMs: BUDGET_MS }), BUDGET_MS + 2_000);
  const took = Date.now() - start;
  faulty.state.armed = false;
  assert.ok(outcome !== 'pending' && outcome.error, 'refused, not left waiting for the lost reply');
  assertWithin(took, BUDGET_MS, mark, 'at its budget');
  assert.deepEqual(faulty.state.releases.map((r) => r.destroyed), [true], 'the connection was destroyed');
  // The database rolls the uncommitted transaction back once the connection is gone: the row is free and still marked.
  let free = false;
  for (let i = 0; i < 40 && !free; i += 1) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      free = (await client.query(`SELECT 1 FROM ${TABLE} WHERE id_hash = $1 FOR UPDATE NOWAIT`, [hashSessionId(id)])).rowCount === 1;
    } catch {
      free = false;
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
    if (!free) await sleep(50);
  }
  assert.ok(free, 'the row lock the lost UPDATE took was freed');
  assert.notEqual((await rowOf(hashSessionId(id))).unused_until, null, 'the lost UPDATE was not committed (the mark kept)');
});

test('B3 fix round (luxel-host on PostgreSQL): a lost reply to the final read is the 503 by the cutoff, with no cookie; the connection it was on is destroyed and the session ended', async () => {
  const before = faultyHost.state.releases.length;
  afterConfirm = async () => {
    // Disarmed once the reply is lost: the connection the undo's abandon checks out afterwards is not this one.
    Object.assign(faultyHost.state, { armed: true, lose: (sql) => sql.startsWith(`SELECT * FROM ${TABLE} WHERE id_hash = $1`), onLost: () => Object.assign(faultyHost.state, { armed: false }) });
  };
  try {
    const page = await send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token('b3-lost')}` } });
    const endAt = Date.now();
    faultyHost.state.armed = false;
    assert.equal(page.status, 503, `refused: ${page.text.slice(0, 120)}`);
    assert.equal(page.headers['set-cookie'], undefined, 'no cookie at all');
    assertWithin(endAt - openedAt, DELIVERY_MS, openedMark, 'by the cutoff after the open');
    assert.deepEqual(faultyHost.state.releases.slice(before).map((r) => r.destroyed), [true], 'the connection of the lost reply was destroyed');
    assert.deepEqual(await rowsOf('kc-b3-lost'), [], 'the session was ended (abandoned: no row of the user)');
  } finally {
    faultyHost.state.armed = false;
    faultyHost.state.onLost = null;
    afterConfirm = null;
  }
});

/*
 * B3 fix round 2 (blind review round 2). 1: a final read whose COMMIT PostgreSQL applies but whose reply misses the
 * cutoff must leave nothing behind. 2: at the 503 the session is already unusable for every reader of every node,
 * also while another transaction holds its row. As of fix round 3 both hold by the seal (ADR-065 §26): the final
 * read of a sealed session writes nothing, and the session is unsealed only for a response that is delivered; the
 * undo's abandon waits for the row lock again (it must not overtake an event transaction).
 */
test('B3 fix round 2, blocker 1 (luxel-host on PostgreSQL): a final read whose COMMIT is applied but whose reply is lost, the row then locked by another transaction: 503 by the cutoff, no cookie, and at the 503 the session is unusable for every reader (the late commit cleared its mark, and that yields nothing)', async () => {
  let lock = null;
  let idHash = null;
  let releaseTimer;
  let lostCommit = false;
  afterConfirm = async (values) => {
    idHash = values[0];
    Object.assign(faultyHost.state, {
      armed: true,
      // The final read's COMMIT (the first one after the confirmation): forwarded, applied, its reply withheld.
      lose: (sql) => {
        if (lostCommit || sql !== 'COMMIT') return false;
        lostCommit = true;
        return true;
      },
      onLost: async (answer) => {
        await answer.catch(() => {});
        lock = await lockRow(idHash);
        releaseTimer = setTimeout(() => void lock.release(), HOLD_MS);
      },
    });
  };
  try {
    const page = await send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token('b3-lost-commit')}` } });
    const endAt = Date.now();
    faultyHost.state.armed = false;
    const id = openedIds.at(-1);
    assert.ok(lostCommit && lock?.locked, 'the final read\'s COMMIT was applied, its reply lost, and the row then locked');
    assert.equal(page.status, 503, `refused: ${page.text.slice(0, 120)}`);
    assert.equal(page.headers['set-cookie'], undefined, 'no cookie at all');
    assertWithin(endAt - openedAt, DELIVERY_MS + MARGIN_MS, openedMark, "by the cutoff plus the undo's margin after the open");
    const kept = await rowOf(idHash);
    assert.ok(kept.unused_until !== null && kept.sealed_until !== null, 'the timed-out read\'s COMMIT had nothing to apply: the final read of a sealed session changes nothing (its mark and its seal are kept)');
    const now = await usability(id);
    assert.equal(now.usable, false, `at the 503, with the row still locked, no reader can use the session: ${JSON.stringify(now.seen)}`);
  } finally {
    faultyHost.state.armed = false;
    faultyHost.state.onLost = null;
    afterConfirm = null;
    clearTimeout(releaseTimer);
    await lock?.release();
  }
  const later = await usability(openedIds.at(-1));
  assert.equal(later.usable, false, `and once the lock is gone, still nobody: ${JSON.stringify(later.seen)}`);
});

test('B3 fix round 2, blocker 2, as of fix round 3 (PostgreSQL store): a sealed session is unusable for every other reader from its open, confirmed or not, also while another transaction holds its row and its abandon waits for that lock; the abandon lands once the lock goes; controls: an abandon of a free row writes the tombstone, and an open under an abandoned id is refused', async () => {
  const store = createPgSessionStore({ pool, table: TABLE });
  const id = newSessionId();
  await store.rotate(null, { userId: 'kc-b3-abandon-held' }, { id, pendingUntil: Date.now() + 60_000, sealed: true });
  assert.equal(await store.confirm(id), true);
  const ordinary = async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      return { resolve: await other.resolve(id), resolveLocked: await other.resolveLocked(client, id, { lock: false }) };
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
  };
  assert.deepEqual(await ordinary(), { resolve: null, resolveLocked: null }, 'confirmed and sealed: no session for any other reader');
  assert.ok(await store.resolve(id, { provisional: true }), 'control: the request that opened it reads it');
  const lock = await lockRow(hashSessionId(id));
  const safety = setTimeout(() => void lock.release(), 4_000);
  try {
    assert.ok(lock.locked);
    const closing = store.abandon(id);
    assert.equal(await settledWithin(closing, 1_000), 'pending', 'the abandon waits for the transaction that holds the row (it never overtakes it)');
    assert.deepEqual(await ordinary(), { resolve: null, resolveLocked: null }, 'unusable meanwhile, the row still locked and no tombstone written');
    await lock.release();
    const acknowledged = await settledWithin(closing, 3_000);
    assert.ok(acknowledged !== 'pending' && !acknowledged.error, 'acknowledged once the lock went');
  } finally {
    clearTimeout(safety);
    await lock.release();
  }
  const later = await usability(id);
  assert.equal(later.usable, false, `ended for every reader after the abandon: ${JSON.stringify(later.seen)}`);
  assert.equal(await store.unseal(id), false, 'and an unseal that comes after the abandon unseals nothing');
  assert.equal((await rowOf(hashSessionId(id))).abandoned, true, 'the row is a tombstone');

  // Control: no lock: the tombstone is written as before (S1m).
  const free = newSessionId();
  await store.rotate(null, { userId: 'kc-b3-abandon-free' }, { id: free, pendingUntil: Date.now() + 60_000 });
  assert.equal(await store.confirm(free), true);
  await store.abandon(free);
  const tomb = await rowOf(hashSessionId(free));
  assert.ok(tomb?.abandoned === true && tomb.user_id === null, 'control: the row is a tombstone');
  assert.equal((await usability(free)).usable, false, 'control: unusable');
  // Control: an open under an abandoned id that had not landed yet is refused (S1m, unchanged).
  const early = newSessionId();
  await store.abandon(early);
  await assert.rejects(store.rotate(null, { userId: 'kc-b3-abandon-early' }, { id: early }), /already open or was abandoned/);
});

/*
 * B3 fix round 3 (blind review round 3). Blocker: the refusal must not depend on the undo reaching the database. A
 * final read whose COMMIT reply is lost, and then an undo whose abandon cannot get a connection before its bound (the
 * deadline plus the clock margin): the 503 is written with the abandon still on its way, and the session must be
 * unusable for every reader of every node all the same. Major: an abandon is acknowledged only after an event
 * transaction that already checked the session inside its transaction (resolveLocked, FOR SHARE) has ended (ADR-065
 * §21); it never overtakes that event.
 */
test('B3 fix round 3, blocker (luxel-host on PostgreSQL): the final read\'s COMMIT reply is lost and the undo\'s abandon cannot reach the database before its bound: 503 with no cookie, and at the 503 the session is unusable for every reader although no abandon has landed; it stays so when the abandon lands', async () => {
  /** Every statement and checkout of the host's pool is held back this long once the reply is lost: past the undo's bound. */
  const STALL_MS = DELIVERY_MS + MARGIN_MS + 2_000;
  let idHash = null;
  let lostCommit = false;
  afterConfirm = async (values) => {
    idHash = values[0];
    Object.assign(faultyHost.state, {
      armed: true,
      // The final read's COMMIT (the first one after the confirmation): forwarded, applied, its reply withheld.
      lose: (sql) => {
        if (lostCommit || sql !== 'COMMIT') return false;
        lostCommit = true;
        return true;
      },
      onLost: async (answer) => {
        await answer.catch(() => {});
        faultyHost.state.stallMs = STALL_MS;
      },
    });
  };
  try {
    const page = await send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token('b3-undo-stalled')}` } });
    const endAt = Date.now();
    const id = openedIds.at(-1);
    assert.ok(lostCommit && faultyHost.state.stallMs === STALL_MS, 'the final read\'s COMMIT was applied, its reply lost, and the host\'s pool then held back');
    assert.equal(page.status, 503, `refused: ${page.text.slice(0, 120)}`);
    assert.equal(page.headers['set-cookie'], undefined, 'no cookie at all');
    assertWithin(endAt - openedAt, DELIVERY_MS + MARGIN_MS, openedMark, "by the cutoff plus the undo's margin after the open, not when the abandon got through");
    const row = await rowOf(idHash);
    assert.ok(row && row.abandoned === false && row.pending_until === null, 'at the 503 the undo\'s abandon has not reached the database: the row is the confirmed one, no tombstone');
    const atRefusal = await usability(id);
    assert.equal(atRefusal.usable, false, `at the 503, with no abandon landed, no reader can use the session: ${JSON.stringify(atRefusal.seen)}`);
  } finally {
    Object.assign(faultyHost.state, { armed: false, stallMs: 0, onLost: null });
    afterConfirm = null;
  }
  // The abandon that was held back lands later (it is not cancelled): the row becomes a tombstone, and nothing changes for a reader.
  assert.ok(await becomesTombstone(idHash), 'the held-back abandon landed afterwards: a tombstone');
  const later = await usability(openedIds.at(-1));
  assert.equal(later.usable, false, `still unusable: ${JSON.stringify(later.seen)}`);
});

test('B3 fix round 3, major (PostgreSQL store): an abandon is acknowledged only after an event transaction that already checked the session inside its transaction (resolveLocked, FOR SHARE) has ended; then the session is gone for the next event', async () => {
  const store = createPgSessionStore({ pool, table: TABLE });
  const id = newSessionId();
  await store.rotate(null, { userId: 'kc-b3-event-order' }, { id });
  const event = await pool.connect();
  let open = false;
  // Whatever happens, the event's transaction ends after a while (an abandon that waits for it is not left waiting).
  const safety = setTimeout(() => void event.query('ROLLBACK').catch(() => {}), 6_000);
  try {
    await event.query('BEGIN');
    open = true;
    assert.ok(await store.resolveLocked(event, id), 'the event checked its session inside its transaction (its row locked FOR SHARE)');
    const closing = store.abandon(id);
    assert.equal(await settledWithin(closing, 1_500), 'pending', 'the abandon is not acknowledged while the event that already checked the session is open');
    await event.query('COMMIT');
    open = false;
    const acknowledged = await settledWithin(closing, 3_000);
    assert.ok(acknowledged !== 'pending' && !acknowledged.error, `acknowledged once the event's transaction ended (${acknowledged === 'pending' ? 'pending' : acknowledged.error?.message ?? 'ok'})`);
    assert.equal((await usability(id)).usable, false, 'and the session is ended for every reader');
    await event.query('BEGIN');
    open = true;
    assert.equal(await store.resolveLocked(event, id), null, 'the next event\'s check in its transaction finds no session');
  } finally {
    clearTimeout(safety);
    if (open) await event.query('ROLLBACK').catch(() => {});
    event.release();
  }
});

/*
 * B3 fix round 3, the seal (ADR-065 §26). A session opened for a request is SEALED: its confirmation does not make it
 * a session for anybody else, and it still ends by itself at its deadline. Only `unseal` does, and luxel-host sends it
 * once the response that delivers the session is decided, never for a request it refuses.
 */
test('B3 fix round 3 (PostgreSQL store): a sealed session becomes an ordinary one only by unseal; past its deadline it is gone for every reader and an unseal answers false; an unseal stopped at its bound by a row lock answers false and unseals nothing; a sealed open needs a deadline', async () => {
  const store = createPgSessionStore({ pool, table: TABLE });
  const id = newSessionId();
  await store.rotate(null, { userId: 'kc-b3-seal' }, { id, pendingUntil: Date.now() + 60_000, sealed: true });
  assert.equal(await store.confirm(id), true);
  assert.equal(await other.resolve(id), null, 'sealed: not resolved by another reader');
  const marked = await rowOf(hashSessionId(id));
  assert.ok(marked.sealed_until !== null && marked.unused_until !== null && marked.pending_until === null);
  assert.ok(await store.resolve(id, { provisional: true, timeoutMs: 500 }), 'the opener\'s final read returns it');
  assert.deepEqual(await rowOf(hashSessionId(id)), marked, 'and changes nothing of the row');
  // An unseal held by a row lock is stopped at its bound: false (known: nothing committed), the seal kept.
  const lock = await lockRow(hashSessionId(id));
  const safety = setTimeout(() => void lock.release(), 3_000);
  try {
    const start = Date.now();
    const mark = stalls.mark();
    assert.equal(await store.unseal(id, { timeoutMs: 300 }), false, 'stopped at its bound: it unsealed nothing');
    assertWithin(Date.now() - start, 300, mark, 'at its bound');
    assert.equal(await running(`UPDATE ${TABLE} SET sealed_until = NULL%`), 0, 'nothing is left waiting for the lock');
  } finally {
    clearTimeout(safety);
    await lock.release();
  }
  assert.notEqual((await rowOf(hashSessionId(id))).sealed_until, null, 'still sealed');
  assert.equal(await other.resolve(id), null);
  await assert.rejects(store.unseal(id, { timeoutMs: 0 }), /invalid timeout/);
  // The unseal: from its commit every reader sees the session; its seal and its unused mark are cleared.
  assert.equal(await store.unseal(id, { timeoutMs: 500 }), true);
  assert.equal((await other.resolve(id))?.principal?.userId, 'kc-b3-seal', 'unsealed: an ordinary session');
  const open = await rowOf(hashSessionId(id));
  assert.ok(open.sealed_until === null && open.unused_until === null);
  assert.equal(await store.unseal(id), true, 'an unseal repeated answers true');

  // Past its deadline a sealed session, though confirmed, is gone for every reader, and cannot be unsealed any more.
  const late = newSessionId();
  await store.rotate(null, { userId: 'kc-b3-seal-late' }, { id: late, pendingUntil: Date.now() + 400, sealed: true });
  assert.equal(await store.confirm(late), true);
  await sleep(500);
  const gone = await usability(late);
  assert.equal(gone.usable, false, `past its deadline: ${JSON.stringify(gone.seen)}`);
  assert.equal(await store.unseal(late), false, 'an unseal past the deadline unseals nothing');
  assert.equal(await store.unseal(late, { timeoutMs: 500 }), false);
  assert.equal(await other.resolve(late), null);
  // An unconfirmed sealed session is not unsealed either.
  const pending = newSessionId();
  await store.rotate(null, { userId: 'kc-b3-seal-pending' }, { id: pending, pendingUntil: Date.now() + 60_000, sealed: true });
  assert.equal(await store.unseal(pending), false, 'never confirmed: nothing to unseal');
  await assert.rejects(store.rotate(null, { userId: 'kc-b3-seal-bad' }, { id: newSessionId(), sealed: true }), /sealed open needs a deadline/);
});

test('B3 fix round 3 (luxel-host on PostgreSQL): the unseal is sent only for a response that is delivered; when its COMMIT reply is lost the response is sent all the same (200 with its cookie) and the session it names is the unsealed one', async () => {
  let commits = 0;
  let lostUnseal = false;
  afterConfirm = async () => {
    Object.assign(faultyHost.state, {
      armed: true,
      // The second COMMIT after the confirmation is the unseal's (the first is the final read's): applied, its reply withheld.
      lose: (sql) => {
        if (sql !== 'COMMIT') return false;
        commits += 1;
        lostUnseal = commits === 2;
        return lostUnseal;
      },
      onLost: null,
    });
  };
  try {
    const page = await send(origin, '/dom/contacts', { headers: { ...NAV, Authorization: `Bearer ${token('b3-unseal-lost')}` } });
    faultyHost.state.armed = false;
    assert.equal(commits, 2, 'the final read and the unseal each committed once');
    assert.equal(page.status, 200, `sent: ${page.text.slice(0, 120)}`);
    const cookie = sessionCookieOf(page);
    assert.ok(cookie, 'with its session cookie');
    const id = /^__Host-luxel_session=([^;]+)/.exec(cookie)?.[1];
    assert.equal(id, openedIds.at(-1));
    assert.equal((await rowOf(hashSessionId(id))).sealed_until, null, 'the unseal was applied');
    assert.equal((await other.resolve(id))?.principal?.userId, 'kc-b3-unseal-lost', 'and the session is an ordinary one');
  } finally {
    faultyHost.state.armed = false;
    afterConfirm = null;
  }
});
