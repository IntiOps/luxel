# ADR-035 — aegis-host on several nodes without sticky sessions

- Status: accepted (Sprint 8, 2026-11-30).
- Changes:
  - `examples/shared/server/session-pg.mjs`, `surface-store-pg.mjs` (new), `session.mjs` (`checkCredentials`,
    `SESSION_TTL_MS`), `vsa/bindings.mjs` and `vsa/login-view.mjs` (`AEGIS_SESSION_STORE`);
  - `packages/gateway/src/gateway.ts`: `SessionResolver` and `SessionStarter` may answer with a
    promise; `pageSession` is async and takes an already resolved session; the view state carries
    `Vary: Cookie` (S8-1);
  - `examples/shared/server/vsa/event-store.mjs`: migrations under an advisory lock (S8-2);
  - `AEGIS_ACCESS_LOG=1`: one line per request (which node served what);
  - `tests/cluster/` (new): `infra.mjs` (nodes, Caddy, nginx), `cluster.test.mjs` (H-MULTI),
    `cache.test.mjs` (SEC-CACHE); `tests/e2e/aegis-host.mjs` (`AEGIS_E2E_CLUSTER=1`).

## Decision

1. **Nothing in one node's memory decides** whether a session, its CSRF token, a view token or an
   event id is valid:
   - sessions and CSRF tokens in PostgreSQL (`AEGIS_SESSION_STORE=postgres`), read on every request,
     no cache; revoking is deleting the row;
   - view tokens are HMACs with keys from the environment, the same on every node; rotation is a
     key list (the first signs, all verify), rolled node by node; withdrawing a key refuses its
     tokens everywhere, and the page loads again with a new token on the same session;
   - idempotency and versions were already in PostgreSQL, in the event's transaction;
   - dynamic surfaces (ADR-017): the node that projects one (after aegis check) keeps its manifest,
     contract view, zones and owning sessions in the bindings' `surfaceStore` (the lab: PostgreSQL,
     `surface-store-pg.mjs`); another node that receives its manifest request or one of its events
     loads it for an owning session, checks the manifest's grammar, view id and URL hash again, and
     registers it (`GatewayOptions.resolveView`). Found by the E2E across 3 nodes (H-DYN-MODULE).
2. **Single node stays in memory** (every baseline and the single-node bench): the cluster pays one
   session read per request; a node pays none.
3. **Caddy** in front: round-robin, no affinity, `lb_try_duration 2s` (a request to a dead node is
   tried on another one); HTTP/2 with TLS for the bench, plain HTTP on loopback for the E2E.

## Consequences

- The rate limiter is still per node (in memory): a 3-node cluster lets through up to 3× the burst
  (GAPS.md).
- Tested on the Mac with Caddy and nginx from Docker; the benchmark machine runs the Caddy binary copied from
  the official image and nginx from apt, inside the bench container.
