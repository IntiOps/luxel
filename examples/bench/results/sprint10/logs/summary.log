# Sprint 10 — measured results (the benchmark machine)

Derived by `examples/bench/sprint10-summary.mjs` (ADR-047). p50 unless stated. Regressions: `regressions.md` (Sprint 8 definitions) and `sprint9-definitions.md`.

## H-WIRE-A v2

- HTTP/1.1 (bytes-only): Aegis 1173.84 B vs best JSON 1176.92 B → ×0.997
- HTTP/2 (A2, on the wire, informative): Aegis 361 B vs 02-react-astro-css 337 B → ×1.071

## H-PILOT v2 (cold, 4G + CPU ×4, from navigation start; Aegis / Next.js)

| Screen | Next FVP | Aegis FVP | Next int. | Aegis int. | Next JS | Aegis JS | Next CPU | Aegis CPU | int | FVP | JS | CPU |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| login | 389 | 202 | 1364 | 460 | 154539 | 9983 | 1.5 | 1.2 | 0.337 | 0.519 | 0.065 | 0.8 |
| home | 1509 | 391 | 1574 | 519 | 171737 | 10635 | 54.2 | 3.1 | 0.33 | 0.259 | 0.062 | 0.057 |
| agencies | 1759 | 391 | 1586 | 550 | 171737 | 11641 | 56.7 | 3.6 | 0.347 | 0.222 | 0.068 | 0.063 |
| collections | 1767 | 393 | 1814 | 552 | 175842 | 11641 | 91.4 | 3.5 | 0.304 | 0.222 | 0.066 | 0.038 |
| products | 1793 | 394 | 1612 | 531 | 171737 | 11641 | 52.5 | 3.7 | 0.329 | 0.22 | 0.068 | 0.07 |
| guides | 1791 | 401 | 1613 | 555 | 179707 | 11641 | 97.2 | 3.8 | 0.344 | 0.224 | 0.065 | 0.039 |
| guide-form | 1570 | 397 | 1684 | 549 | 175602 | 11641 | 51.4 | 3.8 | 0.326 | 0.253 | 0.066 | 0.074 |
| liquidations | 1789 | 385 | 1854 | 543 | 176535 | 10635 | 130.1 | 3.1 | 0.293 | 0.215 | 0.06 | 0.024 |
| inventory | 1809 | 385 | 1623 | 520 | 171737 | 10635 | 44.3 | 3.2 | 0.32 | 0.213 | 0.062 | 0.072 |
| users | 1785 | 388 | 1794 | 519 | 171737 | 10635 | 35.9 | 3 | 0.289 | 0.217 | 0.062 | 0.084 |
| agency-detail (informative) | NOT MEASURED | 365 | NOT MEASURED | 510 | NOT MEASURED | 10635 | NOT MEASURED | 3.2 | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED |

Over a limit: none

## H-DEV-RELOAD

| Project | cold build p50 / max (ms) | view p50 / p95 | handler p50 / p95 | CSS p50 / p95 |
|---|---:|---:|---:|---:|
| lab (10 views) | 284.4 / 350.6 | 166.2 / 183.2 | 209.2 / 219.6 | 143.3 / 161.8 |
| pilot (22 views) | 527.5 / 606 | 333.1 / 348.3 | 355.4 / 359.7 | 311.6 / 322.2 |

## H-CREATE

ok: true; steps: create-aegis → 0, npm install → 0, npm run build → 0, npx playwright install chromium → 0, npm run test:e2e → 0; aegis check: ok 0 0; ASEF: pass; headers 10/10; files edited: 0

## H-MODULE-BUDGETS v4

core 8144 B (≤ 8 144); modules: core 8144, collection 726, forms 124, numeric 190, canvas 6647, bridge 1101, dynamic 729, poll 106, styles 75

