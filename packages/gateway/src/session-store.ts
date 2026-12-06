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
//     request; expiry is checked on every resolve and `purgeExpired` deletes the rows (memory and
//     PostgreSQL, Sprint 12.6 E6: also a session opened for a request and never read after its confirmation).
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { devSessionsFor } from './dev-session-file.js';
import { failureFields, jsonLogger } from './log.js';

export interface SessionPrincipal {
  userId: string;
  roles?: readonly string[];
  /** Shown by the app (e.g. "Valeria Quispe"); never a secret. */
  displayName?: string;
  /**
   * Sprint 13.5 (ADR-065, `identity.mode: "gateway-jwt"`): what the session is bound to, a hash of the
   * gateway token's issuer and subject (identity.ts `identityKey`). Set by luxel-host only; a store
   * keeps it with the principal and gives it back as it was (luxel-host checks that when it opens a
   * session, and refuses to serve one it cannot bind).
   */
  identityKey?: string;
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
  /**
   * The live session with this id, or null (unknown, expired, logged out or revoked). S1u (ADR-065 §24): a
   * PROVISIONAL session (opened with `pendingUntil`, not confirmed yet) is not returned, unless the call says
   * `provisional: true`: only the request that opened the session asks that way (luxel-host, for its own open), so
   * no other request can act with a session before it is confirmed.
   */
  resolve(id: string, options?: ResolveOptions): Promise<SessionRecord | null>;
  createAnonymous(options?: OpenOptions): Promise<SessionRecord>;
  /** Login: drops `previousId` (if any) and opens a new session (new id, new CSRF token). */
  rotate(previousId: string | null, principal: SessionPrincipal, options?: OpenOptions): Promise<SessionRecord>;
  /** Ends this session everywhere. */
  logout(id: string): Promise<void>;
  /** Ends every session of a user everywhere (an administrator's revocation). Returns how many. */
  revokeUser(userId: string): Promise<number>;
  /**
   * Sprint 13.5 (S1 review S1k/S1l, ADR-065 §16-§17): this user's revocation counter, shared like the sessions.
   * `revokeUser` raises it and deletes the user's sessions as ONE atomic step; `rotate` given
   * `{ revocationEpoch }` opens only if the counter still has that value, atomically with any revocation, and throws
   * `SessionRevokedError` otherwise. luxel-host under `identity.mode: "gateway-jwt"` reads it before the open and
   * passes it. Required in that mode (the bundled stores have it; a delegated store has it when its delegate does).
   */
  revocationEpoch?(userId: string): Promise<number>;
  /**
   * S1m (ADR-065 §18): ends the session under `id` whether or not its open has landed yet: it deletes it if present
   * and leaves a tombstone until the longest session lifetime has passed; an open under a tombstoned id is refused,
   * atomically. luxel-host undoes an open with it (the open's answer may be lost while the open is still pending).
   * Required under gateway-jwt.
   */
  abandon?(id: string): Promise<void>;
  /**
   * S1p (ADR-065 §21): the session read inside `tx`, a transaction of the event store on the SAME database, with its
   * row locked against a concurrent close or revocation until that transaction ends (PostgreSQL: FOR SHARE; logout,
   * revokeUser and abandon take conflicting locks). Only a store whose sessions live on that database has it.
   * S1u: never a provisional session (no event acts with a session before it is confirmed).
   */
  resolveLocked?(tx: unknown, id: string, options?: { lock?: boolean }): Promise<SessionRecord | null>;
  /**
   * ADR-065 §24 (M-OPEN): a session opened with `pendingUntil` is PROVISIONAL: it ends by itself at that deadline,
   * and until it is confirmed only `resolve(id, { provisional: true })` returns it (S1u). `confirm` removes the
   * deadline, atomically with abandon, revocation and logout: true when the session is live after the call (also
   * one confirmed before), false when it is gone (expired, past its deadline, abandoned, revoked, closed). It
   * answers false ONLY when it knows the session is not confirmed: a call whose outcome it does not know (a lost
   * or malformed answer of its backend) must reject. `abandon` ends a confirmed session too, and a confirmation
   * that arrives after it answers false. Required under gateway-jwt: luxel-host confirms an open before anything of
   * the response that delivers its cookie is written, checks the request once more after it, and abandons the
   * session when that check refuses; a session that was never confirmed ends by itself, whatever happened to the
   * request.
   */
  confirm?(id: string): Promise<boolean>;
  /**
   * 0.2.0-beta.1 (B3, ADR-065 §26): a session opened with `sealed: true` stays SEALED after its confirmation: no
   * reader but the request that opened it (`resolve(id, { provisional: true })`) is given it, `resolveLocked` never,
   * and it still ends by itself at its `pendingUntil`. `unseal` makes it an ordinary session: true when it is live,
   * confirmed and unsealed after the call (also one unsealed before); false when the store knows this call unsealed
   * nothing (the session is gone or was never confirmed, or the call was stopped before it could commit); a call
   * whose outcome it does not know must reject. `timeoutMs` as for `resolve`. luxel-host calls it once, after the
   * last store read of the response that delivers the session and before its head, and never for a request it
   * refuses: so a refused request leaves no session anybody can use, whether or not its `abandon` reached the store.
   * A store that has it must honour `sealed`; luxel-host seals its opens only with a store that has it (PostgreSQL).
   */
  unseal?(id: string, options?: { timeoutMs?: number }): Promise<boolean>;
  /**
   * Deletes expired sessions. Returns how many. Sprint 12.6, E6 (memory, PostgreSQL): also a session opened with
   * `pendingUntil` that was never resolved after its confirmation by that deadline plus the store's `unusedMs` (the
   * confirmed orphan of GAPS, whose id was delivered to nobody: luxel-host reads a session once more after `confirm`
   * before the head of the response that delivers it, so a delivered session is never taken).
   */
  purgeExpired(now?: number): Promise<number>;
  /**
   * Sprint 12.6 (E4, the clock margin): the store's REFERENCE CLOCK, epoch ms as its backend reads it now (PostgreSQL:
   * the database's clock; a delegated store: its backend's, when the delegate has `now`). luxel-host compares its own
   * clock with it at start: readiness holds only once the skew is proven within the clock margin
   * (LUXEL_OPEN_CLOCK_MARGIN_MS); beyond it LUXEL-C001, undecided LUXEL-C002 (retried). Never used to judge a
   * session. A store whose clock is the host's own (memory) has none.
   */
  now?(): Promise<number>;
  /** Releases what the adapter holds (timers, pools it owns). */
  close?(): Promise<void>;
}

/** How a session is read (`SessionStore.resolve`). */
export interface ResolveOptions {
  /**
   * S1u (ADR-065 §24): also a provisional session, before its deadline. Asked only by the request that opened the
   * session (it alone holds the id until the response that delivers the cookie is written).
   */
  provisional?: boolean;
  /**
   * B3 (0.2.0-beta.1, ADR-065 §13): how long the caller still waits for this answer (ms, a positive integer): the
   * remaining delivery time of the response gate's final read. The caller stops waiting at that bound whatever the
   * store does (a later answer is ignored); a store that can stop a call that waits (PostgreSQL: a row lock) bounds
   * that call by it so it does not hold its connection past the bound. Other stores ignore it.
   */
  timeoutMs?: number;
}

/**
 * Sprint 13.5 (S1 review S1k, ADR-065 §16): `id`, the id the new session must have, chosen by the caller before the
 * call, so that an open whose answer is lost (the store recorded it, then the call failed) can still be closed.
 * A store must use it as given (a valid session id) or refuse.
 */
export interface OpenOptions {
  id?: string;
  /**
   * S1l (ADR-065 §17): open only if the user's revocation counter still has this value, atomically with any
   * `revokeUser` (else throw `SessionRevokedError`). Given by luxel-host for a signed-in open under gateway-jwt.
   */
  revocationEpoch?: number;
  /**
   * ADR-065 §24 (M-OPEN): open the session PROVISIONAL: it ends by itself at this time (epoch ms, chosen by the host)
   * unless `confirm` removes the deadline first. Given by luxel-host under gateway-jwt.
   */
  pendingUntil?: number;
  /**
   * E4 x E6 review fix (Codex r1, finding 2): with `pendingUntil`, the clock margin the opening host proved at start
   * (LUXEL_OPEN_CLOCK_MARGIN_MS: its clock within this many ms of the store's reference clock). A store shared by
   * several hosts (PostgreSQL) keeps the unused mark of the session (E6) twice this margin longer, so a sweep run with
   * the clock of another host proven within the same margin (up to twice the margin ahead) never takes a session the
   * opening host is still delivering. Ignored by a store whose hosts share one clock (memory). Given by luxel-host.
   * 0.2.0-beta.1 (B4, ADR-065 §25): the same store also keeps a provisional session that is still unconfirmed until
   * `pendingUntil` plus twice this margin before its sweep may take it, so a host up to twice the margin ahead never
   * sweeps a session the opening host can still confirm; the confirmation cutoff stays `pendingUntil` (opener's clock).
   */
  clockMarginMs?: number;
  /**
   * 0.2.0-beta.1 (B3, ADR-065 §26): with `pendingUntil`, open the session SEALED (see `SessionStore.unseal`). Given by
   * luxel-host only to a store that has `unseal`.
   */
  sealed?: boolean;
}

/** S1l (ADR-065 §17): the user was revoked between the read of the revocation counter and the open: nothing opened. */
export class SessionRevokedError extends Error {
  constructor() {
    super('session store: the user was revoked while the session was being opened');
    this.name = 'SessionRevokedError';
  }
}

/** The id an open uses: the caller's (checked), or a new one. */
const idFor = (options: OpenOptions | undefined): string => {
  if (options?.id === undefined) return newSessionId();
  if (!isSessionId(options.id)) throw new Error('session store: an open was given an invalid session id');
  return options.id;
};

/** S1m (ADR-065 §18): how long an idle revocation counter is kept for a user with no session (10 minutes). */
const RETAIN_MS = 600_000;

export interface SessionLifetimes {
  anonymousMs: number;
  authenticatedMs: number;
}

export const DEFAULT_LIFETIMES: Readonly<SessionLifetimes> = Object.freeze({ anonymousMs: 30 * 60_000, authenticatedMs: 8 * 60 * 60_000 });

/**
 * S1n (ADR-065 §19): how long a tombstone of an abandoned id is kept: the longest lifetime the store gives any session
 * (sessions are never extended). An open's expiry is fixed when it is sent, before the abandon; so an open that lands
 * after the tombstone is gone is already expired, whatever kind of session it opens.
 */
function tombstoneMs(life: SessionLifetimes): number {
  return Math.max(life.anonymousMs, life.authenticatedMs);
}

/**
 * Sprint 12.6, E6 (GAPS: the confirmed orphan session): how long after its delivery deadline (`pendingUntil`,
 * gateway-jwt) the expiry sweep removes a session that was never read after its confirmation. luxel-host reads it once
 * more after `confirm`, before the head of the response that delivers its cookie (the check after confirm): that read
 * (or any later one) clears the mark, so only a session whose delivery never got that far is removed.
 */
export const DEFAULT_UNUSED_SESSION_MS = 30 * 60_000;

/** The `unusedMs` a store was given (a positive integer of milliseconds), or the default. */
function unusedSessionMs(value: number | undefined): number {
  if (value === undefined) return DEFAULT_UNUSED_SESSION_MS;
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error('session store: unusedMs must be a positive integer of milliseconds');
  return value;
}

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
   * Sprint 12.6, E6: how long after its delivery deadline (gateway-jwt) the sweep removes a session never read since its
   * confirmation (default DEFAULT_UNUSED_SESSION_MS, 30 minutes).
   */
  unusedMs?: number;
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
  const unusedMs = unusedSessionMs(options.unusedMs);
  const rows = options.map ?? new Map<string, { principal: SessionPrincipal | null; createdAt: number; expiresAt: number }>();
  /**
   * S1k/S1m (ADR-065 §16, §18): each user's revocation counter (one process: the memory store is not shared). Every
   * value comes from one sequence and is never given twice, so an entry may be dropped (purge: no session of the user,
   * untouched for RETAIN_MS) without an open that read it ever seeing the same value again: it is refused instead.
   */
  const epochs = new Map<string, { value: number; touched: number }>();
  let epochSequence = 0;
  /** S1m: tombstones of abandoned ids (hash → until), so an open that lands after its undo is refused. */
  const tombstones = new Map<string, number>();
  /**
   * ADR-065 §24 (M-OPEN): provisional rows (hash → deadline). A provisional session is live until its deadline and
   * is kept in this process only (under `luxel dev` a session's file is written when it is confirmed).
   */
  const pendingRows = new Map<string, number>();
  /**
   * Sprint 12.6, E6: the rows opened with a delivery deadline that were not read since their confirmation (hash → when
   * the sweep removes them: the deadline plus unusedMs). A confirmed one whose id was delivered to nobody (the confirmed
   * orphan) ends here instead of at its ordinary expiry. In this process only.
   */
  const unusedRows = new Map<string, number>();
  /** The anonymous rows' hashes, oldest first. */
  const anonymous = new Set<string>();
  for (const [hash, row] of rows) if (!row.principal) anonymous.add(hash);
  const dev = options.map ? null : devSessionsFor(options.name);
  const drop = (hash: string) => {
    anonymous.delete(hash);
    pendingRows.delete(hash);
    unusedRows.delete(hash);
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
        // A provisional row has no file until it is confirmed (it is this process's alone): no file is not a removal.
        if (!present.has(hash) && !pendingRows.has(hash)) {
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
    // S1m (ADR-065 §18): bounded bookkeeping: expired tombstones, and the counters of users with no session left that
    // nobody read or raised for RETAIN_MS (an open still in flight then finds no counter and is refused).
    for (const [hash, until] of tombstones) if (until <= at) tombstones.delete(hash);
    // ADR-065 §24: a provisional session whose confirmation never came is gone.
    for (const [hash, until] of pendingRows) if (until <= at) drop(hash);
    let n = 0;
    // E6: and a session opened for a request and never read since its confirmation, past its bound (the confirmed orphan).
    // A copy: a mark put back below (its file could not be removed) is not visited again by this sweep.
    for (const [hash, until] of [...unusedRows]) {
      if (until > at) continue;
      try {
        n += Number(drop(hash));
      } catch {
        // Its file could not be removed (`luxel dev`): the mark, which `drop` cleared first, is kept until the unlink
        // succeeds, so the next sweep (which takes the file in again) retries it (r2 review, minor 3).
        unusedRows.set(hash, until);
      }
    }
    if (epochs.size > 0) {
      const holding = new Set<string>();
      for (const row of rows.values()) if (row.principal) holding.add(row.principal.userId);
      for (const [userId, entry] of epochs) if (!holding.has(userId) && entry.touched + RETAIN_MS <= at) epochs.delete(userId);
    }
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
      jsonLogger('warn', 'luxel.dev.sweep', failureFields(error));
    }
  }, 60_000);
  sweeper.unref();
  const oldest = (set: Iterable<string>) => set[Symbol.iterator]().next().value as string | undefined;
  /**
   * `replacing`: a session this one replaces and that is still a row (under `luxel dev` it is
   * removed after the new file is written). It takes no room and is not the one evicted.
   */
  const open = (principal: SessionPrincipal | null, replacing: string | null = null, chosen?: OpenOptions): SessionRecord => {
    const leaving = replacing !== null && rows.has(replacing) ? replacing : null;
    const others = function* (set: Iterable<string>) {
      for (const hash of set) if (hash !== leaving) yield hash;
    };
    const anonymousCount = () => anonymous.size - Number(leaving !== null && anonymous.has(leaving));
    const count = () => rows.size - Number(leaving !== null && rows.has(leaving));
    const id = idFor(chosen);
    if (chosen?.pendingUntil !== undefined && !Number.isSafeInteger(chosen.pendingUntil)) throw new Error('session store: an open was given an invalid deadline');
    if (rows.has(hashSessionId(id))) throw new Error('session store: that session id is already open');
    // S1m: an id abandoned before its open landed is never opened (in the same synchronous step as the insert).
    const tomb = tombstones.get(hashSessionId(id));
    if (tomb !== undefined && tomb > now()) throw new Error('session store: that session id was abandoned');
    const createdAt = now();
    const kept = { principal: principal ? freeze(principal) : null, createdAt, expiresAt: createdAt + (principal ? life.authenticatedMs : life.anonymousMs) };
    const hash = hashSessionId(id);
    // The file first, before room is made for it: if it cannot be written, the session does not
    // exist anywhere and nobody was evicted for it. A provisional session gets its file when it is confirmed.
    if (chosen?.pendingUntil === undefined) dev?.add(hash, kept);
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
    if (chosen?.pendingUntil !== undefined) {
      pendingRows.set(hash, chosen.pendingUntil);
      unusedRows.set(hash, chosen.pendingUntil + unusedMs);
    }
    return sessionRecord(id, kept);
  };
  /** The row under `hash` if live: not expired and, for a provisional one, before its deadline. */
  const liveRow = (hash: string) => {
    const row = rows.get(hash);
    if (!row) return null;
    const until = pendingRows.get(hash);
    if (row.expiresAt <= now() || (until !== undefined && until <= now())) {
      // Expired is expired, also when its file cannot be removed right now.
      try {
        drop(hash);
      } catch {
        anonymous.delete(hash);
        pendingRows.delete(hash);
        unusedRows.delete(hash);
        rows.delete(hash);
      }
      return null;
    }
    return row;
  };
  return madeHere({
    kind: 'memory',
    shared: false,
    async resolve(id, options) {
      if (!isSessionId(id)) return null;
      return run(() => {
        const hash = hashSessionId(id);
        const row = liveRow(hash);
        // S1u (ADR-065 §24): a provisional session is given to the request that opened it and to no other.
        if (!row || (pendingRows.has(hash) && options?.provisional !== true)) return null;
        // E6: the first read after its confirmation (luxel-host's check before the head of the response that delivers
        // it, or a later request) clears the mark: a delivered session was always read so, a refused one may not be.
        if (!pendingRows.has(hash)) unusedRows.delete(hash);
        return sessionRecord(id, row);
      });
    },
    async confirm(id) {
      if (!isSessionId(id)) return false;
      return run(() => {
        const hash = hashSessionId(id);
        const row = liveRow(hash);
        if (!row) return false;
        if (pendingRows.has(hash)) {
          dev?.add(hash, row);
          pendingRows.delete(hash);
        }
        return true;
      });
    },
    async createAnonymous(options) {
      return run(() => open(null, null, options));
    },
    async rotate(previousId, principal, options) {
      return run(() => {
        // S1l (ADR-065 §17): the open is conditional on the user's revocation counter, in the same step as the insert.
        if (options?.revocationEpoch !== undefined && epochs.get(principal.userId)?.value !== options.revocationEpoch) throw new SessionRevokedError();
        const previous = previousId && isSessionId(previousId) ? hashSessionId(previousId) : null;
        if (!dev) {
          if (previous) drop(previous);
          return open(principal, null, options);
        }
        // Under `luxel dev` the new session's file is written first: if that fails, the previous
        // session is as it was (and the id of the new one was given to nobody).
        const record = open(principal, previous, options);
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
    async revocationEpoch(userId) {
      const at = now();
      const entry = epochs.get(userId) ?? { value: ++epochSequence, touched: at };
      entry.touched = at;
      epochs.set(userId, entry);
      return entry.value;
    },
    async abandon(id) {
      if (!isSessionId(id)) return;
      run(() => {
        const hash = hashSessionId(id);
        tombstones.set(hash, now() + tombstoneMs(life));
        if (rows.has(hash)) drop(hash);
      });
    },
    async revokeUser(userId) {
      // S1l (ADR-065 §17): the counter is raised in the same synchronous step as the deletes (one process): an open
      // that read it before is refused by `rotate` (it holds the old value), any later open is not revoked.
      epochs.set(userId, { value: ++epochSequence, touched: now() });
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
  });
}

/* ------------------------------------------------------------------ */
/* Provenance (ninth owner set, stage S1-A: LUXEL-M002)                 */
/* ------------------------------------------------------------------ */

/**
 * The stores createMemorySessionStore made, each with its own properties as made. luxel-host admits a session store
 * under gateway-jwt by where it came from, never by the `kind` it declares (docs/guide/support-matrix.md): a copy, a
 * proxy or a relabelled object of any store is not one of these, nor is one of these whose properties were replaced,
 * added or removed since (its prototype included).
 */
const madeStores = new WeakMap<object, readonly (readonly [string | symbol, unknown])[]>();
const ownValues = (store: object) => Reflect.ownKeys(store).map((key) => [key, Object.getOwnPropertyDescriptor(store, key)?.value] as const);
function madeHere(store: SessionStore): SessionStore {
  madeStores.set(store, ownValues(store));
  return store;
}
/**
 * Each store watchSessionStore made: the store it watches and the functions it took from it when it was made (the ones
 * its methods call, whatever the store's properties hold later).
 */
const watchedStores = new WeakMap<object, { store: SessionStore; took: ReadonlyMap<string | symbol, unknown> }>();

/** True when `store` is one createMemorySessionStore made, unchanged (luxel-host's check; a watched store is unwrapped first). */
export function isMemorySessionStore(store: unknown): boolean {
  const made = typeof store === 'object' && store !== null ? madeStores.get(store) : undefined;
  if (!made || Object.getPrototypeOf(store) !== Object.prototype) return false;
  const now = Reflect.ownKeys(store as object);
  return now.length === made.length && made.every(([key, value]) => {
    const property = Object.getOwnPropertyDescriptor(store, key);
    return property !== undefined && 'value' in property && Object.is(property.value, value);
  });
}
/**
 * The store under every watchSessionStore layer of `store` (itself when it is not a watched store), or null when a
 * layer does not stand for the store beneath it as that store is NOW: a method the layer took when it was made is not
 * the one the store holds (replaced while the layer was made and put back since, or replaced since), or the layer's
 * `kind`, `shared` or set of properties differ. So what is judged at the bottom (the factory's own methods) is what
 * every layer above it calls.
 */
export function watchedSessionStore(store: SessionStore): SessionStore | null {
  let outer: object = store;
  for (let layer = watchedStores.get(outer); layer; layer = watchedStores.get(outer)) {
    const inner = layer.store;
    const keys = Reflect.ownKeys(inner);
    const same = (key: string | symbol) => {
      const value: unknown = Object.getOwnPropertyDescriptor(inner, key)?.value;
      return Object.hasOwn(outer, key) && Object.is(typeof value === 'function' ? layer.took.get(key) : (outer as Record<string | symbol, unknown>)[key], value);
    };
    if (keys.length !== Reflect.ownKeys(outer).length || !keys.every(same)) return null;
    outer = inner;
  }
  return outer as SessionStore;
}

/** A call watchSessionStore shows its watcher: the method and a copy of its arguments (a value that cannot be copied is undefined). */
export interface SessionStoreCall {
  readonly method: string;
  readonly args: readonly unknown[];
}

/**
 * What a watcher of a session store may do (watchSessionStore): see each call, delay it, or fail it. It never
 * changes an argument or an answer: the store is called with the arguments it was given and its answer is returned
 * as it is.
 */
export interface SessionStoreWatch {
  /** Before the call reaches the store (run first, synchronously): it may wait, or throw (the store is not called). */
  before?(call: SessionStoreCall): void | Promise<void>;
  /** After the store answered (a copy of the answer): it may wait, or throw (the answer is lost; the call was applied). */
  after?(call: SessionStoreCall, answer: unknown): void | Promise<void>;
  /** The call failed: the store, `before` or `after` threw (that error is rethrown as it is). */
  failed?(call: SessionStoreCall, error: unknown): void;
}

const copyOf = (value: unknown): unknown => {
  try {
    return structuredClone(value);
  } catch {
    return undefined;
  }
};

/**
 * Ninth owner set (stage S1-A, docs/guide/support-matrix.md): the one way to wrap a bundled session store that
 * luxel-host still admits under gateway-jwt (instrumentation, fault injection in tests). The wrapper has the store's
 * methods, each calling the store's own method with the arguments it was given and returning its answer unchanged;
 * the watcher only sees, delays or fails calls. luxel-host judges the store it wraps: a watched delegated or
 * third-party store is refused like the store itself. The functions the wrapper calls are the ones the store held
 * when it was wrapped, and luxel-host compares them with the store as it is when judged (watchedSessionStore): a
 * store altered while it was wrapped is refused, whatever it looks like afterwards.
 */
export function watchSessionStore(store: SessionStore, watch: SessionStoreWatch): SessionStore {
  const watched: Record<string, unknown> = {};
  const took = new Map<string | symbol, unknown>();
  for (const [method, own] of Object.entries(store) as [string, unknown][]) {
    if (typeof own !== 'function') {
      watched[method] = own;
      continue;
    }
    took.set(method, own);
    watched[method] = async (...args: unknown[]) => {
      const call: SessionStoreCall = Object.freeze({ method, args: Object.freeze(args.map(copyOf)) });
      try {
        await watch.before?.(call);
        // Reflect.apply: the function taken above is called itself, not an `apply` someone gave it.
        const answer: unknown = await Reflect.apply(own, store, args);
        await watch.after?.(call, copyOf(answer));
        return answer;
      } catch (error) {
        watch.failed?.(call, error);
        throw error;
      }
    };
  }
  const result = Object.freeze(watched) as unknown as SessionStore;
  watchedStores.set(result, { store, took });
  return result;
}

const freeze = (p: SessionPrincipal): SessionPrincipal => Object.freeze({ userId: p.userId, ...(p.roles ? { roles: Object.freeze([...p.roles]) } : {}), ...(p.displayName ? { displayName: p.displayName } : {}), ...(p.identityKey ? { identityKey: p.identityKey } : {}) });

/* ------------------------------------------------------------------ */
/* Delegated (the app's backend is the authority)                      */
/* ------------------------------------------------------------------ */

/**
 * What the app's backend implements. Every call names the session by `hashSessionId(id)`: the
 * backend never sees the id (nor the cookie), and luxel-host keeps nothing. The backend decides
 * whether a session is valid (its own expiry, revocation, the user still active…) and may keep
 * its own credentials for it (the pilot application: the JWT FastAPI issued, which never leaves the server).
 * `validate` returns the principal as `open` received it, every field included (Sprint 13.5: under
 * `identity.mode: "gateway-jwt"` the principal carries `identityKey`, which binds the session).
 */
export interface SessionDelegate {
  /** Opens a session under `key`; `principal` null for an anonymous one. */
  open(key: string, session: { principal: SessionPrincipal | null; createdAt: number; expiresAt: number }, condition?: { revocationEpoch?: number }): Promise<void>;
  /** The session under `key` if the backend still considers it valid, else null. */
  validate(key: string): Promise<{ principal: SessionPrincipal | null; createdAt: number; expiresAt: number; pendingUntil?: number | null } | null>;
  revoke(key: string): Promise<void>;
  revokeUser(userId: string): Promise<number>;
  purge(now: number): Promise<number>;
  /**
   * Sprint 13.5 (S1k/S1l, ADR-065 §16-§17): the user's revocation counter, in the database every node shares. The
   * backend must make `revokeUser` (raise the counter, delete the user's sessions) one atomic step, and `open` with
   * `revocationEpoch` conditional on the counter, atomically with it (answer 409 when it differs). Needed under
   * gateway-jwt.
   */
  revocationEpoch?(userId: string): Promise<number>;
  /**
   * S1m (ADR-065 §18): delete the session under `key` if present and keep a tombstone of `key` until `until`
   * (epoch ms); the backend refuses an open under a tombstoned key, atomically with this (e.g. both in one table
   * keyed by `key`). Needed under gateway-jwt.
   */
  abandon?(key: string, until: number): Promise<void>;
  /**
   * ADR-065 §24 (M-OPEN): `open` may carry `pendingUntil` (epoch ms): the session is then PROVISIONAL. The backend
   * keeps that deadline, answers `validate(key)` WITH it until the session is confirmed (S1u: that is how the store
   * knows the session is provisional and gives it to no request but the one that opened it), and answers null after
   * the deadline (the session is gone). `confirm(key)` removes the deadline, atomically with abandon and
   * revocation, and answers whether the session is live after it: true, or false when it is gone. S1u: it resolves
   * false ONLY for that explicit answer; an answer that is neither (an empty one, another shape) must reject: the
   * backend may have applied the confirmation. `abandon` ends a confirmed session too, and a `confirm` that arrives
   * after it answers false. Needed under gateway-jwt.
   */
  confirm?(key: string): Promise<boolean>;
  /**
   * Sprint 12.6 (E4): the backend's clock, epoch ms (the store's reference clock, `SessionStore.now`). A backend judges
   * the deadlines of provisional sessions with its own clock, so luxel-host compares its clock with this one at start.
   */
  now?(): Promise<number>;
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
  const open = async (principal: SessionPrincipal | null, chosen?: OpenOptions) => {
    const id = idFor(chosen);
    const createdAt = now();
    const kept = { principal, createdAt, expiresAt: createdAt + (principal ? life.authenticatedMs : life.anonymousMs) };
    // ADR-065 §24 (M-OPEN): a provisional open travels with its deadline; a backend that cannot confirm cannot take it.
    if (chosen?.pendingUntil !== undefined && !Number.isSafeInteger(chosen.pendingUntil)) throw new Error('session store: an open was given an invalid deadline');
    if (chosen?.pendingUntil !== undefined && !delegate.confirm) throw new Error('session store: a provisional open needs a delegate with confirm');
    const sent = chosen?.pendingUntil !== undefined ? { ...kept, pendingUntil: chosen.pendingUntil } : kept;
    await delegate.open(hashSessionId(id), sent, chosen?.revocationEpoch === undefined ? undefined : { revocationEpoch: chosen.revocationEpoch });
    return sessionRecord(id, kept);
  };
  return {
    kind: 'delegated',
    shared: options.shared ?? true,
    async resolve(id, options) {
      if (!isSessionId(id)) return null;
      const kept = await delegate.validate(hashSessionId(id));
      // The backend decides; the expiry is checked here too (a backend that forgets is not trusted), and so is the
      // deadline of a provisional session (ADR-065 §24).
      if (!kept || kept.expiresAt <= now()) return null;
      if (kept.pendingUntil !== undefined && kept.pendingUntil !== null) {
        // S1u: a provisional session (the backend answers with its deadline until it is confirmed) is given to the
        // request that opened it and to no other. A deadline that is not a number is refused.
        if (typeof kept.pendingUntil !== 'number' || kept.pendingUntil <= now() || options?.provisional !== true) return null;
      }
      return sessionRecord(id, { principal: kept.principal, createdAt: kept.createdAt, expiresAt: kept.expiresAt });
    },
    ...(delegate.confirm
      ? {
          async confirm(id: string) {
            if (!isSessionId(id)) return false;
            const answer: unknown = await (delegate.confirm as (k: string) => Promise<unknown>)(hashSessionId(id));
            // S1u: only true and false are answers. Anything else is an outcome that is not known (the backend may
            // have applied it): it rejects, and luxel-host ends that session with an acknowledged abandon.
            if (answer !== true && answer !== false) throw new Error('session store: the delegate answered a confirmation with neither true nor false');
            return answer;
          },
        }
      : {}),
    createAnonymous: (options) => open(null, options),
    async rotate(previousId, principal, options) {
      if (previousId && isSessionId(previousId)) await delegate.revoke(hashSessionId(previousId));
      return open(principal, options);
    },
    async logout(id) {
      if (isSessionId(id)) await delegate.revoke(hashSessionId(id));
    },
    revokeUser: (userId) => delegate.revokeUser(userId),
    purgeExpired: (at) => delegate.purge(at ?? now()),
    ...(delegate.revocationEpoch ? { revocationEpoch: (userId: string) => (delegate.revocationEpoch as (u: string) => Promise<number>)(userId) } : {}),
    ...(delegate.abandon ? { abandon: async (id: string) => { if (isSessionId(id)) await (delegate.abandon as (k: string, u: number) => Promise<void>)(hashSessionId(id), now() + tombstoneMs(life)); } } : {}),
    ...(delegate.now ? { now: () => (delegate.now as () => Promise<number>)() } : {}),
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
    // S1l: a conditional open the backend refuses because the user was revoked meanwhile.
    if (op === 'open' && response.status === 409) throw new SessionRevokedError();
    if (!response.ok) throw new Error(`session delegate: ${op} answered HTTP ${response.status}`);
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  };
  const count = (value: unknown) => (typeof (value as { count?: unknown })?.count === 'number' ? (value as { count: number }).count : 0);
  return {
    open: async (key, session, condition) => void (await call('open', { key, ...session, ...(condition?.revocationEpoch === undefined ? {} : { revocationEpoch: condition.revocationEpoch }) })),
    validate: async (key) => {
      const value = (await call('validate', { key })) as { principal: SessionPrincipal | null; createdAt: number; expiresAt: number; pendingUntil?: unknown } | null;
      if (!value || typeof value.expiresAt !== 'number' || typeof value.createdAt !== 'number') return null;
      // ADR-065 §24 (M-OPEN): a provisional session carries its deadline (a number); anything else there is refused.
      const pendingUntil = value.pendingUntil === undefined || value.pendingUntil === null ? null : typeof value.pendingUntil === 'number' ? value.pendingUntil : undefined;
      if (pendingUntil === undefined) return null;
      const p = value.principal;
      if (p !== null && (typeof p?.userId !== 'string' || (p.roles !== undefined && !(Array.isArray(p.roles) && p.roles.every((r) => typeof r === 'string'))))) return null;
      // Sprint 13.5: the identity binding, when the backend keeps it, is a string or the session is refused.
      if (p !== null && p.identityKey !== undefined && typeof p.identityKey !== 'string') return null;
      // An ordinary session is answered as before (three fields); a provisional one with its deadline.
      return { principal: p, createdAt: value.createdAt, expiresAt: value.expiresAt, ...(pendingUntil === null ? {} : { pendingUntil }) };
    },
    // ADR-065 §24 (M-OPEN): { confirmed: true } only when the backend holds the session live, its deadline removed;
    // { confirmed: false } when it is gone. S1u: any other answer (an empty body, {}, another value) is ambiguous:
    // the backend may have applied the confirmation, so it is a failure of the call, never "not confirmed".
    confirm: async (key) => {
      const confirmed = ((await call('confirm', { key })) as { confirmed?: unknown } | null)?.confirmed;
      if (confirmed !== true && confirmed !== false) throw new Error('session delegate: confirm answered neither confirmed: true nor confirmed: false');
      return confirmed;
    },
    revoke: async (key) => void (await call('revoke', { key })),
    // S1m (ADR-065 §18): delete if present, tombstone until `until`; a later open of the key is refused (409).
    abandon: async (key, until) => void (await call('abandon', { key, until })),
    revokeUser: async (userId) => count(await call('revoke-user', { userId })),
    purge: async (now) => count(await call('purge', { now })),
    // S1k (ADR-065 §16): { epoch } (a non-negative integer); anything else fails (closed).
    revocationEpoch: async (userId) => {
      const epoch = (await call('revocation-epoch', { userId }) as { epoch?: unknown } | null)?.epoch;
      if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 0) throw new Error('session delegate: revocation-epoch answered no epoch');
      return epoch;
    },
  };
}

/* ------------------------------------------------------------------ */
/* What a host's bindings need                                         */
/* ------------------------------------------------------------------ */

export interface StoreSessions {
  resolveSession(cookieHeader: string | undefined): Promise<{ id: string; userId: string | null; csrfToken: string; roles?: readonly string[]; displayName?: string } | null>;
  startSession(options?: OpenOptions): Promise<{ session: { id: string; userId: null; csrfToken: string }; setCookie: string }>;
  /** Login: rotates the session (under `options.id` when given); returns the cookie to set. */
  login(previousId: string | null, principal: SessionPrincipal, options?: OpenOptions): Promise<{ record: SessionRecord; setCookie: string }>;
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
    async startSession(options) {
      const record = await store.createAnonymous(options);
      return { session: { id: record.id, userId: null, csrfToken: record.csrfToken }, setCookie: sessionSetCookie(record, now(), name) };
    },
    async login(previousId, principal, options) {
      const record = await store.rotate(previousId, principal, options);
      return { record, setCookie: sessionSetCookie(record, now(), name) };
    },
    async logout(id) {
      await store.logout(id);
      return clearedSessionCookie(name);
    },
  };
}
