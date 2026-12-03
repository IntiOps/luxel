# Sprint 9 — measured results (the benchmark machine)

Derived by `examples/bench/sprint9-summary.mjs`. p50 unless stated. Regressions (Sprint 8 definitions): `regressions.md`.

## H-READ-H2 (bytes per operation on the wire, Caddy, TLS)

| Operation | Aegis | best alternative | ratio |
|---|---:|---|---:|
| C2: change page h2 | 1454 | 01-react-spa 1549 | 0.939 |
| C2: change page h1 | 2355 | 01-react-spa 2374 | 0.992 |
| C2: search h2 | 1441 | 02-react-astro-css 1546 | 0.932 |
| C2: search h1 | 2334 | 01-react-spa 2384 | 0.979 |
| C2: sort h2 | 1296 | 02-react-astro-css 1256 | 1.032 |
| C2: sort h1 | 2189 | 01-react-spa 2093 | 1.046 |
| C: change page h2 | 1639 | 01-react-spa 1668 | 0.983 |
| C: change page h1 | 2387 | 01-react-spa 2443 | 0.977 |
| C: search h2 | 1240 | 01-react-spa 1112 | 1.115 |
| C: search h1 | 2000 | 01-react-spa 1927 | 1.038 |
| C: sort h2 | 1319 | 01-react-spa 1143 | 1.154 |
| C: sort h1 | 2079 | 01-react-spa 1957 | 1.062 |

## H-DEFAULTS (Scenario A, 4G + CPU ×4, cold; originals as they ship)

| Implementation | cold FVP | cold interactive from TTFB | Aegis/it FVP | Aegis/it interactive |
|---|---:|---:|---:|---:|
| 03 Aegis DOM (defaults) | 213.4 | 277.5 | — | — |
| 01-react-spa | 1214.8 | 1083.3000001907349 | 0.176 | 0.256 |
| 02-react-astro | 365.6 | 863.2000000953674 | 0.584 | 0.321 |
| 04-vanilla | 595.762 | 284.30000019073486 | 0.358 | 0.976 |
| 05-htmx | 365.3 | 301.2000000476837 | 0.584 | 0.921 |

## H-PILOT (cold, 4G + CPU ×4; Aegis / Next.js)

| Screen | Next FVP | Aegis FVP | Next interactive | Aegis interactive | Next JS (B) | Aegis JS (B) | Next CPU ms/view | Aegis CPU ms/view | ratios (int, FVP, JS, CPU) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| login | 388 | 220 | 1371 | 465 | 154539 | 9026 | 1.8 | 4.8 | 0.339, 0.567, 0.058, 2.667 |
| agencies | 1779 | 205 | 1600 | 488 | 171737 | 10634 | 67.2 | 8.7 | 0.305, 0.115, 0.062, 0.129 |
| agency-detail | NOT MEASURED | 207 | NOT MEASURED | 487 | NOT MEASURED | 10634 | NOT MEASURED | 7.1 | NOT MEASURED |
| collection-detail | 1791 | 208 | 1836 | 469 | 175842 | 9026 | 107.9 | 6.3 | 0.255, 0.116, 0.051, 0.058 |

