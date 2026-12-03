# ADR-029 — Sprint 7 bench: control variants, new views, verdict rules fixed before measuring

- Status: accepted (Sprint 7, 2026-11-30), written and committed before the measurement of record.
- Changes:
  - `examples/bench/phase0.mjs`: the CSS control variants of 02, 04 and 05 (ADR-023) in the default
    target list; the Sprint 7 views (`03-aegis-dom guide`, `agencies`, `cobranza`) as loads-only
    targets, with the same in-page instrumentation and network accounting as every target, plus a
    scenario of bytes and event round trip per operation (`OPS`);
  - `examples/bench/server-cost.mjs`: the three views (informative), output in `results/sprint7`;
  - `examples/bench/pg-proxy.mjs`: round trips to PostgreSQL counted on the wire (H-SNAPSHOT);
  - `examples/bench/sprint7-summary.mjs`, the benchmark scripts (not published).

## Decision

1. **Where and how.** As in Sprint 6 (ADR-022): the benchmark machine, the Playwright container
   `mcr.microsoft.com/playwright:v1.65.1-noble`, Chromium with `--disable-gpu`, PostgreSQL 17 from
   the repository's compose file. Five runs plus a discarded warm-up, interleaved; p50 and p95 by
   nearest rank. The commit measured is a clean clone (`tree-at-measurement.txt`).
2. **Isolation** (brief, Step 0; approved by the owner): the measurement container on vCPUs 0–47
   (`--cpuset-cpus`); the `workload C` containers stopped; other long-running processes moved to
   `nice 19` and vCPUs 48–95. What was found and done is recorded in `isolation.txt` and
   `machine-state.txt`; restore instructions go in the report.
3. **Order.** `prepare` (build and every functional suite), then the bytes-only series (servers in
   parallel, timings discarded), then the timing series alone (local, 4G, critical path, server
   cost), then `summary`. Nothing else is started on the machine during the timing series.
4. **Which number decides each criterion** (`docs/criteria-phase1d.md`), from the 4G + CPU ×4
   timing series unless said otherwise:
   - **H-BOOT-ARCH:** cold FVP p50 of `03-aegis-dom` (Scenario A) divided by the LOWEST cold FVP p50
     among `02-react-astro-css`, `05-htmx-css` and `04-vanilla-css`. > 1.1 → REFUTED; > 1.0 and
     ≤ 1.1 → PARTIALLY VERIFIED; ≤ 1.0 → VERIFIED. The originals (02, 05, 04) are measured in the
     same run, and each original against its control is reported as the share of the Sprint 6 gap
     that was CSS (informative).
   - **Regression H-BOOT v3:** cold FVP p50 `03-aegis-dom` / `02-react-astro` ≤ 1.0.
   - **Regression H-INTERACTIVE v2:** cold interactive from TTFB p50, Aegis below Astro.
   - **Regression H-WIRE-A:** warm bytes per update (bytes-only series, n = 100), Aegis at or below
     EVERY JSON baseline (01, 02, 04), read strictly as in ADR-022.
   - **Regression H-WIRE-D:** d̄ below f̄ (bytes-only series).
   - **H-MODULE-BUDGETS:** the Brotli size of each module in `runtime-manifest.json` (the files the
     host serves pre-compressed): core ≤ 8 168 B (Sprint 6's size: "no growth"), collection, forms
     and numeric ≤ 2 048 B each; and the executables `/dom/secure-transfer` downloads (E2E and the
     bench inventory) are the core only.
   - **H-SNAPSHOT:** `tests/consistency/snapshot.test.mjs` with 10 000 reads, and round trips per
     page view counted on the wire (Aegis `/dom/secure-transfer` against Astro `/secure-transfer`).
   - **H-NO-CLIENT-COMPUTE, H-FORMS, H-I18N-BASE, SEC-S7, H-AUTHZ-MATRIX:** their tests on the
     The benchmark machine (the `prepare` step), and the same tests on the Mac.
   - **Informative:** bytes and round trip per operation of the new views (`ops`), their loads, and
     the server cost per view with its breakdown.
5. **What is not compared.** Numbers from the Mac are never compared with the benchmark machine's. The
   control variants are measured only in this run; Sprint 6's numbers are not reused.

## Consequences

- The verdicts are mechanical (`sprint7-summary.mjs`); a missing input reads NOT MEASURED.
- The new views have no baseline: their numbers describe Aegis only and decide nothing.
