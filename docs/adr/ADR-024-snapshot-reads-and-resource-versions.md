# ADR-024 — Reads in one snapshot; versions derived from the resources a view shows

- Status: accepted (Sprint 7, 2026-11-30). Replaces the version-first reads of ADR-021 §3 and the
  per-view counter of ADR-018 §4.
- Changes:
  - VSA 0.7.0 (`packages/protocol`): the state version is the server's, derived from the
    resources a view shows; an answer carries the version the view is at after it, and the client
    adopts it (`ViewState.apply`), with no "from + 1" rule and no arithmetic (`Delta.stateVersion`
    replaces `fromVersion`/`toVersion`; the gateway no longer checks "+ 1");
  - `@aegis/server`: `ctx.snapshot(version, values)` in loads; `lock` and `compare` in
    `defineEvent`; `ctx.version(n)`; the `EventStore` contract (`read` without a version,
    `{ snapshot: true }` for a REPEATABLE READ transaction, `write` claims and stores only);
  - the lab: `accountOps.lock`, `panelOps.snapshot`/`lock`, `agencyOps.page`/`lock`, the Aegis debit
    with `bumpVersion: true` (the baselines' SQL), the event store rewritten;
  - tests: `tests/consistency/snapshot.test.mjs`; `examples/bench/pg-proxy.mjs`.

## Context

ADR-021 made Aegis reads "version first": the version, then the state, in separate statements.
It was safe for writes (a stale version only causes a conflict), but a page could show data of two
versions: a balance that does not match its movements. The version was a counter per view and
user, so two people editing the same record never saw each other's change as a conflict. The brief
asks for one statement (or one REPEATABLE READ snapshot) with one round trip, a version derived
from the resources the view shows, a concurrency test of 10 000 reads, and the alternatives measured.

## Decision

1. **One statement per load.** A load reads its state and the version of what it shows in ONE SQL
   statement and returns `ctx.snapshot(version, values)`. Under READ COMMITTED a single statement
   sees one snapshot, so the state and the version always belong together. Scenario A reads
   `SELECT balance_cents, version FROM aegis_accounts` (the baselines' statement); D-mini reads the
   panel and its devices with one `json_agg` join; the agencies page reads the page, its total
   count and its version (the highest row version) with one CTE; cobranza reads the 12 months,
   their maximum, the leading agencies and their maximum with one statement.
2. **Versions are per resource.** A row carries a `version` column. A resource of one owner keeps
   its counter (`aegis_accounts`, `aegis_device_panels`, moved by the business UPDATE as in the
   baselines). Shared resources take their version from one sequence
   (`aegis_resource_version`), so a view's version is the highest version of the rows it shows and
   changes whenever any of them changes.
3. **Writes lock what they change.** `defineEvent(…, { lock })` reads the current version of the
   resources the event changes under `FOR UPDATE`, in the event's transaction, and compares it with
   the version the person saw:
   - `equal` (default): the view shows exactly that resource; any other version is a conflict;
   - `not-newer`: the view's version is the highest of several rows (a page); the locked row may be
     older, never newer. The lock also returns the highest version ever issued (the sequence), and
     a claimed version above it is a conflict (a version nobody ever saw).
   After the write, the answer carries the handler's `ctx.version(n)` or the locked version.
   Without `lock`, an event changes nothing the person saw (e.g. it creates a record).
4. **Reads that are not writes** (`effect: 'read'`: search, page, recalculation) run on a
   connection, claim nothing, store nothing, and may set the version of what they read.

## Alternatives, measured

`tests/consistency/snapshot.test.mjs`, a writer that moves the D-mini panel's version and writes
the same number as device d01's alert count in each transaction; four readers; 10 000 reads per
strategy. **Local Mac run (not the measurement of record; the benchmark machine run is in the Sprint 7
report):**

| Strategy | Statements (round trips) per read | Reads that mixed two versions | ms per read |
|---|---:|---:|---:|
| Sprint 6 version-first (two statements, no transaction) | 3 | 5 253 of 10 000 | 0.343 |
| REPEATABLE READ transaction (BEGIN, version, state, COMMIT) | 5 | 0 | 0.585 |
| **One statement (chosen)** | **1** | **0** | **0.178** |

- 10 000 real filled pages of `/dom/device-panel` through aegis-host, with the writer running:
  **0 mixed**.
- Round trips to PostgreSQL per page view, counted on the wire: Aegis `/dom/secure-transfer` **2**
  (the account `ensure` and the read) against Astro `/secure-transfer` **2**; D-mini 2, guide 2,
  agencies 1, cobranza 1.
- The REPEATABLE READ snapshot is also consistent but costs four round trips more and a
  dedicated connection; it stays available (`{ snapshot: true }`) for a load that cannot be one
  statement.

## Consequences

- The Aegis read makes as many round trips as the baselines' (Sprint 6: one more), and a page
  never mixes versions.
- Two people editing the same agency see the conflict (SEC-S7 test); an action on a row the page
  showed older than it is now is refused with `STATE_CONFLICT` (refresh).
- With `not-newer`, an action on one row is not refused because ANOTHER row of the page changed:
  conflicts are per row, which is finer than the page.
- Writes keep the same statements as the baselines (the extra `UPDATE … version + 1` of ADR-019 is
  gone: the business UPDATE moves the version).
- 05-htmx keeps its two-statement D-mini read (`panelOps.read`): changing a baseline's SQL would move
  its regression numbers. It can mix versions the same way; it is a consistency weakness of that
  baseline, reported here, not a security one.
- A protocol change: a 0.6 page gets `INCOMPATIBLE` (full sync) once after the deploy.
