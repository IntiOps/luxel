# ADR-040 — Production configuration: start checks, shared rate limit, health, graceful stop, logs

- Status: accepted (Sprint 9, 2026-11-30).
- Changes: `packages/gateway/src/host.ts` (`productionProblems`, `HostStartError`, `shutdown`),
  `packages/gateway/src/cli.ts`, `packages/gateway/src/support.ts` (`RateLimiter`),
  `packages/postgres` (`createPgRateLimiter`), `tests/cluster/infra.mjs` (Caddy health checks,
  `AEGIS_SHUTDOWN_DELAY_MS`), `docs/production.md`.

## Decision

1. `AEGIS_ENV=production` refuses to start (exit 1, `aegis-host: not starting: <reason>`) without
   `AEGIS_VIEW_KEYS` (no key is ever generated at start; only `aegis dev` makes one), with
   `AEGIS_NODES > 1` and a session store or rate limiter that is not shared, with an invalid
   configuration (unknown field, bad JSON, bad view key, bad value of an `AEGIS_*` setting) or with
   the measurement override `AEGIS_STREAM`. Messages name the problem, never a value.
2. **Rate limit contract** (`RateLimiter`, `shared`): memory (one node) or PostgreSQL (one atomic
   statement per take; the bucket key is a hash of the session, never its id). With the shared one
   the limit is global: 3 nodes let through the burst once, not three times.
3. `/healthz` answers a word and a status, no data; 503 while draining. **Graceful stop** (SIGTERM,
   SIGINT): `/healthz` turns 503 and answers carry `Connection: close` for `AEGIS_SHUTDOWN_DELAY_MS`
   (the balancer's health check takes the node out), then the listener closes, requests in flight
   finish (up to `AEGIS_SHUTDOWN_GRACE_MS`), the rest is closed. Found by H-RESTART: without the
   delay, a rolling restart behind Caddy failed 3 of 39 events with 502/503.
4. **Logs:** one JSON line per request; never the view token (not even a prefix), the CSRF token,
   the session id, a cookie or a body. The session appears as a prefix of a hash of it.
