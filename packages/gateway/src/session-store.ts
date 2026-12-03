// The SessionStore contract (Sprint 9, ADR-039) and the adapters the gateway ships: memory (the
// default, one node) and delegated (the app's backend keeps, validates and revokes its own
// sessions; luxel-host keeps only an opaque id in a cookie). The PostgreSQL adapter lives outside
// the core, in @luxel-framework/postgres.
//
// What every adapter guarantees (tests/conformance/session-store.test.mjs runs the same cases on
// the three):
//   - the session id is 256 random bits, lives only in an HttpOnly, Secure, SameSite=Strict
//     `__Host-` cookie, and is NEVER stored: a store keeps `hashSessionId(id)`;
//   - the CSRF token is derived from the id (`csrfFor(id)`, another hash domain): nothing to store,
//     the same on every node, a new one whenever the id changes;
//   - login rotates the id (the previous one stops resolving: no fixation);
//   - logout and revocation are in the shared store: every node refuses the session on its next
//     request; expiry is checked on every resolve and `purgeExpired` deletes the rows.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { devSessionsFor } from './dev-session-file.js';

export interface SessionPrincipal {
  userId: string;
  roles?: readonly string[];
  /** Shown by the app (e.g. "Valeria Quispe"); never a secret. */
  displayName?: string;
}

export interface SessionRecord {
  /** The id in clear: only in this request's memory and in the cookie. */
  id: string;
  principal: SessionPrincipal | null;
  csrfToken: string;
  createdAt: number;
  expiresAt: number;
}

export interface SessionStore {
  /** "memory" | "postgres" | "delegated" | another adapter's name (logged at start-up). */
  readonly kind: string;
  /** True when every node sees the same sessions (required to run several nodes). */
  readonly shared: boolean;
  /** The live session with this id, or null (unknown, expired, logged out or revoked). */
  resolve(id: string): Promise<SessionRecord | null>;
  createAnonymous(): Promise<SessionRecord>;
  /** Login: drops `previousId` (if any) and opens a new session (new id, new CSRF token). */
  rotate(previousId: string | null, principal: SessionPrincipal): Promise<SessionRecord>;
  /** Ends this session everywhere. */
  logout(id: string): Promise<void>;
  /** Ends every session of a user everywhere (an administrator's revocation). Returns how many. */
  revokeUser(userId: string): Promise<number>;
  /** Deletes expired sessions. Returns how many. */
  purgeExpired(now?: number): Promise<number>;
  /** Releases what the adapter holds (timers, pools it owns). */
  close?(): Promise<void>;
}

export interface SessionLifetimes {
  anonymousMs: number;
  authenticatedMs: number;
}

export const DEFAULT_LIFETIMES: Readonly<SessionLifetimes> = Object.freeze({ anonymousMs: 30 * 60_000, authenticatedMs: 8 * 60 * 60_000 });

/** `__Host-`: Secure, Path=/, no Domain — the browser enforces all three. */
export const SESSION_COOKIE = '__Host-luxel_session';

const SESSION_ID = /^[A-Za-z0-9_-]{43}$/;

export const newSessionId = (): string => randomBytes(32).toString('base64url');
/** What a store keeps instead of the id (and the key of everything about it). */
export const hashSessionId = (id: string): string => createHash('sha256').update(`luxel-session:${id}`).digest('base64url');
/** The session's CSRF token: derived, so no store keeps it; changes with the id. */
export const csrfFor = (id: string): string => createHash('sha256').update(`luxel-csrf:${id}`).digest('base64url');
export const isSessionId = (value: string): boolean => SESSION_ID.test(value);

export function csrfMatches(record: Pick<SessionRecord, 'csrfToken'>, token: unknown): boolean {
  if (typeof token !== 'string' || token === '') return false;
  const a = Buffer.from(token);
  const b = Buffer.from(record.csrfToken);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The session id the Cookie header names, or null (only a well-formed id is returned). */
export function readSessionCookie(header: string | undefined | null, name = SESSION_COOKIE): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at === -1 || part.slice(0, at).trim() !== name) continue;
    const value = part.slice(at + 1).trim();
    return isSessionId(value) ? value : null;
  }
  return null;
}

export function sessionSetCookie(record: Pick<SessionRecord, 'id' | 'expiresAt'>, now = Date.now(), name = SESSION_COOKIE): string {
  const maxAge = Math.max(0, Math.floor((record.expiresAt - now) / 1000));
  return `${name}=${record.id}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
}

export const clearedSessionCookie = (name = SESSION_COOKIE): string => `${name}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;

/** The record a store returns for an id and what it keeps about it. */
export function sessionRecord(id: string, kept: { principal: SessionPrincipal | null; createdAt: number; expiresAt: number }): SessionRecord {
  return { id, principal: kept.principal, csrfToken: csrfFor(id), createdAt: kept.createdAt, expiresAt: kept.expiresAt };
}

/* ------------------------------------------------------------------ */
/* Memory (default; one node)                                          */
/* ------------------------------------------------------------------ */

export interface MemorySessionStoreOptions {
  lifetimes?: Partial<SessionLifetimes>;
  /** Live sessions kept at most; the oldest is dropped beyond it. Default 50 000. */
  maxSessions?: number;
  /** Sprint 11 (RT-2): the most anonymous sessions kept (default: half of maxSessions); they evict only each other. */
  maxAnonymousSessions?: number;
  now?: () => number;
  /** Where rows live (tests pass one to look inside: keys are hashes, never ids). */
  map?: Map<string, { principal: SessionPrincipal | null; createdAt: number; expiresAt: number }>;
  /**
   * Only read under `luxel dev`: names this store's development session files. An app with several
   * memory session stores names them (under `luxel dev` a second unnamed store is refused, and a
   * name is used by one store). 1–32 of a-z, 0-9, "-".
   */
  name?: string;
}

/**
 * One process. A restart ends every session; several nodes need a shared store (H-PROD-CONFIG).
 *
 * Development only (Sprint 12.3, D13): under `luxel dev` (LUXEL_DEV_SESSION_FILE with
 * LUXEL_ENV=development; see dev-session-file.ts) a store created without `map` also keeps each
 * session in a file: written when the session is opened, removed when it is signed out, revoked or
 * expires, and looked at before every operation. So a session survives the new host process a server
 * edit starts, and a sign-out in one process holds in the other. Outside development the variable
 * makes the store refuse to be created.
 */
export function createMemorySessionStore(options: MemorySessionStoreOptions = {}): SessionStore {
  const life = { ...DEFAULT_LIFETIMES, ...options.lifetimes };
  const max = options.maxSessions ?? 50_000;
  // Sprint 11 (red team RT-2): anonymous sessions have their own cap and only ever evict each other.
  // Before, a flood of anonymous visits (50 000 requests, 1.6 s) evicted signed-in sessions.
  const maxAnonymous = Math.min(max, options.maxAnonymousSessions ?? Math.ceil(max / 2));
  const now = options.now ?? Date.now;
  const rows = options.map ?? new Map<string, { principal: SessionPrincipal | null; createdAt: number; expiresAt: number }>();
  /** The anonymous rows' hashes, oldest first. */
  const anonymous = new Set<string>();
  for (const [hash, row] of rows) if (!row.principal) anonymous.add(hash);
  const dev = options.map ? null : devSessionsFor(options.name);
  const drop = (hash: string) => {
    anonymous.delete(hash);
    const had = rows.delete(hash);
    // Also when this process does not hold the row (its file was not trusted): removed is removed.
    dev?.remove(hash);
    return had;
  };
  /**
   * Runs one operation of the store. Under `luxel dev`, first on what the files say now: a session
   * another process removed is dropped here, one it opened is taken in.
   */
  /** Expired sessions the last look at the files removed before they were rows here (counted by purgeExpired). */
  let expiredOnDisk = 0;
  /** The last look saw a listed file disappear: another host was changing the directory during it. */
  let movedOnDisk = false;
  const run = <T>(operation: () => T, at = now()): T => {
    if (dev) {
      const { present, added, expired, moved } = dev.look(at, (hash) => rows.has(hash));
      expiredOnDisk = expired;
      movedOnDisk = moved;
      for (const hash of [...rows.keys()]) {
        if (!present.has(hash)) {
          anonymous.delete(hash);
          rows.delete(hash);
        }
      }
      for (const [hash, row] of added) {
        rows.set(hash, row);
        // Also for a row this process already held: what the file says now decides.
        if (row.principal) anonymous.delete(hash);
        else anonymous.add(hash);
      }
    }
    return operation();
  };
  const purge = (at = now()) => {
    let n = 0;
    for (const [hash, row] of rows) {
      if (row.expiresAt > at) continue;
      try {
        n += Number(drop(hash));
      } catch {
        // Its file could not be removed: the row stays, and every resolve still refuses it as expired.
      }
    }
    return n;
  };
  const sweeper = setInterval(() => {
    try {
      run(() => purge());
    } catch (error) {
      console.warn(`luxel dev: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, 60_000);
  sweeper.unref();
  const oldest = (set: Iterable<string>) => set[Symbol.iterator]().next().value as string | undefined;
  /**
   * `replacing`: a session this one replaces and that is still a row (under `luxel dev` it is
   * removed after the new file is written). It takes no room and is not the one evicted.
   */
  const open = (principal: SessionPrincipal | null, replacing: string | null = null): SessionRecord => {
    const leaving = replacing !== null && rows.has(replacing) ? replacing : null;
    const others = function* (set: Iterable<string>) {
      for (const hash of set) if (hash !== leaving) yield hash;
    };
    const anonymousCount = () => anonymous.size - Number(leaving !== null && anonymous.has(leaving));
    const count = () => rows.size - Number(leaving !== null && rows.has(leaving));
    const id = newSessionId();
    const createdAt = now();
    const kept = { principal: principal ? freeze(principal) : null, createdAt, expiresAt: createdAt + (principal ? life.authenticatedMs : life.anonymousMs) };
    const hash = hashSessionId(id);
    // The file first, before room is made for it: if it cannot be written, the session does not
    // exist anywhere and nobody was evicted for it.
    dev?.add(hash, kept);
    if (!principal) {
      if (anonymousCount() >= maxAnonymous) purge();
      if (anonymousCount() >= maxAnonymous) drop(oldest(others(anonymous)) as string);
    }
    if (count() >= max) purge();
    // Room for a signed-in session is taken from anonymous ones first; a signed-in session is
    // evicted only by another sign-in (which takes valid credentials), never by an anonymous visit.
    if (count() >= max) drop((oldest(others(anonymous)) ?? oldest(others(rows.keys()))) as string);
    rows.set(hash, kept);
    if (!principal) anonymous.add(hash);
    return sessionRecord(id, kept);
  };
  return {
    kind: 'memory',
    shared: false,
    async resolve(id) {
      if (!isSessionId(id)) return null;
      return run(() => {
        const hash = hashSessionId(id);
        const row = rows.get(hash);
        if (!row) return null;
        if (row.expiresAt <= now()) {
          // Expired is expired, also when its file cannot be removed right now.
          try {
            drop(hash);
          } catch {
            anonymous.delete(hash);
            rows.delete(hash);
          }
          return null;
        }
        return sessionRecord(id, row);
      });
    },
    async createAnonymous() {
      return run(() => open(null));
    },
    async rotate(previousId, principal) {
      return run(() => {
        const previous = previousId && isSessionId(previousId) ? hashSessionId(previousId) : null;
        if (!dev) {
          if (previous) drop(previous);
          return open(principal);
        }
        // Under `luxel dev` the new session's file is written first: if that fails, the previous
        // session is as it was (and the id of the new one was given to nobody).
        const record = open(principal, previous);
        try {
          if (previous) drop(previous);
        } catch (error) {
          // The previous session could not be removed: the new one is given to nobody, so it goes.
          drop(hashSessionId(record.id));
          throw error;
        }
        return record;
      });
    },
    async logout(id) {
      if (isSessionId(id)) run(() => drop(hashSessionId(id)));
    },
    async revokeUser(userId) {
      const once = () =>
        run(() => {
          let n = 0;
          for (const [hash, row] of rows) if (row.principal?.userId === userId) n += Number(drop(hash));
          return n;
        });
      let total = once();
      // Under `luxel dev`, another host may replace a session of this user while the directory is
      // being read (the old file listed and gone, the new one not listed). The revocation is done
      // when a whole look saw the directory still and found nothing of the user's.
      for (let pass = 0; dev && movedOnDisk && pass < 16; pass++) total += once();
      return total;
    },
    async purgeExpired(at) {
      // The files are looked at with the same cutoff the caller gave.
      return run(() => purge(at) + (dev ? expiredOnDisk : 0), at);
    },
    async close() {
      clearInterval(sweeper);
      dev?.release();
    },
  };
}

const freeze = (p: SessionPrincipal): SessionPrincipal => Object.freeze({ userId: p.userId, ...(p.roles ? { roles: Object.freeze([...p.roles]) } : {}), ...(p.displayName ? { displayName: p.displayName } : {}) });

/* ------------------------------------------------------------------ */
/* Delegated (the app's backend is the authority)                      */
/* ------------------------------------------------------------------ */

/**
 * What the app's backend implements. Every call names the session by `hashSessionId(id)`: the
 * backend never sees the id (nor the cookie), and luxel-host keeps nothing. The backend decides
 * whether a session is valid (its own expiry, revocation, the user still active…) and may keep
 * its own credentials for it (the pilot application: the JWT FastAPI issued, which never leaves the server).
 */
export interface SessionDelegate {
  /** Opens a session under `key`; `principal` null for an anonymous one. */
  open(key: string, session: { principal: SessionPrincipal | null; createdAt: number; expiresAt: number }): Promise<void>;
  /** The session under `key` if the backend still considers it valid, else null. */
  validate(key: string): Promise<{ principal: SessionPrincipal | null; createdAt: number; expiresAt: number } | null>;
  revoke(key: string): Promise<void>;
  revokeUser(userId: string): Promise<number>;
  purge(now: number): Promise<number>;
}

export interface DelegatedSessionStoreOptions {
  lifetimes?: Partial<SessionLifetimes>;
  now?: () => number;
  /** Whether the backend is shared by every node (true for an app backend with its own database). */
  shared?: boolean;
}

export function createDelegatedSessionStore(delegate: SessionDelegate, options: DelegatedSessionStoreOptions = {}): SessionStore {
  const life = { ...DEFAULT_LIFETIMES, ...options.lifetimes };
  const now = options.now ?? Date.now;
  const open = async (principal: SessionPrincipal | null) => {
    const id = newSessionId();
    const createdAt = now();
    const kept = { principal, createdAt, expiresAt: createdAt + (principal ? life.authenticatedMs : life.anonymousMs) };
    await delegate.open(hashSessionId(id), kept);
    return sessionRecord(id, kept);
  };
  return {
    kind: 'delegated',
    shared: options.shared ?? true,
    async resolve(id) {
      if (!isSessionId(id)) return null;
      const kept = await delegate.validate(hashSessionId(id));
      // The backend decides; the expiry is checked here too (a backend that forgets is not trusted).
      return kept && kept.expiresAt > now() ? sessionRecord(id, kept) : null;
    },
    createAnonymous: () => open(null),
    async rotate(previousId, principal) {
      if (previousId && isSessionId(previousId)) await delegate.revoke(hashSessionId(previousId));
      return open(principal);
    },
    async logout(id) {
      if (isSessionId(id)) await delegate.revoke(hashSessionId(id));
    },
    revokeUser: (userId) => delegate.revokeUser(userId),
    purgeExpired: (at) => delegate.purge(at ?? now()),
  };
}

export interface HttpSessionDelegateOptions {
  /** The backend's session endpoint, e.g. "http://127.0.0.1:8000/internal/luxel/sessions". */
  url: string;
  /** Shared secret between luxel-host and the backend (an environment variable; never logged). */
  secret: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/**
 * A SessionDelegate over HTTP: POST <url>/<op> with a JSON body and `Authorization: Bearer
 * <secret>`. The backend answers JSON (`validate`: the session or null; `revokeUser`, `purge`:
 * { count }). Server to server only; nothing here reaches a browser.
 */
export function httpSessionDelegate(options: HttpSessionDelegateOptions): SessionDelegate {
  if (!/^https?:\/\//.test(options.url)) throw new Error('session delegate: url must be http(s)');
  if (options.secret.length < 32) throw new Error('session delegate: the shared secret must be at least 32 characters');
  const doFetch = options.fetch ?? fetch;
  const call = async (op: string, body: unknown): Promise<unknown> => {
    const response = await doFetch(`${options.url.replace(/\/$/, '')}/${op}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${options.secret}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs ?? 5_000),
    });
    // The status only: the backend's body is not echoed (it could carry anything).
    if (!response.ok) throw new Error(`session delegate: ${op} answered HTTP ${response.status}`);
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  };
  const count = (value: unknown) => (typeof (value as { count?: unknown })?.count === 'number' ? (value as { count: number }).count : 0);
  return {
    open: async (key, session) => void (await call('open', { key, ...session })),
    validate: async (key) => {
      const value = (await call('validate', { key })) as { principal: SessionPrincipal | null; createdAt: number; expiresAt: number } | null;
      if (!value || typeof value.expiresAt !== 'number' || typeof value.createdAt !== 'number') return null;
      const p = value.principal;
      if (p !== null && (typeof p?.userId !== 'string' || (p.roles !== undefined && !(Array.isArray(p.roles) && p.roles.every((r) => typeof r === 'string'))))) return null;
      return { principal: p, createdAt: value.createdAt, expiresAt: value.expiresAt };
    },
    revoke: async (key) => void (await call('revoke', { key })),
    revokeUser: async (userId) => count(await call('revoke-user', { userId })),
    purge: async (now) => count(await call('purge', { now })),
  };
}

/* ------------------------------------------------------------------ */
/* What a host's bindings need                                         */
/* ------------------------------------------------------------------ */

export interface StoreSessions {
  resolveSession(cookieHeader: string | undefined): Promise<{ id: string; userId: string | null; csrfToken: string; roles?: readonly string[]; displayName?: string } | null>;
  startSession(): Promise<{ session: { id: string; userId: null; csrfToken: string }; setCookie: string }>;
  /** Login: rotates the session; returns the cookie to set. */
  login(previousId: string | null, principal: SessionPrincipal): Promise<{ record: SessionRecord; setCookie: string }>;
  /** Logout: ends the session in the store (every node); returns the cookie that clears it. */
  logout(id: string): Promise<string>;
  store: SessionStore;
}

/** resolveSession / startSession / login / logout over a SessionStore, with the `__Host-` cookie. */
export function storeSessions(store: SessionStore, options: { cookie?: string; now?: () => number } = {}): StoreSessions {
  const name = options.cookie ?? SESSION_COOKIE;
  const now = options.now ?? Date.now;
  return {
    store,
    async resolveSession(cookieHeader) {
      const id = readSessionCookie(cookieHeader, name);
      const record = id ? await store.resolve(id) : null;
      if (!record) return null;
      const p = record.principal;
      return { id: record.id, userId: p?.userId ?? null, csrfToken: record.csrfToken, ...(p?.roles ? { roles: p.roles } : {}), ...(p?.displayName ? { displayName: p.displayName } : {}) };
    },
    async startSession() {
      const record = await store.createAnonymous();
      return { session: { id: record.id, userId: null, csrfToken: record.csrfToken }, setCookie: sessionSetCookie(record, now(), name) };
    },
    async login(previousId, principal) {
      const record = await store.rotate(previousId, principal);
      return { record, setCookie: sessionSetCookie(record, now(), name) };
    },
    async logout(id) {
      await store.logout(id);
      return clearedSessionCookie(name);
    },
  };
}
