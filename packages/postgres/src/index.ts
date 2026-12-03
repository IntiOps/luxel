// @luxel-framework/postgres (Sprint 9, ADR-039 and ADR-040): optional adapters for luxel-host on several
// nodes. Outside the core and outside @luxel-framework/gateway: an app that runs one node never loads it.
//
//   createPgSessionStore  the SessionStore contract in one table; the id is never stored (its hash
//                         is the key); logout, revocation and expiry are rows deleted or filtered,
//                         so every node refuses a session on its next request.
//   createPgRateLimiter   token buckets in one table, taken with one atomic statement: the limit is
//                         global (3 nodes do not let through 3× the burst).
//   createPgReplayGuard   Sprint 10 (ADR-046): the spent form tokens of static views, one row per
//                         nonce hash until the token expires, claimed with one atomic statement.
//
// Both take a pool with `query(text, values)` (node-postgres' Pool) and create their tables under
// an advisory lock (several nodes may start at once; Sprint 8, S8-2).
import {
  DEFAULT_LIFETIMES,
  hashSessionId,
  isSessionId,
  newSessionId,
  type RateLimiter,
  type RateLimitResult,
  type ReplayGuard,
  type RevocationList,
  type SessionLifetimes,
  type SessionPrincipal,
  type SessionStore,
  sessionRecord,
} from '@luxel-framework/gateway';

export interface PgQueryable {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>;
}
export interface PgPoolLike extends PgQueryable {
  connect(): Promise<PgQueryable & { release(): void }>;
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

export interface PgSessionStoreOptions {
  pool: PgPoolLike;
  /** Default "luxel_session". */
  table?: string;
  lifetimes?: Partial<SessionLifetimes>;
  now?: () => number;
}

export function createPgSessionStore(options: PgSessionStoreOptions): SessionStore {
  const table = options.table ?? 'luxel_session';
  if (!TABLE.test(table)) throw new Error('session store: invalid table name');
  const life = { ...DEFAULT_LIFETIMES, ...options.lifetimes };
  const now = options.now ?? Date.now;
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
       CREATE INDEX IF NOT EXISTS ${table}_expiry ON ${table} (expires_at);
       CREATE INDEX IF NOT EXISTS ${table}_user ON ${table} (user_id);`,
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
        };

  const open = async (principal: SessionPrincipal | null, replaced?: string) => {
    const id = newSessionId();
    const createdAt = now();
    const kept = { principal, createdAt, expiresAt: createdAt + (principal ? life.authenticatedMs : life.anonymousMs) };
    const p = await db();
    // One statement: the previous session is gone in the same instant the new one exists.
    await p.query(
      `WITH gone AS (DELETE FROM ${table} WHERE id_hash = $7)
       INSERT INTO ${table} (id_hash, user_id, roles, display_name, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6)`,
      [hashSessionId(id), principal?.userId ?? null, principal?.roles ? [...principal.roles] : null, principal?.displayName ?? null, createdAt, kept.expiresAt, replaced ?? ''],
    );
    return sessionRecord(id, kept);
  };

  return {
    kind: 'postgres',
    shared: true,
    async resolve(id) {
      if (!isSessionId(id)) return null;
      const { rows } = await (await db()).query(`SELECT * FROM ${table} WHERE id_hash = $1 AND expires_at > $2`, [hashSessionId(id), now()]);
      const row = rows[0];
      return row ? sessionRecord(id, { principal: principalOf(row), createdAt: Number(row['created_at']), expiresAt: Number(row['expires_at']) }) : null;
    },
    createAnonymous: () => open(null),
    rotate: (previousId, principal) => open(principal, previousId && isSessionId(previousId) ? hashSessionId(previousId) : undefined),
    async logout(id) {
      if (isSessionId(id)) await (await db()).query(`DELETE FROM ${table} WHERE id_hash = $1`, [hashSessionId(id)]);
    },
    async revokeUser(userId) {
      const result = await (await db()).query(`DELETE FROM ${table} WHERE user_id = $1`, [userId]);
      return result.rowCount ?? 0;
    },
    async purgeExpired(at) {
      const result = await (await db()).query(`DELETE FROM ${table} WHERE expires_at <= $1`, [at ?? now()]);
      return result.rowCount ?? 0;
    },
  };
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

/**
 * Sprint 11 (H-PROVENANCE, ADR-048): revoked builds, shared by every node. A row per digest; rows
 * are never removed by the framework (a revoked build stays revoked).
 */
export function createPgRevocationList(options: PgRevocationListOptions): RevocationList {
  const table = options.table ?? 'luxel_revoked_build';
  if (!TABLE.test(table)) throw new Error('revocation list: invalid table name');
  const { pool } = options;
  let ready: Promise<void> | null = null;
  const db = () => {
    if (!ready) {
      ready = migrate(pool, 823015, `CREATE TABLE IF NOT EXISTS ${table} (digest text PRIMARY KEY, revoked_at bigint NOT NULL)`).catch((error) => {
        ready = null;
        throw error;
      });
    }
    return ready.then(() => pool);
  };
  return {
    kind: 'postgres',
    shared: true,
    async list() {
      const { rows } = await (await db()).query(`SELECT digest FROM ${table}`);
      return rows.map((r) => String(r['digest']));
    },
    async revoke(digest) {
      if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error('a build digest is 64 hex characters');
      await (await db()).query(`INSERT INTO ${table} (digest, revoked_at) VALUES ($1, $2) ON CONFLICT (digest) DO NOTHING`, [digest, Date.now()]);
    },
  };
}
