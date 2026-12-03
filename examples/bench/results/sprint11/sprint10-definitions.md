# Sprint 10 — measured results (the benchmark machine)

Derived by `examples/bench/sprint10-summary.mjs` (ADR-047). p50 unless stated. Regressions: `regressions.md` (Sprint 8 definitions) and `sprint9-definitions.md`.

## H-WIRE-A v2

- HTTP/1.1 (bytes-only): Luxel 1173.84 B vs best JSON 1176.92 B → ×0.997
- HTTP/2 (A2, on the wire, informative): Luxel 383 B vs 04-vanilla-css 337 B → ×1.136

## H-PILOT v2 (cold, 4G + CPU ×4, from navigation start; Luxel / Next.js)

| Screen | Next FVP | Luxel FVP | Next int. | Luxel int. | Next JS | Luxel JS | Next CPU | Luxel CPU | int | FVP | JS | CPU |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| login | 395 | 207 | 1383 | 452 | 154539 | 9950 | 2.3 | 1.1 | 0.327 | 0.524 | 0.064 | 0.478 |
| home | 1524 | 392 | 1586 | 530 | 171737 | 10603 | 57.9 | 3.5 | 0.334 | 0.257 | 0.062 | 0.06 |
| agencies | 1780 | 393 | 1602 | 555 | 171737 | 11612 | 60.8 | 4 | 0.346 | 0.221 | 0.068 | 0.066 |
| collections | 1780 | 392 | 1825 | 558 | 175842 | 11612 | 101.3 | 3.7 | 0.306 | 0.22 | 0.066 | 0.037 |
| products | 1772 | 395 | 1590 | 535 | 171737 | 11612 | 53 | 3.3 | 0.336 | 0.223 | 0.068 | 0.062 |
| guides | 1783 | 395 | 1601 | 555 | 179707 | 11612 | 98 | 3.4 | 0.347 | 0.222 | 0.065 | 0.035 |
| guide-form | 1551 | 398 | 1641 | 571 | 175602 | 11612 | 49.2 | 3.5 | 0.348 | 0.257 | 0.066 | 0.071 |
| liquidations | 1771 | 397 | 1835 | 546 | 176535 | 10603 | 131 | 4 | 0.298 | 0.224 | 0.06 | 0.031 |
| inventory | 1808 | 389 | 1622 | 518 | 171737 | 10603 | 46.7 | 3.2 | 0.319 | 0.215 | 0.062 | 0.069 |
| users | 1768 | 392 | 1777 | 520 | 171737 | 10603 | 37.6 | 3.6 | 0.293 | 0.222 | 0.062 | 0.096 |
| agency-detail (informative) | NOT MEASURED | 365 | NOT MEASURED | 505 | NOT MEASURED | 10603 | NOT MEASURED | 3.2 | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED |

Over a limit: none

## H-DEV-RELOAD

| Project | cold build p50 / max (ms) | view p50 / p95 | handler p50 / p95 | CSS p50 / p95 |
|---|---:|---:|---:|---:|
| lab (10 views) | 304 / 324.4 | 169.7 / 185 | 217.7 / 233.6 | 148.3 / 159 |
| pilot (22 views) | 562.6 / 664 | 349.5 / 376.4 | 365.6 / 379.4 | 319.5 / 330.5 |

## H-CREATE

ok: true; steps: create-luxel → 0, npm install → 0, npm run build → 0, npx playwright install chromium → 0, npm run test:e2e → 0; luxel check: ok 0 0; ASEF: pass; headers 10/10; files edited: 0

## H-MODULE-BUDGETS v4

core 8106 B (≤ 8 144); modules: core 8106, collection 726, forms 124, numeric 190, canvas 6643, bridge 1100, dynamic 727, poll 108, styles 74

