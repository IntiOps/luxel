# Sprint 10 — measured results (the benchmark machine)

Derived by `examples/bench/sprint10-summary.mjs` (ADR-047). p50 unless stated. Regressions: `regressions.md` (Sprint 8 definitions) and `sprint9-definitions.md`.

## H-WIRE-A v2

- HTTP/1.1 (bytes-only): Luxel 1173.84 B vs best JSON 1176.92 B → ×0.997
- HTTP/2 (A2, on the wire, informative): Luxel 362 B vs 04-vanilla-css 337 B → ×1.074

## H-DEV-RELOAD

| Project | cold build p50 / max (ms) | view p50 / p95 | handler p50 / p95 | CSS p50 / p95 |
|---|---:|---:|---:|---:|
| lab (10 views) | 348.9 / 443.3 | 187.9 / 201.2 | 263.4 / 282.3 | 164.3 / 182.6 |
| pilot (22 views) | 602.1 / 715.9 | 388.6 / 412.4 | 451.1 / 463.9 | 357.8 / 386.6 |

## H-CREATE

ok: true; steps: create-luxel → 0, npm install → 0, npm run build → 0, npx playwright install chromium → 0, npm run test:e2e → 0; luxel check: ok 0 0; ASEF: pass; headers 10/10; files edited: 0

## H-MODULE-BUDGETS v4

core 8106 B (≤ 8 144); modules: core 8106, collection 726, forms 124, numeric 190, canvas 6643, bridge 1100, dynamic 727, poll 108, styles 74

