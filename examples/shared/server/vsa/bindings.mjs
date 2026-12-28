// What luxel-host needs from the lab's backend (examples/03-luxel points its config here):
// session lookup, anonymous sessions for public views, the hand-written login adapter, and, for
// the views written with defineEvent (examples/03-luxel/server/events.ts), the event store and
// the money format. All of it delegates to the same session store, business rules and
// PostgreSQL tables as 01, 02, 04 and 05.
import { formatCents } from '../../scenario-a/render.mjs';
import { getTransferService } from '../business.mjs';
import { INITIAL_CHECKING_BALANCE_CENTS } from '../data.mjs';
import { getDeviceStore, panelOps } from '../devices.mjs';
import { createDelegatedSessionStore, createMemorySessionStore, createRateLimiter, httpSessionDelegate, storeSessions } from '@luxel-framework/gateway';
import { labSessionStore, SESSION_TTL_MS } from '../session.mjs';
import { rolesOf, zoneOf } from '../roles.mjs';
import { createPool } from '../store/pg-latency.mjs';
import { agencyOps, ensurePilot, productOps } from '../pilot.mjs';
import { ensureLedger, ledgerOps } from '../ledger.mjs';
import { accountOps } from '../store/postgres.mjs';
import { proposeSurface } from './assistant.mjs';
import { createPgEventStore } from './event-store.mjs';
import { createLoginViewAdapter } from './login-view.mjs';

// Sprint 9 (ADR-039): sessions through the framework's SessionStore contract.
//   LUXEL_SESSION_STORE=memory     (default) one node; the baselines keep session.mjs
//   LUXEL_SESSION_STORE=postgres   @luxel-framework/postgres: several nodes, restarts keep sessions
//   LUXEL_SESSION_STORE=delegated  the app backend owns them (session-backend.mjs over HTTP:
//                                  LUXEL_SESSION_DELEGATE_URL, LUXEL_SESSION_DELEGATE_SECRET)
//   LUXEL_SESSION_STORE=lab        the baselines' session.mjs (a test host that mounts their /api login
//                                  in the same process: tests/security/hosts/gateway-host.mjs)
// LUXEL_RATE_STORE=memory|postgres: the gateway's rate limiters (postgres: one limit for every node).
const SESSION_STORE = process.env.LUXEL_SESSION_STORE ?? 'memory';
if (!['memory', 'postgres', 'delegated', 'lab'].includes(SESSION_STORE)) throw new Error('LUXEL_SESSION_STORE must be memory, postgres, delegated or lab');
const RATE_STORE = process.env.LUXEL_RATE_STORE ?? 'memory';
if (!['memory', 'postgres'].includes(RATE_STORE)) throw new Error('LUXEL_RATE_STORE must be memory or postgres');
const lifetimes = { anonymousMs: SESSION_TTL_MS.anonymous, authenticatedMs: SESSION_TTL_MS.authenticated };

let sharedPool = null;
/** One pool for the shared session table and rate buckets (reads pay the injected data latency). */
async function frameworkPool() {
  if (sharedPool) return sharedPool;
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for LUXEL_SESSION_STORE=postgres or LUXEL_RATE_STORE=postgres');
  const schema = process.env.LUXEL_PG_SCHEMA ?? 'public';
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw new Error('invalid LUXEL_PG_SCHEMA');
  const { default: pg } = await import('pg');
  sharedPool = createPool(pg, { connectionString: process.env.DATABASE_URL, max: Number(process.env.LUXEL_PG_POOL ?? 10), options: `-c search_path=${schema}` });
  sharedPool.on('error', (error) => console.error('postgres pool (sessions):', error.message));
  await sharedPool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`).catch(() => {});
  return sharedPool;
}
const pgModule = SESSION_STORE === 'postgres' || RATE_STORE === 'postgres' ? await import('@luxel-framework/postgres') : null;

/** @type {import('@luxel-framework/gateway').SessionStore} */
export const sessionStore =
  SESSION_STORE === 'postgres'
    ? pgModule.createPgSessionStore({ pool: await frameworkPool(), lifetimes })
    : SESSION_STORE === 'delegated'
      ? createDelegatedSessionStore(httpSessionDelegate({ url: process.env.LUXEL_SESSION_DELEGATE_URL ?? '', secret: process.env.LUXEL_SESSION_DELEGATE_SECRET ?? '' }), { lifetimes })
      : SESSION_STORE === 'lab'
        ? labSessionStore()
        : createMemorySessionStore({ lifetimes });

const capacity = Number(process.env.LUXEL_RATE_CAPACITY ?? 30);
const refillPerSecond = Number(process.env.LUXEL_RATE_REFILL ?? 10);
export const rateLimiter = RATE_STORE === 'postgres' ? pgModule.createPgRateLimiter({ pool: await frameworkPool(), capacity, refillPerSecond }) : createRateLimiter({ capacity, refillPerSecond });
// Sprint 12 (RT-6): page and state loads have their own buckets, in the same store (shared when the
// event limiter is). The lab's tests and benches load views far faster than a person (the authorization
// matrix reads a few hundred states per session in seconds), so its load limit is a burst of 120, then 40
// per second, unless LUXEL_LOAD_* (or LUXEL_RATE_*, which the cluster tests set) says otherwise.
const loadCapacity = Number(process.env.LUXEL_LOAD_CAPACITY ?? process.env.LUXEL_RATE_CAPACITY ?? 120);
const loadRefill = Number(process.env.LUXEL_LOAD_REFILL ?? process.env.LUXEL_RATE_REFILL ?? 40);
export const loadRateLimiter = RATE_STORE === 'postgres' ? pgModule.createPgRateLimiter({ pool: await frameworkPool(), capacity: loadCapacity, refillPerSecond: loadRefill }) : createRateLimiter({ capacity: loadCapacity, refillPerSecond: loadRefill });
// The three limiters below each have their own table so the expiry sweep uses that limiter's refill interval
// (rateLimiter and loadRateLimiter above share the default table; their windows are equal by default).
const ratePool = RATE_STORE === 'postgres' ? await frameworkPool() : undefined;
export const publicRateLimiter = ratePool ? pgModule.createPgRateLimiter({ pool: ratePool, capacity: 10, refillPerSecond: 1 / 6, table: 'luxel_login_bucket' }) : undefined;
export const anonymousRateLimiter = ratePool ? pgModule.createPgRateLimiter({ pool: ratePool, capacity: 30, refillPerSecond: 1, table: 'luxel_anonymous_bucket' }) : undefined;
export const sessionStartLimiter = ratePool ? pgModule.createPgRateLimiter({ pool: ratePool, capacity: 600, refillPerSecond: 10, table: 'luxel_session_start_bucket' }) : undefined;
// Sprint 11 (ADR-048): revoked builds. With the sessions in PostgreSQL the list is shared, so a
// revocation reaches every node; otherwise one process (LUXEL_REVOKED_BUILDS at start-up).
export const revocations = SESSION_STORE === 'postgres' ? pgModule.createPgRevocationList({ pool: await frameworkPool() }) : undefined;

// ADR-075 (0.6.0): graded containment, opt-in for the lab (LUXEL_LAB_CONTAINMENT=1). The tables are created by
// `luxel contain --init`, never by the host.
export const containment =
  process.env.LUXEL_LAB_CONTAINMENT === '1' ? (await import('@luxel-framework/postgres')).createPgContainmentList({ pool: await frameworkPool() }) : undefined;

const sessions = storeSessions(sessionStore);

/** @param {string | undefined} cookie */
export async function resolveSession(cookie) {
  const session = await sessions.resolveSession(cookie);
  // Sprint 7: the roles the contract's event policies name (examples/shared/server/roles.mjs).
  return session && { id: session.id, userId: session.userId, csrfToken: session.csrfToken, roles: rolesOf(session.userId) };
}

/**
 * Object authorization (Sprint 7): for each resource kind the contract's refs name, which of the
 * ids an event carries the session may use. Run in the event's transaction (or connection).
 * @type {Record<string, (db: any, session: { userId: string | null }, ids: readonly string[]) => Promise<Iterable<string>>>}
 */
export const scopes = {
  device: (db, session, ids) => (session.userId ? panelOps.owned(db, session.userId, ids) : Promise.resolve([])),
  agency: (db, session, ids) => {
    const zone = zoneOf(session.userId);
    return zone ? agencyOps.inZone(db, zone, ids) : Promise.resolve([]);
  },
  product: (db, _session, ids) => productOps.existing(db, ids),
  // Sprint 9: movements of the ledger (the corrections view); another user's key is not in scope.
  movement: (db, session, ids) => (session.userId ? ledgerOps.owned(db, session.userId, ids) : Promise.resolve([])),
};

export const startSession = () => sessions.startSession();

// Login stays a hand-written adapter (it rotates the session; ADR-018 migrates the two business views).
export const views = [createLoginViewAdapter({ sessions })];

/** Sprint 9: the lab's sessions (tests revoke users through it). */
export { sessions };

export const formatMoney = formatCents;

// Dynamic surfaces (ADR-017): untrusted UI from the lab's stand-in agent; luxel-host gates it.
export const surfaces = { assistant: proposeSurface };
// The PostgreSQL implementation persists projected surfaces and their owners in the lab's shared schema.
export const surfaceStore = SESSION_STORE === 'postgres' || SESSION_STORE === 'delegated'
  ? { ...(await import('../surface-store-pg.mjs')).surfaceStore, shared: true }
  : undefined;

let store = null;
const pgStore = () => {
  if (!process.env.DATABASE_URL) throw new Error('event store not configured (DATABASE_URL)');
  store ??= createPgEventStore({
    connectionString: process.env.DATABASE_URL,
    schema: process.env.LUXEL_PG_SCHEMA ?? 'public',
    poolSize: Number(process.env.LUXEL_PG_POOL ?? 10),
    // The business stores create the tables (and are the baselines' code path). One after the
    // other: two concurrent CREATE SCHEMA IF NOT EXISTS on a fresh schema race in PostgreSQL.
    ready: async (pool) => {
      await getTransferService();
      await getDeviceStore();
      await ensurePilot(pool);
      await ensureLedger(pool);
    },
    views: {
      'secure-transfer': { idempotencyTable: 'luxel_idempotency', ensure: (db, userId) => accountOps.ensure(db, userId, INITIAL_CHECKING_BALANCE_CENTS) },
      'device-panel': { idempotencyTable: 'luxel_device_idempotency', ensure: (db, userId) => panelOps.ensure(db, userId) },
      // Sprint 7 views: one shared, scoped idempotency table with expiry.
      guide: { idempotencyTable: 'luxel_event_idempotency', scoped: true },
      agencies: { idempotencyTable: 'luxel_event_idempotency', scoped: true },
      cobranza: { idempotencyTable: 'luxel_event_idempotency', scoped: true },
      // Sprint 8: scenarios B and C (read events only: nothing is claimed or stored).
      dashboard: { idempotencyTable: 'luxel_event_idempotency', scoped: true },
      transactions: { idempotencyTable: 'luxel_event_idempotency', scoped: true },
      // Sprint 9: annulments and corrections (writes: claimed in the same transaction).
      corrections: { idempotencyTable: 'luxel_event_idempotency', scoped: true },
    },
  });
  return store;
};

/** @type {import('@luxel-framework/server').EventStore<unknown>} */
export const eventStore = {
  shared: true, // Claims, locks and applied versions live in the lab's shared PostgreSQL schema.
  // The PostgreSQL store runs beforeCommit inside the transaction and rolls back on throw.
  callsBeforeCommit: true,
  rollsBackOnThrow: true,
  read: (scope, work, options) => pgStore().read(scope, work, options),
  write: (scope, work, options) => pgStore().write(scope, work, options),
  // P4 (ADR-068): the PostgreSQL store's lock scopes; without them the adapters refuse to start (LUXEL-S047).
  lockScopes: ['view', 'user'],
  lockScope: (tx, scope) => pgStore().lockScope(tx, scope),
  discardEffects: (tx, work) => pgStore().discardEffects(tx, work),
  appliedVersion: (tx, scope, version) => pgStore().appliedVersion(tx, scope, version),
};
