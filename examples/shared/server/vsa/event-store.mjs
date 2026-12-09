// The lab's EventStore for Luxel handlers written with defineEvent (@luxel-framework/server; ADR-018/019,
// Sprint 7 ADR-024). It keeps the store contract the framework relies on, with the same tables and
// rules as the stores every implementation uses (ADR-002):
//   write  one transaction per event: claim (user, event id) in the view's idempotency table (a
//          concurrent duplicate waits on the unique index, then reads the stored result); run the
//          framework's work on the same client (it locks the resources the event changes, compares
//          their version with the one the person saw, and runs the handler, whose business UPDATE
//          moves the row's own version, as the baselines' does); store the result with the key;
//          COMMIT. Any error: ROLLBACK.
//   read   runs the work on the pool, without a transaction (Sprint 11: a read EVENT's handler on a
//          pool whose transactions are READ ONLY, ADR-050). Sprint 7: a load reads its state and
//          its version in ONE statement (ctx.snapshot), so they come from one snapshot, in as many
//          round trips as the baselines' read. `{ snapshot: true }` runs it in a REPEATABLE READ
//          transaction instead (kept for loads that cannot be one statement, and measured, ADR-024).
// Views without an idempotency table of their own share `luxel_event_idempotency` (scoped by view),
// whose keys expire after LUXEL_IDEMPOTENCY_TTL_S seconds (default one day): an expired key is
// claimed again as a new event.
import { timing } from '../timing.mjs';
import { createPool } from '../store/pg-latency.mjs';

const SCHEMA_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

/**
 * Per view: which idempotency table it uses and what to create before the first event.
 * @typedef {{ ensure?: (db: any, userId: string) => Promise<unknown>, idempotencyTable: string, scoped?: boolean }} ViewScope
 */

/** @param {{ connectionString: string, schema?: string, poolSize?: number, views: Record<string, ViewScope>, ready?: () => Promise<unknown>, ttlSeconds?: number }} options */
export function createPgEventStore({ connectionString, schema = 'public', poolSize = 10, views, ready, ttlSeconds = Number(process.env.LUXEL_IDEMPOTENCY_TTL_S ?? 86_400) }) {
  if (!SCHEMA_NAME.test(schema)) throw new Error(`invalid schema name: ${schema}`);
  for (const scope of Object.values(views)) if (!/^luxel_[a-z_]+$/.test(scope.idempotencyTable)) throw new Error(`invalid table ${scope.idempotencyTable}`);
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1) throw new Error('LUXEL_IDEMPOTENCY_TTL_S must be a positive integer');
  /** @type {Promise<import('pg').Pool> | null} */
  let pooled = null;
  const pool = () =>
    (pooled ??= (async () => {
      const { default: pg } = await import('pg');
      const p = createPool(pg, { connectionString, max: poolSize, options: `-c search_path=${schema}` });
      p.on('error', (error) => console.error('postgres pool (events):', error.message));
      // The business stores create (migrate) the tables this store uses. Sprint 8 (several nodes,
      // S8-2): under an advisory lock, so nodes reaching a fresh schema at the same time do not race
      // their CREATE ... IF NOT EXISTS (PostgreSQL refuses concurrent creations of one type).
      const lock = await p.connect();
      try {
        await lock.query('SELECT pg_advisory_lock(823010)');
        await ready?.(p);
        // P4 (ADR-068 decision 19): the version each lock scope's last write without `lock` was applied at.
        await p.query('CREATE TABLE IF NOT EXISTS luxel_scope_applied (scope text PRIMARY KEY, version bigint NOT NULL)');
      } finally {
        await lock.query('SELECT pg_advisory_unlock(823010)').catch(() => {});
        lock.release();
      }
      return p;
    })());
  // Sprint 11 (ADR-050): the handlers of read events run on connections whose every transaction is
  // READ ONLY (default_transaction_read_only): a write through `tx` fails with an error and changes
  // nothing, at no extra round trip.
  /** @type {Promise<import('pg').Pool> | null} */
  let readPooled = null;
  const readPool = () =>
    (readPooled ??= (async () => {
      await pool();
      const { default: pg } = await import('pg');
      const p = createPool(pg, { connectionString, max: poolSize, options: `-c search_path=${schema} -c default_transaction_read_only=on` });
      p.on('error', (error) => console.error('postgres pool (reads):', error.message));
      return p;
    })());
  const scopeOf = (viewId) => {
    const scope = views[viewId];
    if (!scope) throw new Error(`event store: no scope for view ${viewId}`);
    return scope;
  };

  return {
    /** @param {{ viewId: string, userId: string }} scope @param {(db: any) => Promise<any>} work @param {{ snapshot?: boolean, readOnly?: boolean }} [options] */
    read({ viewId, userId }, work, options = {}) {
      return timing().span('query', async () => {
        const view = scopeOf(viewId);
        const db = await pool();
        await view.ensure?.(db, userId);
        if (!options.snapshot) return work(options.readOnly ? await readPool() : db);
        const client = await db.connect();
        try {
          await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
          const value = await work(client);
          await client.query('COMMIT');
          return value;
        } catch (error) {
          await client.query('ROLLBACK').catch(() => {});
          throw error;
        } finally {
          client.release();
        }
      });
    },

    /** ADR-067: `options.beforeCommit` is called as the last statement before COMMIT (after the stored result). */
    callsBeforeCommit: true,

    shared: true,
    rollsBackOnThrow: true,

    /** @param {{ viewId: string, userId: string, eventId: string, requestHash: string }} scope @param {(tx: any) => Promise<any>} work @param {{ beforeCommit?: (tx: any) => Promise<void> }} [options] */
    write: (scope, work, options) => writeEvent(scope, work, options),

    lockScopes: ['view', 'user'],

    /**
     * P4 (ADR-068): a lock on the scope a view declares, until the write's transaction ends: a second write waits here
     * for the first's COMMIT, then reads the version it left. Two int4 keys: 823020 one user of a view, 823021 a view.
     */
    async lockScope(tx, scope) {
      const [space, key] = scope.kind === 'view' ? [823021, scope.viewId] : scope.kind === 'user' ? [823020, `${scope.viewId}|${scope.userId}`] : [];
      if (space === undefined) throw new Error('lockScope: unknown scope kind');
      // Fail closed: the check after the lock is fresh only under READ COMMITTED, read in the statement that locks.
      const { rows } = await tx.query("SELECT current_setting('transaction_isolation') AS iso, CASE WHEN current_setting('transaction_isolation') = 'read committed' THEN pg_advisory_xact_lock($1, hashtext($2)) END", [space, key]);
      if (rows[0].iso !== 'read committed') throw new Error(`lockScope: the write transaction is ${rows[0].iso}; the version check needs READ COMMITTED`);
    },

    /** P4 (ADR-068 decisions 18, 26): a load run for a write's version, in a READ ONLY savepoint always rolled back to. */
    async discardEffects(tx, work) {
      await tx.query('SAVEPOINT luxel_check; SET TRANSACTION READ ONLY');
      try {
        return await work(tx);
      } finally {
        await tx.query('ROLLBACK TO SAVEPOINT luxel_check');
        await tx.query('RELEASE SAVEPOINT luxel_check');
      }
    },

    /** P4 (ADR-068 decision 19): the version the scope's last write without `lock` was applied at, read or recorded. */
    async appliedVersion(tx, scope, version) {
      const key = JSON.stringify([scope.kind, scope.viewId, scope.kind === 'user' ? scope.userId : null]);
      if (version !== undefined) return void (await tx.query('INSERT INTO luxel_scope_applied (scope, version) VALUES ($1, $2) ON CONFLICT (scope) DO UPDATE SET version = EXCLUDED.version', [key, version]));
      const { rows } = await tx.query('SELECT version FROM luxel_scope_applied WHERE scope = $1', [key]);
      return rows.length ? Number(rows[0].version) : undefined;
    },

    async close() {
      if (readPooled) await (await readPooled).end();
      if (pooled) await (await pooled).end();
    },
  };

  /** @param {{ viewId: string, userId: string, eventId: string, requestHash: string }} scope @param {(tx: any) => Promise<any>} work @param {{ beforeCommit?: (tx: any) => Promise<void> }} [options] */
  async function writeEvent({ viewId, userId, eventId, requestHash }, work, options = {}) {
    const view = scopeOf(viewId);
    const table = view.idempotencyTable;
    // A scoped table carries the view as the first part of its key.
    const where = view.scoped ? 'scope = $3 AND user_id = $1 AND idempotency_key = $2' : 'user_id = $1 AND idempotency_key = $2';
    const keyParams = view.scoped ? [userId, eventId, viewId] : [userId, eventId];
    const client = await (await pool()).connect();
    try {
      await view.ensure?.(client, userId);
      // P4 (ADR-068): READ COMMITTED, explicitly: the check after the scope lock reads what the previous write left.
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      // An expired key (scoped tables only) is claimed again as a new event.
      if (view.scoped) await client.query(`DELETE FROM ${table} WHERE ${where} AND created_at < now() - make_interval(secs => $4)`, [...keyParams, ttlSeconds]);
      const claimed = view.scoped
        ? await client.query(`INSERT INTO ${table} (user_id, idempotency_key, scope, request_hash) VALUES ($1, $2, $3, $4) ON CONFLICT (scope, user_id, idempotency_key) DO NOTHING RETURNING 1`, [...keyParams, requestHash])
        : await client.query(`INSERT INTO ${table} (user_id, idempotency_key, request_hash) VALUES ($1, $2, $3) ON CONFLICT (user_id, idempotency_key) DO NOTHING RETURNING 1`, [...keyParams, requestHash]);
      if (claimed.rowCount === 0) {
        const { rows } = await client.query(`SELECT request_hash, result FROM ${table} WHERE ${where}`, keyParams);
        await client.query('ROLLBACK');
        if (rows[0].request_hash !== requestHash) return { kind: 'mismatch' };
        return { kind: 'done', result: rows[0].result, replayed: true };
      }
      const result = await work(client);
      await client.query(`UPDATE ${table} SET result = $${keyParams.length + 1} WHERE ${where}`, [...keyParams, JSON.stringify(result)]);
      // ADR-067: the caller's last check, after every write of this store and immediately before COMMIT (a throw rolls
      // back). The baselines pass none, so their behaviour is unchanged.
      if (options.beforeCommit) await options.beforeCommit(client);
      await client.query('COMMIT');
      return { kind: 'done', result, replayed: false };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
}
