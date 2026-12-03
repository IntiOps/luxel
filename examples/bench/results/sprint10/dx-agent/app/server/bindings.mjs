// What aegis-host needs from your app: where sessions and events are kept, how money is formatted,
// and the scope function of each resource kind your contract's `refs` name.
import { createMemorySessionStore } from '@aegis/gateway';
import { createMemoryEventStore } from '@aegis/server';
import { contactOps } from './contacts.mjs';
import { supplierOps } from './suppliers.mjs';

// One process. A restart signs everyone out. Several nodes: createPgSessionStore({ pool }) from
// @aegis/postgres (docs/guide/sessions.md).
export const sessionStore = createMemorySessionStore();

// Idempotency (one effect per event id) and one transaction per event, in memory. For a real
// database implement the EventStore contract of @aegis/server over it (PostgreSQL in production).
export const eventStore = createMemoryEventStore();

// Money arrives as integer cents and leaves as text; the browser never formats it.
export { formatMoney } from './money.mjs';

// Every id an event carries is re-checked here against the session (object authorization). An id
// of another user is answered exactly like an id that does not exist.
export const scopes = {
  contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids),
  supplier: async (_tx, session, ids) => supplierOps.owned(session.userId, ids),
};

// ── Several nodes (docs/guide/production.md) ──────────────────────────────────────────────────
// import pg from 'pg';
// import { createPgRateLimiter, createPgReplayGuard, createPgSessionStore } from '@aegis/postgres';
// const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
// export const sessionStore = createPgSessionStore({ pool });
// export const rateLimiter = createPgRateLimiter({ pool, capacity: 30, refillPerSecond: 10 });
// export const publicRateLimiter = createPgRateLimiter({ pool, capacity: 10, refillPerSecond: 1 / 6, table: 'aegis_login_bucket' });
// export const replayGuard = createPgReplayGuard({ pool });
