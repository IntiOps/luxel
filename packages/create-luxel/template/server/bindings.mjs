// What luxel-host needs from your app: where sessions and events are kept, how money is formatted,
// and the scope function of each resource kind your contract's `refs` name.
import { createMemorySessionStore } from '@luxel-framework/gateway';
import { createMemoryEventStore } from '@luxel-framework/server';
import { contactOps, snapshotContacts } from './contacts.mjs';

// One process. A restart signs everyone out. Several nodes: createPgSessionStore({ pool }) from
// @luxel-framework/postgres (docs/guide/sessions.md).
export const sessionStore = createMemorySessionStore();

// Idempotency (one effect per event id) and one transaction per event, in memory. For a real
// database implement the EventStore contract of @luxel-framework/server over it (PostgreSQL in production).
export const eventStore = createMemoryEventStore({ snapshot: snapshotContacts });

// Money arrives as integer cents and leaves as text; the browser never formats it.
export const formatMoney = (cents) => {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${(abs - (abs % 100)) / 100}.${String(abs % 100).padStart(2, '0')}`;
};

// Every id an event carries is re-checked here against the session (object authorization). An id
// of another user is answered exactly like an id that does not exist.
export const scopes = {
  contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids),
};

// ── Several nodes (docs/guide/production.md) ──────────────────────────────────────────────────
// For LUXEL_NODES>1, replace the single-node eventStore above with an EventStore backed by
// the same database on every node. That store must declare shared: true (docs/guide/server.md).
// Public non-static views use anonymousRateLimiter and sessionStartLimiter. Static views and
// public sign-in views use publicRateLimiter. Dynamic surfaces need a shared surfaceStore.
// import pg from 'pg';
// import { createPgRateLimiter, createPgReplayGuard, createPgRevocationList, createPgSessionStore } from '@luxel-framework/postgres';
// const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
// export const sessionStore = createPgSessionStore({ pool });
// export const rateLimiter = createPgRateLimiter({ pool, capacity: 30, refillPerSecond: 10 });
// export const publicRateLimiter = createPgRateLimiter({ pool, capacity: 10, refillPerSecond: 1 / 6, table: 'luxel_login_bucket' });
// export const anonymousRateLimiter = createPgRateLimiter({ pool, capacity: 30, refillPerSecond: 1, table: 'luxel_anonymous_bucket' });
// export const sessionStartLimiter = createPgRateLimiter({ pool, capacity: 600, refillPerSecond: 10, table: 'luxel_session_start_bucket' });
// export const replayGuard = createPgReplayGuard({ pool });
// export const revocations = createPgRevocationList({ pool });
