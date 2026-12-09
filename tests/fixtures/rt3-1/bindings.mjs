import { createPgRateLimiter, createPgReplayGuard } from '../../../packages/postgres/dist/src/index.js';

const unavailable = () => { throw new Error('The startup fixture does not access a database or handle requests'); };
const pool = { connect: unavailable, query: unavailable };
const limiter = (table) => createPgRateLimiter({ pool, capacity: 1, refillPerSecond: 1, table });

// The rate limiters and replay guard are the PostgreSQL adapters. The other adapters
// are startup doubles for bindings backed by shared storage in a deployment.
export const sessionStore = { kind: 'postgres', shared: true };
export const rateLimiter = limiter('luxel_rate_bucket');
export const loadRateLimiter = limiter('luxel_load_bucket');
export const publicRateLimiter = limiter('luxel_login_bucket');
export const anonymousRateLimiter = limiter('luxel_anonymous_bucket');
export const sessionStartLimiter = limiter('luxel_session_start_bucket');
export const replayGuard = createPgReplayGuard({ pool });
export const revocations = { shared: true, list: async () => [] };
export const surfaceStore = { shared: true, put: unavailable, get: unavailable };
export const eventStore = { shared: true, read: unavailable, write: unavailable };
export const surfaces = { assistant: unavailable };
export const formatMoney = String;
