# Sprint 9 — measured results (the benchmark machine)

Derived by `examples/bench/sprint9-summary.mjs`. p50 unless stated. Regressions (Sprint 8 definitions): `regressions.md`.

## H-READ-H2 (bytes per operation on the wire, Caddy, TLS)

| Operation | Aegis | best alternative | ratio |
|---|---:|---|---:|
| C2: change page h2 | 1476 | 01-react-spa 1549 | 0.953 |
| C2: change page h1 | 2346 | 01-react-spa 2384 | 0.984 |
| C2: search h2 | 1464 | 01-react-spa 1546 | 0.947 |
| C2: search h1 | 2325 | 01-react-spa 2384 | 0.975 |
| C2: sort h2 | 1319 | 01-react-spa 1256 | 1.05 |
| C2: sort h1 | 2180 | 01-react-spa 2093 | 1.042 |
| C: change page h2 | 1638 | 01-react-spa 1668 | 0.982 |
| C: change page h1 | 2378 | 01-react-spa 2442 | 0.974 |
| C: search h2 | 1233 | 01-react-spa 1112 | 1.109 |
| C: search h1 | 1991 | 01-react-spa 1927 | 1.033 |
| C: sort h2 | 1313 | 01-react-spa 1143 | 1.149 |
| C: sort h1 | 2070 | 01-react-spa 1957 | 1.058 |

## H-DEFAULTS (Scenario A, 4G + CPU ×4, cold; originals as they ship)

| Implementation | cold FVP | cold interactive from TTFB | Aegis/it FVP | Aegis/it interactive |
|---|---:|---:|---:|---:|
| 03 Aegis DOM (defaults) | 209.8 | 275 | — | — |
| 01-react-spa | 1209.726 | 1082.3999999523162 | 0.173 | 0.254 |
| 02-react-astro | 365.366 | 859.9 | 0.574 | 0.32 |
| 04-vanilla | 579.4 | 270.7999999523163 | 0.362 | 1.016 |
| 05-htmx | 365.2 | 300.7000000476837 | 0.574 | 0.915 |

## H-PILOT (cold, 4G + CPU ×4; Aegis / Next.js)

| Screen | Next FVP | Aegis FVP | Next interactive | Aegis interactive | Next JS (B) | Aegis JS (B) | Next CPU ms/view | Aegis CPU ms/view | ratios (int, FVP, JS, CPU) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| login | 389 | 202 | 1364 | 460 | 154539 | 9983 | 1.5 | 1.2 | 0.337, 0.519, 0.065, 0.8 |
| home | 1509 | 391 | 1574 | 519 | 171737 | 10635 | 54.2 | 3.1 | 0.33, 0.259, 0.062, 0.057 |
| agencies | 1759 | 391 | 1586 | 550 | 171737 | 11641 | 56.7 | 3.6 | 0.347, 0.222, 0.068, 0.063 |
| collections | 1767 | 393 | 1814 | 552 | 175842 | 11641 | 91.4 | 3.5 | 0.304, 0.222, 0.066, 0.038 |
| products | 1793 | 394 | 1612 | 531 | 171737 | 11641 | 52.5 | 3.7 | 0.329, 0.22, 0.068, 0.07 |
| guides | 1791 | 401 | 1613 | 555 | 179707 | 11641 | 97.2 | 3.8 | 0.344, 0.224, 0.065, 0.039 |
| guide-form | 1570 | 397 | 1684 | 549 | 175602 | 11641 | 51.4 | 3.8 | 0.326, 0.253, 0.066, 0.074 |
| liquidations | 1789 | 385 | 1854 | 543 | 176535 | 10635 | 130.1 | 3.1 | 0.293, 0.215, 0.06, 0.024 |
| inventory | 1809 | 385 | 1623 | 520 | 171737 | 10635 | 44.3 | 3.2 | 0.32, 0.213, 0.062, 0.072 |
| users | 1785 | 388 | 1794 | 519 | 171737 | 10635 | 35.9 | 3 | 0.289, 0.217, 0.062, 0.084 |
| agency-detail | NOT MEASURED | 365 | NOT MEASURED | 510 | NOT MEASURED | 10635 | NOT MEASURED | 3.2 | NOT MEASURED |

