# Sprint 9 — measured results (the benchmark machine)

Derived by `examples/bench/sprint9-summary.mjs`. p50 unless stated. Regressions (Sprint 8 definitions): `regressions.md`.

## H-READ-H2 (bytes per operation on the wire, Caddy, TLS)

| Operation | Luxel | best alternative | ratio |
|---|---:|---|---:|
| C2: change page h2 | 1429 | 01-react-spa 1549 | 0.923 |
| C2: change page h1 | 2321 | 01-react-spa 2384 | 0.974 |
| C2: search h2 | 1440 | 01-react-spa 1546 | 0.931 |
| C2: search h1 | 2300 | 01-react-spa 2384 | 0.965 |
| C2: sort h2 | 1294 | 01-react-spa 1256 | 1.03 |
| C2: sort h1 | 2155 | 01-react-spa 2093 | 1.03 |
| C: change page h2 | 1614 | 01-react-spa 1668 | 0.968 |
| C: change page h1 | 2353 | 01-react-spa 2443 | 0.963 |
| C: search h2 | 1209 | 01-react-spa 1112 | 1.087 |
| C: search h1 | 1966 | 01-react-spa 1927 | 1.02 |
| C: sort h2 | 1288 | 01-react-spa 1143 | 1.127 |
| C: sort h1 | 2045 | 01-react-spa 1957 | 1.045 |

## H-DEFAULTS (Scenario A, 4G + CPU ×4, cold; originals as they ship)

| Implementation | cold FVP | cold interactive from TTFB | Luxel/it FVP | Luxel/it interactive |
|---|---:|---:|---:|---:|
| 03 Luxel DOM (defaults) | 210 | 267.80000019073486 | — | — |
| 01-react-spa | 1217.46 | 1081 | 0.172 | 0.248 |
| 02-react-astro | 365.1 | 864.4000000476838 | 0.575 | 0.31 |
| 04-vanilla | 581.958 | 278 | 0.361 | 0.963 |
| 05-htmx | 367.6 | 301.2000000476837 | 0.571 | 0.889 |

## H-PILOT (cold, 4G + CPU ×4; Luxel / Next.js)

| Screen | Next FVP | Luxel FVP | Next interactive | Luxel interactive | Next JS (B) | Luxel JS (B) | Next CPU ms/view | Luxel CPU ms/view | ratios (int, FVP, JS, CPU) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| login | 395 | 207 | 1383 | 452 | 154539 | 9950 | 2.3 | 1.1 | 0.327, 0.524, 0.064, 0.478 |
| home | 1524 | 392 | 1586 | 530 | 171737 | 10603 | 57.9 | 3.5 | 0.334, 0.257, 0.062, 0.06 |
| agencies | 1780 | 393 | 1602 | 555 | 171737 | 11612 | 60.8 | 4 | 0.346, 0.221, 0.068, 0.066 |
| collections | 1780 | 392 | 1825 | 558 | 175842 | 11612 | 101.3 | 3.7 | 0.306, 0.22, 0.066, 0.037 |
| products | 1772 | 395 | 1590 | 535 | 171737 | 11612 | 53 | 3.3 | 0.336, 0.223, 0.068, 0.062 |
| guides | 1783 | 395 | 1601 | 555 | 179707 | 11612 | 98 | 3.4 | 0.347, 0.222, 0.065, 0.035 |
| guide-form | 1551 | 398 | 1641 | 571 | 175602 | 11612 | 49.2 | 3.5 | 0.348, 0.257, 0.066, 0.071 |
| liquidations | 1771 | 397 | 1835 | 546 | 176535 | 10603 | 131 | 4 | 0.298, 0.224, 0.06, 0.031 |
| inventory | 1808 | 389 | 1622 | 518 | 171737 | 10603 | 46.7 | 3.2 | 0.319, 0.215, 0.062, 0.069 |
| users | 1768 | 392 | 1777 | 520 | 171737 | 10603 | 37.6 | 3.6 | 0.293, 0.222, 0.062, 0.096 |
| agency-detail | NOT MEASURED | 365 | NOT MEASURED | 505 | NOT MEASURED | 10603 | NOT MEASURED | 3.2 | NOT MEASURED |

