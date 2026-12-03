# Sprint 9 — measured results (the benchmark machine)

Derived by `examples/bench/sprint9-summary.mjs`. p50 unless stated. Regressions (Sprint 8 definitions): `regressions.md`.

## H-READ-H2 (bytes per operation on the wire, Caddy, TLS)

| Operation | Luxel | best alternative | ratio |
|---|---:|---|---:|
| C2: change page h2 | 1452 | 01-react-spa 1549 | 0.937 |
| C2: change page h1 | 2321 | 01-react-spa 2384 | 0.974 |
| C2: search h2 | 1440 | 01-react-spa 1546 | 0.931 |
| C2: search h1 | 2300 | 01-react-spa 2384 | 0.965 |
| C2: sort h2 | 1294 | 01-react-spa 1256 | 1.03 |
| C2: sort h1 | 2155 | 01-react-spa 2093 | 1.03 |
| C: change page h2 | 1614 | 01-react-spa 1668 | 0.968 |
| C: change page h1 | 2353 | 01-react-spa 2442 | 0.964 |
| C: search h2 | 1187 | 01-react-spa 1112 | 1.067 |
| C: search h1 | 1966 | 01-react-spa 1927 | 1.02 |
| C: sort h2 | 1288 | 01-react-spa 1143 | 1.127 |
| C: sort h1 | 2045 | 01-react-spa 1957 | 1.045 |

## H-DEFAULTS (Scenario A, 4G + CPU ×4, cold; originals as they ship)

| Implementation | cold FVP | cold interactive from TTFB | Luxel/it FVP | Luxel/it interactive |
|---|---:|---:|---:|---:|
| 03 Luxel DOM (defaults) | 211.8 | 269.7000000476837 | — | — |
| 01-react-spa | 1219.526 | 1092.0999999523162 | 0.174 | 0.247 |
| 02-react-astro | 364.8 | 864.5000000953675 | 0.581 | 0.312 |
| 04-vanilla | 583.7 | 272.30000019073486 | 0.363 | 0.99 |
| 05-htmx | 366.9 | 301.7000000476837 | 0.577 | 0.894 |

