// Sprint 9 (ADR-039): the lab's stand-in for an app backend that owns its sessions (the pilot application: FastAPI,
// which issues and keeps the JWT). luxel-host's delegated SessionStore calls it over HTTP; it keeps
// its sessions in its OWN table, keyed by the hash luxel-host gives it (it never sees a session id
// or a cookie), and decides validity itself (expiry, revocation).
//
//   POST <base>/open | /validate | /revoke | /revoke-user | /purge   (Authorization: Bearer <secret>)
//
// Run alone: PORT=<n> DATABASE_URL=… LUXEL_SESSION_DELEGATE_SECRET=… node session-backend.mjs
import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const KEY = /^[A-Za-z0-9_-]{43}$/;

/** @param {{ pool: import('pg').Pool, table?: string }} options */
export function createSessionBackend({ pool, table = 'app_session' }) {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(table)) throw new Error('invalid table');
  let ready = null;
  const db = () =>
    (ready ??= (async () => {
      const client = await pool.connect();
      try {
        await client.query('SELECT pg_advisory_lock(823012)');
        await client.query(`CREATE TABLE IF NOT EXISTS ${table} (key text PRIMARY KEY, user_id text, roles text[], display_name text, created_at bigint NOT NULL, expires_at bigint NOT NULL)`);
      } finally {
        await client.query('SELECT pg_advisory_unlock(823012)').catch(() => {});
        client.release();
      }
    })()).then(() => pool);
  const keyOf = (value) => {
    if (typeof value !== 'string' || !KEY.test(value)) throw Object.assign(new Error('bad key'), { status: 400 });
    return value;
  };
  /** @type {import('@luxel-framework/gateway').SessionDelegate} */
  const delegate = {
    async open(key, s) {
      const p = s.principal;
      await (await db()).query(`INSERT INTO ${table} (key, user_id, roles, display_name, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6)`, [keyOf(key), p?.userId ?? null, p?.roles ? [...p.roles] : null, p?.displayName ?? null, s.createdAt, s.expiresAt]);
    },
    async validate(key) {
      const { rows } = await (await db()).query(`SELECT * FROM ${table} WHERE key = $1 AND expires_at > $2`, [keyOf(key), Date.now()]);
      const r = rows[0];
      if (!r) return null;
      return { principal: r.user_id === null ? null : { userId: r.user_id, ...(r.roles ? { roles: r.roles } : {}), ...(r.display_name ? { displayName: r.display_name } : {}) }, createdAt: Number(r.created_at), expiresAt: Number(r.expires_at) };
    },
    async revoke(key) {
      await (await db()).query(`DELETE FROM ${table} WHERE key = $1`, [keyOf(key)]);
    },
    async revokeUser(userId) {
      return (await (await db()).query(`DELETE FROM ${table} WHERE user_id = $1`, [String(userId)])).rowCount ?? 0;
    },
    async purge(now) {
      return (await (await db()).query(`DELETE FROM ${table} WHERE expires_at <= $1`, [Number(now)])).rowCount ?? 0;
    },
  };
  /** The HTTP face of the delegate (server to server). @param {string} secret */
  const handler = (secret) => async (req, res) => {
    const auth = Buffer.from(String(req.headers.authorization ?? ''));
    const expected = Buffer.from(`Bearer ${secret}`);
    if (req.method !== 'POST' || auth.length !== expected.length || !timingSafeEqual(auth, expected)) return void res.writeHead(401).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      const op = (req.url ?? '').split('?')[0].split('/').pop();
      const out =
        op === 'open' ? await delegate.open(body.key, body) :
        op === 'validate' ? await delegate.validate(body.key) :
        op === 'revoke' ? await delegate.revoke(body.key) :
        op === 'revoke-user' ? { count: await delegate.revokeUser(body.userId) } :
        op === 'purge' ? { count: await delegate.purge(body.now) } : undefined;
      if (op !== 'open' && op !== 'revoke' && out === undefined && op !== 'validate') return void res.writeHead(404).end();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(out ?? null));
    } catch (error) {
      res.writeHead(/** @type {any} */ (error).status ?? 500).end();
    }
  };
  return { delegate, handler };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const secret = process.env.LUXEL_SESSION_DELEGATE_SECRET ?? '';
  if (secret.length < 32) throw new Error('LUXEL_SESSION_DELEGATE_SECRET (at least 32 characters) is required');
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 8, options: `-c search_path=${process.env.LUXEL_PG_SCHEMA ?? 'public'}` });
  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${process.env.LUXEL_PG_SCHEMA ?? 'public'}"`);
  const server = createServer(createSessionBackend({ pool }).handler(secret));
  server.listen(Number(process.env.PORT ?? 8099), '127.0.0.1', () => console.log(`session backend on :${process.env.PORT ?? 8099}`));
}
