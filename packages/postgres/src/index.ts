// @luxel-framework/postgres (Sprint 9, ADR-039 and ADR-040): optional adapters for luxel-host on several
// nodes. Outside the core and outside @luxel-framework/gateway: an app that runs one node never loads it.
//
//   createPgSessionStore  the SessionStore contract in one table; the id is never stored (its hash
//                         is the key); logout, revocation and expiry are rows deleted or filtered,
//                         so every node refuses a session on its next request. Sprint 13.5: the
//                         principal's identityKey (gateway identity) in its own column.
//   createPgRateLimiter   token buckets in one table, taken with one atomic statement: the limit is
//                         global (3 nodes do not let through 3× the burst).
//   createPgReplayGuard   Sprint 10 (ADR-046): the spent form tokens of static views, one row per
//                         nonce hash until the token expires, claimed with one atomic statement.
//   createPgRevocationList  Sprint 11 (ADR-048): revoked builds; 0.6.0: who revoked (ADR-075 A1.5).
//   createPgContainmentList 0.6.0 (ADR-075): the containment list, its audit and the nodes' confirmations.
//
// Both take a pool with `query(text, values)` (node-postgres' Pool) and create their tables under
// an advisory lock (several nodes may start at once; Sprint 8, S8-2).
import {
  CONTAINMENT_ENTRY_ID,
  CONTAINMENT_MAX_ENTRIES,
  CONTAINMENT_NODE_ID,
  type ContainmentChange,
  type ContainmentEntry,
  type ContainmentList,
  containmentByProblem,
  containmentTargetProblem,
  newContainmentEntryId,
  DEFAULT_LIFETIMES,
  DEFAULT_UNUSED_SESSION_MS,
  hashSessionId,
  isSessionId,
  newSessionId,
  type OpenOptions,
  type RateLimiter,
  type RateLimitResult,
  type ReplayGuard,
  type RevocationList,
  type SessionLifetimes,
  type SessionPrincipal,
  type SessionStore,
  SessionRevokedError,
  sessionRecord,
} from '@luxel-framework/gateway';

export interface PgQueryable {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>;
}
export interface PgPoolLike extends PgQueryable {
  /** node-postgres' checkout: `release(error)` with an error destroys the connection instead of returning it to the pool. */
  connect(): Promise<PgQueryable & { release(error?: Error | boolean): void }>;
}

const TABLE = /^[a-z_][a-z0-9_]{0,62}$/;

async function migrate(pool: PgPoolLike, lock: number, sql: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [lock]);
    await client.query(sql);
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [lock]).catch(() => {});
    client.release();
  }
}

/** B3: how much longer than a bounded read's budget the database lets its transaction sit idle (see withinBudget). */
const IDLE_SLACK_MS = 1_000;
/** B3: independent timeout for the background rollback after a bounded transaction fails. */
const ROLLBACK_TIMEOUT_MS = 1_000;

/** B3: the budget of a bounded read is spent (never leaves the store as anything but this fixed error). */
class BudgetSpent extends Error {
  constructor() {
    super('session store: the read outlived its timeout');
  }
}

/**
 * B3 (0.2.0-beta.1, ADR-065 §13): `work` on a connection of its own, bounded by `timeoutMs` from this call (luxel-host's
 * final read: what is left of the session's delivery time) on every step:
 *   - the pool's readiness and the checkout are awaited within it; a connection handed over after it is returned to
 *     the pool unused;
 *   - each statement from BEGIN through COMMIT is sent only while time is left and awaited within it;
 *     the database bounds each by what is left too (`statement_timeout`, set again right before the row-locking
 *     UPDATE: `beforeUpdate`), and ends the transaction if the client goes quiet past it
 *     (`idle_in_transaction_session_timeout`, with IDLE_SLACK_MS more);
 *   - it all runs in ONE transaction that commits only within the budget: an UPDATE whose answer comes later, or
 *     that runs after a lost reply, is never committed;
 *   - when anything fails or the budget runs out, queue a best-effort ROLLBACK before requesting that the pool
 *     destroy the connection. This protects pools that reuse the connection. The rollback has its own timeout
 *     and the caller gets the failure without waiting for its reply.
 * A spent budget rejects with a fixed error; nothing is waited for after it. `committing` is called right before the
 * COMMIT is sent: a call that fails without it has changed nothing (its transaction was never asked to commit).
 */
async function withinBudget<T>(ready: () => Promise<PgPoolLike>, timeoutMs: number, work: (q: PgQueryable, beforeUpdate: () => Promise<unknown>) => Promise<T>, committing?: () => void): Promise<T> {
  const started = performance.now();
  const left = () => Math.floor(timeoutMs - (performance.now() - started));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const spent = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new BudgetSpent()), timeoutMs);
  });
  spent.catch(() => {});
  const within = <V>(step: Promise<V>): Promise<V> => Promise.race([step, spent]);
  let client: (PgQueryable & { release(error?: Error | boolean): void }) | undefined;
  let committed = false;
  try {
    const pool = await within(ready());
    if (left() <= 0) throw new BudgetSpent();
    const checkout = pool.connect();
    try {
      client = await within(checkout);
    } catch (error) {
      // Handed over after the budget: back to the pool, unused (nothing was sent on it).
      void checkout.then((late) => late.release(), () => {});
      throw error;
    }
    const held = client;
    const q: PgQueryable = {
      query: (text, values) => {
        if (left() <= 0) return Promise.reject(new BudgetSpent());
        return within(values === undefined ? held.query(text) : held.query(text, values));
      },
    };
    // statement_timeout: what is left, minus a small lead (at most 50 ms, a fifth of what is left), so a statement
    // still waiting (a row lock) is cancelled by the database before the client gives up on it, and nothing waits on
    // after the budget. idle_in_transaction_session_timeout: what is left plus IDLE_SLACK_MS, so the client, which
    // closes the connection at the budget, always goes first; the database's bound only matters when the client
    // cannot reach it (then it frees the row lock an UPDATE took). Equal bounds would race, and a FATAL that reaches a
    // closing pooled connection surfaces as the pool's 'error'.
    const bound = () => {
      const ms = Math.max(1, left());
      const statement = Math.max(1, ms - Math.min(50, Math.floor(ms / 5)));
      return q.query(`SELECT set_config('statement_timeout', $1, true), set_config('idle_in_transaction_session_timeout', $2, true)`, [String(statement), String(ms + IDLE_SLACK_MS)]);
    };
    await q.query('BEGIN');
    await bound();
    const result = await work(q, bound);
    if (left() <= 0) throw new BudgetSpent();
    committing?.();
    await q.query('COMMIT');
    committed = true;
    return result;
  } finally {
    if (client && !committed) {
      try {
        // Queue cleanup even when the budget is spent, ahead of any queries on a reused connection.
        const rollback = client.query('ROLLBACK');
        let rollbackTimer: ReturnType<typeof setTimeout> | undefined;
        const rollbackTimeout = new Promise<void>((resolve) => {
          rollbackTimer = setTimeout(resolve, ROLLBACK_TIMEOUT_MS);
          rollbackTimer.unref();
        });
        void Promise.race([rollback, rollbackTimeout]).catch(() => {}).finally(() => clearTimeout(rollbackTimer));
      } catch {
        // A synchronous query failure must not replace the original error.
      }
    }
    clearTimeout(timer);
    if (client) client.release(committed ? undefined : new Error('session store: a bounded read did not complete; its connection is destroyed'));
  }
}

export interface PgSessionStoreOptions {
  pool: PgPoolLike;
  /** Default "luxel_session". */
  table?: string;
  lifetimes?: Partial<SessionLifetimes>;
  now?: () => number;
  /**
   * Sprint 12.6, E6: how long after its delivery deadline (gateway-jwt) purgeExpired deletes a session never read since
   * its confirmation (default DEFAULT_UNUSED_SESSION_MS, 30 minutes).
   */
  unusedMs?: number;
}

/**
 * Ninth owner set (stage S1-A, LUXEL-M002): the stores createPgSessionStore made, each with its own properties as
 * made. luxel-host admits this package's store under gateway-jwt by asking isPgSessionStore, never by the `kind` a
 * store declares (docs/guide/support-matrix.md).
 */
const pgSessionStores = new WeakMap<object, readonly (readonly [string | symbol, unknown])[]>();
/**
 * True when `store` is one createPgSessionStore made, unchanged: not a copy, a proxy or a relabelled object of one,
 * nor one whose properties were replaced, added or removed since (its prototype included).
 */
export function isPgSessionStore(store: unknown): boolean {
  const made = typeof store === 'object' && store !== null ? pgSessionStores.get(store) : undefined;
  if (!made || Object.getPrototypeOf(store) !== Object.prototype) return false;
  const now = Reflect.ownKeys(store as object);
  return now.length === made.length && made.every(([key, value]) => {
    const property = Object.getOwnPropertyDescriptor(store, key);
    return property !== undefined && 'value' in property && Object.is(property.value, value);
  });
}

export function createPgSessionStore(options: PgSessionStoreOptions): SessionStore {
  const table = options.table ?? 'luxel_session';
  if (!TABLE.test(table)) throw new Error('session store: invalid table name');
  // S1k: `<table>_revocation` must fit PostgreSQL's 63-byte identifiers (no silent truncation).
  if (table.length > 52) throw new Error('session store: the table name is at most 52 characters');
  const life = { ...DEFAULT_LIFETIMES, ...options.lifetimes };
  const now = options.now ?? Date.now;
  const unusedMs = options.unusedMs ?? DEFAULT_UNUSED_SESSION_MS;
  if (!Number.isSafeInteger(unusedMs) || unusedMs <= 0) throw new Error('session store: unusedMs must be a positive integer of milliseconds');
  const { pool } = options;
  let ready: Promise<void> | null = null;
  const db = () => {
    if (!ready) ready = migrateSessions();
    return ready.then(() => pool);
  };
  const migrateSessions = () =>
    migrate(
      pool,
      823010,
      `CREATE TABLE IF NOT EXISTS ${table} (
         id_hash      text PRIMARY KEY,
         user_id      text,
         roles        text[],
         display_name text,
         created_at   bigint NOT NULL,
         expires_at   bigint NOT NULL
       );
       -- Sprint 13.5 (ADR-065): the binding of a session to a gateway token's subject (a hash), for
       -- identity.mode "gateway-jwt". Added in place to a table created before it (no row is changed).
       ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS identity_key text;
       CREATE INDEX IF NOT EXISTS ${table}_expiry ON ${table} (expires_at);
       CREATE INDEX IF NOT EXISTS ${table}_user ON ${table} (user_id);
       -- Sprint 13.5 (S1k, ADR-065 §16): each user's revocation counter, raised before and after revokeUser.
       CREATE TABLE IF NOT EXISTS ${table}_revocation (user_id text PRIMARY KEY, epoch bigint NOT NULL);
       -- S1m (ADR-065 §18): counter values from one sequence (never given twice, so a row may be removed and come back
       -- without an open in flight seeing its old value again); when a row was last read or raised (retention); and
       -- tombstones of abandoned ids, kept as rows of the session table so the primary key serializes them with opens.
       CREATE SEQUENCE IF NOT EXISTS ${table}_rseq;
       ALTER TABLE ${table}_revocation ADD COLUMN IF NOT EXISTS touched_at bigint NOT NULL DEFAULT 0;
       ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS abandoned boolean NOT NULL DEFAULT false;
       -- ADR-065 §24 (M-OPEN): a provisional session (opened for a request, its cookie not delivered yet) has its
       -- deadline here and ends by itself at it; NULL once confirmed (and for every row written before the column
       -- existed).
       ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS pending_until bigint;
       -- Sprint 12.6, E6: for a session opened with a delivery deadline, when purgeExpired deletes it if it was not read
       -- since its confirmation by then (the deadline plus unusedMs); NULL from that read on, for a tombstone, and for
       -- every other row (also those written before the column existed: they end at their ordinary expiry).
       ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS unused_until bigint;
       -- 0.2.0-beta.1 (B4, ADR-065 §25): for a provisional session, when purgeExpired may delete it while it is still
       -- unconfirmed: its deadline plus twice the opening host's clock margin. Only read while pending_until is set.
       -- NULL for every row written before the column existed (purgeExpired then waits for unused_until).
       ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS pending_purge_at bigint;
       -- 0.2.0-beta.1 (B3, ADR-065 §26): for a session opened SEALED, its delivery deadline. While it is set, only
       -- the request that opened the session reads it, and only before that time; unseal clears it once the response
       -- that delivers the session is decided. NULL for every other row (also those written before the column existed).
       ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS sealed_until bigint;`,
    ).catch((error) => {
      ready = null;
      throw error;
    });

  const principalOf = (row: Record<string, unknown>): SessionPrincipal | null =>
    row['user_id'] === null
      ? null
      : {
          userId: row['user_id'] as string,
          ...(Array.isArray(row['roles']) ? { roles: row['roles'] as string[] } : {}),
          ...(typeof row['display_name'] === 'string' ? { displayName: row['display_name'] } : {}),
          ...(typeof row['identity_key'] === 'string' ? { identityKey: row['identity_key'] } : {}),
        };

  const open = async (principal: SessionPrincipal | null, replaced?: string, chosen?: OpenOptions) => {
    if (chosen?.id !== undefined && !isSessionId(chosen.id)) throw new Error('session store: an open was given an invalid session id');
    const id = chosen?.id ?? newSessionId();
    const createdAt = now();
    const kept = { principal, createdAt, expiresAt: createdAt + (principal ? life.authenticatedMs : life.anonymousMs) };
    // ADR-065 §24 (M-OPEN): the deadline the host chose for a provisional open (epoch ms), kept with the row.
    if (chosen?.pendingUntil !== undefined && !Number.isSafeInteger(chosen.pendingUntil)) throw new Error('session store: an open was given an invalid deadline');
    const pendingUntil = chosen?.pendingUntil ?? null;
    if (chosen?.clockMarginMs !== undefined && (!Number.isSafeInteger(chosen.clockMarginMs) || chosen.clockMarginMs < 0)) throw new Error('session store: an open was given an invalid clock margin');
    // E6: an open for a request is swept if it was not read since its confirmation by its deadline plus unusedMs.
    // E4 x E6 (Codex r1, finding 2): the deadline is the opening host's clock and the sweep runs with whichever host's
    // clock calls purgeExpired; each is proven within the margin of the database's, so two hosts may differ by twice
    // it. The mark is kept that much longer, so a host up to twice the margin ahead never sweeps a session the opening
    // host has confirmed and is still reading (its check after confirm): the opener keeps unusedMs by its own clock.
    // E4 x E6 (r2 review, major 1): `pendingUntil` is the one delivery cutoff of both sides: luxel-host's response gate
    // delivers the session only if the confirmation's answer and its final read are both back before it (its own
    // clock), and no host within the margin sweeps the row before that host's clock has passed it.
    const unusedUntil = pendingUntil === null ? null : pendingUntil + 2 * (chosen?.clockMarginMs ?? 0) + unusedMs;
    // 0.2.0-beta.1 (B4, ADR-065 §25): the same allowance for a provisional row that is still unconfirmed. The opener
    // confirms only before `pendingUntil` by its own clock (unchanged: a confirmation after it is refused); the sweep
    // takes the unconfirmed row only once the sweeping host's clock has passed this, by when every host proven within
    // the margin (the opener included) has passed `pendingUntil`.
    const pendingPurgeAt = pendingUntil === null ? null : pendingUntil + 2 * (chosen?.clockMarginMs ?? 0);
    // B3 (ADR-065 §26): a sealed open stays unusable for every other reader, and ends by itself at the same deadline,
    // until `unseal`: its confirmation alone does not make it a session anybody else can act with.
    if (chosen?.sealed === true && pendingUntil === null) throw new Error('session store: a sealed open needs a deadline');
    const sealedUntil = chosen?.sealed === true ? pendingUntil : null;
    const p = await db();
    // One statement: the previous session is gone in the same instant the new one exists.
    // S1l (ADR-065 §17): with `revocationEpoch`, the insert happens only if the user's counter row still holds that
    // value. FOR SHARE waits for a revocation in progress (its transaction holds the row) and then re-reads the row:
    // an open and a revocation are serialized, and a refused open inserts nothing.
    const condition = chosen?.revocationEpoch;
    // S1m (ADR-065 §18): an id abandoned before this open landed is a tombstone row: the primary key refuses the insert
    // (and an abandon that comes after turns this row into a tombstone), so the two are serialized.
    const result = await p
      .query(
      `WITH gone AS (DELETE FROM ${table} WHERE id_hash = $7)
       INSERT INTO ${table} (id_hash, user_id, roles, display_name, created_at, expires_at, identity_key, pending_until, unused_until, pending_purge_at, sealed_until)
       SELECT $1, $2, $3, $4, $5, $6, $8, $10::bigint, $11::bigint, $12::bigint, $13::bigint
       WHERE $9::bigint IS NULL OR EXISTS (SELECT 1 FROM ${table}_revocation WHERE user_id = $2 AND epoch = $9::bigint FOR SHARE)`,
      [hashSessionId(id), principal?.userId ?? null, principal?.roles ? [...principal.roles] : null, principal?.displayName ?? null, createdAt, kept.expiresAt, replaced ?? '', principal?.identityKey ?? null, condition ?? null, pendingUntil, unusedUntil, pendingPurgeAt, sealedUntil],
      )
      .catch((error: unknown) => {
        if ((error as { code?: unknown } | null)?.code === '23505') throw new Error('session store: that session id is already open or was abandoned');
        throw error;
      });
    if (condition !== undefined && result.rowCount === 0) throw new SessionRevokedError();
    return sessionRecord(id, kept);
  };

  /**
   * ADR-065 §24 (M-OPEN): what "live" means, in one place ($2 is this host's clock): not expired, not a tombstone,
   * and, for a provisional session, before its deadline. B3 (§26): and, for a sealed one, before its delivery deadline.
   */
  const LIVE = 'expires_at > $2 AND NOT abandoned AND (pending_until IS NULL OR pending_until > $2) AND (sealed_until IS NULL OR sealed_until > $2)';
  /**
   * S1u (ADR-065 §24): what every reader but the request that opened the session sees: live AND confirmed. A
   * provisional row (its deadline still set) is not a session for them. B3 (§26): nor is a sealed row, confirmed or
   * not, whatever the clock says: it becomes one only by `unseal`.
   */
  const CONFIRMED = 'expires_at > $2 AND NOT abandoned AND pending_until IS NULL AND sealed_until IS NULL';

  const store: SessionStore = {
    kind: 'postgres',
    shared: true,
    async resolve(id, options) {
      if (!isSessionId(id)) return null;
      const timeoutMs = options?.timeoutMs;
      if (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)) throw new Error('session store: a read was given an invalid timeout');
      // S1u: `provisional` (the request that opened the session): also a provisional row before its deadline.
      const condition = options?.provisional === true ? LIVE : CONFIRMED;
      // E6: the first read after its confirmation (luxel-host's check before the head of the response that delivers it,
      // or a later request) clears the mark, and the row it returns is the one that UPDATE kept: the clear and the
      // sweep's DELETE are serialized by the row lock, so a row the sweep took is never returned (it is read again:
      // gone, or cleared by another reader). Only a row still marked is updated (and locked): once cleared, a read takes
      // no row lock, so it never waits for an event transaction that holds the row (resolveLocked, FOR SHARE).
      // B3 (§26): a SEALED row is only read (it is `unseal` that clears its mark, with its seal): the final read of
      // luxel-host changes nothing, so a reply of it that is lost leaves nothing behind.
      const read = async (q: PgQueryable, beforeUpdate?: () => Promise<unknown>) => {
        const values = [hashSessionId(id), now()];
        let row = (await q.query(`SELECT * FROM ${table} WHERE id_hash = $1 AND ${condition}`, values)).rows[0];
        const sealed = row !== undefined && row['sealed_until'] !== null && row['sealed_until'] !== undefined;
        if (row && !sealed && row['pending_until'] === null && row['unused_until'] !== null && row['unused_until'] !== undefined) {
          await beforeUpdate?.();
          const cleared = await q.query(`UPDATE ${table} SET unused_until = NULL WHERE id_hash = $1 AND unused_until IS NOT NULL AND ${CONFIRMED} RETURNING *`, values);
          row = cleared.rows[0] ?? (await q.query(`SELECT * FROM ${table} WHERE id_hash = $1 AND ${condition}`, values)).rows[0];
        }
        return row;
      };
      // B3 (0.2.0-beta.1): luxel-host's final read gives what is left of the delivery time (`timeoutMs`): the whole read
      // is bounded by it (withinBudget), checkout and every statement included, and commits only within it.
      const row = timeoutMs === undefined ? await read(await db()) : await withinBudget(db, timeoutMs, read);
      return row ? sessionRecord(id, { principal: principalOf(row), createdAt: Number(row['created_at']), expiresAt: Number(row['expires_at']) }) : null;
    },
    async confirm(id) {
      if (!isSessionId(id)) return false;
      // ADR-065 §24 (M-OPEN): one statement, serialized with abandon (UPDATE) and revokeUser/logout (DELETE) by the
      // row lock. True when the session is live after it (a session confirmed before stays confirmed).
      const result = await (await db()).query(`UPDATE ${table} SET pending_until = NULL WHERE id_hash = $1 AND ${LIVE}`, [hashSessionId(id), now()]);
      return (result.rowCount ?? 0) > 0;
    },
    async unseal(id, options) {
      if (!isSessionId(id)) return false;
      const timeoutMs = options?.timeoutMs;
      if (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)) throw new Error('session store: an unseal was given an invalid timeout');
      // B3 (ADR-065 §26): one statement, serialized with abandon (UPDATE) and revokeUser/logout (DELETE) by the row
      // lock: the seal and the unused mark (E6) of a session that is live and confirmed are cleared; from its commit
      // every reader sees the session. True when the session is live and confirmed after it (also one unsealed before).
      const values = [hashSessionId(id), now()];
      const unseal = async (q: PgQueryable) => ((await q.query(`UPDATE ${table} SET sealed_until = NULL, unused_until = NULL WHERE id_hash = $1 AND pending_until IS NULL AND ${LIVE}`, values)).rowCount ?? 0) > 0;
      if (timeoutMs === undefined) return unseal(await db());
      // Bounded like the final read (withinBudget). A call that fails before its COMMIT was sent has unsealed nothing
      // (false: known); once the COMMIT was sent, a failure is an outcome that is not known (it rejects).
      let asked = false;
      try {
        return await withinBudget(db, timeoutMs, unseal, () => {
          asked = true;
        });
      } catch (error) {
        if (asked) throw error;
        return false;
      }
    },
    async resolveLocked(tx, id, options) {
      if (!isSessionId(id)) return null;
      // S1p (ADR-065 §21): the event's own transaction (a pg client of the same database): the row is locked until it
      // ends, so a DELETE (logout, revokeUser) or the abandon's UPDATE waits for the event's commit, and a lock taken
      // after one of them committed sees the row gone. A transaction object that cannot query fails closed.
      const client = tx as { query?: (text: string, values: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> } | null;
      if (!client || typeof client.query !== 'function') throw new Error('session store: resolveLocked needs the event transaction of a pg client on the same database');
      // S1q (finding 5): `lock: false` for a read event's READ ONLY handle (PostgreSQL refuses FOR SHARE there; nothing
      // commits, so nothing needs the lock).
      const lock = options?.lock === false ? '' : ' FOR SHARE';
      // S1u: never a provisional row (no event acts with a session before it is confirmed).
      const { rows } = await client.query(`SELECT * FROM ${table} WHERE id_hash = $1 AND ${CONFIRMED}${lock}`, [hashSessionId(id), now()]);
      const row = rows[0];
      return row ? sessionRecord(id, { principal: principalOf(row), createdAt: Number(row['created_at']), expiresAt: Number(row['expires_at']) }) : null;
    },
    createAnonymous: (options) => open(null, undefined, options),
    rotate: (previousId, principal, options) => open(principal, previousId && isSessionId(previousId) ? hashSessionId(previousId) : undefined, options),
    async logout(id) {
      if (isSessionId(id)) await (await db()).query(`DELETE FROM ${table} WHERE id_hash = $1`, [hashSessionId(id)]);
    },
    async revocationEpoch(userId) {
      const p = await db();
      // S1l/S1m: the row exists before any conditional open reads it (a revocation always has a row to lock); a new row
      // takes a fresh value of the sequence. Neither statement locks the row, but the INSERT … ON CONFLICT DO NOTHING
      // WAITS for a revocation in progress (its transaction holds the row; the conflict check waits for it to end), and
      // the SELECT then reads the raised value: the read, and the open that follows, come after that revocation. A
      // revocation that begins after the INSERT is not waited for: the plain SELECT reads the committed value, and the
      // open that follows waits for the revocation (FOR SHARE) and is refused by the condition.
      await p.query(`INSERT INTO ${table}_revocation (user_id, epoch, touched_at) VALUES ($1, nextval('${table}_rseq'), $2) ON CONFLICT (user_id) DO NOTHING`, [userId, now()]);
      const { rows } = await p.query(`SELECT epoch FROM ${table}_revocation WHERE user_id = $1`, [userId]);
      // A row removed between the two statements (retention): no value an open could match; it is refused.
      return rows[0] ? Number(rows[0]['epoch']) : -1;
    },
    async abandon(id) {
      if (!isSessionId(id)) return;
      const at = now();
      // S1m (ADR-065 §18): one statement: the session (if its open landed) becomes a tombstone; otherwise a tombstone
      // row is inserted, and the open that lands later conflicts with it. Kept until the longest lifetime has passed:
      // an open landing after that would already be expired (its expiry was set when it was sent).
      await (await db()).query(
        `INSERT INTO ${table} (id_hash, user_id, roles, display_name, created_at, expires_at, identity_key, abandoned) VALUES ($1, NULL, NULL, NULL, $2, $3, NULL, true)
         ON CONFLICT (id_hash) DO UPDATE SET user_id = NULL, roles = NULL, display_name = NULL, identity_key = NULL, expires_at = EXCLUDED.expires_at, unused_until = NULL, abandoned = true, pending_until = NULL`,
        // S1n (ADR-065 §19): the longest lifetime this store gives any session, not only a signed-in one.
        [hashSessionId(id), at, at + Math.max(life.anonymousMs, life.authenticatedMs)],
      );
    },
    async revokeUser(userId) {
      await db();
      // S1l (ADR-065 §17): one transaction. The raise locks the user's counter row until COMMIT; the DELETE (a later
      // statement, so it sees every insert committed before it) ends the user's sessions. A conditional open either
      // committed before the lock (deleted here) or waits for COMMIT and then finds the counter changed (refused).
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO ${table}_revocation (user_id, epoch, touched_at) VALUES ($1, nextval('${table}_rseq'), $2)
           ON CONFLICT (user_id) DO UPDATE SET epoch = nextval('${table}_rseq'), touched_at = EXCLUDED.touched_at`,
          [userId, now()],
        );
        const result = await client.query(`DELETE FROM ${table} WHERE user_id = $1`, [userId]);
        await client.query('COMMIT');
        return result.rowCount ?? 0;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    async now() {
      // Sprint 12.6 (E4): the database's clock, the reference luxel-host compares its own with at start (no table needed).
      const { rows } = await pool.query('SELECT (extract(epoch from clock_timestamp()) * 1000)::float8 AS now');
      return Number(rows[0]?.['now']);
    },
    async purgeExpired(at) {
      const p = await db();
      const cutoff = at ?? now();
      // ADR-065 §24: and the provisional sessions whose confirmation never came (a tombstone has no deadline). E6: and
      // the sessions opened for a request and never read since their confirmation, past their bound (the confirmed
      // orphan).
      // 0.2.0-beta.1 (B4, ADR-065 §25): a provisional row is judged by its purge deadline (its deadline plus twice the
      // opener's margin), never by the deadline itself, which is the opener's confirmation cutoff by the opener's
      // clock: a sweeping host whose clock runs ahead within the margin must not take a row its opener can still
      // confirm. `pending_until IS NOT NULL` keeps a confirmed row out of this clause whoever confirmed it (a host
      // that does not clear pending_purge_at included). A row written before pending_purge_at existed falls back to its
      // unused mark, which 0.2.0-alpha.1 already set to its deadline plus twice the margin plus unusedMs (later, so as
      // safe), and to its deadline only when it has neither.
      const result = await p.query(
        `DELETE FROM ${table} WHERE expires_at <= $1 OR (pending_until IS NOT NULL AND COALESCE(pending_purge_at, unused_until, pending_until) <= $1) OR unused_until <= $1`,
        [cutoff],
      );
      // S1m (ADR-065 §18): counters of users with no session left, untouched for 10 minutes. Safe for the race guarantee:
      // a removed row's value never comes back (the sequence), so an open that read it is refused, never admitted.
      await p.query(`DELETE FROM ${table}_revocation r WHERE r.touched_at <= $1 AND NOT EXISTS (SELECT 1 FROM ${table} s WHERE s.user_id = r.user_id)`, [cutoff - 600_000]);
      return result.rowCount ?? 0;
    },
  };
  pgSessionStores.set(store, Reflect.ownKeys(store).map((key) => [key, Object.getOwnPropertyDescriptor(store, key)?.value] as const));
  return store;
}

export interface PgRateLimiterOptions {
  pool: PgPoolLike;
  capacity: number;
  refillPerSecond: number;
  /** Default "luxel_rate_bucket". */
  table?: string;
}

/**
 * Token buckets shared by every node. One statement per take: the bucket is refilled for the time
 * elapsed, capped at the capacity, and a token is taken only if one is there; the row lock of the
 * upsert serialises concurrent takes of one key across nodes.
 */
export function createPgRateLimiter(options: PgRateLimiterOptions): RateLimiter {
  const table = options.table ?? 'luxel_rate_bucket';
  if (!TABLE.test(table)) throw new Error('rate limiter: invalid table name');
  const { pool, capacity, refillPerSecond } = options;
  if (!(capacity >= 1) || !(refillPerSecond > 0)) throw new Error('rate limiter: capacity >= 1 and refillPerSecond > 0');
  let ready: Promise<void> | null = null;
  const db = () => {
    if (!ready) ready = migrateBuckets();
    return ready.then(() => pool);
  };
  const migrateBuckets = () =>
    migrate(
      pool,
      823013,
      `CREATE TABLE IF NOT EXISTS ${table} (key text PRIMARY KEY, tokens double precision NOT NULL, updated_at bigint NOT NULL, taken boolean NOT NULL);
       CREATE INDEX IF NOT EXISTS ${table}_updated ON ${table} (updated_at);`,
    ).catch((error) => {
      ready = null;
      throw error;
    });
  let lastSweep = 0;
  return {
    kind: 'postgres',
    shared: true,
    async take(key, at = Date.now()): Promise<RateLimitResult> {
      const p = await db();
      const { rows } = await p.query(
        `INSERT INTO ${table} AS b (key, tokens, updated_at, taken) VALUES ($1, $2 - 1, $3, true)
         ON CONFLICT (key) DO UPDATE SET
           tokens = CASE WHEN LEAST($2, b.tokens + GREATEST(0, $3 - b.updated_at) / 1000.0 * $4) >= 1
                         THEN LEAST($2, b.tokens + GREATEST(0, $3 - b.updated_at) / 1000.0 * $4) - 1
                         ELSE LEAST($2, b.tokens + GREATEST(0, $3 - b.updated_at) / 1000.0 * $4) END,
           taken  = LEAST($2, b.tokens + GREATEST(0, $3 - b.updated_at) / 1000.0 * $4) >= 1,
           updated_at = GREATEST(b.updated_at, $3)
         RETURNING tokens, taken`,
        [key, capacity, at, refillPerSecond],
      );
      // Idle buckets are full again after capacity / refill seconds: drop them now and then.
      if (at - lastSweep > 60_000) {
        lastSweep = at;
        void p.query(`DELETE FROM ${table} WHERE updated_at < $1`, [at - (capacity / refillPerSecond) * 2000]).catch(() => {});
      }
      const row = rows[0] as { tokens: number; taken: boolean };
      return row.taken ? { ok: true } : { ok: false, retryAfterMs: Math.ceil(((1 - Number(row.tokens)) / refillPerSecond) * 1000) };
    },
  };
}

export interface PgReplayGuardOptions {
  pool: PgPoolLike;
  /** Default "luxel_replay". */
  table?: string;
}

/**
 * Sprint 10 (ADR-046): spends a key once across every node. One statement per claim: the insert
 * wins, or the existing row is replaced only when it has expired. Expired rows are swept now and
 * then. The key is a hash of the token's nonce, never the token.
 */
export function createPgReplayGuard(options: PgReplayGuardOptions): ReplayGuard {
  const table = options.table ?? 'luxel_replay';
  if (!TABLE.test(table)) throw new Error('replay guard: invalid table name');
  const { pool } = options;
  let ready: Promise<void> | null = null;
  const db = () => {
    if (!ready) {
      ready = migrate(pool, 823014, `CREATE TABLE IF NOT EXISTS ${table} (key text PRIMARY KEY, expires_at bigint NOT NULL); CREATE INDEX IF NOT EXISTS ${table}_expires ON ${table} (expires_at);`).catch((error) => {
        ready = null;
        throw error;
      });
    }
    return ready.then(() => pool);
  };
  let lastSweep = 0;
  return {
    kind: 'postgres',
    shared: true,
    async claim(key, expiresAt, at = Date.now()) {
      const p = await db();
      const { rows } = await p.query(
        `INSERT INTO ${table} AS r (key, expires_at) VALUES ($1, $2)
         ON CONFLICT (key) DO UPDATE SET expires_at = EXCLUDED.expires_at WHERE r.expires_at <= $3
         RETURNING 1 AS claimed`,
        [key, expiresAt, at],
      );
      if (at - lastSweep > 60_000) {
        lastSweep = at;
        void p.query(`DELETE FROM ${table} WHERE expires_at <= $1`, [at]).catch(() => {});
      }
      return rows.length === 1;
    },
  };
}

export interface PgRevocationListOptions {
  pool: PgPoolLike;
  /** Default `luxel_revoked_build`. */
  table?: string;
}

/** The store's own clock, in milliseconds: every time a control list records or compares is this one. */
const STORE_NOW = '(extract(epoch from clock_timestamp()) * 1000)::bigint';

/**
 * Sprint 11 (H-PROVENANCE, ADR-048): revoked builds, shared by every node. A row per digest; rows
 * are never removed by the framework (a revoked build stays revoked).
 *
 * 0.6.0 (ADR-075 A1.5, A2.4): the row also records the store's time, the database role that ran the command
 * (`session_user`) and the operator's label (`unset` when none was given). The columns are added by the table's
 * owner (the host's role creates this table, A2.5); a role that cannot add them still revokes, without the audit.
 */
export function createPgRevocationList(options: PgRevocationListOptions): RevocationList {
  const table = options.table ?? 'luxel_revoked_build';
  if (!TABLE.test(table)) throw new Error('revocation list: invalid table name');
  const { pool } = options;
  let ready: Promise<boolean> | null = null;
  const audited = async (): Promise<boolean> => {
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM pg_attribute WHERE attrelid = to_regclass($1) AND attname IN ('revoked_at_store', 'db_role', 'actor') AND NOT attisdropped", [table]);
    return Number(rows[0]?.['n']) === 3;
  };
  const db = () => {
    if (!ready) {
      ready = migrate(pool, 823015, `CREATE TABLE IF NOT EXISTS ${table} (digest text PRIMARY KEY, revoked_at bigint NOT NULL, revoked_at_store bigint, db_role text, actor text)`)
        .then(async () => {
          if (await audited()) return true;
          // An older table: its owner adds the audit columns. Any other role keeps the list as it was.
          await migrate(pool, 823015, `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS revoked_at_store bigint, ADD COLUMN IF NOT EXISTS db_role text, ADD COLUMN IF NOT EXISTS actor text`).catch(() => {});
          return audited();
        })
        .catch((error) => {
          ready = null;
          throw error;
        });
    }
    return ready;
  };
  return {
    kind: 'postgres',
    shared: true,
    async list() {
      await db();
      const { rows } = await pool.query(`SELECT digest FROM ${table}`);
      return rows.map((r) => String(r['digest']));
    },
    async revoke(digest, by) {
      if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error('a build digest is 64 hex characters');
      const actor = by?.actor ?? 'unset';
      if (!/^[\x20-\x7e]{1,64}$/.test(actor)) throw new Error('an actor label is 1 to 64 printable ASCII characters');
      if (await db()) await pool.query(`INSERT INTO ${table} (digest, revoked_at, revoked_at_store, db_role, actor) VALUES ($1, $2, ${STORE_NOW}, session_user, $3) ON CONFLICT (digest) DO NOTHING`, [digest, Date.now(), actor]);
      else await pool.query(`INSERT INTO ${table} (digest, revoked_at) VALUES ($1, $2) ON CONFLICT (digest) DO NOTHING`, [digest, Date.now()]);
    },
  };
}

/**
 * A3.9: the grammar of an entry id, a view id and an event name, as PostgreSQL patterns for the table's constraints.
 * The same grammar as CONTAINMENT_ENTRY_ID, CONTAINMENT_VIEW and CONTAINMENT_EVENT of @luxel-framework/gateway
 * (a dot is written `[.]`, so the pattern does not depend on how the server reads a backslash); compared under the
 * "C" collation, so `[a-z]` is those 26 letters whatever the database's locale.
 */
const ID_PATTERN = '^c-[0-9a-f]{12}$';
const VIEW_PATTERN = '^[a-z][a-z0-9-]{0,62}$';
const EVENT_PATTERN = '^[a-z][a-z0-9]*([.][a-z][a-z0-9-]*){0,4}$';

export interface PgContainmentListOptions {
  pool: PgPoolLike;
  /** Default `luxel_containment`; the audit is `<table>_log`, the confirmations `<table>_ack`, the sequence `<table>_change`. */
  table?: string;
}

/**
 * 0.6.0 (ADR-075): the containment list, shared by every node. Three tables, none created here by a host:
 * `luxel contain --init` creates them with the operator's role (A1.4), so the host's role does not own them.
 *
 *   <table>        one row per entry; `ended_change` is null until it is released or its expiry is recorded
 *   <table>_log    the audit: one row per change (contain, release, expire); never updated or deleted here
 *   <table>_ack    one row per running node: the last change it applied (the only table a host may write)
 *
 * Every time is the store's clock. A read returns the entries not ended, each with `expired` computed by that clock:
 * a node compares no time. `contain` and `release` write the entry and its audit row in one transaction.
 *
 * Amendment 3 (A3.9): a malformed target cannot be saved. `contain` validates it, and the entries table carries two
 * constraints (`<table>_id`, `<table>_target`): the id's format and, for the levels of this delivery, the target's
 * shape and grammar. A level the constraint does not know passes it (a newer command's row; rule 9).
 */
export function createPgContainmentList(options: PgContainmentListOptions): ContainmentList {
  const table = options.table ?? 'luxel_containment';
  if (!TABLE.test(table) || table.length > 50) throw new Error('containment list: invalid table name');
  const { pool } = options;
  const log = `${table}_log`;
  const ack = `${table}_ack`;
  const sequence = `${table}_change`;
  const targetOf = (level: string, view: unknown, event: unknown): string => (level === 'event' ? `${view ?? ''} ${event ?? ''}` : level === 'view' ? String(view ?? '') : '');
  const num = (value: unknown): number => Number(value);
  const orNull = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));
  /** One transaction on one connection, serialized with the other commands by a transaction-level advisory lock. */
  async function change<T>(work: (q: PgQueryable) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1)', [823075]);
      const out = await work(client);
      await client.query('COMMIT');
      return out;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
  const activeCount = async (q: PgQueryable): Promise<number> => num((await q.query(`SELECT count(*)::int AS n FROM ${table} WHERE ended_change IS NULL AND (expires_at IS NULL OR expires_at > ${STORE_NOW})`)).rows[0]?.['n']);
  /** A1.9: the `expire` row of each entry the store's clock has passed, with the expiry's own time and no actor. */
  async function sweepIn(q: PgQueryable): Promise<ContainmentChange[]> {
    const { rows } = await q.query(`SELECT id, level, view_id, event, expires_at FROM ${table} WHERE ended_change IS NULL AND expires_at IS NOT NULL AND expires_at <= ${STORE_NOW} ORDER BY expires_at, id`);
    const out: ContainmentChange[] = [];
    for (const r of rows) {
      const n = num((await q.query(`SELECT nextval('${sequence}') AS n`)).rows[0]?.['n']);
      await q.query(`UPDATE ${table} SET ended_change = $1 WHERE id = $2`, [n, r['id']]);
      await q.query(`INSERT INTO ${log} (change, entry, action, level, view_id, event, at, expires_at, db_role, actor, ref) VALUES ($1, $2, 'expire', $3, $4, $5, $6, $6, NULL, NULL, NULL)`, [n, r['id'], r['level'], r['view_id'], r['event'], r['expires_at']]);
      out.push({ entry: String(r['id']), action: 'expire', level: String(r['level']), target: targetOf(String(r['level']), r['view_id'], r['event']), change: n, at: num(r['expires_at']), expiresAt: num(r['expires_at']), active: 0 });
    }
    if (!out.length) return out;
    const active = await activeCount(q);
    return out.map((c) => ({ ...c, active }));
  }
  return {
    kind: 'postgres',
    shared: true,
    async read() {
      // One statement per poll: the store's clock, the last change, and the entries not ended.
      const { rows } = await pool.query(
        `SELECT c.now_ms, c.last_change, e.id, e.level, e.view_id, e.event, e.change, e.at, e.expires_at
           FROM (SELECT ${STORE_NOW} AS now_ms, (SELECT COALESCE(max(change), 0) FROM ${log}) AS last_change) c
           LEFT JOIN ${table} e ON e.ended_change IS NULL
          ORDER BY e.change`,
      );
      const last = num(rows[0]?.['last_change'] ?? 0);
      const now = num(rows[0]?.['now_ms'] ?? 0);
      const entries: ContainmentEntry[] = rows
        .filter((r) => r['id'] !== null && r['id'] !== undefined)
        .map((r) => {
          const expiresAt = orNull(r['expires_at']);
          return { id: String(r['id']), level: String(r['level']), view: (r['view_id'] as string | null) ?? null, event: (r['event'] as string | null) ?? null, change: num(r['change']), at: num(r['at']), expiresAt, expired: expiresAt !== null && expiresAt <= now, leftMs: expiresAt === null ? null : expiresAt - now };
        });
      return { change: last, entries };
    },
    async contain(target, by) {
      const problem = containmentTargetProblem(target) ?? containmentByProblem(by);
      if (problem) throw new Error(problem);
      const view = target.view ?? null;
      const event = target.event ?? null;
      return change(async (q) => {
        await sweepIn(q);
        const same = await q.query(`SELECT 1 FROM ${table} WHERE ended_change IS NULL AND level = $1 AND view_id IS NOT DISTINCT FROM $2 AND event IS NOT DISTINCT FROM $3`, [target.level, view, event]);
        if (same.rows.length) return null;
        if ((await activeCount(q)) >= CONTAINMENT_MAX_ENTRIES) throw new Error(`the list holds ${CONTAINMENT_MAX_ENTRIES} active entries: release one first`);
        const id = newContainmentEntryId();
        const { rows } = await q.query(
          `WITH t AS (SELECT ${STORE_NOW} AS at, nextval('${sequence}') AS n),
                e AS (INSERT INTO ${table} (id, level, view_id, event, change, at, expires_at) SELECT $1, $2, $3, $4, t.n, t.at, t.at + $5::bigint FROM t RETURNING change, at, expires_at)
           INSERT INTO ${log} (change, entry, action, level, view_id, event, at, expires_at, db_role, actor, ref)
           SELECT e.change, $1, 'contain', $2, $3, $4, e.at, e.expires_at, session_user, $6, $7 FROM e RETURNING change, at, expires_at`,
          [id, target.level, view, event, target.forMs ?? null, by.actor, by.ref ?? null],
        );
        const row = rows[0] ?? {};
        return { entry: id, action: 'contain' as const, level: target.level, target: targetOf(target.level, view, event), change: num(row['change']), at: num(row['at']), expiresAt: orNull(row['expires_at']), active: await activeCount(q) };
      });
    },
    async release(entry, by) {
      const problem = containmentByProblem(by);
      if (problem) throw new Error(problem);
      if (entry !== 'all' && !CONTAINMENT_ENTRY_ID.test(entry)) throw new Error('an entry id is c- and 12 hex characters');
      return change(async (q) => {
        await sweepIn(q);
        const { rows } = await q.query(`SELECT id, level, view_id, event, expires_at FROM ${table} WHERE ended_change IS NULL AND ($1 = 'all' OR id = $1) ORDER BY change`, [entry]);
        const out: ContainmentChange[] = [];
        for (const r of rows) {
          const done = await q.query(
            `WITH t AS (SELECT ${STORE_NOW} AS at, nextval('${sequence}') AS n),
                  u AS (UPDATE ${table} SET ended_change = t.n FROM t WHERE id = $1 RETURNING t.n AS n, t.at AS at)
             INSERT INTO ${log} (change, entry, action, level, view_id, event, at, expires_at, db_role, actor, ref)
             SELECT u.n, $1, 'release', $2, $3, $4, u.at, $5, session_user, $6, $7 FROM u RETURNING change, at`,
            [r['id'], r['level'], r['view_id'], r['event'], r['expires_at'], by.actor, by.ref ?? null],
          );
          out.push({ entry: String(r['id']), action: 'release', level: String(r['level']), target: targetOf(String(r['level']), r['view_id'], r['event']), change: num(done.rows[0]?.['change']), at: num(done.rows[0]?.['at']), expiresAt: orNull(r['expires_at']), active: 0 });
        }
        if (!out.length) return out;
        const active = await activeCount(q);
        return out.map((c) => ({ ...c, active }));
      });
    },
    /** A3.2: whether the three tables `luxel contain --init` creates exist (asked by a host before its first read). */
    async initialized() {
      const { rows } = await pool.query('SELECT (to_regclass($1) IS NOT NULL AND to_regclass($2) IS NOT NULL AND to_regclass($3) IS NOT NULL) AS ready', [table, log, ack]);
      return rows[0]?.['ready'] === true;
    },
    /**
     * A1.4: true when this connection's role holds INSERT, UPDATE, DELETE or TRUNCATE on the entries or on the audit,
     * owns either, or is a superuser (an owner can grant itself anything).
     */
    async writable() {
      const { rows } = await pool.query(
        `SELECT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)
             OR bool_or(has_table_privilege(current_user, c.oid, 'INSERT') OR has_table_privilege(current_user, c.oid, 'UPDATE')
                     OR has_table_privilege(current_user, c.oid, 'DELETE') OR has_table_privilege(current_user, c.oid, 'TRUNCATE')
                     OR pg_has_role(current_user, c.relowner, 'USAGE')) AS writable,
                count(*)::int AS tables
           FROM pg_class c WHERE c.oid IN (to_regclass($1), to_regclass($2))`,
        [table, log],
      );
      if (num(rows[0]?.['tables']) !== 2) throw new Error('containment list: the tables do not exist (luxel contain --init)');
      return rows[0]?.['writable'] !== false;
    },
    async ack(node) {
      if (!CONTAINMENT_NODE_ID.test(node.node) || !/^[0-9a-f]{12}$/.test(node.build)) throw new Error('containment list: invalid confirmation');
      await pool.query(
        // A3.4: a node stopping in order writes time 0: its row no longer counts as a node seen.
        `INSERT INTO ${ack} (node, build, change, unknown, at) VALUES ($1, $2, $3, $4, CASE WHEN $5::boolean THEN 0 ELSE ${STORE_NOW} END)
         ON CONFLICT (node) DO UPDATE SET build = EXCLUDED.build, change = EXCLUDED.change, unknown = EXCLUDED.unknown, at = EXCLUDED.at`,
        [node.node, node.build, node.change, node.unknown, node.stopped === true],
      );
    },
    async acks() {
      const { rows } = await pool.query(`SELECT node, build, change, unknown, ${STORE_NOW} - at AS age_ms FROM ${ack} ORDER BY node`);
      return rows.map((r) => ({ node: String(r['node']), build: String(r['build']), change: num(r['change']), unknown: num(r['unknown']), ageMs: num(r['age_ms']) }));
    },
    sweep: () =>
      change(async (q) => {
        // Confirmations of nodes that stopped long ago are the operator's to clear (the host cannot delete).
        await q.query(`DELETE FROM ${ack} WHERE at < ${STORE_NOW} - 86400000`);
        return sweepIn(q);
      }),
    async init() {
      await migrate(
        pool,
        823075,
        `CREATE SEQUENCE IF NOT EXISTS ${sequence};
         CREATE TABLE IF NOT EXISTS ${table} (id text PRIMARY KEY, level text NOT NULL, view_id text, event text, change bigint NOT NULL, at bigint NOT NULL, expires_at bigint, ended_change bigint);
         CREATE TABLE IF NOT EXISTS ${log} (change bigint PRIMARY KEY, entry text NOT NULL, action text NOT NULL, level text NOT NULL, view_id text, event text, at bigint NOT NULL, expires_at bigint, db_role text, actor text, ref text);
         CREATE TABLE IF NOT EXISTS ${ack} (node text PRIMARY KEY, build text NOT NULL, change bigint NOT NULL, unknown integer NOT NULL, at bigint NOT NULL);
         ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS ${table}_id, DROP CONSTRAINT IF EXISTS ${table}_target;
         ALTER TABLE ${table}
           ADD CONSTRAINT ${table}_id CHECK (id COLLATE "C" ~ '${ID_PATTERN}'),
           ADD CONSTRAINT ${table}_target CHECK (CASE level
             WHEN 'read-only' THEN view_id IS NULL AND event IS NULL
             WHEN 'view' THEN view_id IS NOT NULL AND view_id COLLATE "C" ~ '${VIEW_PATTERN}' AND event IS NULL
             WHEN 'event' THEN view_id IS NOT NULL AND view_id COLLATE "C" ~ '${VIEW_PATTERN}' AND event IS NOT NULL AND event COLLATE "C" ~ '${EVENT_PATTERN}'
             ELSE true END)`,
      );
      return [`GRANT SELECT ON ${table}, ${log} TO <host_role>`, `GRANT SELECT, INSERT, UPDATE ON ${ack} TO <host_role>`];
    },
    async audit() {
      const { rows } = await pool.query(`SELECT change, entry, action, level, view_id, event, at, expires_at, db_role, actor, ref FROM ${log} ORDER BY change`);
      return rows.map((r) => ({ change: num(r['change']), entry: String(r['entry']), action: String(r['action']), level: String(r['level']), view: (r['view_id'] as string | null) ?? null, event: (r['event'] as string | null) ?? null, at: num(r['at']), expiresAt: orNull(r['expires_at']), role: (r['db_role'] as string | null) ?? null, actor: (r['actor'] as string | null) ?? null, ref: (r['ref'] as string | null) ?? null }));
    },
  };
}
