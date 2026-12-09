// Sprint 8 (several nodes, ADR-035): dynamic surfaces in PostgreSQL. The node that produces a
// surface keeps its checked proposal, route, manifest, contract view and zones here, with the
// sessions it belongs to. Other nodes verify the projection against their own contract.
import { createPool } from './store/pg-latency.mjs';

const SCHEMA_NAME = /^[a-z_][a-z0-9_]{0,62}$/;
const MIGRATION = `
CREATE TABLE IF NOT EXISTS luxel_surfaces (
  view_id       text PRIMARY KEY,
  url           text NOT NULL,
  body          text NOT NULL,
  surface_id    text,
  proposal      text,
  contract_view text NOT NULL,
  zones         jsonb NOT NULL,
  owners        text[] NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE luxel_surfaces ADD COLUMN IF NOT EXISTS surface_id text;
ALTER TABLE luxel_surfaces ADD COLUMN IF NOT EXISTS proposal text;`;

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
      `INSERT INTO luxel_surfaces (view_id, surface_id, proposal, url, body, contract_view, zones, owners)
       VALUES ($1, $2, $3, $4, $5, $6, $7, ARRAY[$8])
       ON CONFLICT (view_id) DO UPDATE SET surface_id = EXCLUDED.surface_id, url = EXCLUDED.url,
         proposal = EXCLUDED.proposal, body = EXCLUDED.body, contract_view = EXCLUDED.contract_view, zones = EXCLUDED.zones,
         owners = CASE WHEN luxel_surfaces.surface_id = EXCLUDED.surface_id AND luxel_surfaces.url = EXCLUDED.url
                           AND luxel_surfaces.proposal = EXCLUDED.proposal
                           AND luxel_surfaces.contract_view = EXCLUDED.contract_view AND luxel_surfaces.zones = EXCLUDED.zones
                       THEN (SELECT array_agg(DISTINCT o) FROM unnest(luxel_surfaces.owners || EXCLUDED.owners) AS o)
                       ELSE EXCLUDED.owners END`,
      [entry.viewId, entry.surfaceId, entry.proposal, entry.url, entry.body, entry.contractView, JSON.stringify(entry.zones), owner],
    );
  },
  async get(viewId, owner) {
    const { rows } = await (await pool()).query('SELECT surface_id, proposal, url, body, contract_view, zones FROM luxel_surfaces WHERE view_id = $1 AND $2 = ANY(owners)', [viewId, owner]);
    const r = rows[0];
    return r?.surface_id && r.proposal ? { viewId, surfaceId: r.surface_id, proposal: r.proposal, url: r.url, body: r.body, contractView: r.contract_view, zones: r.zones } : null;
  },
};
