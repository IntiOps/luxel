// Sprint 8 lab data for Scenario B (the dashboard) and Scenario C (/transactions): a ledger of
// 10 000 movements per demo user, deterministic, in PostgreSQL (ADR-032). Shared backend code
// (CLAUDE.md lab rules): every implementation reads it through these functions, with the same
// SQL, so they differ only in how they show it.
//
// Rules that live here, never in a browser:
//   - every aggregate (KPIs, the chart's sections and its scale, a page, a count) is computed by
//     PostgreSQL in ONE statement, together with the version of what it shows (ADR-024);
//   - versions are per resource: each movement carries a version from the shared sequence
//     `luxel_resource_version`, so the version of a group of values (the KPIs, the recent movements,
//     the chart) is the highest version of the rows behind it, and a group changed since a version
//     v is one whose version is above v;
//   - Sprint 9 (ADR-043, tombstones): a movement is never deleted or edited in place. Annulling it
//     keeps the row as a tombstone (`voided_version`, and its `version` moves to it); correcting it
//     annuls it and books the corrected movement (`corrects`), as a ledger reverses an entry. Each
//     row keeps the version it was created at, so what a page showed at a version v is exact: the
//     rows created up to v and not annulled by v. Values come from live rows only; a group's version
//     counts its tombstones too (an annulment changes every group the row fed);
//   - sorting and filtering take values from closed lists only (SORTS, CATEGORIES); nothing a
//     request sends becomes SQL or a column name;
//   - money is integer cents.
import { CATEGORIES, DEFAULT_SORT, MAX_QUERY_LENGTH, SPEND_CATEGORIES } from '../ledger/catalog.mjs';
import { createPool } from './store/pg-latency.mjs';

// The closed lists and the texts live in ../ledger/catalog.mjs (no data, safe for a browser bundle);
// re-exported here so callers keep one import.
export { CATEGORIES, DEFAULT_SORT, formatLedgerDate, MAX_QUERY_LENGTH, SORT_LABELS, SPEND_CATEGORIES } from '../ledger/catalog.mjs';

const SCHEMA_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

/** The lab's "today": the data is anchored to a fixed date so every run shows the same values. */
export const LEDGER_TODAY = '2026-11-30';
export const LEDGER_MONTH_START = '2026-11-01';
export const LEDGER_ROWS_PER_USER = 10_000;
export const LEDGER_PAGE_SIZE = 50;
const SEED_USERS = ['usr-1001', 'usr-1002'];

/** Sort keys (closed list, the keys of catalog.mjs SORT_LABELS) → ORDER BY clauses written here, never from a request. */
export const SORTS = {
  'date-desc': 'booked_on DESC, id DESC',
  'date-asc': 'booked_on ASC, id ASC',
  'amount-desc': 'amount_cents DESC, id DESC',
  'amount-asc': 'amount_cents ASC, id ASC',
  description: 'description ASC, id ASC',
};

const MERCHANTS = {
  Alimentación: ['Supermercado Plaza Vea', 'Mercado de Surquillo', 'Panadería El Molino', 'Tottus Express', 'Wong Benavides', 'Minimarket Don Lucho'],
  Transporte: ['Metropolitano', 'Taxi Satelital', 'Grifo Primax', 'Peaje Panamericana', 'Línea 1 Metro', 'Estacionamiento Larcomar'],
  Servicios: ['Luz del Sur', 'Sedapal', 'Movistar Hogar', 'Claro Móvil', 'Netflix', 'Gas Natural Cálidda'],
  Vivienda: ['Alquiler Depto. Miraflores', 'Mantenimiento Edificio', 'Ferretería Maestro', 'Promart Homecenter', 'Seguro de Hogar'],
  Salud: ['Farmacia Inkafarma', 'Clínica San Felipe', 'Laboratorio Roe', 'Óptica Lens', 'Seguro de Salud'],
  Ocio: ['Cineplanet', 'Restaurante Central', 'Librería El Virrey', 'Spotify', 'Teatro Municipal', 'Café Tostado'],
  Educación: ['Universidad del Pacífico', 'Curso de Inglés ICPNA', 'Plataforma Platzi', 'Útiles Tai Loy'],
  Ingresos: ['Planilla Empresa SAC', 'Honorarios Proyecto', 'Devolución de Impuestos', 'Venta en Marketplace'],
};
const CONCEPTS = ['Compra', 'Pago', 'Consumo', 'Cargo', 'Servicio', 'Cuota'];

const MIGRATION = `
CREATE SEQUENCE IF NOT EXISTS luxel_resource_version;
CREATE TABLE IF NOT EXISTS luxel_ledger (
  id           bigserial PRIMARY KEY,
  user_id      text NOT NULL,
  booked_on    date NOT NULL,
  description  text NOT NULL,
  counterparty text NOT NULL,
  category     text NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents <> 0),
  status       text NOT NULL CHECK (status IN ('posted', 'pending')),
  version      bigint NOT NULL DEFAULT nextval('luxel_resource_version')
);
CREATE INDEX IF NOT EXISTS luxel_ledger_user_date ON luxel_ledger (user_id, booked_on DESC, id DESC);
CREATE INDEX IF NOT EXISTS luxel_ledger_user_amount ON luxel_ledger (user_id, amount_cents);
-- Sprint 9 (ADR-043): tombstones and corrections.
ALTER TABLE luxel_ledger ADD COLUMN IF NOT EXISTS created_version bigint;
ALTER TABLE luxel_ledger ADD COLUMN IF NOT EXISTS voided_version bigint;
ALTER TABLE luxel_ledger ADD COLUMN IF NOT EXISTS corrects bigint;
CREATE OR REPLACE FUNCTION luxel_ledger_created() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.created_version := NEW.version; RETURN NEW; END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'luxel_ledger_created' AND tgrelid = 'luxel_ledger'::regclass) THEN
    CREATE TRIGGER luxel_ledger_created BEFORE INSERT ON luxel_ledger FOR EACH ROW EXECUTE FUNCTION luxel_ledger_created();
  END IF;
END $$;
UPDATE luxel_ledger SET created_version = version WHERE created_version IS NULL;
`;

/** A row the page showed at version $n: created up to it and not annulled by it. */
const visibleAt = (n) => `created_version <= $${n} AND (voided_version IS NULL OR voided_version > $${n})`;

/** Deterministic pseudo-random numbers (mulberry32): the same ledger on every run, in every schema. */
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DAY_MS = 86_400_000;
const TODAY_MS = Date.parse(`${LEDGER_TODAY}T00:00:00Z`);
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/** The movements of one user, oldest first (ids follow this order). */
export function seedRows(userIndex) {
  const random = prng(0xae915 + userIndex * 7919);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const rows = [];
  for (let i = 0; i < LEDGER_ROWS_PER_USER; i += 1) {
    // Spread over about two years, oldest first, a few movements per day.
    const daysAgo = Math.floor(((LEDGER_ROWS_PER_USER - 1 - i) / LEDGER_ROWS_PER_USER) * 730);
    const income = random() < 0.06;
    const category = income ? 'Ingresos' : pick(SPEND_CATEGORIES);
    const merchant = pick(MERCHANTS[category]);
    const cents = income ? 50_000 + Math.floor(random() * 450_000) : 500 + Math.floor(random() * (category === 'Vivienda' ? 180_000 : 45_000));
    rows.push({
      bookedOn: isoDay(TODAY_MS - daysAgo * DAY_MS),
      description: income ? `${merchant} · abono` : `${pick(CONCEPTS)} · ${merchant}`,
      counterparty: merchant,
      category,
      amountCents: income ? cents : -cents,
      status: daysAgo <= 2 ? 'pending' : 'posted',
    });
  }
  return rows;
}

/**
 * Creates the table and the seed once (idempotent), under an advisory lock: two processes of one
 * implementation (Astro's bundle and the server) may reach a fresh schema at the same time.
 * @param {import('pg').Pool} pool
 */
export async function ensureLedger(pool) {
  const db = await pool.connect();
  try {
    await db.query('SELECT pg_advisory_lock(823008)');
    await seedOnce(db);
  } finally {
    await db.query('SELECT pg_advisory_unlock(823008)').catch(() => {});
    db.release();
  }
}

/** @param {import('pg').PoolClient} db */
async function seedOnce(db) {
  await db.query(MIGRATION);
  const { rowCount } = await db.query('SELECT 1 FROM luxel_ledger LIMIT 1');
  if (rowCount) return;
  for (const [index, userId] of SEED_USERS.entries()) {
    const rows = seedRows(index);
    await db.query(
      `INSERT INTO luxel_ledger (user_id, booked_on, description, counterparty, category, amount_cents, status)
       SELECT $1, d, ds, cp, c, a, s FROM unnest($2::date[], $3::text[], $4::text[], $5::text[], $6::bigint[], $7::text[]) AS t(d, ds, cp, c, a, s)`,
      [userId, rows.map((r) => r.bookedOn), rows.map((r) => r.description), rows.map((r) => r.counterparty), rows.map((r) => r.category), rows.map((r) => r.amountCents), rows.map((r) => r.status)],
    );
  }
}

const like = (q) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const int = (value) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error('ledger: value outside the safe integer range');
  return n;
};

/**
 * @typedef {{ id: string, bookedOn: string, description: string, counterparty: string, category: string, amountCents: number, status: 'posted' | 'pending' }} Movement
 * @typedef {{ version: number, kpis: { version: number, incomeVersion: number, spendVersion: number, incomeCents: number, spendCents: number, netCents: number, count: number },
 *             recent: { version: number, rows: Movement[], before: string[] },
 *             chart: { version: number, maxCents: number, maxBefore: number, sections: { category: string, cents: number, version: number }[] } }} Dashboard
 * @typedef {{ version: number, total: number, page: number, pages: number, rows: Movement[] }} TransactionsPage
 */

const movement = (r) => ({
  id: `mv-${r.id}`,
  bookedOn: typeof r.booked_on === 'string' ? r.booked_on.slice(0, 10) : isoDay(Date.parse(r.booked_on)),
  description: r.description,
  counterparty: r.counterparty,
  category: r.category,
  amountCents: int(r.amount_cents),
  status: r.status,
  // Sprint 9: the version of the row (a correction or an annulment moves it).
  version: r.version === undefined ? 0 : int(r.version),
});

export const ledgerOps = {
  /**
   * Scenario B: the dashboard of a user, in ONE statement — the month's KPIs, the five most recent
   * movements and the month's spending by category with the chart's scale (its largest section),
   * each with the version of the rows behind it, and the view's version (the highest of the three).
   *
   * `seen` (Sprint 8, a refresh): the version the page holds. The same statement then also says what
   * the page shows at that version — the keys of its five recent movements and each section's amount
   * and the chart's scale — so a refresh can send only what changed. Exact because movements are
   * append-only (never updated or deleted in the lab, as in a ledger): the rows with a version up to
   * `seen` are exactly the rows the page was built from.
   * @param {any} db @param {string} userId @param {{ seen?: number }} [options] @returns {Promise<Dashboard>}
   */
  async dashboard(db, userId, { seen } = {}) {
    const { rows } = await db.query(
      `WITH month AS (
         SELECT amount_cents, category, version, created_version, voided_version, voided_version IS NULL AS live FROM luxel_ledger
         WHERE user_id = $1 AND booked_on >= $2::date AND booked_on <= $3::date
       ), kpi AS (
         SELECT coalesce(sum(amount_cents) FILTER (WHERE live AND amount_cents > 0), 0)::bigint AS income,
                coalesce(-sum(amount_cents) FILTER (WHERE live AND amount_cents < 0), 0)::bigint AS spend,
                coalesce(sum(amount_cents) FILTER (WHERE live), 0)::bigint AS net,
                (count(*) FILTER (WHERE live))::int AS n,
                coalesce(max(version), 0)::bigint AS v,
                coalesce(max(version) FILTER (WHERE amount_cents > 0), 0)::bigint AS v_income,
                coalesce(max(version) FILTER (WHERE amount_cents < 0), 0)::bigint AS v_spend
         FROM month
       ), recent AS (
         SELECT id, to_char(booked_on, 'YYYY-MM-DD') AS booked_on, booked_on AS d, description, counterparty, category, amount_cents, status, version
         FROM luxel_ledger WHERE user_id = $1 AND voided_version IS NULL ORDER BY booked_on DESC, id DESC LIMIT 5
       ), before AS (
         SELECT id FROM luxel_ledger WHERE user_id = $1 AND ${visibleAt(5)} ORDER BY booked_on DESC, id DESC LIMIT 5
       ), sections AS (
         SELECT c.category, c.ord,
                coalesce(-sum(m.amount_cents) FILTER (WHERE m.live AND m.amount_cents < 0), 0)::bigint AS cents,
                coalesce(-sum(m.amount_cents) FILTER (WHERE m.amount_cents < 0 AND m.created_version <= $5 AND (m.voided_version IS NULL OR m.voided_version > $5)), 0)::bigint AS cents_before,
                coalesce(max(m.version) FILTER (WHERE m.amount_cents < 0), 0)::bigint AS v
         FROM unnest($4::text[]) WITH ORDINALITY AS c(category, ord)
         LEFT JOIN month m ON m.category = c.category
         GROUP BY c.category, c.ord
       ), edge AS (SELECT d, id FROM recent ORDER BY d ASC, id ASC LIMIT 1)
       SELECT (SELECT row_to_json(kpi) FROM kpi) AS kpi,
              coalesce((SELECT json_agg(recent ORDER BY booked_on DESC, id DESC) FROM recent), '[]'::json) AS recent,
              -- The recent list's version: its rows, and the tombstones that would rank among them.
              greatest(
                coalesce((SELECT max(version) FROM recent), 0),
                coalesce((SELECT max(l.voided_version) FROM luxel_ledger l WHERE l.user_id = $1 AND l.voided_version IS NOT NULL
                          AND ((SELECT count(*) FROM recent) < 5 OR (l.booked_on, l.id) >= (SELECT edge.d, edge.id FROM edge))), 0)
              )::bigint AS recent_v,
              (SELECT json_agg(json_build_object('category', category, 'cents', cents, 'v', v) ORDER BY ord) FROM sections) AS sections,
              (SELECT coalesce(max(cents), 0) FROM sections)::bigint AS chart_max,
              (SELECT coalesce(max(cents_before), 0) FROM sections)::bigint AS chart_max_before,
              (SELECT coalesce(max(v), 0) FROM sections)::bigint AS chart_v,
              coalesce((SELECT json_agg('mv-' || id ORDER BY id DESC) FROM before), '[]'::json) AS recent_before`,
      [userId, LEDGER_MONTH_START, LEDGER_TODAY, SPEND_CATEGORIES, seen ?? -1],
    );
    const r = rows[0];
    // Each KPI with the version of the rows behind it: an income changes the income (and the net and
    // the count), not the spending.
    const kpis = { version: int(r.kpi.v), incomeVersion: int(r.kpi.v_income), spendVersion: int(r.kpi.v_spend), incomeCents: int(r.kpi.income), spendCents: int(r.kpi.spend), netCents: int(r.kpi.net), count: int(r.kpi.n) };
    // `before` / `maxBefore`: what the page showed at `seen` (empty / 0 without it).
    const recent = { version: int(r.recent_v), rows: r.recent.map(movement), before: r.recent_before };
    const chart = { version: int(r.chart_v), maxCents: int(r.chart_max), maxBefore: int(r.chart_max_before), sections: r.sections.map((s) => ({ category: s.category, cents: int(s.cents), version: int(s.v) })) };
    return { version: Math.max(kpis.version, recent.version, chart.version), kpis, recent, chart };
  },

  /**
   * Scenario C: one page of 50 of a user's movements, searched (description or counterparty),
   * filtered by category and sorted by a closed list of keys, with the filtered total and the
   * ledger's version, in ONE statement. A page past the end is clamped to the last one.
   * @param {any} db @param {string} userId @param {{ q?: string, category?: string, sort?: string, page?: number }} query
   * @returns {Promise<TransactionsPage>}
   */
  async transactions(db, userId, query) {
    const { q, category, sort, page } = normalizeQuery(query);
    const { rows } = await db.query(
      `WITH f AS (
         SELECT id, to_char(booked_on, 'YYYY-MM-DD') AS booked_on, booked_on AS d, description, counterparty, category, amount_cents, status
         FROM luxel_ledger
         WHERE user_id = $1 AND voided_version IS NULL AND ($2 = '' OR description ILIKE $3 OR counterparty ILIKE $3) AND ($4 = '' OR category = $4)
       ), t AS (SELECT count(*)::int AS total FROM f), n AS (
         SELECT total, greatest(1, ceil(total / ${LEDGER_PAGE_SIZE}.0))::int AS pages FROM t
       ), c AS (SELECT least($5::int, pages) AS page, pages, total FROM n)
       SELECT c.total, c.pages, c.page,
              (SELECT coalesce(max(version), 0) FROM luxel_ledger WHERE user_id = $1)::bigint AS version,
              coalesce((
                SELECT json_agg(p) FROM (
                  SELECT id, booked_on, description, counterparty, category, amount_cents, status FROM f
                  ORDER BY ${SORTS[sort].replace('booked_on', 'd')} LIMIT ${LEDGER_PAGE_SIZE} OFFSET (c.page - 1) * ${LEDGER_PAGE_SIZE}
                ) p
              ), '[]'::json) AS rows
       FROM c`,
      [userId, q, like(q), category, page],
    );
    const r = rows[0];
    return { version: int(r.version), total: int(r.total), page: int(r.page), pages: int(r.pages), rows: r.rows.map(movement) };
  },

  /**
   * A change on the server (tests and the bench, the same for every implementation): a new
   * movement booked today. It takes a new version, so every group it feeds changes.
   * @param {any} db @param {string} userId @param {{ description: string, category: string, amountCents: number }} m
   */
  async record(db, userId, { description, category, amountCents }) {
    if (!CATEGORIES.includes(category) || !Number.isSafeInteger(amountCents) || amountCents === 0) throw new Error('ledger: invalid movement');
    // Sprint 9 (ADR-043): one writer per user at a time (a transaction lock taken before the version),
    // so a user's versions commit in order and "the rows created up to v" is what any page saw at v.
    // ONE statement: the lock is taken before the row (and its version) exists, and held to commit.
    const { rows } = await db.query(
      `WITH lk AS (SELECT pg_advisory_xact_lock(823020, hashtext($1)))
       INSERT INTO luxel_ledger (user_id, booked_on, description, counterparty, category, amount_cents, status)
       SELECT $1, $2::date, $3, $3, $4, $5, 'pending' FROM lk RETURNING id, version`,
      [userId, LEDGER_TODAY, description, category, amountCents],
    );
    return { id: `mv-${rows[0].id}`, version: int(rows[0].version) };
  },

  /**
   * Sprint 9 (ADR-043): annuls a live movement of this user, keeping it as a tombstone. Returns its
   * new version, or null when the user has no such live movement (another scope, unknown, annulled).
   * @param {any} db @param {string} userId @param {string} key  "mv-<id>"
   */
  async void(db, userId, key) {
    const id = idOf(key);
    if (id === null) return null;
    const { rows } = await db.query(
      `WITH lk AS (SELECT pg_advisory_xact_lock(823020, hashtext($1))),
       v AS (SELECT nextval('luxel_resource_version') AS n FROM lk)
       UPDATE luxel_ledger SET voided_version = v.n, version = v.n FROM v
       WHERE user_id = $1 AND id = $2 AND voided_version IS NULL RETURNING version`,
      [userId, id],
    );
    return rows[0] ? { id: key, version: int(rows[0].version) } : null;
  },

  /**
   * Sprint 9 (ADR-043): corrects a live movement of this user, in ONE statement: the movement is
   * annulled (a tombstone) and the corrected one booked on the same day, pointing to it. Returns the
   * new movement, or null when the user has no such live movement.
   * @param {any} db @param {string} userId @param {string} key @param {{ amountCents: number }} change
   */
  async correct(db, userId, key, { amountCents }) {
    const id = idOf(key);
    if (id === null) return null;
    if (!Number.isSafeInteger(amountCents) || amountCents === 0) throw new Error('ledger: invalid correction');
    const { rows } = await db.query(
      `WITH lk AS (SELECT pg_advisory_xact_lock(823020, hashtext($1))),
       v AS (SELECT nextval('luxel_resource_version') AS n FROM lk),
       old AS (
         UPDATE luxel_ledger SET voided_version = v.n, version = v.n FROM v
         WHERE user_id = $1 AND id = $2 AND voided_version IS NULL RETURNING luxel_ledger.*
       )
       INSERT INTO luxel_ledger (user_id, booked_on, description, counterparty, category, amount_cents, status, corrects)
       SELECT user_id, booked_on, description, counterparty, category, $3, status, id FROM old
       RETURNING id, version`,
      [userId, id, amountCents],
    );
    return rows[0] ? { id: `mv-${rows[0].id}`, version: int(rows[0].version), corrects: key } : null;
  },

  /**
   * Sprint 9: the corrections view — the user's latest live movements (10), the keys of the ones the
   * page showed at `seen`, and the version of the user's ledger, in ONE statement.
   * @param {any} db @param {string} userId @param {{ seen?: number }} [options]
   */
  async latest(db, userId, { seen } = {}) {
    const { rows } = await db.query(
      `SELECT coalesce((SELECT json_agg(r ORDER BY r.booked_on DESC, r.id DESC) FROM (
                SELECT id, to_char(booked_on, 'YYYY-MM-DD') AS booked_on, description, counterparty, category, amount_cents, status, version
                FROM luxel_ledger WHERE user_id = $1 AND voided_version IS NULL ORDER BY booked_on DESC, id DESC LIMIT 10) r), '[]'::json) AS rows,
              coalesce((SELECT json_agg('mv-' || b.id ORDER BY b.booked_on DESC, b.id DESC) FROM (
                SELECT id, booked_on FROM luxel_ledger WHERE user_id = $1 AND ${visibleAt(2)} ORDER BY booked_on DESC, id DESC LIMIT 10) b), '[]'::json) AS before,
              (SELECT coalesce(max(version), 0) FROM luxel_ledger WHERE user_id = $1)::bigint AS version`,
      [userId, seen ?? -1],
    );
    const r = rows[0];
    return { version: int(r.version), rows: r.rows.map(movement), before: r.before };
  },

  /**
   * Sprint 9: locks a movement of this user (live or not) and returns its version and the highest
   * version ever issued (the framework's "not-newer" check, like agencyOps.lock).
   * @param {any} db @param {string} userId @param {string} key
   */
  async lock(db, userId, key) {
    const id = idOf(key);
    if (id === null) return { version: 0, max: 0 };
    const { rows } = await db.query('SELECT l.version, (SELECT last_value FROM luxel_resource_version) AS last_value FROM luxel_ledger l WHERE l.user_id = $1 AND l.id = $2 FOR UPDATE', [userId, id]);
    return rows[0] ? { version: int(rows[0].version), max: int(rows[0].last_value) } : { version: 0, max: 0 };
  },

  /** Sprint 9 (object authorization): which of these keys are movements of this user. @param {any} db @param {string} userId @param {readonly string[]} keys */
  async owned(db, userId, keys) {
    const ids = keys.map(idOf).filter((id) => id !== null);
    if (!ids.length) return [];
    const { rows } = await db.query('SELECT id FROM luxel_ledger WHERE user_id = $1 AND id = ANY($2::bigint[])', [userId, ids]);
    return rows.map((r) => `mv-${r.id}`);
  },
};

/** "mv-<digits>" → the row id, or null. @param {unknown} key */
const idOf = (key) => {
  const m = typeof key === 'string' ? /^mv-([1-9][0-9]{0,15})$/.exec(key) : null;
  return m ? m[1] : null;
};

/**
 * The query of a /transactions request, from untrusted values: closed lists for the sort and the
 * category, a bounded search text and page. Anything else falls back to the default.
 * @param {{ q?: unknown, category?: unknown, sort?: unknown, page?: unknown }} query
 */
export function normalizeQuery(query) {
  const q = typeof query.q === 'string' ? query.q.trim().slice(0, MAX_QUERY_LENGTH) : '';
  const category = typeof query.category === 'string' && CATEGORIES.includes(query.category) ? query.category : '';
  const sort = typeof query.sort === 'string' && Object.hasOwn(SORTS, query.sort) ? query.sort : DEFAULT_SORT;
  const n = Number(query.page);
  const page = Number.isSafeInteger(n) && n >= 1 && n <= 10_000 ? n : 1;
  return { q, category, sort, page };
}

/* ── the pool every baseline uses (Luxel uses its event store's connection) ── */
/** @type {Promise<import('pg').Pool | null> | null} */
let pooled = null;
/** A lazily created pool with the lab's latency layer and the seed in place; null without DATABASE_URL. */
export function getLedgerPool() {
  return (pooled ??= (async () => {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) return null;
    const schema = process.env.LUXEL_PG_SCHEMA ?? 'public';
    if (!SCHEMA_NAME.test(schema)) throw new Error(`invalid schema name: ${schema}`);
    const { default: pg } = await import('pg');
    const pool = createPool(pg, { connectionString, max: Number(process.env.LUXEL_PG_POOL ?? 10), options: `-c search_path=${schema}` });
    pool.on('error', (error) => console.error('postgres pool (ledger):', error.message));
    await pool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await ensureLedger(pool);
    return pool;
  })());
}
