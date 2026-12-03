# ADR-002 — Shared PostgreSQL storage for the transfer operation

- Status: accepted (Sprint 1, 2026-11-29)
- Applies to every implementation: 01, 02, 04, 05 and the Aegis gateway (03 from Sprint 2).
- Context: `CLAUDE.md` decision 12. The Sprint 1 inventory
  (`docs/sprints/sprint-1-inventory.md`) found that all storage was in memory: the balance
  lived in the session, with no movements, no idempotency key and no transaction.

## Problem found (a baseline implementation bug, reported separately)

`POST /api/transfer` checked the balance *before* a simulated 400 ms delay and debited *after*
it. N concurrent requests all passed the check, and all of them were applied. Duplicates became
duplicate charges, and the balance could go negative. Every baseline had this bug, because they
share the backend. It is fixed here, and it is not counted as an advantage for Aegis.

## Decision

1. **One business module, `examples/shared/server/business.mjs`.** It holds the rules
   (recipient 1–80 characters, no control characters; amount a positive safe integer of cents,
   at most $1,000,000.00; idempotency key `[A-Za-z0-9_-]{16,64}`) and the decimal → cents parser
   (string arithmetic, no floats). Every HTTP layer calls it and none re-implements a rule:
   - `api.mjs` (JSON, used by 01, 02 and 04);
   - `05-htmx/server/routes.mjs` (forms);
   - `vsa/transfer-view.mjs` (the gateway's adapter).
2. **PostgreSQL adapter, `examples/shared/server/store/postgres.mjs`.** Three tables in a
   configurable schema:
   - `aegis_accounts(user_id, balance_cents BIGINT CHECK ≥ 0, version)`;
   - `aegis_movements(id, user_id, amount_cents > 0, recipient, idempotency_key, UNIQUE (user_id, key))`;
   - `aegis_idempotency(user_id, idempotency_key, request_hash, result JSONB, PK (user_id, key))`.

   **One transaction per transfer:**
   1. `INSERT` the key with `ON CONFLICT DO NOTHING`. A concurrent request with the same key
      blocks on the unique index until the first one commits, then returns the stored `result`
      (`replayed: true`). The same key with a different request (sha256 of recipient and amount)
      gives `idempotency_mismatch`.
   2. `SELECT … FOR UPDATE` on the account.
   3. Check `expectedVersion` if given (VSA `stateVersion`, gateway only), then the balance.
   4. `UPDATE` balance and `version + 1`, `INSERT` the movement, store the result, `COMMIT`.

   Business outcomes (`ok`, `insufficient_funds`, `state_conflict`) are stored under the key,
   so a retry gets the same answer. An exception rolls everything back, key included, so it can
   be retried.
3. **`stateVersion` is the account's `version`**: one counter per user, bumped by every charge.
4. **In-memory adapter (`store/memory.mjs`): unit tests only.** The service refuses it unless
   `AEGIS_STORE=memory` and `NODE_ENV=test`. Without `DATABASE_URL` the servers still start, but
   the transfer and balance endpoints answer 503: never memory by accident.
5. **One source of truth for the balance.** The checking balance shown on any page comes from
   the store. That covers `/api/accounts` and `/api/dashboard`, the Astro dashboard, `/transfer`,
   Scenario A in every example, and the gateway's view state. The session no longer carries a
   balance. The 2,000 read-only movements remain the deterministic generator (`data.mjs`), as the
   sprint allows.
6. **API contract changes for the baselines** (same for all of them):
   - `POST /api/transfer` needs an `Idempotency-Key` header (400 without one). The clients send
     one per user intent, keep it after a network failure and replace it after any answer.
   - The same key with a different request: 409.
   - A body over 10 kB: **413** (it used to be 400).
   - Store not configured: 503.
   - Rate limit: **429** with the same token bucket as the gateway (30 burst, 10/s per session,
     or per address without one), in `shared/server/rate-limit.mjs`. With it, every
     implementation has the same control.
7. **A second demo user** (`demo2` / `aegis-demo-2`, `usr-1002`), so the security matrix can try
   one user's credentials against another user's session. `SessionUser` gains `id`.
   `AEGIS_SESSION_TTL_MS` overrides the authenticated session lifetime (used by the "expired
   session" attack).
8. **Configuration** (environment only, no secrets in code):
   - `DATABASE_URL`;
   - `AEGIS_PG_SCHEMA` (default `public`; each test server uses its own schema);
   - `AEGIS_PG_POOL` (default 10).

   `docker-compose.yml` starts `postgres:17-alpine` on `127.0.0.1:54329` with
   `max_connections=400`, because the matrix runs 10 server processes and the default 100 ran
   out. Its data is on `tmpfs`, so a restart starts clean.

## Consequences

- 01 and 02 now need PostgreSQL for `/transfer`, `/secure-transfer`, the dashboard and the
  bench. Run `npm run db:up` at the root, or set `DATABASE_URL`. Checked: the examples' 24
  security tests pass, and the bench of 01 and 02 runs with figures in line with the previous
  sprint.
- **Deployment:** the v2 images in a private registry (`react-*-v2`) predate this ADR and still use the
  per-session balance. Deploying the current code needs a PostgreSQL reachable from the cluster,
  plus the `pg` module in the runtime image (`pg` is loaded lazily and kept external to Astro's
  bundle). That is out of scope here (Kubernetes is out of scope in Sprint 1).
- Sessions and rate-limit buckets stay in memory: one process, one replica. Moving them to
  PostgreSQL is future work if horizontal scaling is ever measured.
