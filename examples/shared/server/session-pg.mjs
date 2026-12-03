// SUPERSEDED in Sprint 9 (ADR-039): luxel-host now uses @luxel-framework/postgres (createPgSessionStore), which
// keeps the hash of the session id. Nothing imports this file any more; kept for the record (the brief
// asks for nothing to be deleted without permission).
// Sprint 8, Step 7 (ADR-035): sessions in PostgreSQL, for luxel-host running as several nodes
// without sticky sessions. Same cookie, same lifetimes, same credentials check and rotation as
// session.mjs (the in-memory store every baseline and the single-node host use); the difference is
// where the session lives: every node reads it from the shared database on every request, so no
// node's memory decides whether a session (and its CSRF token) is valid. Revoking a session is
// deleting its row: the next request to ANY node is refused.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { checkCredentials, SESSION_COOKIE, SESSION_TTL_MS } from './session.mjs';
import { createPool } from './store/pg-latency.mjs';
import { timing } from './timing.mjs';

const SCHEMA_NAME = /^[a-z_][a-z0-9_]{0,62}$/;
const MIGRATION = `
CREATE TABLE IF NOT EXISTS luxel_sessions (
  id           text PRIMARY KEY,
  csrf_token   text NOT NULL,
  user_id      text,
  username     text,
  display_name text,
  created_at   bigint NOT NULL,
  expires_at   bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS luxel_sessions_expiry ON luxel_sessions (expires_at);
`;

/** @type {Promise<import('pg').Pool> | null} */
let pooled = null;
function pool() {
  return (pooled ??= (async () => {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error('session store: DATABASE_URL is required with LUXEL_SESSION_STORE=postgres');
    const schema = process.env.LUXEL_PG_SCHEMA ?? 'public';
    if (!SCHEMA_NAME.test(schema)) throw new Error(`invalid schema name: ${schema}`);
    const { default: pg } = await import('pg');
    const p = createPool(pg, { connectionString, max: Number(process.env.LUXEL_PG_POOL ?? 10), options: `-c search_path=${schema}` });
    p.on('error', (error) => console.error('postgres pool (sessions):', error.message));
    await p.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    const client = await p.connect();
    try {
      await client.query('SELECT pg_advisory_lock(823009)');
      await client.query(MIGRATION);
    } finally {
      await client.query('SELECT pg_advisory_unlock(823009)').catch(() => {});
      client.release();
    }
    return p;
  })());
}

const randomToken = () => randomBytes(32).toString('base64url');

/** @param {string | null | undefined} header */
function readSessionId(header) {
  if (!header) return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    if (part.slice(0, index).trim() === SESSION_COOKIE) return part.slice(index + 1).trim();
  }
  return null;
}

/** @typedef {import('./session.d.mts').Session} Session */
const fromRow = (r) => /** @type {Session} */ ({
  id: r.id,
  csrfToken: r.csrf_token,
  user: r.user_id ? { id: r.user_id, username: r.username, displayName: r.display_name } : null,
  createdAt: Number(r.created_at),
  expiresAt: Number(r.expires_at),
  flash: null,
});

/** @param {import('../app-template/src/types').SessionUser | null} user @returns {Promise<Session>} */
async function create(user) {
  const now = Date.now();
  const session = { id: randomToken(), csrfToken: randomToken(), user, createdAt: now, expiresAt: now + (user ? SESSION_TTL_MS.authenticated : SESSION_TTL_MS.anonymous), flash: null };
  await (await pool()).query(
    'INSERT INTO luxel_sessions (id, csrf_token, user_id, username, display_name, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [session.id, session.csrfToken, user?.id ?? null, user?.username ?? null, user?.displayName ?? null, session.createdAt, session.expiresAt],
  );
  return session;
}

/** The live session named by the Cookie header, or null. @param {string | null | undefined} cookieHeader */
export function getSession(cookieHeader) {
  return timing().span('session', async () => {
    const id = readSessionId(cookieHeader);
    if (!id || id.length > 64) return null;
    const { rows } = await (await pool()).query('SELECT * FROM luxel_sessions WHERE id = $1 AND expires_at > $2', [id, Date.now()]);
    return rows[0] ? fromRow(rows[0]) : null;
  });
}

/** @param {string} id */
export const getSessionById = (id) => getSession(`${SESSION_COOKIE}=${id}`);

export const createAnonymousSession = () => create(null);

/**
 * Checks the credentials and, on success, replaces `previous` with a new authenticated session (new
 * id, new CSRF token), in one transaction.
 * @param {Session | null} previous @param {string} username @param {string} password
 */
export async function authenticate(previous, username, password) {
  const match = checkCredentials(username, password);
  if (!match) return null;
  if (previous) await (await pool()).query('DELETE FROM luxel_sessions WHERE id = $1', [previous.id]);
  return create({ ...match });
}

/** Revocation: the session (and every view token bound to it) is refused by every node. @param {string} id */
export async function revokeSession(id) {
  await (await pool()).query('DELETE FROM luxel_sessions WHERE id = $1', [id]);
}

/** @param {Session} session @param {unknown} token */
export function csrfMatches(session, token) {
  if (typeof token !== 'string' || token === '') return false;
  const a = Buffer.from(token);
  const b = Buffer.from(session.csrfToken);
  return a.length === b.length && timingSafeEqual(a, b);
}

export { clearedSessionCookie, sessionCookie } from './session.mjs';
