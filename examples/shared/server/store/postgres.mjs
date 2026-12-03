// PostgreSQL adapter for the transfer operation (ADR-002). Every implementation
// (01, 02, 04, 05 and the Luxel gateway) charges through this one function, so
// the money rules and their atomicity are identical everywhere.
//
// One transaction per transfer:
//   1. INSERT the (user, idempotency key) row. A concurrent request with the
//      same key blocks on the unique index until the first one commits, then
//      sees the conflict and returns the stored result: exactly one charge.
//   2. SELECT the account FOR UPDATE: transfers of one user are serialized.
//   3. Check the expected stateVersion (if given) and the balance.
//   4. Debit, bump the version, record the movement, store the result. COMMIT.
// Money is integer cents end to end (BIGINT, never floats).

import { timing } from '../timing.mjs';
import { createPool } from './pg-latency.mjs';

const SCHEMA_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

const MIGRATION = `
CREATE TABLE IF NOT EXISTS luxel_accounts (
  user_id       text PRIMARY KEY,
  balance_cents bigint NOT NULL CHECK (balance_cents >= 0),
  version       bigint NOT NULL DEFAULT 0,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS luxel_movements (
  id              bigserial PRIMARY KEY,
  user_id         text NOT NULL REFERENCES luxel_accounts (user_id),
  amount_cents    bigint NOT NULL CHECK (amount_cents > 0),
  recipient       text NOT NULL,
  idempotency_key text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, idempotency_key)
);
CREATE TABLE IF NOT EXISTS luxel_idempotency (
  user_id         text NOT NULL,
  idempotency_key text NOT NULL,
  request_hash    text NOT NULL,
  result          jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, idempotency_key)
);`;

/** @param {bigint | string | number} value */
const toCents = (value) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error('balance outside the safe integer range');
  return n;
};

/**
 * The account's money rules as operations on a transaction (Sprint 6, ADR-019): the store's own
 * transfer() below and the Luxel defineEvent handler (examples/03-luxel/server/events.ts) both run
 * these, so the debit is the same SQL wherever it is called from. The version moves in the debit's
 * own UPDATE for transfer() (bumpVersion), and in the Luxel event store after its handler.
 */
export const accountOps = {
  /** @param {import('pg').PoolClient | import('pg').Pool} db @param {string} userId @param {number} initialBalanceCents */
  ensure: (db, userId, initialBalanceCents) =>
    db.query('INSERT INTO luxel_accounts (user_id, balance_cents) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING', [userId, initialBalanceCents]),

  /** Sprint 7: the account's version, locked in the caller's transaction. @param {import('pg').PoolClient} db @param {string} userId */
  async lock(db, userId) {
    const { rows } = await db.query('SELECT version FROM luxel_accounts WHERE user_id = $1 FOR UPDATE', [userId]);
    return toCents(rows[0].version);
  },

  /** @param {import('pg').PoolClient | import('pg').Pool} db @param {string} userId */
  async read(db, userId) {
    const { rows } = await db.query('SELECT balance_cents, version FROM luxel_accounts WHERE user_id = $1', [userId]);
    return { balanceCents: toCents(rows[0].balance_cents), version: toCents(rows[0].version) };
  },

  /**
   * Debits an amount already validated (business.mjs) in the caller's transaction: refuses more
   * than the balance (in the same UPDATE), records the movement. `bumpVersion` moves the version
   * in that UPDATE (transfer() below); the Luxel event store moves it itself after its handler.
   * @param {import('pg').PoolClient} db
   * @param {{ userId: string, amountCents: number, recipient: string, idempotencyKey: string, bumpVersion?: boolean }} input
   * @returns {Promise<{ status: 'ok', transactionId: string, balanceCents: number, version: number } | { status: 'insufficient_funds', balanceCents: number }>}
   */
  async debit(db, { userId, amountCents, recipient, idempotencyKey, bumpVersion = false }) {
    const updated = await db.query(
      `UPDATE luxel_accounts SET balance_cents = balance_cents - $2${bumpVersion ? ', version = version + 1' : ''}, updated_at = now()
       WHERE user_id = $1 AND balance_cents >= $2 RETURNING balance_cents, version`,
      [userId, amountCents],
    );
    if (updated.rowCount === 0) return { status: 'insufficient_funds', balanceCents: (await accountOps.read(db, userId)).balanceCents };
    const movement = await db.query('INSERT INTO luxel_movements (user_id, amount_cents, recipient, idempotency_key) VALUES ($1, $2, $3, $4) RETURNING id', [
      userId,
      amountCents,
      recipient,
      idempotencyKey,
    ]);
    return { status: 'ok', transactionId: `TX-${String(movement.rows[0].id).padStart(8, '0')}`, balanceCents: toCents(updated.rows[0].balance_cents), version: toCents(updated.rows[0].version) };
  },
};

/**
 * @param {{ connectionString: string, schema?: string, initialBalanceCents: number, poolSize?: number }} options
 * @returns {Promise<import('./store.d.mts').TransferStore>}
 */
export async function createPostgresStore({ connectionString, schema = 'public', initialBalanceCents, poolSize = 20 }) {
  if (!SCHEMA_NAME.test(schema)) throw new Error(`invalid schema name: ${schema}`);
  const { default: pg } = await import('pg');
  // search_path is a startup option, so every pooled connection is born in the schema.
  // BIGINT (int8) arrives as a string; toCents parses it and checks the safe range.
  const pool = createPool(pg, { connectionString, max: poolSize, options: `-c search_path=${schema}` });
  pool.on('error', (error) => console.error('postgres pool:', error.message));

  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
  await pool.query(MIGRATION);

  /** @param {import('pg').PoolClient | import('pg').Pool} db @param {string} userId */
  const ensureAccount = (db, userId) => accountOps.ensure(db, userId, initialBalanceCents);

  return {
    kind: 'postgres',

    getAccount(userId) {
      return timing().span('query', async () => {
        await ensureAccount(pool, userId);
        return accountOps.read(pool, userId);
      });
    },

    async transfer({ userId, recipient, amountCents, idempotencyKey, requestHash, expectedVersion }) {
      const client = await pool.connect();
      try {
        await ensureAccount(client, userId);
        await client.query('BEGIN');
        const claimed = await client.query(
          `INSERT INTO luxel_idempotency (user_id, idempotency_key, request_hash) VALUES ($1, $2, $3)
           ON CONFLICT (user_id, idempotency_key) DO NOTHING RETURNING 1`,
          [userId, idempotencyKey, requestHash],
        );
        if (claimed.rowCount === 0) {
          // The key exists and its transaction has committed (we waited on the index).
          const { rows } = await client.query(
            'SELECT request_hash, result FROM luxel_idempotency WHERE user_id = $1 AND idempotency_key = $2',
            [userId, idempotencyKey],
          );
          await client.query('ROLLBACK');
          if (rows[0].request_hash !== requestHash) return { status: 'idempotency_mismatch' };
          return { ...rows[0].result, replayed: true };
        }

        const { rows } = await client.query('SELECT balance_cents, version FROM luxel_accounts WHERE user_id = $1 FOR UPDATE', [userId]);
        const balanceCents = toCents(rows[0].balance_cents);
        const version = toCents(rows[0].version);

        /** @type {import('./store.d.mts').TransferResult} */
        let result;
        if (expectedVersion !== undefined && expectedVersion !== version) {
          result = { status: 'state_conflict', balanceCents, version };
        } else if (amountCents > balanceCents) {
          result = { status: 'insufficient_funds', balanceCents, version };
        } else {
          // Same statements as before Sprint 6: one UPDATE (balance and version), one INSERT.
          const debit = /** @type {{ transactionId: string, balanceCents: number, version: number }} */ (
            await accountOps.debit(client, { userId, amountCents, recipient, idempotencyKey, bumpVersion: true })
          );
          result = { status: 'ok', transactionId: debit.transactionId, amountCents, recipient, balanceCents: debit.balanceCents, version: debit.version };
        }
        await client.query('UPDATE luxel_idempotency SET result = $3 WHERE user_id = $1 AND idempotency_key = $2', [
          userId,
          idempotencyKey,
          JSON.stringify(result),
        ]);
        await client.query('COMMIT');
        return { ...result, replayed: false };
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },

    async close() {
      await pool.end();
    },
  };
}
