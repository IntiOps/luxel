// Sprint 8, Step 4 (ADR-031): injected data-access latency, the same for every implementation.
//
// LUXEL_DATA_LATENCY_MS=<n> (default 0) delays every READ statement by n ms before it is sent to
// PostgreSQL: a statement whose text starts with SELECT or WITH (locking reads included). It models
// an app whose data sits behind a slower service (the pilot application: FastAPI + PostgreSQL), not an instant
// local database. Writes are not delayed. Every pool of the lab is created through `createPool`,
// so 01, 02, 04, 05 and Luxel pay the same delay per read; an implementation that reads more often
// pays it more often, as it would against a real backend.
//
// The delay happens on the connection (pool.query and checked-out clients alike), so a read inside
// a transaction holds its locks for the delay too, as a remote database would.

const READ = /^\s*(select|with)\b/i;

/** @returns {number} */
export function dataLatencyMs() {
  const raw = process.env.LUXEL_DATA_LATENCY_MS ?? '0';
  const ms = Number(raw);
  if (!Number.isInteger(ms) || ms < 0 || ms > 10_000) throw new Error(`LUXEL_DATA_LATENCY_MS must be an integer in [0, 10000], got "${raw}"`);
  return ms;
}

/** @param {unknown} statement */
const isRead = (statement) => READ.test(typeof statement === 'string' ? statement : String(/** @type {{ text?: unknown }} */ (statement)?.text ?? ''));

/**
 * Wraps a client's query so reads wait `ms` first. Supports the promise and the callback forms
 * (pg's own pool.query uses the callback form).
 * @param {import('pg').PoolClient} client @param {number} ms
 */
function delayReads(client, ms) {
  const query = client.query.bind(client);
  /** @type {any} */ (client).query = (/** @type {any[]} */ ...args) => {
    if (!isRead(args[0])) return query(...args);
    if (typeof args[args.length - 1] === 'function') {
      setTimeout(() => query(...args), ms);
      return undefined;
    }
    return new Promise((resolve) => setTimeout(resolve, ms)).then(() => query(...args));
  };
}

/**
 * A pg.Pool for the lab, with the injected read latency (none when it is 0).
 * @param {typeof import('pg')} pg
 * @param {import('pg').PoolConfig} config
 * @returns {import('pg').Pool}
 */
export function createPool(pg, config) {
  const pool = new pg.Pool(config);
  const ms = dataLatencyMs();
  if (ms > 0) pool.on('connect', (client) => delayReads(client, ms));
  return pool;
}
