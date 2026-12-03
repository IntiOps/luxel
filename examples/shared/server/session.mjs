// Server-side sessions, shared by every example.
//
// - The session id lives only in an HttpOnly, Secure, SameSite=Strict cookie with
//   an expiry; no token is ever readable from JavaScript or written to storage.
// - Every visitor gets an anonymous session first, so the login form itself is
//   protected by a CSRF token. Logging in rotates the id (no session fixation).
// - The store is an in-memory Map on globalThis: Astro's server bundle and the
//   host server each load their own copy of this module, and must see the same
//   sessions. One process, one replica: enough for a benchmark example.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { timing } from './timing.mjs';

/** `__Host-`: Secure, Path=/, no Domain — the browser enforces all three. */
export const SESSION_COOKIE = '__Host-luxel_session';

const ANONYMOUS_TTL_MS = 30 * 60_000;
/** Overridable for tests that need a session to expire (LUXEL_SESSION_TTL_MS). */
const AUTHENTICATED_TTL_MS = Number(process.env.LUXEL_SESSION_TTL_MS ?? 8 * 60 * 60_000);
const MAX_SESSIONS = 50_000;

// Demo users (shown on the login page; not secrets). The second one exists so the
// security matrix can try one user's credentials against another's session.
const DEMO_USERS = [
  { user: Object.freeze({ id: 'usr-1001', username: 'demo', displayName: 'Valeria Quispe' }), password: 'luxel-demo' },
  { user: Object.freeze({ id: 'usr-1002', username: 'demo2', displayName: 'Mateo Rojas' }), password: 'luxel-demo-2' },
];

/** @typedef {import('./session.d.mts').Session} Session */

/** @type {Map<string, Session>} */
const store = (/** @type {any} */ (globalThis).__LUXEL_SESSIONS__ ??= new Map());

const randomToken = () => randomBytes(32).toString('base64url');

/** @param {string} a @param {string} b */
function safeEqual(a, b) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function sweep() {
  const now = Date.now();
  for (const [id, session] of store) if (session.expiresAt <= now) store.delete(id);
}
const sweeper = setInterval(sweep, 60_000);
sweeper.unref();

/**
 * @param {import('../app-template/src/types').SessionUser | null} user
 * @returns {Session}
 */
function createSession(user) {
  if (store.size >= MAX_SESSIONS) sweep();
  if (store.size >= MAX_SESSIONS) {
    // Still full of live sessions: drop the oldest (Map keeps insertion order).
    const oldest = store.keys().next().value;
    if (oldest !== undefined) store.delete(oldest);
  }
  const now = Date.now();
  /** @type {Session} */
  const session = {
    id: randomToken(),
    csrfToken: randomToken(),
    user,
    createdAt: now,
    expiresAt: now + (user ? AUTHENTICATED_TTL_MS : ANONYMOUS_TTL_MS),
    flash: null,
  };
  store.set(session.id, session);
  return session;
}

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

/**
 * The live session named by the Cookie header, or null.
 * @param {string | null | undefined} cookieHeader
 * @returns {Session | null}
 */
export function getSession(cookieHeader) {
  return timing().span('session', () => lookupSession(cookieHeader));
}

/** @param {string | undefined} cookieHeader */
function lookupSession(cookieHeader) {
  const id = readSessionId(cookieHeader);
  if (!id) return null;
  const session = store.get(id);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    store.delete(id);
    return null;
  }
  return session;
}

/**
 * The live session with this id, or null (for server-side callers that already
 * hold the id, such as the Luxel bindings).
 * @param {string} id
 * @returns {Session | null}
 */
export function getSessionById(id) {
  return getSession(`${SESSION_COOKIE}=${id}`);
}

/** @returns {Session} */
export function createAnonymousSession() {
  return createSession(null);
}

/**
 * Checks the credentials and, on success, replaces `previous` with a new
 * authenticated session (new id, new CSRF token).
 * @param {Session | null} previous
 * @param {string} username
 * @param {string} password
 * @returns {Session | null}
 */
export function authenticate(previous, username, password) {
  const match = checkCredentials(username, password);
  if (!match) return null;
  if (previous) store.delete(previous.id);
  return createSession({ ...match });
}

/**
 * The demo user these credentials name, or null. Compares against every user (no early exit) so
 * timing does not reveal which names exist. Shared with the PostgreSQL session store (Sprint 8).
 * @param {string} username @param {string} password
 */
export function checkCredentials(username, password) {
  let match = null;
  for (const candidate of DEMO_USERS) {
    const nameOk = safeEqual(username.trim(), candidate.user.username);
    const passwordOk = safeEqual(password, candidate.password);
    if (nameOk && passwordOk && !match) match = candidate.user;
  }
  return match;
}

/** Session lifetimes, for the PostgreSQL store (Sprint 8). */
export const SESSION_TTL_MS = Object.freeze({ anonymous: ANONYMOUS_TTL_MS, authenticated: AUTHENTICATED_TTL_MS });

/** @param {Session | null} session */
export function destroySession(session) {
  if (session) store.delete(session.id);
}

/**
 * @param {Session} session
 * @param {unknown} token
 */
export function csrfMatches(session, token) {
  return typeof token === 'string' && token !== '' && safeEqual(token, session.csrfToken);
}

/** @param {Session} session */
export function sessionCookie(session) {
  const maxAge = Math.max(0, Math.floor((session.expiresAt - Date.now()) / 1000));
  return `${SESSION_COOKIE}=${session.id}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
}

export function clearedSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
}

/**
 * Sprint 9: the baselines' store as a framework SessionStore ("lab"), for a test host that mounts
 * the baselines' /api login and the Luxel gateway in ONE process (tests/security/hosts). luxel-host
 * itself uses the framework's stores (memory, postgres, delegated). Keyed by the clear id like every
 * baseline (an in-memory Map, not a table).
 * @returns {import('@luxel-framework/gateway').SessionStore}
 */
export function labSessionStore() {
  const toRecord = (s) => s && { id: s.id, principal: s.user ? { userId: s.user.id, displayName: s.user.displayName } : null, csrfToken: s.csrfToken, createdAt: s.createdAt, expiresAt: s.expiresAt };
  return {
    kind: 'lab',
    shared: false,
    resolve: async (id) => toRecord(getSessionById(id)),
    createAnonymous: async () => toRecord(createSession(null)),
    async rotate(previousId, principal) {
      if (previousId) store.delete(previousId);
      return toRecord(createSession({ id: principal.userId, username: principal.userId, displayName: principal.displayName ?? '' }));
    },
    logout: async (id) => void store.delete(id),
    async revokeUser(userId) {
      let n = 0;
      for (const [id, s] of store) if (s.user?.id === userId) n += Number(store.delete(id));
      return n;
    },
    async purgeExpired(now = Date.now()) {
      let n = 0;
      for (const [id, s] of store) if (s.expiresAt <= now) n += Number(store.delete(id));
      return n;
    },
  };
}
