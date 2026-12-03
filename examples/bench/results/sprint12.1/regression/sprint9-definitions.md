# Sprint 9 — measured results (the benchmark machine)

Derived by `examples/bench/sprint9-summary.mjs`. p50 unless stated. Regressions (Sprint 8 definitions): `regressions.md`.

## H-READ-H2 (bytes per operation on the wire, Caddy, TLS)

| Operation | Luxel | best alternative | ratio |
|---|---:|---|---:|
| C2: change page h2 | 1429 | 02-react-astro-css 1549 | 0.923 |
| C2: change page h1 | 2321 | 01-react-spa 2384 | 0.974 |
| C2: search h2 | 1417 | 02-react-astro-css 1546 | 0.917 |
| C2: search h1 | 2300 | 01-react-spa 2384 | 0.965 |
| C2: sort h2 | 1271 | 02-react-astro-css 1256 | 1.012 |
| C2: sort h1 | 2155 | 01-react-spa 2093 | 1.03 |
| C: change page h2 | 1614 | 01-react-spa 1645 | 0.981 |
| C: change page h1 | 2353 | 01-react-spa 2435 | 0.966 |
| C: search h2 | 1209 | 01-react-spa 1112 | 1.087 |
| C: search h1 | 1966 | 01-react-spa 1927 | 1.02 |
| C: sort h2 | 1289 | 01-react-spa 1143 | 1.128 |
| C: sort h1 | 2045 | 01-react-spa 1957 | 1.045 |

## H-DEFAULTS (Scenario A, 4G + CPU ×4, cold; originals as they ship)

| Implementation | cold FVP | cold interactive from TTFB | Luxel/it FVP | Luxel/it interactive |
|---|---:|---:|---:|---:|
| 03 Luxel DOM (defaults) | 209.9 | 269.30000019073486 | — | — |
| 01-react-spa | 1219.026 | 1098.0999999523162 | 0.172 | 0.245 |
| 02-react-astro | 365.5 | 864.9000000953674 | 0.574 | 0.311 |
| 04-vanilla | 587.324 | 272.90000009536743 | 0.357 | 0.987 |
| 05-htmx | 365.7 | 301.2000000476837 | 0.574 | 0.894 |

