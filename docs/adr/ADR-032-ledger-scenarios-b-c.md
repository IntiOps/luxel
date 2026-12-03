# ADR-032 — The ledger behind scenarios B and C, and their shared spec

- Status: accepted (Sprint 8, 2026-11-30). A change in `examples/shared/` (CLAUDE.md lab rules).
- Changes:
  - `examples/shared/server/ledger.mjs` (new): table `aegis_ledger`, a deterministic seed of 10 000
    movements per demo user, `ledgerOps.dashboard`, `ledgerOps.transactions`, `ledgerOps.record`,
    `normalizeQuery`, `getLedgerPool`;
  - `examples/shared/ledger/` (new): `SPEC.md` (what every implementation shows and does),
    `catalog.mjs` (closed lists and texts), `render.mjs` (HTML for 04 and 05), `ledger.css`,
    `css-content.mjs` (the states the control variants prune against);
  - `examples/shared/server/api.mjs`: `GET /api/ledger/dashboard` (ETag, `private, no-cache`, 304)
    and `GET /api/ledger/transactions` (`no-store`);
  - 01, 02, 04, 05 and their control variants: `/dashboard` and `/transactions`; 01 and 02's
    v1-era pages moved to `/transactions-v1` (`bench/bench.mjs` updated);
  - examples/03-aegis: `/dom/dashboard`, `/dom/transactions`.

## Decision

1. **One statement per read, with its version** (ADR-024), for every implementation: the
   dashboard's KPIs, five recent movements and the month's spending by category with the chart's
   scale; a page of 50 movements with the filtered total. Versions come from the shared sequence:
   a group of values changed since v is one whose rows' highest version is above v.
2. **Closed lists.** Sort keys map to ORDER BY clauses written in `ledger.mjs`; categories are a
   fixed list; the search text and the page are bounded. Nothing from a request becomes SQL.
3. **Append-only movements.** The lab never updates or deletes a movement (like a ledger). That
   makes "what the page showed at version v" computable (the rows with a version up to v), which
   the Aegis refresh uses to send only what changed (ADR-033 §4). A deletion would need a tombstone
   (GAPS.md).
4. **The baselines' refresh is their best technique:** the browser's HTTP cache revalidates with
   `If-None-Match` and the server answers 304. That needs `Cache-Control: private, no-cache` on
   `/api/ledger/dashboard` and `/htmx/dashboard`: the one documented exception to ADR-006's
   `no-store` (the browser's private cache stores the user's dashboard). Aegis keeps `no-store`
   (decision 9) and answers "nothing changed" with an event answer that has no op (VSA 0.7.1).
5. **The pager sends the form's current values** in every implementation (no implementation keeps
   "applied filters" anywhere else).

## Consequences

- Scenario C's `/transactions` replaces the v1 client-side table at that path in 01 and 02; the old
  `bench.mjs` measures `/transactions-v1`; `.bench-v1` builds only have `/transactions`, so that v1
  page is NOT MEASURED there.
- The equivalence E2E (`tests/e2e/scenarios-bc.spec.mjs`) compares every implementation with
  `ledgerOps` read from its own schema.
