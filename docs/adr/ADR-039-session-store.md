# ADR-039 — SessionStore contract: memory, PostgreSQL and delegated adapters; logout

- Status: accepted (Sprint 9, 2026-11-30).
- Changes: `packages/gateway/src/session-store.ts` (new), `packages/postgres` (new package,
  `@aegis/postgres`), `packages/gateway/src/gateway.ts` (`endSession`, `POST /_aegis/logout`),
  `packages/gateway/src/host.ts` (`Bindings.sessionStore`), `examples/shared/server/vsa/bindings.mjs`,
  `examples/shared/server/vsa/login-view.mjs`, `examples/shared/server/session-backend.mjs` (new),
  `examples/shared/server/session.mjs` (`labSessionStore`); `examples/shared/server/session-pg.mjs`
  is superseded (kept, unused: nothing is deleted without permission).

## Decision

1. **One asynchronous contract** (`SessionStore`): `resolve`, `createAnonymous`, `rotate` (login),
   `logout`, `revokeUser`, `purgeExpired`, plus `kind` and `shared` (true when every node sees the
   same sessions). `storeSessions()` turns any store into the host's `resolveSession` /
   `startSession` / `login` / `logout` with the `__Host-` cookie (HttpOnly, Secure, SameSite=Strict).
2. **No id in any table.** A store keeps `hashSessionId(id)` (SHA-256 with a domain label); the
   CSRF token is DERIVED from the id (`csrfFor(id)`, another label), so no store keeps it, it is the
   same on every node, and a new id gives a new token.
3. **Adapters.** Memory (default, one node, `shared: false`), in `@aegis/gateway`. PostgreSQL in
   `@aegis/postgres` (takes a pool; no dependency of its own; migrates under an advisory lock).
   **Delegated:** aegis-host keeps nothing; the app's backend opens, validates, revokes and purges
   its own sessions keyed by the hash (`SessionDelegate`, or `httpSessionDelegate` over HTTP with a
   shared secret). The pilot application's case: FastAPI keeps the JWT it issued; the JWT never leaves the server.
   The lab's stand-in backend is `session-backend.mjs`.
4. **Logout** is a framework route, `POST /_aegis/logout` (not a business event: decision 11 keeps
   those on `/_aegis/event`), with the event checks (rate limit, Fetch Metadata, Origin, session,
   CSRF header): the store ends the session (every node with a shared store) and the answer clears
   the cookie (`Max-Age=0`, `Clear-Site-Data: "cache"`). A handler may also return `endSession`.
5. **Lab:** `AEGIS_SESSION_STORE=memory|postgres|delegated|lab`; `lab` wraps the baselines'
   `session.mjs` for a test host that mounts their `/api` login in the same process.

## Consequences

- H-SESSION-CONTRACT: `tests/sessions/session-store.test.mjs` runs the same cases on the three.
- The cluster test that deleted a session row by its id now deletes it by its hash.
- Dynamic surfaces kept in a shared store record the hash of the owning session (`host.ts`).
