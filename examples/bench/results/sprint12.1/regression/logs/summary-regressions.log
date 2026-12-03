# Sprint 11 — measured results (the benchmark machine)

Derived by `examples/bench/sprint11-summary.mjs`. p50 unless stated. Earlier definitions: `regressions.md` (Sprint 8), `sprint9-definitions.md`, `sprint10-definitions.md`. Tie rule: ±3 % between medians in time criteria.

## H-READ-H2 v2 (bytes per operation on the wire, Caddy, TLS, HTTP/2; second request)

| Operation | Luxel | best alternative | ratio | verdict |
|---|---:|---|---:|---|
| C2: search | 1417 | 02-react-astro-css 1546 | 0.917 | VERIFIED |
| C2: sort | 1271 | 02-react-astro-css 1256 | 1.012 | REFUTED |
| C2: change page | 1429 | 02-react-astro-css 1549 | 0.923 | VERIFIED |

Event id bytes in a read's body: 0 (body 59 B). Verdict: **REFUTED**

## H-MODULE-BUDGETS v5

core 8106 B (≤ 8 144): VERIFIED
modules: collection 726, forms 124, numeric 190, canvas 6643, bridge 1100, dynamic 727, poll 108, styles 74
- literal ("modules ≤ 2 KiB"): over canvas 6643 → **REFUTED**
- v2–v4 reading (new or enlarged modules ≤ 2 KiB): enlarged NOT MEASURED → **NOT MEASURED**

## SEC-FUZZ-DIFF

- Differential: NOT MEASURED
- Guided: NOT MEASURED

## Provenance verification cost (informative)

NOT MEASURED

## Reproducible build

NOT MEASURED

## Regressions (each with the definition of the sprint that verified it)

| Criterion | Verdict | Detail |
|---|---|---|
| H-INTERACTIVE v2 | VERIFIED | Sprint 8 (regressions.json) |
| H-WIRE-D | VERIFIED | Sprint 8 (regressions.json) |
| H-CSS-CRITICAL | VERIFIED | Sprint 8 (regressions.json) |
| H-DASH (bytes) | VERIFIED | Sprint 8 (regressions.json) |
| H-INTERACTIVE-B-C | VERIFIED | Sprint 8 (regressions.json) |
| H-BOOT-ARCH | PARTIALLY VERIFIED | Sprint 8 definition, ratio ×1.033 (Sprint 8 thresholds alone: PARTIALLY VERIFIED); tie rule applied |
| H-TRANSACTIONS (refuted in Sprint 8; informative) | REFUTED | Sprint 8 (regressions.json) |
| H-STREAM (refuted in Sprint 8; informative) | REFUTED | Sprint 8 (regressions.json) |
| H-DEFAULTS | VERIFIED | 01-react-spa FVP 0.172, 01-react-spa interactive 0.245, 02-react-astro FVP 0.574, 02-react-astro interactive 0.311, 04-vanilla FVP 0.357, 04-vanilla interactive 0.987, 05-htmx FVP 0.574, 05-htmx interactive 0.894 |
| H-WIRE-A v2 | VERIFIED | ×0.997 |
| H-PILOT v2 | NOT MEASURED | |
| H-PUBLIC-STATIC (CPU part) | NOT MEASURED | |
| H-CREATE | VERIFIED | ok true; check ok 0 0; ASEF pass; headers 10/10; edits 0 |
| H-DEV-RELOAD (lab) | VERIFIED | cold max 407.4 ms; reload p95 {"view":197.6,"handler":286.3,"css":176.5} |
| H-DEV-RELOAD (pilot) | VERIFIED | cold max 874.4 ms; reload p95 {"view":344,"handler":420.8,"css":312.1} |
| H-ERRORS | VERIFIED | 26/26 useful |

