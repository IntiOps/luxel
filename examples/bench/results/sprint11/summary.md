# Sprint 11 — measured results (the benchmark machine)

Derived by `examples/bench/sprint11-summary.mjs`. p50 unless stated. Earlier definitions: `regressions.md` (Sprint 8), `sprint9-definitions.md`, `sprint10-definitions.md`. Tie rule: ±3 % between medians in time criteria.

## H-READ-H2 v2 (bytes per operation on the wire, Caddy, TLS, HTTP/2; second request)

| Operation | Luxel | best alternative | ratio | verdict |
|---|---:|---|---:|---|
| C2: search | 1440 | 01-react-spa 1546 | 0.931 | VERIFIED |
| C2: sort | 1294 | 01-react-spa 1256 | 1.03 | REFUTED |
| C2: change page | 1429 | 01-react-spa 1549 | 0.923 | VERIFIED |

Event id bytes in a read's body: 0 (body 59 B). Verdict: **REFUTED**

## H-MODULE-BUDGETS v5

core 8106 B (≤ 8 144): VERIFIED
modules: collection 726, forms 124, numeric 190, canvas 6643, bridge 1100, dynamic 727, poll 108, styles 74
- literal ("modules ≤ 2 KiB"): over canvas 6643 → **REFUTED**
- v2–v4 reading (new or enlarged modules ≤ 2 KiB): enlarged poll 106 → 108 → **VERIFIED**

## SEC-FUZZ-DIFF

- Differential: 12000000 inputs, 0 discrepancies (91 s, 16 workers)
- Guided, final code: 8 processes per target, 1 h of wall clock (2026-12-01T18:29:33+00:00 → 2026-12-01T19:29:38+00:00), **23.26 CPU-hours in total**
  - projector: 1 h wall clock, 7.83 CPU-hours, 69050801 executions, 0 crashes (exits 0)
  - tokens: 1 h wall clock, 7.76 CPU-hours, 370502671 executions, 0 crashes (exits 0)
  - surface: 1 h wall clock, 7.67 CPU-hours, 29878392 executions, 0 crashes (exits 0)

## H-MUTATION (Stryker 10.1.1)

| Group | killed / total | score | survivors |
|---|---:|---:|---:|
| gateway | 841 / 896 | 93.86 % | 55 |
| tokens | 181 / 185 | 97.84 % | 4 |
| support | 324 / 358 | 90.5 % | 34 |
| provenance | 309 / 325 | 95.08 % | 16 |
| protocol | 1215 / 1239 | 98.06 % | 24 |
| policies | 434 / 450 | 96.44 % | 16 |
| sessions | 290 / 298 | 97.32 % | 8 |
| projector | 451 / 460 | 98.04 % | 9 |
| **all** | 4045 / 4211 | 96.06 % | |

Survivors are analysed one by one in the Sprint 11 report.

## Provenance verification cost (informative)

Host start, median of 30: 467.8 ms with provenance vs 456.3 ms without (difference 11.5 ms). In process: build files 3.86 ms, served bytes 0.63 ms (67 files, 59 served).

## Reproducible build

Commit 61cf0fc, 397 files. Two fresh containers: 00ed0e4b00a7… and 00ed0e4b00a7…, 0 files differ → **VERIFIED**. Mac (darwin-arm64): 7de5d8ea239e…, differs in 1 file(s): repo/packages/runtime/dist/runtime-manifest.json.

## Regressions (each with the definition of the sprint that verified it)

| Criterion | Verdict | Detail |
|---|---|---|
| H-INTERACTIVE v2 | VERIFIED | Sprint 8 (regressions.json) |
| H-WIRE-D | VERIFIED | Sprint 8 (regressions.json) |
| H-CSS-CRITICAL | VERIFIED | Sprint 8 (regressions.json) |
| H-DASH (bytes) | VERIFIED | Sprint 8 (regressions.json) |
| H-INTERACTIVE-B-C | VERIFIED | Sprint 8 (regressions.json) |
| H-BOOT-ARCH | VERIFIED (tie, ±3 %) | Sprint 8 definition, ratio ×1.006 (Sprint 8 thresholds alone: PARTIALLY VERIFIED); tie rule applied |
| H-TRANSACTIONS (refuted in Sprint 8; informative) | REFUTED | Sprint 8 (regressions.json) |
| H-STREAM (refuted in Sprint 8; informative) | REFUTED | Sprint 8 (regressions.json) |
| H-DEFAULTS | VERIFIED | 01-react-spa FVP 0.172, 01-react-spa interactive 0.248, 02-react-astro FVP 0.575, 02-react-astro interactive 0.31, 04-vanilla FVP 0.361, 04-vanilla interactive 0.963, 05-htmx FVP 0.571, 05-htmx interactive 0.889 |
| H-WIRE-A v2 | VERIFIED | ×0.997 |
| H-PILOT v2 | VERIFIED | over: none; ties: none |
| H-PUBLIC-STATIC (CPU part) | VERIFIED | ×0.478 |
| H-CREATE | VERIFIED | ok true; check ok 0 0; ASEF pass; headers 10/10; edits 0 |
| H-DEV-RELOAD (lab) | VERIFIED | cold max 324.4 ms; reload p95 {"view":185,"handler":233.6,"css":159} |
| H-DEV-RELOAD (pilot) | VERIFIED | cold max 664 ms; reload p95 {"view":376.4,"handler":379.4,"css":330.5} |
| H-ERRORS | VERIFIED | 26/26 useful |

