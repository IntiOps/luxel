// App D-mini ("Panel de dispositivos", ADR-005): 30 devices per user with a
// connectivity state and alerts, a server-side selection and one authorized
// action (restart the selected device). Used by examples/03-luxel (Phase 0) and
// by the examples/05-htmx baseline (Sprint 4).
//
// Same rules as the transfer store (ADR-002): every state change runs in ONE
// PostgreSQL transaction that claims the idempotency key, locks the user's
// panel row, checks the expected stateVersion, applies the change and stores
// the result. The client never decides anything: selection and restart are
// both server state.

import { timing } from './timing.mjs';
import { createPool } from './store/pg-latency.mjs';

const SCHEMA_NAME = /^[a-z_][a-z0-9_]{0,62}$/;
export const DEVICE_COUNT = 30;
export const DEVICE_ID = /^d(0[1-9]|[12][0-9]|30)$/;

const SITES = ['Lima Norte', 'Lima Sur', 'Arequipa', 'Cusco', 'Trujillo', 'Piura', 'Iquitos', 'Tacna', 'Puno', 'Chiclayo'];

/** The seed every user starts from: deterministic, so every run sees the same panel. */
export function seedDevices() {
  return Array.from({ length: DEVICE_COUNT }, (_, index) => {
    const n = index + 1;
    const connectivity = n % 7 === 0 ? 'offline' : n % 5 === 0 ? 'degraded' : 'online';
    return {
      deviceId: `d${String(n).padStart(2, '0')}`,
      name: `DEV-${String(n).padStart(2, '0')}`,
      site: SITES[index % SITES.length],
      connectivity,
      alerts: connectivity === 'offline' ? 3 : connectivity === 'degraded' ? 1 : 0,
    };
  });
}

const MIGRATION = `
CREATE TABLE IF NOT EXISTS luxel_device_panels (
  user_id   text PRIMARY KEY,
  selected  text,
  version   bigint NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS luxel_devices (
  user_id      text NOT NULL REFERENCES luxel_device_panels (user_id),
  device_id    text NOT NULL,
  name         text NOT NULL,
  site         text NOT NULL,
  connectivity text NOT NULL CHECK (connectivity IN ('online', 'degraded', 'offline')),
  alerts       integer NOT NULL CHECK (alerts >= 0),
  PRIMARY KEY (user_id, device_id)
);
CREATE TABLE IF NOT EXISTS luxel_device_actions (
  id          bigserial PRIMARY KEY,
  user_id     text NOT NULL,
  device_id   text NOT NULL,
  action      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS luxel_device_idempotency (
  user_id         text NOT NULL,
  idempotency_key text NOT NULL,
  request_hash    text NOT NULL,
  result          jsonb,
  PRIMARY KEY (user_id, idempotency_key)
);`;

/**
 * @typedef {{ deviceId: string, name: string, site: string, connectivity: 'online'|'degraded'|'offline', alerts: number }} Device
 * @typedef {{ selected: string | null, version: number, devices: Device[] }} Panel
 * @typedef {{ kind: 'select', deviceId: string } | { kind: 'restart' }} PanelCommand
 * @typedef {{ status: 'ok', panel: Panel, previousSelected: string | null, changed: string[], actionId?: string }
 *   | { status: 'invalid', message: string, panel: Panel }
 *   | { status: 'state_conflict', version: number }
 *   | { status: 'idempotency_mismatch' }} CommandResult
 */

/**
 * The panel's rules as operations on a transaction (Sprint 6, ADR-019): the store's own apply()
 * below (05-htmx) and the Luxel defineEvent handlers (examples/03-luxel/server/events.ts) run the
 * same SQL. `bumpVersion` moves the version in the same statement (apply()); the Luxel event store
 * moves it itself after its handler.
 */
export const panelOps = {
  /** Creates the user's panel and its 30 devices the first time (idempotent). */
  async ensure(db, userId) {
    const created = await db.query('INSERT INTO luxel_device_panels (user_id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING 1', [userId]);
    if (created.rowCount === 0) return;
    for (const d of seedDevices()) {
      await db.query(
        'INSERT INTO luxel_devices (user_id, device_id, name, site, connectivity, alerts) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING',
        [userId, d.deviceId, d.name, d.site, d.connectivity, d.alerts],
      );
    }
  },

  /** @returns {Promise<Panel>} */
  async read(db, userId, lock = false) {
    const panel = await db.query(`SELECT selected, version FROM luxel_device_panels WHERE user_id = $1${lock ? ' FOR UPDATE' : ''}`, [userId]);
    const devices = await db.query(
      'SELECT device_id, name, site, connectivity, alerts FROM luxel_devices WHERE user_id = $1 ORDER BY device_id',
      [userId],
    );
    return {
      selected: panel.rows[0].selected,
      version: Number(panel.rows[0].version),
      devices: devices.rows.map((r) => ({ deviceId: r.device_id, name: r.name, site: r.site, connectivity: r.connectivity, alerts: r.alerts })),
    };
  },

  /**
   * Sprint 7 (ADR-024): the panel and its devices in ONE statement, so the selection, the devices
   * and the version come from the same snapshot (the Luxel load reads with it; `read` keeps the two
   * statements 05-htmx uses).
   * @returns {Promise<Panel>}
   */
  async snapshot(db, userId) {
    const { rows } = await db.query(
      `SELECT p.selected, p.version,
              coalesce(json_agg(json_build_object('deviceId', d.device_id, 'name', d.name, 'site', d.site, 'connectivity', d.connectivity, 'alerts', d.alerts) ORDER BY d.device_id)
                FILTER (WHERE d.device_id IS NOT NULL), '[]'::json) AS devices
       FROM luxel_device_panels p LEFT JOIN luxel_devices d ON d.user_id = p.user_id
       WHERE p.user_id = $1 GROUP BY p.user_id, p.selected, p.version`,
      [userId],
    );
    return { selected: rows[0].selected, version: Number(rows[0].version), devices: rows[0].devices };
  },

  /** Sprint 7: the panel's version, locked in the caller's transaction. */
  async lock(db, userId) {
    const { rows } = await db.query('SELECT version FROM luxel_device_panels WHERE user_id = $1 FOR UPDATE', [userId]);
    return Number(rows[0].version);
  },

  /** Sprint 7: which of `ids` are devices of the user's panel (object authorization). */
  async owned(db, userId, ids) {
    const { rows } = await db.query('SELECT device_id FROM luxel_devices WHERE user_id = $1 AND device_id = ANY($2::text[])', [userId, ids]);
    return rows.map((r) => r.device_id);
  },

  /**
   * Selects a device of the user's panel (read with `read(db, userId, true)` first).
   * @returns {Promise<{ ok: true, panel: Panel, previousSelected: string | null, changed: string[] } | { ok: false }>}
   */
  async select(db, userId, panel, deviceId, { bumpVersion = false } = {}) {
    if (!panel.devices.some((d) => d.deviceId === deviceId)) return { ok: false };
    const previousSelected = panel.selected;
    await db.query(`UPDATE luxel_device_panels SET selected = $2${bumpVersion ? ', version = version + 1' : ''} WHERE user_id = $1`, [userId, deviceId]);
    const changed = [...new Set([previousSelected, deviceId].filter((id) => id !== null))];
    return { ok: true, panel: await panelOps.read(db, userId), previousSelected, changed };
  },

  /**
   * The authorized action: restarts the selected device, only when it needs it.
   * @returns {Promise<{ ok: true, panel: Panel, changed: string[], actionId: string, device: Device } | { ok: false, message: string }>}
   */
  async restart(db, userId, panel, { bumpVersion = false } = {}) {
    const device = panel.devices.find((d) => d.deviceId === panel.selected);
    if (!device) return { ok: false, message: 'Selecciona un dispositivo antes de reiniciarlo.' };
    if (device.connectivity === 'online') return { ok: false, message: `${device.name} está en línea: no necesita reinicio.` };
    await db.query("UPDATE luxel_devices SET connectivity = 'online', alerts = 0 WHERE user_id = $1 AND device_id = $2", [userId, device.deviceId]);
    const action = await db.query("INSERT INTO luxel_device_actions (user_id, device_id, action) VALUES ($1, $2, 'restart') RETURNING id", [userId, device.deviceId]);
    if (bumpVersion) await db.query('UPDATE luxel_device_panels SET version = version + 1 WHERE user_id = $1', [userId]);
    return { ok: true, panel: await panelOps.read(db, userId), changed: [device.deviceId], actionId: `ACT-${String(action.rows[0].id).padStart(6, '0')}`, device };
  },
};

/** @param {{ connectionString: string, schema?: string, poolSize?: number }} options */
export async function createDeviceStore({ connectionString, schema = 'public', poolSize = 10 }) {
  if (!SCHEMA_NAME.test(schema)) throw new Error(`invalid schema name: ${schema}`);
  const { default: pg } = await import('pg');
  const pool = createPool(pg, { connectionString, max: poolSize, options: `-c search_path=${schema}` });
  pool.on('error', (error) => console.error('postgres pool (devices):', error.message));
  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
  await pool.query(MIGRATION);

  const ensurePanel = panelOps.ensure;
  const readPanel = panelOps.read;

  return {
    /** @param {string} userId */
    getPanel(userId) {
      return timing().span('query', async () => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await ensurePanel(client, userId);
          await client.query('COMMIT');
          return await readPanel(client, userId);
        } catch (error) {
          await client.query('ROLLBACK').catch(() => {});
          throw error;
        } finally {
          client.release();
        }
      });
    },

    /**
     * @param {string} userId
     * @param {{ command: PanelCommand, idempotencyKey: string, expectedVersion?: number }} input
     * @returns {Promise<CommandResult & { replayed: boolean }>}
     */
    async apply(userId, { command, idempotencyKey, expectedVersion }) {
      const requestHash = JSON.stringify(command);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await ensurePanel(client, userId);
        const claimed = await client.query(
          `INSERT INTO luxel_device_idempotency (user_id, idempotency_key, request_hash) VALUES ($1, $2, $3)
           ON CONFLICT (user_id, idempotency_key) DO NOTHING RETURNING 1`,
          [userId, idempotencyKey, requestHash],
        );
        if (claimed.rowCount === 0) {
          const { rows } = await client.query('SELECT request_hash, result FROM luxel_device_idempotency WHERE user_id = $1 AND idempotency_key = $2', [
            userId,
            idempotencyKey,
          ]);
          await client.query('ROLLBACK');
          if (rows[0].request_hash !== requestHash) return { status: 'idempotency_mismatch', replayed: false };
          return { ...rows[0].result, replayed: true };
        }
        const panel = await readPanel(client, userId, true);
        /** @type {CommandResult} */
        let result;
        if (expectedVersion !== undefined && expectedVersion !== panel.version) {
          result = { status: 'state_conflict', version: panel.version };
        } else if (command.kind === 'select') {
          const selected = await panelOps.select(client, userId, panel, command.deviceId, { bumpVersion: true });
          result = selected.ok
            ? { status: 'ok', panel: selected.panel, previousSelected: selected.previousSelected, changed: selected.changed }
            : { status: 'invalid', message: 'Dispositivo desconocido.', panel };
        } else {
          const restarted = await panelOps.restart(client, userId, panel, { bumpVersion: true });
          result = restarted.ok
            ? { status: 'ok', panel: restarted.panel, previousSelected: panel.selected, changed: restarted.changed, actionId: restarted.actionId }
            : { status: 'invalid', message: restarted.message, panel };
        }
        await client.query('UPDATE luxel_device_idempotency SET result = $3 WHERE user_id = $1 AND idempotency_key = $2', [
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

/** One store per process, like getTransferService (null without DATABASE_URL). */
export function getDeviceStore() {
  const g = /** @type {any} */ (globalThis);
  g.__LUXEL_DEVICE_STORE__ ??= process.env.DATABASE_URL
    ? createDeviceStore({
        connectionString: process.env.DATABASE_URL,
        schema: process.env.LUXEL_PG_SCHEMA ?? 'public',
        poolSize: Number(process.env.LUXEL_PG_POOL ?? 10),
      })
    : Promise.resolve(null);
  return g.__LUXEL_DEVICE_STORE__;
}
