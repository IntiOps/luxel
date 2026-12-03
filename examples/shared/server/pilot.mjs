// Sprint 7 lab data and business rules for the views inspired by the pilot application (distribution and
// consignment of publications): agencies, products, remission guides and collections. Shared
// backend code (CLAUDE.md lab rules; ADR-027): plain SQL that takes the caller's client, like
// accountOps and panelOps. Only examples/03-luxel has views for it in Sprint 7.
//
// Rules that live here, never in a browser:
//   - every aggregate (a total, a count, a page, a maximum) is computed by PostgreSQL, in the same
//     statement that reads the rows it summarizes;
//   - versions are per RESOURCE: each agency row carries a version taken from one shared sequence,
//     so a view's version (the highest version of the rows it shows) changes when any of them does,
//     and two people editing the same agency see the conflict;
//   - money is integer cents; a line's amount is quantity × the product's price, in SQL.

const MIGRATION = `
CREATE SEQUENCE IF NOT EXISTS luxel_resource_version;
CREATE TABLE IF NOT EXISTS luxel_agencies (
  id            text PRIMARY KEY,
  code          text NOT NULL,
  name          text NOT NULL,
  city          text NOT NULL,
  zone          text NOT NULL,
  active        boolean NOT NULL DEFAULT true,
  flagged       boolean NOT NULL DEFAULT false,
  balance_cents bigint NOT NULL,
  version       bigint NOT NULL DEFAULT nextval('luxel_resource_version')
);
CREATE INDEX IF NOT EXISTS luxel_agencies_zone ON luxel_agencies (zone, code);
CREATE TABLE IF NOT EXISTS luxel_products (
  id          text PRIMARY KEY,
  name        text NOT NULL,
  price_cents bigint NOT NULL CHECK (price_cents > 0)
);
CREATE TABLE IF NOT EXISTS luxel_guides (
  id          bigserial PRIMARY KEY,
  user_id     text NOT NULL,
  agency_id   text NOT NULL REFERENCES luxel_agencies (id),
  issued      date NOT NULL,
  total_cents bigint NOT NULL,
  lines       integer NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS luxel_guide_lines (
  guide_id     bigint NOT NULL REFERENCES luxel_guides (id),
  line         integer NOT NULL,
  product_id   text NOT NULL REFERENCES luxel_products (id),
  qty          integer NOT NULL CHECK (qty > 0),
  amount_cents bigint NOT NULL,
  PRIMARY KEY (guide_id, line)
);
CREATE TABLE IF NOT EXISTS luxel_collections (
  agency_id    text NOT NULL REFERENCES luxel_agencies (id),
  year         integer NOT NULL,
  month        integer NOT NULL CHECK (month BETWEEN 1 AND 12),
  amount_cents bigint NOT NULL,
  PRIMARY KEY (agency_id, year, month)
);
-- Idempotency for the views that have no table of their own (Sprint 7), with expiry.
CREATE TABLE IF NOT EXISTS luxel_event_idempotency (
  scope           text NOT NULL,
  user_id         text NOT NULL,
  idempotency_key text NOT NULL,
  request_hash    text NOT NULL,
  result          jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, user_id, idempotency_key)
);
`;

const CITIES = ['Lima', 'Callao', 'Trujillo', 'Chiclayo', 'Piura', 'Huaraz', 'Arequipa', 'Cusco', 'Puno', 'Tacna', 'Ica', 'Ayacucho'];
const KINDS = ['Distribuidora', 'Agencia', 'Kiosko', 'Librería'];
const PRODUCTS = [
  ['p01', 'Diario El Comercio', 250],
  ['p02', 'Diario Perú21', 150],
  ['p03', 'Diario Gestión', 300],
  ['p04', 'Diario Trome', 80],
  ['p05', 'Diario Correo', 120],
  ['p06', 'Revista Somos', 900],
  ['p07', 'Revista Caretas', 1200],
  ['p08', 'Revista Cosas', 1500],
  ['p09', 'Suplemento Dominical', 400],
  ['p10', 'Revista Hogar', 1100],
  ['p11', 'Revista Vamos', 1300],
  ['p12', 'Álbum Mundial', 2500],
];
export const AGENCY_COUNT = 64;
export const COLLECTION_YEARS = [2025, 2026];

/** Deterministic pseudo-random amounts (the same data on every run). */
const noise = (n) => ((n * 2654435761) % 1000003) / 1000003;

/** Creates the tables and the seed once (idempotent). @param {import('pg').Pool} db */
export async function ensurePilot(db) {
  await db.query(MIGRATION);
  const { rowCount } = await db.query('SELECT 1 FROM luxel_products LIMIT 1');
  if (rowCount) return;
  for (const [id, name, price] of PRODUCTS) await db.query('INSERT INTO luxel_products (id, name, price_cents) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [id, name, price]);
  for (let i = 1; i <= AGENCY_COUNT; i += 1) {
    const id = `ag-${String(i).padStart(3, '0')}`;
    const city = CITIES[i % CITIES.length];
    const zone = i % 2 === 1 ? 'norte' : 'sur';
    await db.query('INSERT INTO luxel_agencies (id, code, name, city, zone, active, balance_cents) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING', [
      id,
      `AG-${String(i).padStart(3, '0')}`,
      `${KINDS[i % KINDS.length]} ${city} ${String.fromCharCode(65 + (i % 26))}`,
      city,
      zone,
      i % 9 !== 0,
      Math.round(noise(i) * 5_000_00) * 10,
    ]);
    for (const year of COLLECTION_YEARS) {
      for (let month = 1; month <= 12; month += 1) {
        // A seasonal shape (higher mid-year and in December) and a size per agency, so the charts
        // have something to show; deterministic.
        const season = 0.55 + 0.45 * Math.sin((month / 12) * Math.PI) + (month === 12 ? 0.6 : 0) + (year === 2026 ? 0.15 : 0);
        const size = 0.3 + 1.7 * noise(i * 7 + 3);
        const amount = Math.round((noise(i * 100 + year * 13 + month) * 400_00 + 200_00) * season * size);
        await db.query('INSERT INTO luxel_collections (agency_id, year, month, amount_cents) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [id, year, month, amount]);
      }
    }
  }
}

const like = (q) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export const agencyOps = {
  /**
   * One page of the agencies of a zone, searched, with the total count and the page's version (the
   * highest version among its rows), in ONE statement: the page, its count and its version come
   * from the same snapshot.
   * @param {any} db @param {{ zone: string, q: string, page: number, size: number }} p
   */
  async page(db, { zone, q, page, size }) {
    const { rows } = await db.query(
      `WITH f AS (
         SELECT id, code, name, city, active, flagged, balance_cents, version FROM luxel_agencies
         WHERE zone = $1 AND ($2 = '' OR name ILIKE $3 OR code ILIKE $3 OR city ILIKE $3)
       ), p AS (SELECT * FROM f ORDER BY code LIMIT $4 OFFSET $5)
       SELECT (SELECT count(*) FROM f)::int AS total,
              coalesce((SELECT max(version) FROM p), 0)::bigint AS version,
              coalesce((SELECT json_agg(p ORDER BY code) FROM p), '[]'::json) AS rows`,
      [zone, q, like(q), size, (page - 1) * size],
    );
    const row = rows[0];
    return { total: row.total, version: Number(row.version), rows: row.rows.map((r) => ({ ...r, balance_cents: Number(r.balance_cents), version: Number(r.version) })) };
  },

  /** @param {any} db @param {string} zone @param {readonly string[]} ids */
  async inZone(db, zone, ids) {
    const { rows } = await db.query('SELECT id FROM luxel_agencies WHERE zone = $1 AND id = ANY($2::text[])', [zone, ids]);
    return rows.map((r) => r.id);
  },

  /**
   * The agency's version, locked (the event's transaction), and the highest version ever issued
   * (the shared sequence), for a view whose version is the highest of its rows ("not-newer").
   * @param {any} db @param {string} id
   */
  async lock(db, id) {
    // The sequence's last value in a scalar subquery: a sequence cannot be locked (FOR UPDATE).
    const { rows } = await db.query('SELECT a.version, (SELECT last_value FROM luxel_resource_version) AS last_value FROM luxel_agencies a WHERE a.id = $1 FOR UPDATE', [id]);
    return rows.length ? { version: Number(rows[0].version), max: Number(rows[0].last_value) } : { version: 0, max: 0 };
  },

  /** @param {any} db @param {string} id */
  async get(db, id) {
    const { rows } = await db.query('SELECT id, code, name, city, active, flagged, balance_cents, version FROM luxel_agencies WHERE id = $1', [id]);
    return rows[0] ? { ...rows[0], balance_cents: Number(rows[0].balance_cents), version: Number(rows[0].version) } : null;
  },

  /** Activates or deactivates; the row takes a new version. @param {any} db @param {string} id */
  async toggle(db, id) {
    const { rows } = await db.query(
      `UPDATE luxel_agencies SET active = NOT active, version = nextval('luxel_resource_version') WHERE id = $1
       RETURNING id, code, name, city, active, flagged, balance_cents, version`,
      [id],
    );
    return { ...rows[0], balance_cents: Number(rows[0].balance_cents), version: Number(rows[0].version) };
  },

  /** Flags or unflags for review; the row takes a new version. @param {any} db @param {string} id */
  async flag(db, id) {
    const { rows } = await db.query(
      `UPDATE luxel_agencies SET flagged = NOT flagged, version = nextval('luxel_resource_version') WHERE id = $1
       RETURNING id, code, name, city, active, flagged, balance_cents, version`,
      [id],
    );
    return { ...rows[0], balance_cents: Number(rows[0].balance_cents), version: Number(rows[0].version) };
  },

  /** Active agencies of a zone matching a search, for a select (at most `limit`). @param {any} db */
  async search(db, zone, q, limit) {
    const { rows } = await db.query(
      `SELECT id, code, name FROM luxel_agencies WHERE zone = $1 AND active AND ($2 = '' OR name ILIKE $3 OR code ILIKE $3) ORDER BY code LIMIT $4`,
      [zone, q, like(q), limit],
    );
    return rows;
  },
};

export const productOps = {
  /** @param {any} db */
  async list(db) {
    const { rows } = await db.query('SELECT id, name, price_cents FROM luxel_products ORDER BY id');
    return rows.map((r) => ({ id: r.id, name: r.name, priceCents: Number(r.price_cents) }));
  },
  /** @param {any} db @param {readonly string[]} ids */
  async existing(db, ids) {
    const { rows } = await db.query('SELECT id FROM luxel_products WHERE id = ANY($1::text[])', [ids]);
    return rows.map((r) => r.id);
  },
};

export const guideOps = {
  /**
   * The amount of each line and the guide's total, computed by PostgreSQL in one statement (a line
   * without a product, or without a quantity, is worth 0).
   * @param {any} db @param {readonly { key: string, product: string, qty: string }[]} lines
   */
  async price(db, lines) {
    const { rows } = await db.query(
      `SELECT l.key, coalesce(l.qty * p.price_cents, 0)::bigint AS amount, sum(coalesce(l.qty * p.price_cents, 0)) OVER ()::bigint AS total
       FROM unnest($1::text[], $2::text[], $3::int[]) WITH ORDINALITY AS l(key, product, qty, n)
       LEFT JOIN luxel_products p ON p.id = l.product ORDER BY l.n`,
      [lines.map((l) => l.key), lines.map((l) => l.product), lines.map((l) => (/^\d{1,4}$/.test(l.qty) ? Number(l.qty) : 0))],
    );
    return { amounts: new Map(rows.map((r) => [r.key, Number(r.amount)])), total: rows.length ? Number(rows[0].total) : 0 };
  },

  /**
   * Registers a guide and all its lines in the caller's transaction; amounts and total in SQL.
   * @param {any} db @param {{ userId: string, agencyId: string, issued: string, lines: readonly { product: string, qty: number }[] }} g
   */
  async create(db, { userId, agencyId, issued, lines }) {
    const { rows } = await db.query(
      `WITH l AS (
         SELECT n::int AS line, product, qty, (qty * p.price_cents)::bigint AS amount
         FROM unnest($4::text[], $5::int[]) WITH ORDINALITY AS l(product, qty, n) JOIN luxel_products p ON p.id = l.product
       ), g AS (
         INSERT INTO luxel_guides (user_id, agency_id, issued, total_cents, lines)
         SELECT $1, $2, $3::date, coalesce(sum(amount), 0), count(*) FROM l RETURNING id, total_cents, lines
       ), ins AS (
         INSERT INTO luxel_guide_lines (guide_id, line, product_id, qty, amount_cents) SELECT g.id, l.line, l.product, l.qty, l.amount FROM g, l RETURNING 1
       )
       SELECT g.id, g.total_cents, g.lines, (SELECT count(*) FROM ins)::int AS inserted FROM g`,
      [userId, agencyId, issued, lines.map((l) => l.product), lines.map((l) => l.qty)],
    );
    const g = rows[0];
    return { id: Number(g.id), number: `G-${String(g.id).padStart(6, '0')}`, totalCents: Number(g.total_cents), lines: g.lines };
  },
};

export const collectionOps = {
  /**
   * The collections of a zone in a year, in ONE statement: the 12 monthly totals and their maximum
   * (the chart's scale), the leading agencies (within 8 % of the top one, at most 10) and the top
   * amount (the bars' scale), the year's total, and the version of the agencies shown.
   * @param {any} db @param {string} zone @param {number} year
   */
  async year(db, zone, year) {
    const { rows } = await db.query(
      `WITH c AS (
         SELECT c.agency_id, c.month, c.amount_cents FROM luxel_collections c JOIN luxel_agencies a ON a.id = c.agency_id
         WHERE a.zone = $1 AND c.year = $2
       ), m AS (
         SELECT g.month, coalesce(sum(c.amount_cents), 0)::bigint AS total FROM generate_series(1, 12) AS g(month) LEFT JOIN c ON c.month = g.month GROUP BY g.month
       ), s AS (
         SELECT a.id, a.name, sum(c.amount_cents)::bigint AS total, a.version FROM c JOIN luxel_agencies a ON a.id = c.agency_id
         GROUP BY a.id, a.name, a.version
       ), t AS (
         -- The leading agencies: within 8 % of the top one, at most 10 (a number of bars that changes
         -- with the data).
         SELECT * FROM s WHERE total * 100 >= (SELECT max(total) FROM s) * 92 ORDER BY total DESC, id LIMIT 10
       )
       SELECT (SELECT json_agg(total ORDER BY month) FROM m) AS months,
              (SELECT greatest(max(total), 1) FROM m)::bigint AS max,
              (SELECT coalesce(sum(total), 0) FROM m)::bigint AS total,
              coalesce((SELECT json_agg(json_build_object('id', id, 'name', name, 'total', total) ORDER BY total DESC, id) FROM t), '[]'::json) AS top,
              (SELECT greatest(coalesce(max(total), 1), 1) FROM t)::bigint AS top_max,
              (SELECT count(*) FROM t)::int AS count,
              coalesce((SELECT max(version) FROM t), 0)::bigint AS version`,
      [zone, year],
    );
    const r = rows[0];
    return {
      months: r.months.map(Number),
      max: Number(r.max),
      total: Number(r.total),
      top: r.top.map((a) => ({ id: a.id, name: a.name, total: Number(a.total) })),
      topMax: Number(r.top_max),
      count: r.count,
      version: Number(r.version),
    };
  },
};
