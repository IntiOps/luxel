# Sprint 8 — measured results (the benchmark machine)

Derived by `examples/bench/sprint8-summary.mjs` from the JSON files in this directory. p50, with p95 in parentheses. Do not edit by hand.

## Scenario A — 4G + CPU ×4 (timing series)

| Metric | 01-react-spa | 02-react-astro | 02-react-astro (CSS control) | 04-vanilla | 04-vanilla (CSS control) | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1060 (1080) | 400 (404) | 260 (264) | 452 (472) | 240 (248) | 404 (416) | 244 | 244 (248) | 580 (592) | 552 (568) |
| cold FVP (ms) | 1217 (1239) | 365 (380) | 209 (214) | 582 (601) | 580 (584) | 368 | 214 (215) | 210 (214) | 719 (729) | 693 (709) |
| cold interactive from TTFB (ms) | 1081 (1115) | 864 (871) | 737 (754) | 278 (288) | 265 (275) | 301 (303) | 294 (301) | 268 (272) | 574 (582) | 553 (565) |
| warm FVP (ms) | 585 (589) | 173 (205) | 179 (200) | 505 (514) | 493 (498) | 334 (335) | 182 (205) | 182 (185) | 342 (347) | 337 (342) |
| cold load (KiB) | 74.4 | 80.6 (80.6) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.4 (15.4) | 31.8 | 29.2 |
| valid action latency (ms) | 193 (208) | 193 (210) | 193 | 177 (194) | 192 (193) | 208 (211) | 208 (210) | 193 (194) | 190 (192) | 186 (188) |
| update latency, intensive warm (ms) | 178 (195) | 178 (195) | 179 (195) | 178 (194) | 178 (194) | 191 (196) | 192 (195) | 178 (195) | 177 (193) | 185 (188) |
| INP (ms) | 24 | 32 | 24 | 16 (24) | 16 (24) | 32 (40) | 32 | 24 | 24 (32) | 24 (32) |

## Scenario A — local (timing series)

NOT MEASURED.

## Scenario A — bytes (bytes-only series)

| Metric | 01-react-spa | 02-react-astro | 02-react-astro (CSS control) | 04-vanilla | 04-vanilla (CSS control) | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cold load (KiB) | 74.4 | 80.6 (80.6) | 78.8 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.4 (15.4) | 31.8 | 29.2 |
| warm load (KiB) | 3.6 | 4.7 (4.7) | 6.2 (6.2) | 6.2 | 5.0 | 6.1 | 6.3 | 3.6 (3.6) | 2.9 | 2.8 |
| typical session (KiB) | 76.7 | 83.0 (83.0) | 81.2 (81.2) | 13.8 | 10.7 | 30.5 (30.5) | 27.7 (27.7) | 18.9 (18.9) | 35.3 | 32.6 |
| bytes per update, warm (B) | 1177 | 1177 | 1177 | 1177 | 1177 | 1870 (1872) | 1870 (1872) | 1174 | 1174 | 1174 |
| bytes per update, cold (B) | 1177 | 1177 | 1177 | 1177 | 1177 | 1869 (1871) | 1871 (1872) | 1174 | 1174 | 1174 |
| transfer response on the wire (B, HAR) | 363 | 363 | 363 | 363 | 363 | 959 (963) | 959 (961) | 365 | 365 | 365 |

## D-mini — 4G + CPU ×4 (timing series)

| Metric | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|
| cold FCP (ms) | 436 (440) | 272 (300) | 268 (284) | 668 (704) | 808 |
| cold FVP (ms) | 368 (380) | 217 (228) | 214 (216) | 782 (813) | 713 (728) |
| cold interactive from TTFB (ms) | 316 (317) | 304 (316) | 287 (288) | 645 (676) | 566 (579) |
| warm FVP (ms) | 331 (335) | 184 (208) | 188 (205) | 341 (355) | 339 (346) |
| cold load (KiB) | 26.4 (26.4) | 21.9 (22.0) | 17.9 (17.9) | 34.1 (34.1) | 31.4 (31.4) |
| valid action latency (ms) | 178 (192) | 193 (195) | 194 (195) | 175 (191) | 182 (184) |
| update latency, intensive warm (ms) | 162 (179) | 162 (179) | 178 (194) | 185 (192) | 182 (187) |
| INP (ms) | 32 | 32 (40) | 24 | 24 | 24 |

## D-mini — local (timing series)

NOT MEASURED.

## D-mini — bytes (bytes-only series)

| Metric | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|
| cold load (KiB) | 26.4 (26.4) | 21.9 (22.0) | 17.9 (17.9) | 34.1 (34.1) | 31.4 (31.4) |
| warm load (KiB) | 7.8 (7.8) | 6.7 (6.7) | 4.0 (4.0) | 3.3 (3.3) | 3.2 (3.2) |
| typical session (KiB) | 34.2 (34.3) | 29.8 (29.8) | 23.9 (24.0) | 40.1 (40.1) | 37.4 (37.5) |
| bytes per update, warm (B) | 1625 (1627) | 1625 (1627) | 1240 (1242) | 1240 (1242) | 1240 (1242) |
| bytes per update, cold (B) | 1625 (1627) | 1625 (1627) | 1240 (1241) | 1240 (1241) | 1240 (1241) |
| transfer response on the wire (B, HAR) | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED |

## Sprint 7 views (Luxel DOM) — 4G + CPU ×4 (timing series)

| Metric | 03 DOM guide | 03 DOM agencies | 03 DOM cobranza |
|---|---:|---:|---:|
| cold FCP (ms) | 288 (304) | 264 (280) | 252 (284) |
| cold FVP (ms) | 213 | 212 (215) | 220 (230) |
| cold interactive from TTFB (ms) | 324 (333) | 287 (291) | 295 (349) |
| warm FVP (ms) | 183 (192) | 186 (209) | 181 (211) |
| cold load (KiB) | 24.6 (24.6) | 18.6 (18.6) | 20.0 |
| warm load (KiB) | 4.8 (4.8) | 4.6 | 4.3 (4.3) |

## Sprint 7 views (Luxel DOM) — local (timing series)

NOT MEASURED.

## Sprint 7 views — bytes per operation (request + response, wire) and event round trip

### bytes-only (bytes)

| View | Operation | Bytes (B) | Requests | Round trip (ms) |
|---|---|---:|---:|---:|
| 03 DOM guide | add a line | 1130 | 1 | 14 |
| 03 DOM guide | recalculate a line | 1113 | 1 | 4 |
| 03 DOM guide | remove a line | 1117 | 1 | 4 |
| 03 DOM guide | search agencies | 1052 | 1 | 4 |
| 03 DOM agencies | paginate | 1454 | 1 | 4 |
| 03 DOM agencies | search | 1666 | 1 | 4 |
| 03 DOM agencies | row action (toggle) | 1227 | 1 | 7 |
| 03 DOM cobranza | update the chart (2025) | 1620 | 1 | 6 |
| 03 DOM cobranza | update the chart (2026) | 1550 | 1 | 5 |
| 01-react-spa dashboard | refresh without change | 874 | 1 | 18 |
| 01-react-spa dashboard | refresh with change | 1490 | 1 | 20 |
| 01-react-spa transactions | change page | 2423 | 1 | 24 |
| 01-react-spa transactions | search | 1868 | 1 | 22 |
| 01-react-spa transactions | sort | 1930 | 1 | 21 |
| 02-react-astro dashboard | refresh without change | 874 | 1 | 19 |
| 02-react-astro dashboard | refresh with change | 1489 | 1 | 20 |
| 02-react-astro transactions | change page | 2423 | 1 | 25 |
| 02-react-astro transactions | search | 1868 | 1 | 23 |
| 02-react-astro transactions | sort | 1930 | 1 | 21 |
| 02-react-astro-css dashboard | refresh without change | 874 | 1 | 20 |
| 02-react-astro-css dashboard | refresh with change | 1489 | 1 | 19 |
| 02-react-astro-css transactions | change page | 2423 | 1 | 25 |
| 02-react-astro-css transactions | search | 1868 | 1 | 23 |
| 02-react-astro-css transactions | sort | 1930 | 1 | 22 |
| 04-vanilla dashboard | refresh without change | 874 | 1 | 20 |
| 04-vanilla dashboard | refresh with change | 1489 | 1 | 21 |
| 04-vanilla transactions | change page | 2423 | 1 | 24 |
| 04-vanilla transactions | search | 1868 | 1 | 22 |
| 04-vanilla transactions | sort | 1930 | 1 | 23 |
| 04-vanilla-css dashboard | refresh without change | 874 | 1 | 20 |
| 04-vanilla-css dashboard | refresh with change | 1489 | 1 | 21 |
| 04-vanilla-css transactions | change page | 2423 | 1 | 23 |
| 04-vanilla-css transactions | search | 1868 | 1 | 22 |
| 04-vanilla-css transactions | sort | 1930 | 1 | 21 |
| 05-htmx dashboard | refresh without change | 981 | 1 | 18 |
| 05-htmx dashboard | refresh with change | 1950 | 1 | 21 |
| 05-htmx transactions | change page | 2548 | 1 | 24 |
| 05-htmx transactions | search | 2102 | 1 | 21 |
| 05-htmx transactions | sort | 2153 | 1 | 21 |
| 05-htmx-css dashboard | refresh without change | 981 | 1 | 20 |
| 05-htmx-css dashboard | refresh with change | 1951 | 1 | 20 |
| 05-htmx-css transactions | change page | 2548 | 1 | 24 |
| 05-htmx-css transactions | search | 2102 | 1 | 21 |
| 05-htmx-css transactions | sort | 2153 | 1 | 21 |
| 03 DOM dashboard | refresh without change | 1042 | 1 | 18 |
| 03 DOM dashboard | refresh with change | 1280 | 1 | 18 |
| 03 DOM transactions | change page | 2358 | 1 | 25 |
| 03 DOM transactions | search | 1953 | 1 | 24 |
| 03 DOM transactions | sort | 2015 | 1 | 22 |

### 4G + CPU ×4 (round trip)

| View | Operation | Bytes (B) | Requests | Round trip (ms) |
|---|---|---:|---:|---:|
| 03 DOM guide | add a line | 1130 | 1 | 167 |
| 03 DOM guide | recalculate a line | 1113 | 1 | 173 |
| 03 DOM guide | remove a line | 1117 | 1 | 172 |
| 03 DOM guide | search agencies | 1052 | 1 | 163 |
| 03 DOM agencies | paginate | 1454 | 1 | 166 |
| 03 DOM agencies | search | 1666 | 1 | 168 |
| 03 DOM agencies | row action (toggle) | 1227 | 1 | 163 |
| 03 DOM cobranza | update the chart (2025) | 1620 | 1 | 160 |
| 03 DOM cobranza | update the chart (2026) | 1550 | 1 | 159 |
| 01-react-spa dashboard | refresh without change | 874 | 1 | 158 |
| 01-react-spa dashboard | refresh with change | 1458 | 1 | 158 |
| 01-react-spa transactions | change page | 2406 | 1 | 166 |
| 01-react-spa transactions | search | 1868 | 1 | 156 |
| 01-react-spa transactions | sort | 1930 | 1 | 156 |
| 02-react-astro dashboard | refresh without change | 874 | 1 | 155 |
| 02-react-astro dashboard | refresh with change | 1457 | 1 | 155 |
| 02-react-astro transactions | change page | 2406 | 1 | 164 |
| 02-react-astro transactions | search | 1868 | 1 | 158 |
| 02-react-astro transactions | sort | 1930 | 1 | 156 |
| 02-react-astro-css dashboard | refresh without change | 874 | 1 | 156 |
| 02-react-astro-css dashboard | refresh with change | 1458 | 1 | 156 |
| 02-react-astro-css transactions | change page | 2406 | 1 | 162 |
| 02-react-astro-css transactions | search | 1868 | 1 | 157 |
| 02-react-astro-css transactions | sort | 1930 | 1 | 158 |
| 04-vanilla dashboard | refresh without change | 874 | 1 | 157 |
| 04-vanilla dashboard | refresh with change | 1460 | 1 | 155 |
| 04-vanilla transactions | change page | 2406 | 1 | 162 |
| 04-vanilla transactions | search | 1868 | 1 | 158 |
| 04-vanilla transactions | sort | 1930 | 1 | 154 |
| 04-vanilla-css dashboard | refresh without change | 874 | 1 | 155 |
| 04-vanilla-css dashboard | refresh with change | 1458 | 1 | 155 |
| 04-vanilla-css transactions | change page | 2406 | 1 | 165 |
| 04-vanilla-css transactions | search | 1868 | 1 | 156 |
| 04-vanilla-css transactions | sort | 1930 | 1 | 159 |
| 05-htmx dashboard | refresh without change | 981 | 1 | 156 |
| 05-htmx dashboard | refresh with change | 1909 | 1 | 158 |
| 05-htmx transactions | change page | 2547 | 1 | 166 |
| 05-htmx transactions | search | 2102 | 1 | 157 |
| 05-htmx transactions | sort | 2153 | 1 | 157 |
| 05-htmx-css dashboard | refresh without change | 981 | 1 | 158 |
| 05-htmx-css dashboard | refresh with change | 1909 | 1 | 157 |
| 05-htmx-css transactions | change page | 2547 | 1 | 167 |
| 05-htmx-css transactions | search | 2102 | 1 | 154 |
| 05-htmx-css transactions | sort | 2153 | 1 | 158 |
| 03 DOM dashboard | refresh without change | 1042 | 1 | 168 |
| 03 DOM dashboard | refresh with change | 1280 | 1 | 167 |
| 03 DOM transactions | change page | 2355 | 1 | 179 |
| 03 DOM transactions | search | 1953 | 1 | 164 |
| 03 DOM transactions | sort | 2015 | 1 | 167 |

## H-INFO-MIN — bytes per session after n updates (bytes-only series, informative)

| Target | start | B(1) | B(5) | B(20) | B(100) |
|---|---|---:|---:|---:|---:|
| 01-react-spa | cold | 77332 | 82036 | 99687 | 193848 |
| 01-react-spa | warm | 4831 | 9535 | 27186 | 121347 |
| 02-react-astro | cold | 83751 | 88455 | 106106 | 200267 |
| 02-react-astro | warm | 5959 | 10663 | 28314 | 122475 |
| 02-react-astro (CSS control) | cold | 81917 | 86621 | 104272 | 198433 |
| 02-react-astro (CSS control) | warm | 7481 | 12185 | 29836 | 123997 |
| 04-vanilla | cold | 12983 | 17687 | 35338 | 129499 |
| 04-vanilla | warm | 7545 | 12249 | 29900 | 124061 |
| 04-vanilla (CSS control) | cold | 9785 | 14489 | 32140 | 126301 |
| 04-vanilla (CSS control) | warm | 6331 | 11035 | 28686 | 122847 |
| 05-htmx | cold | 26781 | 34241 | 62266 | 211786 |
| 05-htmx | warm | 8152 | 15617 | 43656 | 193286 |
| 05-htmx (CSS control) | cold | 23964 | 31432 | 59482 | 209171 |
| 05-htmx (CSS control) | warm | 8307 | 15778 | 43814 | 193429 |
| 03 DOM | cold | 16967 | 21655 | 39257 | 133179 |
| 03 DOM | warm | 4884 | 9572 | 27174 | 121096 |
| 03 Visual | cold | 33751 | 38439 | 56041 | 149963 |
| 03 Visual | warm | 4108 | 8796 | 26398 | 120320 |
| 03 Pure | cold | 31063 | 35751 | 53353 | 147275 |
| 03 Pure | warm | 4059 | 8747 | 26349 | 120271 |
| 05-htmx (D-mini) | cold | 28653 | 35149 | 59494 | 189528 |
| 05-htmx (D-mini) | warm | 9625 | 16121 | 40466 | 170500 |
| 05-htmx (CSS control) (D-mini) | cold | 24098 | 30594 | 54939 | 184973 |
| 05-htmx (CSS control) (D-mini) | warm | 8452 | 14948 | 39293 | 169327 |
| 03 DOM (D-mini) | cold | 19605 | 24548 | 43113 | 142320 |
| 03 DOM (D-mini) | warm | 5325 | 10280 | 28844 | 128040 |
| 03 Visual (D-mini) | cold | 36115 | 41061 | 59630 | 158830 |
| 03 Visual (D-mini) | warm | 4594 | 9549 | 28113 | 127309 |
| 03 Pure (D-mini) | cold | 33425 | 38370 | 56939 | 156140 |
| 03 Pure (D-mini) | warm | 4546 | 9501 | 28065 | 127261 |

## Measured criteria (ADR-029 §4)

| Criterion | Numbers | Verdict |
|---|---|---|
| H-BOOT-ARCH | cold FVP 4G: Luxel DOM 210 ms; controls 02-react-astro (CSS control) 209, 05-htmx (CSS control) 214, 04-vanilla (CSS control) 580 ms; best 02-react-astro (CSS control); ratio 1.01 | PARTIALLY VERIFIED |
| (CSS share) | originals: 02-react-astro 365 → control 209 ms; 05-htmx 368 → control 214 ms; 04-vanilla 582 → control 580 ms | informative |
| Regression H-BOOT v3 | cold FVP 4G: Luxel 210 ms, Astro 365 ms, ratio 0.58 | HOLDS |
| Regression H-INTERACTIVE v2 | cold interactive from TTFB 4G: Luxel 268 ms, Astro 864 ms | VERIFIED |
| Regression H-WIRE-A | warm bytes per update: Luxel 1174 B; 01 1177, 02 1177, 04 1177; HTMX 1870 B | VERIFIED |
| Regression H-WIRE-D | warm bytes per update: d̄ 1240 B, f̄ 1625 B | VERIFIED |
| H-MODULE-BUDGETS (Scenario A downloads) | NOT MEASURED; inline scripts NOT MEASURED | NOT MEASURED |

## Critical path of a cold first paint (4G + CPU ×4)

NOT MEASURED.

## Server cost per page view (informative)

NOT MEASURED.

## Scenario A, data latency 0 ms — 4G + CPU ×4

| Metric | 01-react-spa | 02-react-astro | 02-react-astro (CSS control) | 04-vanilla | 04-vanilla (CSS control) | 05-htmx | 05-htmx (CSS control) | 03 DOM |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1060 (1080) | 400 (404) | 260 (264) | 452 (472) | 240 (248) | 404 (416) | 244 | 244 (248) |
| cold FVP (ms) | 1217 (1239) | 365 (380) | 209 (214) | 582 (601) | 580 (584) | 368 | 214 (215) | 210 (214) |
| cold interactive from TTFB (ms) | 1081 (1115) | 864 (871) | 737 (754) | 278 (288) | 265 (275) | 301 (303) | 294 (301) | 268 (272) |
| cold CLS | 0.0203 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 585 (589) | 173 (205) | 179 (200) | 505 (514) | 493 (498) | 334 (335) | 182 (205) | 182 (185) |
| cold load (KiB) | 74.4 | 80.6 (80.6) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.4 (15.4) |

## Scenario B (dashboard), data latency 0 ms — 4G + CPU ×4

| Metric | 01-react-spa dashboard | 02-react-astro dashboard | 02-react-astro-css dashboard | 04-vanilla dashboard | 04-vanilla-css dashboard | 05-htmx dashboard | 05-htmx-css dashboard | 03 DOM dashboard |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1060 (1068) | 372 (380) | 280 | 404 (408) | 228 (240) | 432 (440) | 264 | 272 (284) |
| cold FVP (ms) | 1222 (1233) | 370 (375) | 208 (219) | 602 (619) | 579 (591) | 381 (386) | 215 (217) | 223 (230) |
| cold interactive from TTFB (ms) | 1106 (1113) | 862 (870) | 721 (730) | 296 (298) | 268 (278) | 317 (318) | 295 (304) | 295 (296) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 581 (589) | 178 (184) | 178 (200) | 498 (520) | 493 (497) | 329 (335) | 192 (203) | 185 (196) |
| cold load (KiB) | 74.6 (74.7) | 81.1 (81.1) | 78.4 (78.4) | 13.2 (13.2) | 7.8 (7.8) | 27.0 (27.0) | 21.8 (21.8) | 20.2 (20.2) |

## Scenario C (/transactions), data latency 0 ms — 4G + CPU ×4

| Metric | 01-react-spa transactions | 02-react-astro transactions | 02-react-astro-css transactions | 04-vanilla transactions | 04-vanilla-css transactions | 05-htmx transactions | 05-htmx-css transactions | 03 DOM transactions |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1080 (1088) | 372 (376) | 308 (320) | 412 (416) | 244 (248) | 452 (460) | 300 (328) | 304 (316) |
| cold FVP (ms) | 1256 (1268) | 373 (381) | 214 (217) | 625 (628) | 589 (598) | 379 (387) | 218 (252) | 227 (228) |
| cold interactive from TTFB (ms) | 1143 (1157) | 867 (929) | 728 (736) | 307 (314) | 267 (281) | 317 (319) | 297 (305) | 331 (340) |
| cold CLS | 0.0002 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 607 (628) | 181 (206) | 203 (212) | 522 (530) | 500 (515) | 332 (345) | 183 (226) | 188 (202) |
| cold load (KiB) | 75.5 (75.5) | 82.9 (82.9) | 80.3 (80.4) | 14.4 (14.4) | 9.1 (9.1) | 27.9 (27.9) | 22.9 (22.9) | 25.5 (25.6) |

## Sprint 7 views, data latency 0 ms — 4G + CPU ×4

| Metric | 03 DOM guide | 03 DOM agencies | 03 DOM cobranza |
|---|---:|---:|---:|
| cold FCP (ms) | 288 (304) | 264 (280) | 252 (284) |
| cold FVP (ms) | 213 | 212 (215) | 220 (230) |
| cold interactive from TTFB (ms) | 324 (333) | 287 (291) | 295 (349) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 183 (192) | 186 (209) | 181 (211) |
| cold load (KiB) | 24.6 (24.6) | 18.6 (18.6) | 20.0 |

## Scenario A, data latency 30 ms — 4G + CPU ×4

| Metric | 01-react-spa @30ms | 02-react-astro @30ms | 02-react-astro-css @30ms | 04-vanilla @30ms | 04-vanilla-css @30ms | 05-htmx @30ms | 05-htmx-css @30ms | 03 DOM @30ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1064 (1076) | 472 | 276 (300) | 404 (408) | 256 (280) | 448 (468) | 260 (276) | 300 (308) |
| cold FVP (ms) | 1271 (1284) | 442 (447) | 232 (246) | 640 (652) | 640 (647) | 405 (415) | 231 (235) | 267 (276) |
| cold interactive from TTFB (ms) | 1127 (1137) | 867 (885) | 730 (749) | 280 (282) | 271 (278) | 278 (300) | 293 (319) | 266 (270) |
| cold CLS | 0.0203 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 636 (638) | 234 (240) | 215 (228) | 548 (550) | 536 (551) | 375 (384) | 186 (208) | 234 (236) |
| cold load (KiB) | 74.4 | 80.7 (80.7) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.4 (15.4) |

## Scenario B (dashboard), data latency 30 ms — 4G + CPU ×4

| Metric | 01-react-spa dashboard @30ms | 02-react-astro dashboard @30ms | 02-react-astro-css dashboard @30ms | 04-vanilla dashboard @30ms | 04-vanilla-css dashboard @30ms | 05-htmx dashboard @30ms | 05-htmx-css dashboard @30ms | 03 DOM dashboard @30ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1068 (1076) | 480 (484) | 248 (256) | 388 (404) | 244 (248) | 480 (484) | 280 (296) | 352 (356) |
| cold FVP (ms) | 1296 (1308) | 475 (481) | 253 (265) | 661 (685) | 670 (678) | 423 (435) | 234 (243) | 307 (321) |
| cold interactive from TTFB (ms) | 1167 (1181) | 864 (875) | 736 (742) | 268 (283) | 269 (281) | 283 (284) | 325 (336) | 270 (274) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 655 (662) | 273 (287) | 228 (251) | 568 (579) | 561 (572) | 398 (403) | 211 (218) | 256 (281) |
| cold load (KiB) | 74.7 | 81.1 | 78.4 | 13.2 | 7.8 | 27.0 | 21.8 | 20.2 (20.2) |

## Scenario C (/transactions), data latency 30 ms — 4G + CPU ×4

| Metric | 01-react-spa transactions @30ms | 02-react-astro transactions @30ms | 02-react-astro-css transactions @30ms | 04-vanilla transactions @30ms | 04-vanilla-css transactions @30ms | 05-htmx transactions @30ms | 05-htmx-css transactions @30ms | 03 DOM transactions @30ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1096 (1116) | 484 (496) | 248 (252) | 412 (460) | 256 (268) | 496 (500) | 316 (324) | 380 (392) |
| cold FVP (ms) | 1326 (1353) | 495 (497) | 257 (271) | 679 (685) | 666 (673) | 423 (428) | 225 (228) | 310 (340) |
| cold interactive from TTFB (ms) | 1203 (1223) | 871 (880) | 785 (798) | 284 (291) | 273 (277) | 281 (282) | 331 (338) | 286 (290) |
| cold CLS | 0.0002 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 673 (679) | 282 (310) | 256 (261) | 579 (603) | 577 (581) | 402 (411) | 209 (219) | 265 (270) |
| cold load (KiB) | 75.5 | 83.0 | 80.4 | 14.4 | 9.1 | 27.9 | 22.9 | 25.6 (25.6) |

## Sprint 7 views, data latency 30 ms — 4G + CPU ×4

| Metric | 03 DOM guide @30ms | 03 DOM agencies @30ms |
|---|---:|---:|
| cold FCP (ms) | 356 (368) | 324 |
| cold FVP (ms) | 280 (285) | 274 (276) |
| cold interactive from TTFB (ms) | 282 (284) | 268 (274) |
| cold CLS | 0.0000 | 0.0000 |
| warm FVP (ms) | 247 (268) | 241 (246) |
| cold load (KiB) | 24.6 (24.6) | 18.6 (18.6) |

## Scenario A, data latency 100 ms — 4G + CPU ×4

| Metric | 01-react-spa @100ms | 02-react-astro @100ms | 02-react-astro-css @100ms | 04-vanilla @100ms | 04-vanilla-css @100ms | 05-htmx @100ms | 05-htmx-css @100ms | 03 DOM @100ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1064 (1072) | 536 (540) | 328 (336) | 452 (476) | 256 (276) | 516 (520) | 308 | 368 (372) |
| cold FVP (ms) | 1344 (1352) | 508 (514) | 302 (306) | 704 (713) | 716 (723) | 477 (481) | 273 (280) | 333 (346) |
| cold interactive from TTFB (ms) | 1203 (1212) | 868 (874) | 788 (800) | 267 (280) | 271 (277) | 279 (280) | 366 (369) | 265 (269) |
| cold CLS | 0.0203 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 707 (715) | 310 (319) | 274 (279) | 619 (625) | 611 (617) | 447 (452) | 261 (266) | 310 (330) |
| cold load (KiB) | 74.4 | 80.7 (80.7) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.4 (15.4) |

## Scenario B (dashboard), data latency 100 ms — 4G + CPU ×4

| Metric | 01-react-spa dashboard @100ms | 02-react-astro dashboard @100ms | 02-react-astro-css dashboard @100ms | 04-vanilla dashboard @100ms | 04-vanilla-css dashboard @100ms | 05-htmx dashboard @100ms | 05-htmx-css dashboard @100ms | 03 DOM dashboard @100ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1068 (1076) | 544 (560) | 244 (248) | 396 (400) | 244 (248) | 556 (560) | 344 (348) | 420 (424) |
| cold FVP (ms) | 1372 (1383) | 542 (557) | 327 (332) | 746 (751) | 743 (753) | 502 (509) | 298 (306) | 374 (380) |
| cold interactive from TTFB (ms) | 1242 (1247) | 863 (871) | 805 (839) | 274 (279) | 274 (280) | 280 (283) | 394 (397) | 270 (272) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 719 (731) | 338 (371) | 296 (307) | 641 (649) | 632 (640) | 467 (473) | 280 (285) | 328 (337) |
| cold load (KiB) | 74.7 | 81.1 | 78.4 | 13.2 | 7.8 | 27.0 | 21.8 | 20.2 (20.2) |

## Scenario C (/transactions), data latency 100 ms — 4G + CPU ×4

| Metric | 01-react-spa transactions @100ms | 02-react-astro transactions @100ms | 02-react-astro-css transactions @100ms | 04-vanilla transactions @100ms | 04-vanilla-css transactions @100ms | 05-htmx transactions @100ms | 05-htmx-css transactions @100ms | 03 DOM transactions @100ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1084 (1104) | 548 (572) | 252 (256) | 412 (460) | 264 (276) | 568 (572) | 368 (372) | 456 (464) |
| cold FVP (ms) | 1375 (1388) | 561 (567) | 339 (341) | 736 (754) | 747 (753) | 494 (498) | 309 (311) | 376 (382) |
| cold interactive from TTFB (ms) | 1251 (1262) | 871 (898) | 866 (888) | 278 (290) | 272 (290) | 282 (285) | 398 (399) | 289 (290) |
| cold CLS | 0.0002 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 733 (760) | 363 (382) | 313 (319) | 659 (692) | 642 (654) | 481 (482) | 289 (291) | 347 (375) |
| cold load (KiB) | 75.5 | 83.0 | 80.4 (80.4) | 14.4 | 9.1 | 27.9 | 22.9 | 25.6 (25.6) |

## Sprint 7 views, data latency 100 ms — 4G + CPU ×4

| Metric | 03 DOM guide @100ms | 03 DOM agencies @100ms |
|---|---:|---:|
| cold FCP (ms) | 440 (452) | 392 (408) |
| cold FVP (ms) | 351 (363) | 335 (341) |
| cold interactive from TTFB (ms) | 278 (288) | 268 (311) |
| cold CLS | 0.0000 | 0.0000 |
| warm FVP (ms) | 316 (341) | 306 (333) |
| cold load (KiB) | 24.6 (24.6) | 18.6 |

## Scenarios B and C — bytes per operation (request + response, wire; bytes-only series) and round trip (4G)

| dashboard | refresh without change (B) | refresh with change (B) | refresh without change 4G (ms) | refresh with change 4G (ms) |
|---|---:|---:|---:|---:|
| 01-react-spa | 874 | 1490 | 158 | 158 |
| 02-react-astro | 874 | 1489 | 155 | 155 |
| 02-react-astro (CSS control) | 874 | 1489 | 156 | 156 |
| 04-vanilla | 874 | 1489 | 157 | 155 |
| 04-vanilla (CSS control) | 874 | 1489 | 155 | 155 |
| 05-htmx | 981 | 1950 | 156 | 158 |
| 05-htmx (CSS control) | 981 | 1951 | 158 | 157 |
| 03 DOM | 1042 | 1280 | 168 | 167 |

| transactions | change page (B) | search (B) | sort (B) | change page 4G (ms) | search 4G (ms) | sort 4G (ms) |
|---|---:|---:|---:|---:|---:|---:|
| 01-react-spa | 2423 | 1868 | 1930 | 166 | 156 | 156 |
| 02-react-astro | 2423 | 1868 | 1930 | 164 | 158 | 156 |
| 02-react-astro (CSS control) | 2423 | 1868 | 1930 | 162 | 157 | 158 |
| 04-vanilla | 2423 | 1868 | 1930 | 162 | 158 | 154 |
| 04-vanilla (CSS control) | 2423 | 1868 | 1930 | 165 | 156 | 159 |
| 05-htmx | 2548 | 2102 | 2153 | 166 | 157 | 157 |
| 05-htmx (CSS control) | 2548 | 2102 | 2153 | 167 | 154 | 158 |
| 03 DOM | 2358 | 1953 | 2015 | 179 | 164 | 167 |

## Sprint 8 criteria — measured numbers (ADR-036)

| Criterion | Numbers | Verdict from these numbers |
|---|---|---|
| H-STREAM | 30 ms: Luxel 267 ms vs best control 05-htmx (CSS control) (02-react-astro (CSS control) 232, 05-htmx (CSS control) 231, 04-vanilla (CSS control) 640), ratio 1.16; 100 ms: Luxel 333 ms vs best 05-htmx (CSS control) (02-react-astro (CSS control) 302, 05-htmx (CSS control) 273, 04-vanilla (CSS control) 716), ratio 1.22 | REFUTED |
| H-CSS-CRITICAL | cold FVP: guide 213, agencies 212, cobranza 220 ms; ratios 0.97 / 0.96; CLS p95 max 0.0000 | VERIFIED |
| H-DASH (bytes) | with a change: Luxel 1280 B vs best 02-react-astro 1489 B, ratio 0.86; without a change: 01-react-spa 874, 02-react-astro 874, 02-react-astro (CSS control) 874, 04-vanilla 874, 04-vanilla (CSS control) 874, 05-htmx 981, 05-htmx (CSS control) 981, 03 DOM 1042 B | VERIFIED |
| H-TRANSACTIONS | change page: Luxel 2358 B vs 01-react-spa 2423 B (0.97); search: Luxel 1953 B vs 01-react-spa 1868 B (1.05); sort: Luxel 2015 B vs 01-react-spa 1930 B (1.04); cold FVP @30 ms: Luxel 310 ms vs 05-htmx (CSS control) (1.38) | REFUTED |
| H-INTERACTIVE-B-C | dashboard: Luxel 295 ms vs Astro control 721 ms (0.41); transactions: 331 vs 728 ms (0.45) | VERIFIED |

## Bytes per operation on the wire behind Caddy (TLS), HTTP/2 vs HTTP/1.1 (informative)

| Operation | 01-react-spa h2 | 01-react-spa h1 | 02-react-astro (CSS control) h2 | 02-react-astro (CSS control) h1 | 04-vanilla (CSS control) h2 | 04-vanilla (CSS control) h1 | 05-htmx (CSS control) h2 | 05-htmx (CSS control) h1 | 03 DOM h2 | 03 DOM h1 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A: a valid transfer | 427 | 1202 | 501 | 1202 | 428 | 1202 | 1163 | 1940 | 478 | 1193 |
| A2: a valid transfer | 360 | 1206 | 359 | 1206 | 337 | 1206 | 991 | 1942 | 383 | 1202 |
| B: refresh without change | 166 | 889 | 166 | 889 | 166 | 889 | 166 | 998 | 268 | 1055 |
| B: refresh with change | 728 | 1498 | 729 | 1497 | 727 | 1495 | 1088 | 1946 | 503 | 1289 |
| C: change page | 1668 | 2443 | 1753 | 2443 | 1668 | 2443 | 1846 | 2585 | 1614 | 2353 |
| C: search | 1112 | 1927 | 1197 | 1927 | 1112 | 1927 | 1394 | 2163 | 1209 | 1966 |
| C: sort | 1143 | 1957 | 1228 | 1957 | 1143 | 1957 | 1425 | 2193 | 1288 | 2045 |
| C2: change page | 1549 | 2384 | 1549 | 2384 | 1558 | 2384 | 1635 | 2535 | 1429 | 2321 |
| C2: search | 1546 | 2384 | 1546 | 2384 | 1569 | 2384 | 1623 | 2560 | 1440 | 2300 |
| C2: sort | 1256 | 2093 | 1256 | 2093 | 1279 | 2093 | 1395 | 2331 | 1294 | 2155 |
| guide: add a line | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 429 | 1143 |
| guide: recalculate a line | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 400 | 1114 |
| agencies: paginate | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 707 | 1464 |
| cobranza: update the chart | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 918 | 1633 |

## Server cost with 50 concurrent clients: cluster (3 nodes) and one node, behind Caddy (informative)

NOT MEASURED.

## First-paint diagnosis, replay ablation from a fresh tab (the bench’s cold load) (informative)

NOT MEASURED.

## First-paint diagnosis, replay ablation from another site’s page (informative)

NOT MEASURED.

