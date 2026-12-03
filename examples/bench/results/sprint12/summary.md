# Sprint 12, Block A: indisputable measurements (summary)

Written by `examples/bench/sprint12-summary.mjs` from `bench/results/sprint12/lab/lab-real.json` and `bench/results/sprint12/pilot/pilot-real.json`. Do not edit by hand.

- **lab-real**: 2026-12-02T02:24:33.786Z, commit `e4c8854a6fcc580936a038b6024334b52fbc5e16`, 20 runs, linux 5.15.167.4-microsoft-standard-WSL2 x64, Chromium 159.0.8154.6
- **pilot-real**: 2026-12-02T01:55:40.166Z, commit `e4c8854a6fcc580936a038b6024334b52fbc5e16`, 20 runs, linux 5.15.167.4-microsoft-standard-WSL2 x64, Chromium 159.0.8154.6

Statistics: p50 / p75 / p95 [95 % bootstrap CI of the median] (nearest rank; ≥ 20 runs per target or the verdict is NOT VALID). Tie rule: ±3 % of the reference median. Times in ms from navigation start.

## Verdicts

| Criterion | Verdict | Refuted if (frozen) |
|---|---|---|
| H-PAINT-REAL | **REFUTED** | Escenario A: FCP > la mejor variante de control (con regla de empate); the pilot application: LCP > 0,5 × el the pilot application actual en alguna pantalla comparable |
| H-TASK | **REFUTED** | The pilot application: > 0,8 × el the pilot application actual en alguna tarea; laboratorio: > la mejor variante de control (con regla de empate) |
| H-NEXT-RSC | **REFUTED** | JS > 0,25 ×, o tiempo de tarea, LCP o CPU total peor que Next.js RSC (con regla de empate en los tiempos) |
| H-TOTAL-COST | **VERIFIED** | > 1,0 × en alguna pantalla comparable |

## H-PAINT-REAL

Lab half (Scenario A, FCP from PerformanceObserver): **VERIFIED (tie, ±3 %)**. Luxel DOM 264 ms; best control variant 04-vanilla-css 260 ms (ratio ×1.0154, tie).

| Target | FCP | FCP (trace) | LCP | LCP (trace) | first visual change | visually complete | old FVP |
|---|---|---|---|---|---|---|---|
| 01-react-spa | 1068 / 1080 / 1084 [1064–1076] n=20 | 1066.4 | 1264 / 1272 / 1288 [1260–1272] n=20 | 1261.8 | 1067 | 1262.6 | 1224.2 |
| 02-react-astro | 412 / 416 / 420 [408–412] n=20 | 410.4 | 412 / 416 / 420 [408–412] n=20 | 410.4 | 410.8 | 410.8 | 373.6 |
| 02-react-astro-css (control) | 272 / 276 / 276 [268–272] n=20 | 270 | 272 / 276 / 276 [268–272] n=20 | 270 | 270.5 | 270.5 | 217.7 |
| 04-vanilla | 420 / 452 / 476 [408–424] n=20 | 417 | 420 / 452 / 476 [408–424] n=20 | 417 | 417.5 | 417.5 | 605.9 |
| 04-vanilla-css (control) | 260 / 268 / 276 [256–264] n=20 | 258.2 | 260 / 268 / 276 [256–264] n=20 | 258.2 | 258.7 | 258.7 | 583.6 |
| 05-htmx | 424 / 428 / 432 [416–428] n=20 | 421.2 | 424 / 428 / 432 [416–428] n=20 | 421.2 | 421.6 | 421.6 | 368.7 |
| 05-htmx-css (control) | 264 / 276 / 280 [260–272] n=20 | 262.1 | 264 / 276 / 280 [260–272] n=20 | 262.1 | 262.6 | 262.6 | 216.5 |
| 03-luxel-dom | 264 / 272 / 276 [260–268] n=20 | 260.4 | 264 / 272 / 276 [260–268] n=20 | 260.4 | 260.9 | 260.9 | 216.6 |
| 03-luxel-visual | 600 / 604 / 612 [592–604] n=20 | 597.5 | 600 / 604 / 612 [592–604] n=20 | 597.5 | 788 | 788 | 560.5 |
| 03-luxel-visual-pure | 568 / 576 / 576 [568–572] n=20 | 567.4 | 568 / 576 / 576 [568–572] n=20 | 567.4 | 725.8 | 725.8 | 696 |

The pilot application half (LCP, Luxel ÷ current Next.js ≤ 0.5 on every comparable screen): **REFUTED**.

| Screen | Luxel LCP | Next.js LCP | ratio | verdict |
|---|---|---|---|---|
| login | 296 / 296 / 308 [288–296] n=20 | 420 / 424 / 448 [416–424] n=20 | 0.705 | REFUTED |
| home | 484 / 488 / 492 [480–488] n=20 | 1616 / 1624 / 1640 [1612–1620] n=20 | 0.3 | VERIFIED |
| agencies | 516 / 524 / 536 [512–524] n=20 | 1892 / 1908 / 1924 [1876–1904] n=20 | 0.273 | VERIFIED |
| collections | 516 / 520 / 532 [508–520] n=20 | 1632 / 1644 / 1672 [1624–1644] n=20 | 0.316 | VERIFIED |
| products | 488 / 492 / 500 [476–492] n=20 | 1628 / 1644 / 1660 [1616–1644] n=20 | 0.3 | VERIFIED |
| guides | 504 / 516 / 524 [500–508] n=20 | 1628 / 1648 / 1660 [1620–1640] n=20 | 0.31 | VERIFIED |
| guide-form | 512 / 516 / 532 [500–516] n=20 | 1676 / 1692 / 1724 [1668–1688] n=20 | 0.305 | VERIFIED |
| liquidations | 496 / 504 / 508 [496–500] n=20 | 1624 / 1640 / 1660 [1616–1636] n=20 | 0.305 | VERIFIED |
| inventory | 476 / 480 / 484 [476–480] n=20 | 1644 / 1660 / 1684 [1636–1656] n=20 | 0.29 | VERIFIED |
| users | 472 / 476 / 476 [460–476] n=20 | 1620 / 1632 / 1652 [1608–1632] n=20 | 0.291 | VERIFIED |

## H-TASK

Lab half (task time against the best control variant, tie rule): **REFUTED**.

| Task | Target | task time | method (runs) | text check | Event Timing max |
|---|---|---|---|---|---|
| transfer | 01-react-spa | 1779.9 / 1794.9 / 1816.1 [1768.8–1794.6] n=20 | filmstrip 20 | 1765.5 | 40 |
| transfer | 02-react-astro | 1611.5 / 1624.7 / 1655.6 [1597.1–1623.2] n=20 | filmstrip 20 | 1599.3 | 40 |
| transfer | 02-react-astro-css (control) | 1471.2 / 1494.9 / 1510.9 [1464.9–1487] n=20 | filmstrip 20 | 1455.5 | 40 |
| transfer | 04-vanilla | 952.6 / 964.6 / 977.7 [945.3–964.1] n=20 | filmstrip 20 | 938.4 | 32 |
| transfer | 04-vanilla-css (control) | 909.7 / 933.8 / 963.5 [901.8–931.8] n=20 | filmstrip 20 | 896.3 | 32 |
| transfer | 05-htmx | 987 / 995.3 / 1010 [973.1–993] n=20 | filmstrip 20 | 973.4 | 40 |
| transfer | 05-htmx-css (control) | 977 / 989.9 / 1005.6 [968.8–989.8] n=20 | filmstrip 20 | 959.8 | 40 |
| transfer | 03-luxel-dom | 936.7 / 960.1 / 966.1 [930.8–959.5] n=20 | filmstrip 20 | 923.2 | 32 |
| transfer | 03-luxel-visual | NOT MEASURED: informative variant (loads only) | | | |
| transfer | 03-luxel-visual-pure | NOT MEASURED: informative variant (loads only) | | | |
| search | 01-react-spa | 1772.6 / 1794.4 / 1823.6 [1755–1793.7] n=20 | filmstrip 20 | 1746.9 | 40 |
| search | 02-react-astro | 1559.3 / 1580.3 / 1607.1 [1554.8–1579.7] n=20 | filmstrip 20 | 1535.9 | 40 |
| search | 02-react-astro-css (control) | 1428 / 1447.1 / 1467.3 [1415.3–1446.3] n=20 | filmstrip 20 | 1405.1 | 40 |
| search | 04-vanilla | 920.7 / 935.3 / 949.9 [903.9–934.1] n=20 | filmstrip 20 | 897.3 | 32 |
| search | 04-vanilla-css (control) | 867.3 / 882 / 893.2 [854.7–879.4] n=20 | filmstrip 20 | 845.1 | 32 |
| search | 05-htmx | 958.6 / 972.5 / 985.3 [952.7–967.2] n=20 | filmstrip 20 | 934.7 | 40 |
| search | 05-htmx-css (control) | 931.1 / 950.5 / 957.6 [923–948.8] n=20 | filmstrip 20 | 906.5 | 40 |
| search | 03-luxel-dom | 974.5 / 985.1 / 1008.9 [973.1–980.7] n=20 | filmstrip 20 | 950.3 | 40 |
| search | 03-luxel-visual | NOT MEASURED: informative variant (loads only) | | | |
| search | 03-luxel-visual-pure | NOT MEASURED: informative variant (loads only) | | | |

- transfer: VERIFIED (tie, ±3 %) (Luxel 936.7, best control 04-vanilla-css 909.7, ×1.0297)

- search: REFUTED (Luxel 974.5, best control 04-vanilla-css 867.3, ×1.1236)

The pilot application half (task time Luxel ÷ current Next.js ≤ 0.8): **VERIFIED**.

| Task | Luxel | Next.js | ratio | verdict |
|---|---|---|---|---|
| a | 1764.8 / 1784.2 / 1795.7 [1743.3–1783.1] n=20 | 2502.4 / 2526.7 / 2553.7 [2492.1–2518.7] n=20 | 0.705 | VERIFIED |
| b-search | 1063.7 / 1065 / 1078.1 [1061.8–1064.4] n=20 | 2224.7 / 2258.9 / 2286.2 [2208.3–2258] n=20 | 0.478 | VERIFIED |

First screen of task a: luxel /dom/dashboard, next /, rsc /agencies. Next.js a commit in the private pilot repository has no agency detail, so H-TASK compares task b up to the filtered list (b-search).

## H-NEXT-RSC

**REFUTED** (JS: bytes, no margin, limit 0.25 ×; LCP, task time, CPU per view: tie rule).

| Part | Luxel | RSC | ratio | verdict |
|---|---|---|---|---|
| JS login | 9950 | 138184 | 0.072 | VERIFIED |
| JS agencies | 11612 | 142991 | 0.081 | VERIFIED |
| JS agency-detail | 10603 | 142991 | 0.074 | VERIFIED |
| LCP login | 296 | 304 | 0.9737 | VERIFIED (tie, ±3 %) |
| LCP agencies | 516 | 348 | 1.4828 | REFUTED |
| LCP agency-detail | 436 | 304 | 1.4342 | REFUTED |
| task a | 1764.8 | 2329.7 | 0.7575 | VERIFIED |
| task b-detail | 1648 | 2115.3 | 0.7791 | VERIFIED |
| CPU/view login | 1.7 | 10.68 | 0.1592 | VERIFIED |
| CPU/view agencies | 9.34 | 20.19 | 0.4626 | VERIFIED |
| CPU/view agency-detail | 8.48 | 17.12 | 0.4953 | VERIFIED |

## H-TOTAL-COST

**VERIFIED** (total CPU per view, frontend + backend + database containers, median of the batch samples; Luxel ÷ current Next.js ≤ 1.0, no margin).

- cgroups luxel: readable under /host-cgroup (frontend v1, backend v1, db v1)
- cgroups next: readable under /host-cgroup (frontend v1, backend v1, db v1)
- cgroups rsc: readable under /host-cgroup (frontend v1, backend v1, db v1)

| Screen | Luxel ms/view | Next.js ms/view | ratio | verdict |
|---|---|---|---|---|
| login | 1.7 / 1.82 / 2.54 [1.61–1.76] n=20 | 2.17 / 2.37 / 3.13 [2.1–2.25] n=20 | 0.783 | VERIFIED |
| home | 8.87 / 9.15 / 9.67 [8.68–9.09] n=20 | 46.99 / 60.92 / 64.47 [46.29–59.72] n=20 | 0.189 | VERIFIED |
| agencies | 9.34 / 9.86 / 11.04 [8.99–9.64] n=20 | 60.22 / 69.96 / 76.83 [55.68–69.4] n=20 | 0.155 | VERIFIED |
| collections | 10.07 / 10.64 / 12.76 [9.83–10.44] n=20 | 166.24 / 170.75 / 179.08 [163.11–169.7] n=20 | 0.061 | VERIFIED |
| products | 8.18 / 8.51 / 9.13 [8.11–8.47] n=20 | 55.61 / 66.81 / 71.13 [53.05–59.54] n=20 | 0.147 | VERIFIED |
| guides | 8.98 / 9.18 / 10.14 [8.71–9.15] n=20 | 169.07 / 176.56 / 181.93 [165.48–174.78] n=20 | 0.053 | VERIFIED |
| guide-form | 9.82 / 10.22 / 10.99 [9.68–10.09] n=20 | 65.63 / 78.06 / 80.88 [63.73–78.02] n=20 | 0.15 | VERIFIED |
| liquidations | 8.6 / 8.84 / 10.08 [8.52–8.79] n=20 | 146.37 / 156.26 / 160.99 [141.18–153.21] n=20 | 0.059 | VERIFIED |
| inventory | 7.9 / 8.15 / 9.07 [7.84–8.05] n=20 | 61.47 / 64.67 / 76.44 [60–63.43] n=20 | 0.129 | VERIFIED |
| users | 7.77 / 8.49 / 8.72 [7.68–8.25] n=20 | 44.68 / 45.33 / 47.68 [43.91–45.14] n=20 | 0.174 | VERIFIED |

## Informative (no verdict)

### Old FVP beside FCP and LCP (p50)

| Where | old FVP | FCP | LCP | first visual change | visually complete |
|---|---|---|---|---|---|
| lab 01-react-spa A | 1224.2 | 1068 | 1264 | 1067 | 1262.6 |
| lab 01-react-spa B | 1234.1 | 1080 | 1292 | 1079.7 | 1290.2 |
| lab 01-react-spa C | 1263.2 | 1096 | 1096 | 1094.7 | 1323.7 |
| lab 02-react-astro A | 373.6 | 412 | 412 | 410.8 | 410.8 |
| lab 02-react-astro B | 377.7 | 388 | 428 | 387.2 | 426.4 |
| lab 02-react-astro C | 376.5 | 388 | 448 | 385.7 | 446.3 |
| lab 02-react-astro-css A | 217.7 | 272 | 272 | 270.5 | 270.5 |
| lab 02-react-astro-css B | 219.3 | 292 | 292 | 292.2 | 292.2 |
| lab 02-react-astro-css C | 218.6 | 316 | 316 | 316.5 | 316.5 |
| lab 04-vanilla A | 605.9 | 420 | 420 | 417.5 | 417.5 |
| lab 04-vanilla B | 613.5 | 412 | 660 | 411.8 | 660 |
| lab 04-vanilla C | 631.6 | 432 | 692 | 429.9 | 690.9 |
| lab 04-vanilla-css A | 583.6 | 260 | 260 | 258.7 | 258.7 |
| lab 04-vanilla-css B | 588.5 | 252 | 640 | 249.1 | 638 |
| lab 04-vanilla-css C | 597 | 268 | 656 | 266.4 | 653.2 |
| lab 05-htmx A | 368.7 | 424 | 424 | 421.6 | 421.6 |
| lab 05-htmx B | 385.7 | 448 | 448 | 444.9 | 444.9 |
| lab 05-htmx C | 379.5 | 464 | 464 | 463.8 | 463.8 |
| lab 05-htmx-css A | 216.5 | 264 | 264 | 262.6 | 262.6 |
| lab 05-htmx-css B | 218.9 | 276 | 276 | 273.6 | 273.6 |
| lab 05-htmx-css C | 221.2 | 308 | 308 | 305.2 | 305.2 |
| lab 03-luxel-dom A | 216.6 | 264 | 264 | 260.9 | 260.9 |
| lab 03-luxel-dom B | 216.6 | 284 | 284 | 282.3 | 282.3 |
| lab 03-luxel-dom C | 221.4 | 320 | 320 | 317.4 | 317.4 |
| lab 03-luxel-visual A | 560.5 | 600 | 600 | 788 | 788 |
| lab 03-luxel-visual-pure A | 696 | 568 | 568 | 725.8 | 725.8 |
| The pilot application luxel login | 214.2 | 296 | 296 | 293.1 | 293.1 |
| The pilot application luxel home | 392 | 484 | 484 | 483.7 | 1039.6 |
| The pilot application luxel agencies | 401.1 | 516 | 516 | 515.5 | 515.5 |
| The pilot application luxel collections | 397.2 | 516 | 516 | 514.5 | 514.5 |
| The pilot application luxel products | 394.1 | 488 | 488 | 489.6 | 489.6 |
| The pilot application luxel guides | 397.5 | 504 | 504 | 503 | 503 |
| The pilot application luxel guide-form | 397.1 | 512 | 512 | 509.7 | 509.7 |
| The pilot application luxel liquidations | 390.1 | 496 | 496 | 496.1 | 496.1 |
| The pilot application luxel inventory | 392.5 | 476 | 476 | 475.5 | 475.5 |
| The pilot application luxel users | 391.1 | 472 | 472 | 470.7 | 470.7 |
| The pilot application luxel agency-detail | 360.9 | 436 | 436 | 434.4 | 434.4 |
| The pilot application next login | 365.3 | 420 | 420 | 419.2 | 419.2 |
| The pilot application next home | 1527.7 | 404 | 1616 | 404.3 | 1614.9 |
| The pilot application next agencies | 1795.5 | 408 | 1892 | 406.5 | 1889.4 |
| The pilot application next collections | 1794.4 | 404 | 1632 | 401.4 | 1871.4 |
| The pilot application next products | 1776.5 | 408 | 1628 | 405.4 | 1812.2 |
| The pilot application next guides | 1819.9 | 408 | 1628 | 405 | 1892.3 |
| The pilot application next guide-form | 1584.7 | 408 | 1676 | 408.3 | 1675.4 |
| The pilot application next liquidations | 1810.1 | 416 | 1624 | 415.9 | 1885 |
| The pilot application next inventory | 1802.8 | 408 | 1644 | 406 | 1832.6 |
| The pilot application next users | 1765.1 | 408 | 1620 | 408.3 | 1800 |
| The pilot application rsc login | 220.8 | 304 | 304 | 301.4 | 301.4 |
| The pilot application rsc agencies | 221.3 | 348 | 348 | 345.4 | 345.4 |
| The pilot application rsc agency-detail | 213.3 | 304 | 304 | 301.1 | 301.1 |

### Interaction latency (Event Timing, largest interaction per task run; durationThreshold 16 ms)

| Where | max interaction p50 / p75 / p95 [CI] | interactions per run (p50) |
|---|---|---|
| lab 01-react-spa transfer | 40 / 40 / 40 [32–40] n=20 | 21 |
| lab 01-react-spa search | 40 / 40 / 40 [40–40] n=20 | 7 |
| lab 02-react-astro transfer | 40 / 40 / 40 [40–40] n=20 | 21 |
| lab 02-react-astro search | 40 / 40 / 48 [40–40] n=20 | 7 |
| lab 02-react-astro-css transfer | 40 / 40 / 40 [40–40] n=20 | 21 |
| lab 02-react-astro-css search | 40 / 40 / 40 [40–40] n=20 | 7 |
| lab 04-vanilla transfer | 32 / 32 / 40 [32–32] n=20 | 20 |
| lab 04-vanilla search | 32 / 32 / 32 [32–32] n=20 | 6 |
| lab 04-vanilla-css transfer | 32 / 32 / 40 [32–32] n=20 | 20 |
| lab 04-vanilla-css search | 32 / 32 / 32 [32–32] n=20 | 7 |
| lab 05-htmx transfer | 40 / 40 / 48 [40–40] n=20 | 20 |
| lab 05-htmx search | 40 / 48 / 48 [40–48] n=20 | 7 |
| lab 05-htmx-css transfer | 40 / 40 / 48 [40–40] n=20 | 20 |
| lab 05-htmx-css search | 40 / 40 / 48 [40–40] n=20 | 7 |
| lab 03-luxel-dom transfer | 32 / 32 / 40 [32–32] n=20 | 21 |
| lab 03-luxel-dom search | 40 / 40 / 48 [40–40] n=20 | 7 |
| The pilot application luxel a | 32 / 32 / 40 [32–32] n=20 | 35 |
| The pilot application luxel b-search | 40 / 48 / 48 [40–40] n=20 | 13 |
| The pilot application luxel b-detail | 48 / 48 / 56 [40–48] n=20 | 14 |
| The pilot application next a | 32 / 32 / 32 [32–32] n=20 | 35 |
| The pilot application next b-search | 40 / 48 / 104 [40–48] n=20 | 13 |
| The pilot application rsc a | 40 / 40 / 48 [40–40] n=20 | 35 |
| The pilot application rsc b-search | 48 / 48 / 48 [48–48] n=20 | 13 |
| The pilot application rsc b-detail | 48 / 48 / 56 [48–48] n=20 | 14 |

Definitions: `examples/bench/lib/real-metrics.mjs` (header). Verdict code: `examples/bench/lib/sprint12-verdicts.mjs`.
