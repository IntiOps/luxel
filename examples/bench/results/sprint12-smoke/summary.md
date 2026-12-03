# Sprint 12, Block A: indisputable measurements (summary)

Written by `examples/bench/sprint12-summary.mjs` from `bench/results/sprint12-smoke/lab/lab-real.json` and `bench/results/sprint12-smoke/pilot/pilot-real.json`. Do not edit by hand.

- **lab-real**: 2026-12-01T23:34:35.263Z, commit `63a19f5681a1d3ce52698b341ec624b3eaa345ac`, 3 runs, darwin 27.3.0 arm64, Chromium 159.0.8154.6, **HARNESS CHECK ONLY: not a measurement series (no verdict is valid with n < 20)**
- **pilot-real**: 2026-12-01T23:32:46.040Z, commit `null`, 3 runs, linux 7.0.14-linuxkit arm64, Chromium 159.0.8154.6, **HARNESS CHECK ONLY: not a measurement series (no verdict is valid with n < 20)**

Statistics: p50 / p75 / p95 [95 % bootstrap CI of the median] (nearest rank; ≥ 20 runs per target or the verdict is NOT VALID). Tie rule: ±3 % of the reference median. Times in ms from navigation start.

## Verdicts

| Criterion | Verdict | Refuted if (frozen) |
|---|---|---|
| H-PAINT-REAL | **NOT VALID (n = 3 < 20: rule 4)** | Escenario A: FCP > la mejor variante de control (con regla de empate); the pilot application: LCP > 0,5 × el the pilot application actual en alguna pantalla comparable |
| H-TASK | **NOT VALID (n = 3 < 20: rule 4)** | The pilot application: > 0,8 × el the pilot application actual en alguna tarea; laboratorio: > la mejor variante de control (con regla de empate) |
| H-NEXT-RSC | **NOT VALID (n = 3 < 20: rule 4)** | JS > 0,25 ×, o tiempo de tarea, LCP o CPU total peor que Next.js RSC (con regla de empate en los tiempos) |
| H-TOTAL-COST | **NOT VALID (n = 4 < 20: rule 4)** | > 1,0 × en alguna pantalla comparable |

## H-PAINT-REAL

Lab half (Scenario A, FCP from PerformanceObserver): **NOT VALID (n = 3 < 20: rule 4)**. Luxel DOM 264 ms; best control variant 04-vanilla-css 260 ms.

| Target | FCP | FCP (trace) | LCP | LCP (trace) | first visual change | visually complete | old FVP |
|---|---|---|---|---|---|---|---|
| 04-vanilla-css (control) | 260 / 264 / 264 [260–264] n=3 | 257.8 | 260 / 264 / 264 [260–264] n=3 | 257.8 | 258 | 583.7 | 568.8 |
| 03-luxel-dom | 264 / 312 / 312 [256–312] n=3 | 261.3 | 264 / 312 / 312 [256–312] n=3 | 261.3 | 261.4 | 261.4 | 215.2 |
| 03-luxel-visual | 588 / 628 / 628 [584–628] n=3 | 585.6 | 588 / 628 / 628 [584–628] n=3 | 585.6 | 585.9 | 767.6 | 548.1 |

The pilot application half (LCP, Luxel ÷ current Next.js ≤ 0.5 on every comparable screen): **NOT VALID (n = 3 < 20: rule 4)**.

| Screen | Luxel LCP | Next.js LCP | ratio | verdict |
|---|---|---|---|---|
| login | 268 / 328 / 328 [248–328] n=3 | 436 / 472 / 472 [408–472] n=3 | - | NOT VALID (n = 3 < 20: rule 4) |
| agencies | 500 / 528 / 528 [488–528] n=3 | 2156 / 2656 / 2656 [1772–2656] n=3 | - | NOT VALID (n = 3 < 20: rule 4) |

## H-TASK

Lab half (task time against the best control variant, tie rule): **NOT VALID (n = 3 < 20: rule 4)**.

| Task | Target | task time | method (runs) | text check | Event Timing max |
|---|---|---|---|---|---|
| transfer | 04-vanilla-css (control) | 837.8 / 851.9 / 851.9 [831.5–851.9] n=3 | filmstrip 3 | 831.1 | 56 |
| transfer | 03-luxel-dom | 858.7 / 938.8 / 938.8 [844.1–938.8] n=3 | filmstrip 3 | 850.4 | 72 |
| transfer | 03-luxel-visual | NOT MEASURED: informative variant (loads only) | | | |
| search | 04-vanilla-css (control) | 800.1 / 806.5 / 806.5 [800.1–806.5] n=3 | filmstrip 3 | 789.7 | 64 |
| search | 03-luxel-dom | 888.1 / 910.7 / 910.7 [874.4–910.7] n=3 | filmstrip 3 | 876.6 | 64 |
| search | 03-luxel-visual | NOT MEASURED: informative variant (loads only) | | | |

- transfer: NOT VALID (n = 3 < 20: rule 4) (Luxel 858.7, best control 04-vanilla-css 837.8)

- search: NOT VALID (n = 3 < 20: rule 4) (Luxel 888.1, best control 04-vanilla-css 800.1)

The pilot application half (task time Luxel ÷ current Next.js ≤ 0.8): **NOT VALID (n = 3 < 20: rule 4)**.

| Task | Luxel | Next.js | ratio | verdict |
|---|---|---|---|---|
| a | 1830 / 2319.7 / 2319.7 [1747.3–2319.7] n=3 | 2505.6 / 2713 / 2713 [2273.9–2713] n=3 | - | NOT VALID (n = 3 < 20: rule 4) |
| b-search | 1064.2 / 1064.8 / 1064.8 [1033.2–1064.8] n=3 | 2062.6 / 2420 / 2420 [1960.1–2420] n=3 | - | NOT VALID (n = 3 < 20: rule 4) |

First screen of task a: luxel /dom/dashboard, next /, rsc /agencies. Next.js a commit in the private pilot repository has no agency detail, so H-TASK compares task b up to the filtered list (b-search).

## H-NEXT-RSC

**NOT VALID (n = 3 < 20: rule 4)** (JS: bytes, no margin, limit 0.25 ×; LCP, task time, CPU per view: tie rule).

| Part | Luxel | RSC | ratio | verdict |
|---|---|---|---|---|
| JS login | 9950 | 138185 | 0.072 | VERIFIED |
| JS agencies | 11612 | 143000 | 0.081 | VERIFIED |
| JS agency-detail | 10603 | 143000 | 0.074 | VERIFIED |
| LCP login | 268 | 304 | - | NOT VALID (n = 3 < 20: rule 4) |
| LCP agencies | 500 | 320 | - | NOT VALID (n = 3 < 20: rule 4) |
| LCP agency-detail | 456 | 292 | - | NOT VALID (n = 3 < 20: rule 4) |
| task a | 1830 | 2163.3 | - | NOT VALID (n = 3 < 20: rule 4) |
| task b-detail | 1626.6 | 1891.1 | - | NOT VALID (n = 3 < 20: rule 4) |
| CPU/view login | 2.69 | 12.48 | - | NOT VALID (n = 4 < 20: rule 4) |
| CPU/view agencies | 9.31 | 20.41 | - | NOT VALID (n = 4 < 20: rule 4) |
| CPU/view agency-detail | 8.43 | 36.94 | - | NOT VALID (n = 4 < 20: rule 4) |

## H-TOTAL-COST

**NOT VALID (n = 4 < 20: rule 4)** (total CPU per view, frontend + backend + database containers, median of the batch samples; Luxel ÷ current Next.js ≤ 1.0, no margin).

- cgroups luxel: readable under /host-cgroup (frontend v2, backend v2, db v2)
- cgroups next: readable under /host-cgroup (frontend v2, backend v2, db v2)
- cgroups rsc: readable under /host-cgroup (frontend v2, backend v2, db v2)

| Screen | Luxel ms/view | Next.js ms/view | ratio | verdict |
|---|---|---|---|---|
| login | 2.69 / 3.27 / 5.62 [2.44–5.62] n=4 | 3.23 / 3.32 / 4.03 [2.55–4.03] n=4 | - | NOT VALID (n = 4 < 20: rule 4) |
| agencies | 9.31 / 10.66 / 11.41 [8.56–11.41] n=4 | 51 / 57.61 / 65.24 [43.47–65.24] n=4 | - | NOT VALID (n = 4 < 20: rule 4) |

## Informative (no verdict)

### Old FVP beside FCP and LCP (p50)

| Where | old FVP | FCP | LCP | first visual change | visually complete |
|---|---|---|---|---|---|
| lab 04-vanilla-css A | 568.8 | 260 | 260 | 258 | 583.7 |
| lab 04-vanilla-css C | 568.9 | 260 | 624 | 260 | 620.5 |
| lab 03-luxel-dom A | 215.2 | 264 | 264 | 261.4 | 261.4 |
| lab 03-luxel-dom C | 220 | 304 | 304 | 302.2 | 302.2 |
| lab 03-luxel-visual A | 548.1 | 588 | 588 | 585.9 | 767.6 |
| The pilot application luxel login | 207.6 | 268 | 268 | 265.8 | 265.8 |
| The pilot application luxel agencies | 376.6 | 500 | 500 | 498.7 | 498.7 |
| The pilot application luxel agency-detail | 368.9 | 456 | 456 | 455.8 | 455.8 |
| The pilot application next login | 369 | 436 | 436 | 433.4 | 433.4 |
| The pilot application next agencies | 2052.8 | 432 | 2156 | 428.7 | 2155.6 |
| The pilot application rsc login | 232.8 | 304 | 304 | 302.6 | 302.6 |
| The pilot application rsc agencies | 208.6 | 320 | 320 | 318.5 | 318.5 |
| The pilot application rsc agency-detail | 214.9 | 292 | 292 | 290.4 | 290.4 |

### Interaction latency (Event Timing, largest interaction per task run; durationThreshold 16 ms)

| Where | max interaction p50 / p75 / p95 [CI] | interactions per run (p50) |
|---|---|---|
| lab 04-vanilla-css transfer | 56 / 64 / 64 [56–64] n=3 | 17 |
| lab 04-vanilla-css search | 64 / 72 / 72 [56–72] n=3 | 7 |
| lab 03-luxel-dom transfer | 72 / 72 / 72 [56–72] n=3 | 18 |
| lab 03-luxel-dom search | 64 / 80 / 80 [56–80] n=3 | 6 |
| The pilot application luxel a | 24 / 48 / 48 [24–48] n=3 | 32 |
| The pilot application luxel b-search | 48 / 48 / 48 [32–48] n=3 | 12 |
| The pilot application luxel b-detail | 40 / 48 / 48 [32–48] n=3 | 13 |
| The pilot application next a | 32 / 32 / 32 [24–32] n=3 | 30 |
| The pilot application next b-search | 32 / 40 / 40 [32–40] n=3 | 12 |
| The pilot application rsc a | 40 / 56 / 56 [32–56] n=3 | 24 |
| The pilot application rsc b-search | 40 / 48 / 48 [32–48] n=3 | 11 |
| The pilot application rsc b-detail | 32 / 40 / 40 [24–40] n=3 | 12 |

Definitions: `examples/bench/lib/real-metrics.mjs` (header). Verdict code: `examples/bench/lib/sprint12-verdicts.mjs`.
