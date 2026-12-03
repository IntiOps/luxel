# Sprint 8 — measured results (the benchmark machine)

Derived by `examples/bench/sprint8-summary.mjs` from the JSON files in this directory. p50, with p95 in parentheses. Do not edit by hand.

## Scenario A — 4G + CPU ×4 (timing series)

| Metric | 01-react-spa | 02-react-astro | 02-react-astro (CSS control) | 04-vanilla | 04-vanilla (CSS control) | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1060 (1088) | 400 (408) | 256 (264) | 436 (456) | 236 (248) | 404 (416) | 244 (252) | 244 (260) | 584 (592) | 556 (572) |
| cold FVP (ms) | 1219 (1244) | 366 (379) | 209 (217) | 587 (601) | 575 (588) | 366 (369) | 203 (221) | 210 (220) | 718 (733) | 660 (717) |
| cold interactive from TTFB (ms) | 1098 (1128) | 865 (912) | 739 (766) | 273 (291) | 263 (277) | 301 (303) | 295 (301) | 269 (277) | 573 (588) | 517 (574) |
| warm FVP (ms) | 578 (602) | 181 (192) | 178 (201) | 498 (507) | 496 (501) | 324 (337) | 179 (186) | 180 (205) | 335 (343) | 336 (349) |
| cold load (KiB) | 74.4 | 80.6 (80.6) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.4 (15.4) | 31.8 | 29.2 |
| valid action latency (ms) | 192 (194) | 193 (210) | 193 (194) | 192 (194) | 191 (193) | 209 (223) | 209 (210) | 192 (210) | 191 (200) | 186 (206) |
| update latency, intensive warm (ms) | 179 (195) | 179 (199) | 178 (195) | 178 (195) | 178 (195) | 179 (207) | 179 (196) | 178 (195) | 177 (194) | 186 (195) |
| INP (ms) | 24 (32) | 24 (32) | 24 (32) | 16 (24) | 16 (24) | 32 | 32 | 24 | 24 (32) | 24 (48) |

## Scenario A — local (timing series)

NOT MEASURED.

## Scenario A — bytes (bytes-only series)

| Metric | 01-react-spa | 02-react-astro | 02-react-astro (CSS control) | 04-vanilla | 04-vanilla (CSS control) | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cold load (KiB) | 74.4 | 80.6 (80.6) | 78.8 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.4 (15.4) | 31.8 | 29.2 |
| warm load (KiB) | 3.6 | 4.7 (4.7) | 6.2 (6.2) | 6.2 | 5.0 | 6.1 (6.1) | 6.3 (6.3) | 3.6 (3.6) | 2.9 | 2.8 |
| typical session (KiB) | 76.7 | 83.0 (83.0) | 81.2 (81.2) | 13.8 | 10.7 | 30.5 (30.5) | 27.7 (27.7) | 18.9 (18.9) | 35.3 | 32.6 |
| bytes per update, warm (B) | 1177 | 1177 | 1177 | 1177 | 1177 | 1869 (1871) | 1871 (1872) | 1174 | 1174 | 1174 |
| bytes per update, cold (B) | 1177 | 1177 | 1177 | 1177 | 1177 | 1868 (1871) | 1870 (1871) | 1174 | 1174 | 1174 |
| transfer response on the wire (B, HAR) | 363 | 363 | 363 | 363 | 363 | 960 (962) | 959 (965) | 365 | 365 | 365 |

## D-mini — 4G + CPU ×4 (timing series)

| Metric | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|
| cold FCP (ms) | 436 (440) | 268 (284) | 268 (288) | 664 (684) | 756 (808) |
| cold FVP (ms) | 368 (379) | 213 (230) | 215 (236) | 783 (799) | 667 (716) |
| cold interactive from TTFB (ms) | 315 (319) | 301 (310) | 286 (296) | 644 (654) | 523 (573) |
| warm FVP (ms) | 332 (341) | 181 (202) | 185 (204) | 338 (355) | 336 (356) |
| cold load (KiB) | 26.4 (26.4) | 21.9 (21.9) | 17.9 (17.9) | 34.0 (34.1) | 31.4 (31.4) |
| valid action latency (ms) | 178 (194) | 192 (194) | 178 (195) | 190 (192) | 182 (187) |
| update latency, intensive warm (ms) | 162 (178) | 162 (179) | 178 (195) | 186 (196) | 182 (189) |
| INP (ms) | 32 | 32 | 16 (24) | 24 (32) | 24 |

## D-mini — local (timing series)

NOT MEASURED.

## D-mini — bytes (bytes-only series)

| Metric | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|
| cold load (KiB) | 26.4 (26.4) | 21.9 (21.9) | 17.9 (17.9) | 34.1 (34.1) | 31.4 (31.4) |
| warm load (KiB) | 7.8 (7.8) | 6.7 (6.7) | 4.0 (4.0) | 3.3 (3.3) | 3.2 (3.2) |
| typical session (KiB) | 34.2 (34.3) | 29.8 (29.8) | 23.9 (24.0) | 40.1 (40.1) | 37.4 (37.5) |
| bytes per update, warm (B) | 1625 (1627) | 1625 (1627) | 1240 (1242) | 1240 (1242) | 1240 (1242) |
| bytes per update, cold (B) | 1625 (1627) | 1625 (1627) | 1240 (1241) | 1240 (1241) | 1240 (1241) |
| transfer response on the wire (B, HAR) | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED |

## Sprint 7 views (Luxel DOM) — 4G + CPU ×4 (timing series)

| Metric | 03 DOM guide | 03 DOM agencies | 03 DOM cobranza |
|---|---:|---:|---:|
| cold FCP (ms) | 284 (300) | 260 (272) | 248 (260) |
| cold FVP (ms) | 213 (247) | 214 (239) | 213 (226) |
| cold interactive from TTFB (ms) | 294 (337) | 287 (293) | 294 (336) |
| warm FVP (ms) | 189 (211) | 182 (208) | 183 (201) |
| cold load (KiB) | 20.6 (20.6) | 18.6 (18.6) | 20.0 (20.0) |
| warm load (KiB) | 5.0 (5.0) | 4.6 (4.6) | 4.3 (4.3) |

## Sprint 7 views (Luxel DOM) — local (timing series)

NOT MEASURED.

## Sprint 7 views — bytes per operation (request + response, wire) and event round trip

### bytes-only (bytes)

| View | Operation | Bytes (B) | Requests | Round trip (ms) |
|---|---|---:|---:|---:|
| 03 DOM guide | add a line | 1130 | 1 | 15 |
| 03 DOM guide | recalculate a line | 1113 | 1 | 4 |
| 03 DOM guide | remove a line | 1117 | 1 | 4 |
| 03 DOM guide | search agencies | 1052 | 1 | 4 |
| 03 DOM agencies | paginate | 1454 | 1 | 4 |
| 03 DOM agencies | search | 1666 | 1 | 3 |
| 03 DOM agencies | row action (toggle) | 1227 | 1 | 7 |
| 03 DOM cobranza | update the chart (2025) | 1620 | 1 | 6 |
| 03 DOM cobranza | update the chart (2026) | 1550 | 1 | 5 |
| 01-react-spa dashboard | refresh without change | 874 | 1 | 19 |
| 01-react-spa dashboard | refresh with change | 1490 | 1 | 20 |
| 01-react-spa transactions | change page | 2423 | 1 | 23 |
| 01-react-spa transactions | search | 1868 | 1 | 22 |
| 01-react-spa transactions | sort | 1930 | 1 | 22 |
| 02-react-astro dashboard | refresh without change | 874 | 1 | 20 |
| 02-react-astro dashboard | refresh with change | 1489 | 1 | 21 |
| 02-react-astro transactions | change page | 2423 | 1 | 24 |
| 02-react-astro transactions | search | 1868 | 1 | 23 |
| 02-react-astro transactions | sort | 1930 | 1 | 22 |
| 02-react-astro-css dashboard | refresh without change | 874 | 1 | 19 |
| 02-react-astro-css dashboard | refresh with change | 1489 | 1 | 20 |
| 02-react-astro-css transactions | change page | 2423 | 1 | 25 |
| 02-react-astro-css transactions | search | 1868 | 1 | 22 |
| 02-react-astro-css transactions | sort | 1930 | 1 | 22 |
| 04-vanilla dashboard | refresh without change | 874 | 1 | 19 |
| 04-vanilla dashboard | refresh with change | 1489 | 1 | 19 |
| 04-vanilla transactions | change page | 2423 | 1 | 23 |
| 04-vanilla transactions | search | 1868 | 1 | 22 |
| 04-vanilla transactions | sort | 1930 | 1 | 22 |
| 04-vanilla-css dashboard | refresh without change | 874 | 1 | 19 |
| 04-vanilla-css dashboard | refresh with change | 1490 | 1 | 21 |
| 04-vanilla-css transactions | change page | 2423 | 1 | 23 |
| 04-vanilla-css transactions | search | 1868 | 1 | 23 |
| 04-vanilla-css transactions | sort | 1930 | 1 | 22 |
| 05-htmx dashboard | refresh without change | 981 | 1 | 19 |
| 05-htmx dashboard | refresh with change | 1951 | 1 | 19 |
| 05-htmx transactions | change page | 2548 | 1 | 24 |
| 05-htmx transactions | search | 2102 | 1 | 21 |
| 05-htmx transactions | sort | 2153 | 1 | 23 |
| 05-htmx-css dashboard | refresh without change | 981 | 1 | 19 |
| 05-htmx-css dashboard | refresh with change | 1953 | 1 | 20 |
| 05-htmx-css transactions | change page | 2548 | 1 | 23 |
| 05-htmx-css transactions | search | 2102 | 1 | 22 |
| 05-htmx-css transactions | sort | 2153 | 1 | 22 |
| 03 DOM dashboard | refresh without change | 1042 | 1 | 18 |
| 03 DOM dashboard | refresh with change | 1280 | 1 | 19 |
| 03 DOM transactions | change page | 2358 | 1 | 25 |
| 03 DOM transactions | search | 1953 | 1 | 24 |
| 03 DOM transactions | sort | 2015 | 1 | 21 |

### 4G + CPU ×4 (round trip)

| View | Operation | Bytes (B) | Requests | Round trip (ms) |
|---|---|---:|---:|---:|
| 03 DOM guide | add a line | 1130 | 1 | 165 |
| 03 DOM guide | recalculate a line | 1113 | 1 | 172 |
| 03 DOM guide | remove a line | 1117 | 1 | 163 |
| 03 DOM guide | search agencies | 1052 | 1 | 165 |
| 03 DOM agencies | paginate | 1454 | 1 | 164 |
| 03 DOM agencies | search | 1666 | 1 | 163 |
| 03 DOM agencies | row action (toggle) | 1227 | 1 | 163 |
| 03 DOM cobranza | update the chart (2025) | 1620 | 1 | 165 |
| 03 DOM cobranza | update the chart (2026) | 1550 | 1 | 168 |
| 01-react-spa dashboard | refresh without change | 874 | 1 | 158 |
| 01-react-spa dashboard | refresh with change | 1439 | 1 | 158 |
| 01-react-spa transactions | change page | 2384 | 1 | 164 |
| 01-react-spa transactions | search | 1868 | 1 | 157 |
| 01-react-spa transactions | sort | 1930 | 1 | 157 |
| 02-react-astro dashboard | refresh without change | 874 | 1 | 157 |
| 02-react-astro dashboard | refresh with change | 1440 | 1 | 157 |
| 02-react-astro transactions | change page | 2384 | 1 | 163 |
| 02-react-astro transactions | search | 1868 | 1 | 157 |
| 02-react-astro transactions | sort | 1930 | 1 | 155 |
| 02-react-astro-css dashboard | refresh without change | 874 | 1 | 156 |
| 02-react-astro-css dashboard | refresh with change | 1440 | 1 | 157 |
| 02-react-astro-css transactions | change page | 2384 | 1 | 164 |
| 02-react-astro-css transactions | search | 1868 | 1 | 158 |
| 02-react-astro-css transactions | sort | 1930 | 1 | 157 |
| 04-vanilla dashboard | refresh without change | 874 | 1 | 156 |
| 04-vanilla dashboard | refresh with change | 1439 | 1 | 156 |
| 04-vanilla transactions | change page | 2384 | 1 | 163 |
| 04-vanilla transactions | search | 1868 | 1 | 157 |
| 04-vanilla transactions | sort | 1930 | 1 | 156 |
| 04-vanilla-css dashboard | refresh without change | 874 | 1 | 156 |
| 04-vanilla-css dashboard | refresh with change | 1440 | 1 | 156 |
| 04-vanilla-css transactions | change page | 2384 | 1 | 163 |
| 04-vanilla-css transactions | search | 1868 | 1 | 156 |
| 04-vanilla-css transactions | sort | 1930 | 1 | 157 |
| 05-htmx dashboard | refresh without change | 981 | 1 | 156 |
| 05-htmx dashboard | refresh with change | 1891 | 1 | 158 |
| 05-htmx transactions | change page | 2534 | 1 | 166 |
| 05-htmx transactions | search | 2102 | 1 | 157 |
| 05-htmx transactions | sort | 2153 | 1 | 158 |
| 05-htmx-css dashboard | refresh without change | 981 | 1 | 156 |
| 05-htmx-css dashboard | refresh with change | 1891 | 1 | 157 |
| 05-htmx-css transactions | change page | 2534 | 1 | 165 |
| 05-htmx-css transactions | search | 2102 | 1 | 157 |
| 05-htmx-css transactions | sort | 2153 | 1 | 157 |
| 03 DOM dashboard | refresh without change | 1042 | 1 | 169 |
| 03 DOM dashboard | refresh with change | 1281 | 1 | 168 |
| 03 DOM transactions | change page | 2341 | 1 | 171 |
| 03 DOM transactions | search | 1953 | 1 | 164 |
| 03 DOM transactions | sort | 2015 | 1 | 164 |

## H-INFO-MIN — bytes per session after n updates (bytes-only series, informative)

| Target | start | B(1) | B(5) | B(20) | B(100) |
|---|---|---:|---:|---:|---:|
| 01-react-spa | cold | 77332 | 82036 | 99687 | 193848 |
| 01-react-spa | warm | 4831 | 9535 | 27186 | 121347 |
| 02-react-astro | cold | 83750 | 88454 | 106105 | 200266 |
| 02-react-astro | warm | 5960 | 10664 | 28315 | 122476 |
| 02-react-astro (CSS control) | cold | 81917 | 86621 | 104272 | 198433 |
| 02-react-astro (CSS control) | warm | 7482 | 12186 | 29837 | 123998 |
| 04-vanilla | cold | 12983 | 17687 | 35338 | 129499 |
| 04-vanilla | warm | 7545 | 12249 | 29900 | 124061 |
| 04-vanilla (CSS control) | cold | 9785 | 14489 | 32140 | 126301 |
| 04-vanilla (CSS control) | warm | 6331 | 11035 | 28686 | 122847 |
| 05-htmx | cold | 26779 | 34236 | 62246 | 211709 |
| 05-htmx | warm | 8150 | 15614 | 43631 | 193156 |
| 05-htmx (CSS control) | cold | 23961 | 31429 | 59464 | 209087 |
| 05-htmx (CSS control) | warm | 8309 | 15782 | 43844 | 193573 |
| 03 DOM | cold | 16969 | 21657 | 39259 | 133181 |
| 03 DOM | warm | 4884 | 9572 | 27174 | 121096 |
| 03 Visual | cold | 33751 | 38439 | 56041 | 149963 |
| 03 Visual | warm | 4108 | 8796 | 26398 | 120320 |
| 03 Pure | cold | 31063 | 35751 | 53353 | 147275 |
| 03 Pure | warm | 4059 | 8747 | 26349 | 120271 |
| 05-htmx (D-mini) | cold | 28654 | 35150 | 59495 | 189529 |
| 05-htmx (D-mini) | warm | 9624 | 16120 | 40465 | 170499 |
| 05-htmx (CSS control) (D-mini) | cold | 24096 | 30592 | 54937 | 184971 |
| 05-htmx (CSS control) (D-mini) | warm | 8454 | 14950 | 39295 | 169329 |
| 03 DOM (D-mini) | cold | 19606 | 24550 | 43116 | 142322 |
| 03 DOM (D-mini) | warm | 5327 | 10282 | 28846 | 128042 |
| 03 Visual (D-mini) | cold | 36116 | 41060 | 59629 | 158831 |
| 03 Visual (D-mini) | warm | 4599 | 9554 | 28118 | 127314 |
| 03 Pure (D-mini) | cold | 33425 | 38371 | 56940 | 156140 |
| 03 Pure (D-mini) | warm | 4546 | 9501 | 28065 | 127261 |

## Measured criteria (ADR-029 §4)

| Criterion | Numbers | Verdict |
|---|---|---|
| H-BOOT-ARCH | cold FVP 4G: Luxel DOM 210 ms; controls 02-react-astro (CSS control) 209, 05-htmx (CSS control) 203, 04-vanilla (CSS control) 575 ms; best 05-htmx (CSS control); ratio 1.03 | PARTIALLY VERIFIED |
| (CSS share) | originals: 02-react-astro 366 → control 209 ms; 05-htmx 366 → control 203 ms; 04-vanilla 587 → control 575 ms | informative |
| Regression H-BOOT v3 | cold FVP 4G: Luxel 210 ms, Astro 366 ms, ratio 0.57 | HOLDS |
| Regression H-INTERACTIVE v2 | cold interactive from TTFB 4G: Luxel 269 ms, Astro 865 ms | VERIFIED |
| Regression H-WIRE-A | warm bytes per update: Luxel 1174 B; 01 1177, 02 1177, 04 1177; HTMX 1869 B | VERIFIED |
| Regression H-WIRE-D | warm bytes per update: d̄ 1240 B, f̄ 1625 B | VERIFIED |
| H-MODULE-BUDGETS (Scenario A downloads) | NOT MEASURED; inline scripts NOT MEASURED | NOT MEASURED |

## Critical path of a cold first paint (4G + CPU ×4)

NOT MEASURED.

## Server cost per page view (informative)

NOT MEASURED.

## Scenario A, data latency 0 ms — 4G + CPU ×4

| Metric | 01-react-spa | 02-react-astro | 02-react-astro (CSS control) | 04-vanilla | 04-vanilla (CSS control) | 05-htmx | 05-htmx (CSS control) | 03 DOM |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1060 (1088) | 400 (408) | 256 (264) | 436 (456) | 236 (248) | 404 (416) | 244 (252) | 244 (260) |
| cold FVP (ms) | 1219 (1244) | 366 (379) | 209 (217) | 587 (601) | 575 (588) | 366 (369) | 203 (221) | 210 (220) |
| cold interactive from TTFB (ms) | 1098 (1128) | 865 (912) | 739 (766) | 273 (291) | 263 (277) | 301 (303) | 295 (301) | 269 (277) |
| cold CLS | 0.0203 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 578 (602) | 181 (192) | 178 (201) | 498 (507) | 496 (501) | 324 (337) | 179 (186) | 180 (205) |
| cold load (KiB) | 74.4 | 80.6 (80.6) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.4 (15.4) |

## Scenario B (dashboard), data latency 0 ms — 4G + CPU ×4

| Metric | 01-react-spa dashboard | 02-react-astro dashboard | 02-react-astro-css dashboard | 04-vanilla dashboard | 04-vanilla-css dashboard | 05-htmx dashboard | 05-htmx-css dashboard | 03 DOM dashboard |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1060 (1100) | 372 (380) | 272 (296) | 404 (408) | 224 (260) | 432 (444) | 256 (268) | 264 (288) |
| cold FVP (ms) | 1222 (1261) | 370 (376) | 207 (224) | 605 (617) | 576 (603) | 375 (388) | 212 (219) | 215 (230) |
| cold interactive from TTFB (ms) | 1105 (1144) | 856 (863) | 720 (746) | 295 (300) | 268 (292) | 317 (324) | 296 (306) | 295 (301) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 583 (598) | 179 (198) | 176 (207) | 497 (514) | 490 (503) | 330 (344) | 179 (188) | 183 (207) |
| cold load (KiB) | 74.6 (74.6) | 81.0 (81.1) | 78.3 (78.4) | 13.2 (13.2) | 7.8 (7.8) | 26.9 (27.0) | 21.7 (21.8) | 20.1 (20.2) |

## Scenario C (/transactions), data latency 0 ms — 4G + CPU ×4

| Metric | 01-react-spa transactions | 02-react-astro transactions | 02-react-astro-css transactions | 04-vanilla transactions | 04-vanilla-css transactions | 05-htmx transactions | 05-htmx-css transactions | 03 DOM transactions |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1080 (1096) | 376 (380) | 304 (316) | 412 (420) | 244 (264) | 452 (464) | 292 (304) | 296 (304) |
| cold FVP (ms) | 1245 (1274) | 376 (393) | 213 (223) | 627 (634) | 585 (599) | 376 (386) | 215 (248) | 222 (249) |
| cold interactive from TTFB (ms) | 1135 (1164) | 859 (904) | 727 (742) | 306 (316) | 272 (277) | 317 (322) | 296 (304) | 296 (336) |
| cold CLS | 0.0002 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 600 (632) | 186 (224) | 183 (222) | 520 (531) | 498 (519) | 334 (363) | 182 (224) | 180 (208) |
| cold load (KiB) | 75.4 (75.5) | 82.8 (82.9) | 80.2 (80.4) | 14.3 (14.4) | 9.0 (9.1) | 27.8 (27.9) | 22.8 (22.9) | 21.3 (21.4) |

## Sprint 7 views, data latency 0 ms — 4G + CPU ×4

| Metric | 03 DOM guide | 03 DOM agencies | 03 DOM cobranza |
|---|---:|---:|---:|
| cold FCP (ms) | 284 (300) | 260 (272) | 248 (260) |
| cold FVP (ms) | 213 (247) | 214 (239) | 213 (226) |
| cold interactive from TTFB (ms) | 294 (337) | 287 (293) | 294 (336) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 189 (211) | 182 (208) | 183 (201) |
| cold load (KiB) | 20.6 (20.6) | 18.6 (18.6) | 20.0 (20.0) |

## Scenario A, data latency 30 ms — 4G + CPU ×4

| Metric | 01-react-spa @30ms | 02-react-astro @30ms | 02-react-astro-css @30ms | 04-vanilla @30ms | 04-vanilla-css @30ms | 05-htmx @30ms | 05-htmx-css @30ms | 03 DOM @30ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1060 (1088) | 464 (472) | 276 (284) | 400 (464) | 256 (280) | 448 (456) | 260 (272) | 296 (300) |
| cold FVP (ms) | 1269 (1298) | 435 (443) | 228 (241) | 637 (656) | 641 (651) | 401 (410) | 226 (232) | 261 (269) |
| cold interactive from TTFB (ms) | 1129 (1169) | 864 (881) | 722 (742) | 275 (287) | 271 (281) | 277 (281) | 293 (301) | 264 (273) |
| cold CLS | 0.0203 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 630 (651) | 243 (260) | 218 (229) | 549 (557) | 541 (547) | 375 (385) | 197 (219) | 234 (255) |
| cold load (KiB) | 74.4 | 80.7 (80.7) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.4 (15.4) |

## Scenario B (dashboard), data latency 30 ms — 4G + CPU ×4

| Metric | 01-react-spa dashboard @30ms | 02-react-astro dashboard @30ms | 02-react-astro-css dashboard @30ms | 04-vanilla dashboard @30ms | 04-vanilla-css dashboard @30ms | 05-htmx dashboard @30ms | 05-htmx-css dashboard @30ms | 03 DOM dashboard @30ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1064 (1076) | 476 (484) | 244 (256) | 392 (448) | 240 (252) | 480 (492) | 276 (284) | 352 (372) |
| cold FVP (ms) | 1296 (1318) | 473 (481) | 249 (268) | 660 (673) | 669 (681) | 425 (438) | 235 (246) | 299 (327) |
| cold interactive from TTFB (ms) | 1162 (1182) | 861 (892) | 729 (745) | 268 (277) | 271 (277) | 279 (286) | 323 (331) | 268 (276) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 650 (723) | 269 (299) | 236 (253) | 565 (582) | 561 (570) | 395 (405) | 213 (225) | 255 (284) |
| cold load (KiB) | 74.7 | 81.1 | 78.4 | 13.2 | 7.8 | 27.0 | 21.8 | 20.2 (20.2) |

## Scenario C (/transactions), data latency 30 ms — 4G + CPU ×4

| Metric | 01-react-spa transactions @30ms | 02-react-astro transactions @30ms | 02-react-astro-css transactions @30ms | 04-vanilla transactions @30ms | 04-vanilla-css transactions @30ms | 05-htmx transactions @30ms | 05-htmx-css transactions @30ms | 03 DOM transactions @30ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1084 (1260) | 484 (492) | 244 (248) | 408 (460) | 260 (276) | 496 (512) | 308 (324) | 380 (392) |
| cold FVP (ms) | 1311 (1498) | 482 (495) | 262 (275) | 670 (680) | 666 (689) | 425 (436) | 221 (241) | 302 (340) |
| cold interactive from TTFB (ms) | 1191 (1385) | 874 (922) | 784 (818) | 279 (288) | 273 (287) | 280 (288) | 329 (337) | 274 (321) |
| cold CLS | 0.0002 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 673 (769) | 284 (306) | 254 (262) | 580 (614) | 573 (582) | 407 (415) | 217 (236) | 266 (275) |
| cold load (KiB) | 75.5 | 83.0 | 80.4 | 14.4 | 9.1 | 27.9 | 22.9 | 21.4 (21.4) |

## Sprint 7 views, data latency 30 ms — 4G + CPU ×4

| Metric | 03 DOM guide @30ms | 03 DOM agencies @30ms |
|---|---:|---:|
| cold FCP (ms) | 356 (376) | 320 (344) |
| cold FVP (ms) | 284 (324) | 267 (303) |
| cold interactive from TTFB (ms) | 269 (311) | 268 (318) |
| cold CLS | 0.0000 | 0.0000 |
| warm FVP (ms) | 242 (265) | 239 (269) |
| cold load (KiB) | 20.6 (20.6) | 18.6 (18.6) |

## Scenario A, data latency 100 ms — 4G + CPU ×4

| Metric | 01-react-spa @100ms | 02-react-astro @100ms | 02-react-astro-css @100ms | 04-vanilla @100ms | 04-vanilla-css @100ms | 05-htmx @100ms | 05-htmx-css @100ms | 03 DOM @100ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1064 (1080) | 536 (544) | 328 (340) | 400 (456) | 252 (260) | 516 (520) | 308 | 368 (388) |
| cold FVP (ms) | 1340 (1364) | 507 (520) | 296 (308) | 713 (735) | 712 (723) | 475 (481) | 276 (281) | 334 (353) |
| cold interactive from TTFB (ms) | 1190 (1217) | 862 (931) | 778 (800) | 275 (292) | 269 (277) | 278 (281) | 366 (370) | 264 (272) |
| cold CLS | 0.0203 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 701 (712) | 305 (317) | 273 (280) | 619 (633) | 610 (618) | 443 (453) | 260 (267) | 300 (330) |
| cold load (KiB) | 74.4 | 80.7 (80.7) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.4 (15.4) |

## Scenario B (dashboard), data latency 100 ms — 4G + CPU ×4

| Metric | 01-react-spa dashboard @100ms | 02-react-astro dashboard @100ms | 02-react-astro-css dashboard @100ms | 04-vanilla dashboard @100ms | 04-vanilla-css dashboard @100ms | 05-htmx dashboard @100ms | 05-htmx-css dashboard @100ms | 03 DOM dashboard @100ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1060 (1080) | 540 (552) | 244 (252) | 392 (444) | 240 (252) | 552 (560) | 344 (352) | 420 (440) |
| cold FVP (ms) | 1361 (1391) | 542 (553) | 323 (334) | 729 (745) | 738 (750) | 499 (505) | 299 (307) | 370 (397) |
| cold interactive from TTFB (ms) | 1230 (1257) | 860 (881) | 804 (833) | 268 (272) | 269 (277) | 279 (285) | 395 (401) | 269 (273) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 722 (737) | 339 (360) | 298 (304) | 637 (653) | 630 (643) | 467 (477) | 276 (287) | 327 (353) |
| cold load (KiB) | 74.7 | 81.1 | 78.4 | 13.2 | 7.8 | 27.0 | 21.8 | 20.2 (20.2) |

## Scenario C (/transactions), data latency 100 ms — 4G + CPU ×4

| Metric | 01-react-spa transactions @100ms | 02-react-astro transactions @100ms | 02-react-astro-css transactions @100ms | 04-vanilla transactions @100ms | 04-vanilla-css transactions @100ms | 05-htmx transactions @100ms | 05-htmx-css transactions @100ms | 03 DOM transactions @100ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1084 (1108) | 552 (564) | 244 (256) | 404 (464) | 260 (280) | 564 (576) | 368 (372) | 448 (460) |
| cold FVP (ms) | 1381 (1409) | 556 (568) | 331 (344) | 739 (753) | 736 (751) | 490 (502) | 302 (313) | 371 (381) |
| cold interactive from TTFB (ms) | 1255 (1286) | 869 (921) | 849 (874) | 281 (290) | 270 (276) | 281 (292) | 396 (401) | 271 (316) |
| cold CLS | 0.0002 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 743 (764) | 354 (399) | 314 (318) | 653 (682) | 647 (675) | 473 (482) | 283 (293) | 336 (366) |
| cold load (KiB) | 75.5 | 83.0 | 80.4 | 14.4 | 9.1 | 27.9 | 22.9 | 21.4 (21.4) |

## Sprint 7 views, data latency 100 ms — 4G + CPU ×4

| Metric | 03 DOM guide @100ms | 03 DOM agencies @100ms |
|---|---:|---:|
| cold FCP (ms) | 424 (448) | 388 (408) |
| cold FVP (ms) | 350 (385) | 343 (364) |
| cold interactive from TTFB (ms) | 268 (323) | 271 (319) |
| cold CLS | 0.0000 | 0.0000 |
| warm FVP (ms) | 316 (338) | 311 (337) |
| cold load (KiB) | 20.6 (20.6) | 18.6 (18.6) |

## Scenarios B and C — bytes per operation (request + response, wire; bytes-only series) and round trip (4G)

| dashboard | refresh without change (B) | refresh with change (B) | refresh without change 4G (ms) | refresh with change 4G (ms) |
|---|---:|---:|---:|---:|
| 01-react-spa | 874 | 1490 | 158 | 158 |
| 02-react-astro | 874 | 1489 | 157 | 157 |
| 02-react-astro (CSS control) | 874 | 1489 | 156 | 157 |
| 04-vanilla | 874 | 1489 | 156 | 156 |
| 04-vanilla (CSS control) | 874 | 1490 | 156 | 156 |
| 05-htmx | 981 | 1951 | 156 | 158 |
| 05-htmx (CSS control) | 981 | 1953 | 156 | 157 |
| 03 DOM | 1042 | 1280 | 169 | 168 |

| transactions | change page (B) | search (B) | sort (B) | change page 4G (ms) | search 4G (ms) | sort 4G (ms) |
|---|---:|---:|---:|---:|---:|---:|
| 01-react-spa | 2423 | 1868 | 1930 | 164 | 157 | 157 |
| 02-react-astro | 2423 | 1868 | 1930 | 163 | 157 | 155 |
| 02-react-astro (CSS control) | 2423 | 1868 | 1930 | 164 | 158 | 157 |
| 04-vanilla | 2423 | 1868 | 1930 | 163 | 157 | 156 |
| 04-vanilla (CSS control) | 2423 | 1868 | 1930 | 163 | 156 | 157 |
| 05-htmx | 2548 | 2102 | 2153 | 166 | 157 | 158 |
| 05-htmx (CSS control) | 2548 | 2102 | 2153 | 165 | 157 | 157 |
| 03 DOM | 2358 | 1953 | 2015 | 171 | 164 | 164 |

## Sprint 8 criteria — measured numbers (ADR-036)

| Criterion | Numbers | Verdict from these numbers |
|---|---|---|
| H-STREAM | 30 ms: Luxel 261 ms vs best control 05-htmx (CSS control) (02-react-astro (CSS control) 228, 05-htmx (CSS control) 226, 04-vanilla (CSS control) 641), ratio 1.16; 100 ms: Luxel 334 ms vs best 05-htmx (CSS control) (02-react-astro (CSS control) 296, 05-htmx (CSS control) 276, 04-vanilla (CSS control) 712), ratio 1.21 | REFUTED |
| H-CSS-CRITICAL | cold FVP: guide 213, agencies 214, cobranza 213 ms; ratios 1.00 / 1.01; CLS p95 max 0.0000 | VERIFIED |
| H-DASH (bytes) | with a change: Luxel 1280 B vs best 02-react-astro 1489 B, ratio 0.86; without a change: 01-react-spa 874, 02-react-astro 874, 02-react-astro (CSS control) 874, 04-vanilla 874, 04-vanilla (CSS control) 874, 05-htmx 981, 05-htmx (CSS control) 981, 03 DOM 1042 B | VERIFIED |
| H-TRANSACTIONS | change page: Luxel 2358 B vs 01-react-spa 2423 B (0.97); search: Luxel 1953 B vs 01-react-spa 1868 B (1.05); sort: Luxel 2015 B vs 01-react-spa 1930 B (1.04); cold FVP @30 ms: Luxel 302 ms vs 05-htmx (CSS control) (1.37) | REFUTED |
| H-INTERACTIVE-B-C | dashboard: Luxel 295 ms vs Astro control 720 ms (0.41); transactions: 296 vs 727 ms (0.41) | VERIFIED |

## Bytes per operation on the wire behind Caddy (TLS), HTTP/2 vs HTTP/1.1 (informative)

| Operation | 01-react-spa h2 | 01-react-spa h1 | 02-react-astro (CSS control) h2 | 02-react-astro (CSS control) h1 | 04-vanilla (CSS control) h2 | 04-vanilla (CSS control) h1 | 05-htmx (CSS control) h2 | 05-htmx (CSS control) h1 | 03 DOM h2 | 03 DOM h1 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A: a valid transfer | 428 | 1202 | 501 | 1202 | 428 | 1202 | 1164 | 1940 | 456 | 1193 |
| A2: a valid transfer | 337 | 1206 | 360 | 1206 | 359 | 1206 | 987 | 1942 | 383 | 1202 |
| B: refresh without change | 166 | 889 | 166 | 889 | 166 | 889 | 166 | 998 | 268 | 1055 |
| B: refresh with change | 729 | 1496 | 728 | 1496 | 728 | 1496 | 1089 | 1947 | 503 | 1289 |
| C: change page | 1645 | 2435 | 1753 | 2443 | 1668 | 2443 | 1846 | 2575 | 1614 | 2353 |
| C: search | 1112 | 1927 | 1197 | 1927 | 1112 | 1927 | 1394 | 2163 | 1209 | 1966 |
| C: sort | 1143 | 1957 | 1228 | 1957 | 1143 | 1957 | 1425 | 2193 | 1289 | 2045 |
| C2: change page | 1570 | 2384 | 1549 | 2384 | 1549 | 2384 | 1632 | 2535 | 1429 | 2321 |
| C2: search | 1569 | 2384 | 1546 | 2384 | 1546 | 2384 | 1623 | 2560 | 1417 | 2300 |
| C2: sort | 1279 | 2093 | 1256 | 2093 | 1256 | 2093 | 1395 | 2331 | 1271 | 2155 |
| guide: add a line | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 429 | 1143 |
| guide: recalculate a line | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 401 | 1114 |
| agencies: paginate | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 707 | 1464 |
| cobranza: update the chart | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 919 | 1633 |

## Server cost with 50 concurrent clients: cluster (3 nodes) and one node, behind Caddy (informative)

NOT MEASURED.

## First-paint diagnosis, replay ablation from a fresh tab (the bench’s cold load) (informative)

NOT MEASURED.

## First-paint diagnosis, replay ablation from another site’s page (informative)

NOT MEASURED.

