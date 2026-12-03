# ADR-027 — Sprint 7 lab views (guide, agencies, cobranza) and their shared data

- Status: accepted (Sprint 7, 2026-11-30). A change in `examples/shared/` (CLAUDE.md lab rules).
- Changes:
  - `examples/shared/server/pilot.mjs` (+ `.d.mts`): tables `aegis_agencies`, `aegis_products`,
    `aegis_guides`, `aegis_guide_lines`, `aegis_collections`, the sequence
    `aegis_resource_version`, and `aegis_event_idempotency` (scoped, with expiry); a deterministic
    seed (64 agencies in two zones, 12 products, two years of collections); the business
    operations, every aggregate in SQL;
  - `examples/shared/server/roles.mjs`: roles and zones of the lab's two users;
  - `examples/shared/server/devices.mjs`, `store/postgres.mjs`: `snapshot`, `lock`, `owned`
    (ADR-024, ADR-025);
  - `examples/shared/pilot/pilot.css`; `examples/03-aegis/src/views/{guide,agencies,cobranza}.view.tsx`,
    `server/contract.ts`, `server/events.ts`, `i18n/`.

## Decision

1. **Inspired by the pilot application** (distribution and consignment of publications): the "Guía de remisión"
   (`guias/nueva`: agency, date, lines of product and quantity), an agencies table and a chart of
   collections. The data is synthetic and deterministic.
2. **Shared backend, one implementation.** The rules and data live in `examples/shared/` like
   every business rule of the lab. Only `examples/03-aegis` has views for them in Sprint 7: the
   brief asks for these views in Aegis DOM only, so they have no baseline and their numbers decide
   nothing. Nothing used by 01, 02, 04 or 05 changed (the baselines' user records, sessions and
   SQL are untouched; the login loop is the same).
3. **Business rules on the server.** A line's amount is quantity × price and the guide's total is
   their sum, in one SQL statement; a guide has 1 to 50 lines; a submit registers the guide and
   all its lines in the event's transaction, idempotently; the agencies page is 10 rows; the
   leading agencies of the chart are those within 8 % of the top one (at most 10), so the number of
   bars changes with the data.
4. **Two roles, two zones.** demo is an operator of the north zone, demo2 a reader of the south
   zone; an agency is visible and actionable only in its zone; products are global.

## Consequences

- The lab now exercises pagination, search, row actions, form lines, selects, dates, charts,
  roles and object scopes, which the transfer and the device panel did not.
- The views are compared with nothing; a baseline implementation is future work if a sprint asks.
