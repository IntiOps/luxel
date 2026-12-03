// Sprint 8 (several nodes, ADR-035): dynamic surfaces in PostgreSQL. The node that produces a
// surface (after luxel check) keeps its manifest, its contract view and its zones here, with the
// sessions it belongs to; any other node serves its manifest and its events after loading it (the
// host checks the manifest's grammar again). Used with LUXEL_SESSION_STORE=postgres.
import { createPool } from './store/pg-latency.mjs';

const SCHEMA_NAME = /^[a-z_][a-z0-9_]{0,62}$/;
const MIGRATION = `
CREATE TABLE IF NOT EXISTS luxel_surfaces (
  view_id       text PRIMARY KEY,
  url           text NOT NULL,
  body          text NOT NULL,
  contract_view text NOT NULL,
  zones         jsonb NOT NULL,
  owners        text[] NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);`;

/** @type {Promise<import('pg').Pool> | null} */
let pooled = null;
function pool() {
  return (pooled ??= (async () => {
    const schema = process.env.LUXEL_PG_SCHEMA ?? 'public';
    if (!SCHEMA_NAME.test(schema)) throw new Error(`invalid schema name: ${schema}`);
    const { default: pg } = await import('pg');
    const p = createPool(pg, { connectionString: process.env.DATABASE_URL, max: 4, options: `-c search_path=${schema}` });
    p.on('error', (error) => console.error('postgres pool (surfaces):', error.message));
    await p.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    const client = await p.connect();
    try {
      await client.query('SELECT pg_advisory_lock(823011)');
      await client.query(MIGRATION);
    } finally {
      await client.query('SELECT pg_advisory_unlock(823011)').catch(() => {});
      client.release();
    }
    return p;
  })());
}

/** @type {import('@luxel-framework/gateway').SurfaceStore} */
export const surfaceStore = {
  async put(entry, owner) {
    await (await pool()).query(
      `INSERT INTO luxel_surfaces (view_id, url, body, contract_view, zones, owners) VALUES ($1, $2, $3, $4, $5, ARRAY[$6])
       ON CONFLICT (view_id) DO UPDATE SET owners = (SELECT array_agg(DISTINCT o) FROM unnest(luxel_surfaces.owners || ARRAY[$6]) AS o)`,
      [entry.viewId, entry.url, entry.body, entry.contractView, JSON.stringify(entry.zones), owner],
    );
  },
  async get(viewId, owner) {
    const { rows } = await (await pool()).query('SELECT url, body, contract_view, zones FROM luxel_surfaces WHERE view_id = $1 AND $2 = ANY(owners)', [viewId, owner]);
    const r = rows[0];
    return r ? { viewId, url: r.url, body: r.body, contractView: r.contract_view, zones: r.zones } : null;
  },
};
