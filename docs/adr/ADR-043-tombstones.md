# ADR-043 — Tombstones and corrections: versioned collections

- Status: accepted (Sprint 9, 2026-11-30). A change in `examples/shared/` (applies to every
  implementation: they read the ledger through the same functions).
- Changes: `packages/server/src/index.ts` (`keyedDelta`, `Changes.sync`), `examples/shared/server/ledger.mjs`,
  `examples/03-aegis` (the corrections view; the dashboard refresh), `tests/consistency/tombstone.test.mjs`,
  `tests/e2e/sprint9.spec.mjs`, `tests/security/sprint9.test.mjs`, authorization matrix ids.

## Decision

1. **Framework:** `ctx.sync(path, before, now, seen)` brings a keyed collection from what the page
   showed at its version (`before`, computed by the server) to what it is now: removals (deletions,
   annulments), whole replacement of a kept key whose row is newer than `seen` (a correction by
   key), inserts after their predecessor, moves. Exact for every older version; the browser
   computes nothing (it applies remove / item / insert / move as before; no runtime change).
2. **Lab ledger:** a movement is never deleted or edited in place. Annulling keeps it as a tombstone
   (`voided_version`; its `version` moves to it); correcting annuls it and books the corrected one
   (`corrects`), as a ledger reverses an entry (the pilot application annuls liquidations the same way). Each row
   keeps `created_version`: a row was shown at v iff `created_version <= v` and it was not annulled
   by v. Values come from live rows; a group's version counts its tombstones.
3. **Version order:** versions come from a shared sequence, whose numbers are not in commit order
   across transactions. Every write to a user's ledger takes a transaction lock for that user before
   taking its version, so one user's versions commit in order and "created up to v" is exactly what
   a page read at v saw. (A risk for apps with several writers per scope: GAPS.md.)
4. **Dashboard:** its recent list uses `sync`; it no longer depends on an append-only ledger. The
   baselines' ETag (the dashboard's version) moves with annulments too.
