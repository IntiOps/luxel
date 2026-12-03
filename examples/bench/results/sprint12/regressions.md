# Sprint 8 — measured results (the benchmark machine)

Derived by `examples/bench/sprint8-summary.mjs` from the JSON files in this directory. p50, with p95 in parentheses. Do not edit by hand.

## Scenario A — 4G + CPU ×4 (timing series)

| Metric | 01-react-spa | 02-react-astro | 02-react-astro (CSS control) | 04-vanilla | 04-vanilla (CSS control) | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1056 (1080) | 400 (408) | 256 (264) | 452 (464) | 240 (248) | 404 (420) | 244 (252) | 244 (264) | 584 (600) | 552 (568) |
| cold FVP (ms) | 1220 (1241) | 365 (381) | 209 (222) | 584 (608) | 567 (585) | 367 (370) | 213 (219) | 212 (229) | 718 (734) | 661 (704) |
| cold interactive from TTFB (ms) | 1092 (1122) | 865 (880) | 740 (757) | 272 (295) | 263 (271) | 302 (306) | 295 (303) | 270 (273) | 574 (596) | 516 (554) |
| warm FVP (ms) | 579 (593) | 178 (192) | 173 (182) | 501 (514) | 489 (498) | 324 (331) | 181 (204) | 185 (210) | 335 (343) | 333 (346) |
| cold load (KiB) | 74.4 | 80.6 (80.6) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.4 (15.4) | 31.8 | 29.2 |
| valid action latency (ms) | 192 (194) | 193 (209) | 193 (209) | 176 (193) | 192 (194) | 209 (223) | 209 (210) | 193 (209) | 190 (192) | 187 (201) |
| update latency, intensive warm (ms) | 179 (195) | 179 (195) | 178 (195) | 178 (195) | 178 (194) | 179 (196) | 179 (196) | 178 (195) | 177 (194) | 185 (189) |
| INP (ms) | 24 (32) | 32 | 32 | 16 (24) | 16 | 32 (40) | 32 | 24 | 24 (32) | 24 (32) |

## Scenario A — local (timing series)

NOT MEASURED.

## Scenario A — bytes (bytes-only series)

| Metric | 01-react-spa | 02-react-astro | 02-react-astro (CSS control) | 04-vanilla | 04-vanilla (CSS control) | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cold load (KiB) | 74.4 | 80.6 (80.6) | 78.8 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.4 (15.4) | 31.8 | 29.2 |
| warm load (KiB) | 3.6 | 4.7 (4.7) | 6.2 (6.2) | 6.2 | 5.0 | 6.1 (6.1) | 6.3 (6.3) | 3.6 (3.6) | 2.9 | 2.8 |
| typical session (KiB) | 76.7 | 83.0 (83.0) | 81.2 (81.2) | 13.8 | 10.7 | 30.5 (30.5) | 27.7 (27.7) | 18.9 (18.9) | 35.3 | 32.6 |
| bytes per update, warm (B) | 1177 | 1177 | 1177 | 1177 | 1177 | 1871 (1872) | 1869 (1873) | 1174 | 1174 | 1174 |
| bytes per update, cold (B) | 1177 | 1177 | 1177 | 1177 | 1177 | 1869 (1872) | 1869 | 1174 | 1174 | 1174 |
| transfer response on the wire (B, HAR) | 363 | 363 | 363 | 363 | 363 | 961 (964) | 959 (960) | 365 | 365 | 365 |

## D-mini — 4G + CPU ×4 (timing series)

| Metric | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|
| cold FCP (ms) | 436 (440) | 264 (292) | 264 (284) | 664 (696) | 752 (788) |
| cold FVP (ms) | 368 (383) | 215 (236) | 215 (234) | 783 (799) | 668 (696) |
| cold interactive from TTFB (ms) | 315 (323) | 301 (313) | 286 (293) | 643 (654) | 522 (558) |
| warm FVP (ms) | 330 (344) | 180 (202) | 182 (209) | 340 (362) | 334 (346) |
| cold load (KiB) | 26.4 (26.4) | 21.9 (21.9) | 17.9 (17.9) | 34.1 (34.1) | 31.4 (31.4) |
| valid action latency (ms) | 193 (195) | 193 (195) | 193 (195) | 189 (191) | 183 (185) |
| update latency, intensive warm (ms) | 162 (179) | 162 (179) | 178 (194) | 185 (191) | 183 (187) |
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
| cold FCP (ms) | 284 (300) | 264 (288) | 252 (260) |
| cold FVP (ms) | 213 (216) | 210 (234) | 212 (216) |
| cold interactive from TTFB (ms) | 325 (328) | 287 (293) | 294 (296) |
| warm FVP (ms) | 185 (210) | 185 (210) | 181 (209) |
| cold load (KiB) | 24.6 (24.6) | 18.6 (18.6) | 20.0 (20.0) |
| warm load (KiB) | 4.8 (4.8) | 4.6 (4.6) | 4.3 (4.3) |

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
| 03 DOM agencies | search | 1666 | 1 | 3 |
| 03 DOM agencies | row action (toggle) | 1227 | 1 | 7 |
| 03 DOM cobranza | update the chart (2025) | 1620 | 1 | 6 |
| 03 DOM cobranza | update the chart (2026) | 1550 | 1 | 5 |
| 01-react-spa dashboard | refresh without change | 874 | 1 | 21 |
| 01-react-spa dashboard | refresh with change | 1491 | 1 | 19 |
| 01-react-spa transactions | change page | 2423 | 1 | 23 |
| 01-react-spa transactions | search | 1868 | 1 | 23 |
| 01-react-spa transactions | sort | 1930 | 1 | 22 |
| 02-react-astro dashboard | refresh without change | 874 | 1 | 19 |
| 02-react-astro dashboard | refresh with change | 1492 | 1 | 20 |
| 02-react-astro transactions | change page | 2423 | 1 | 23 |
| 02-react-astro transactions | search | 1868 | 1 | 22 |
| 02-react-astro transactions | sort | 1930 | 1 | 22 |
| 02-react-astro-css dashboard | refresh without change | 874 | 1 | 19 |
| 02-react-astro-css dashboard | refresh with change | 1491 | 1 | 19 |
| 02-react-astro-css transactions | change page | 2423 | 1 | 24 |
| 02-react-astro-css transactions | search | 1868 | 1 | 21 |
| 02-react-astro-css transactions | sort | 1930 | 1 | 22 |
| 04-vanilla dashboard | refresh without change | 874 | 1 | 20 |
| 04-vanilla dashboard | refresh with change | 1491 | 1 | 20 |
| 04-vanilla transactions | change page | 2423 | 1 | 23 |
| 04-vanilla transactions | search | 1868 | 1 | 22 |
| 04-vanilla transactions | sort | 1930 | 1 | 22 |
| 04-vanilla-css dashboard | refresh without change | 874 | 1 | 20 |
| 04-vanilla-css dashboard | refresh with change | 1491 | 1 | 20 |
| 04-vanilla-css transactions | change page | 2423 | 1 | 23 |
| 04-vanilla-css transactions | search | 1868 | 1 | 22 |
| 04-vanilla-css transactions | sort | 1930 | 1 | 22 |
| 05-htmx dashboard | refresh without change | 981 | 1 | 19 |
| 05-htmx dashboard | refresh with change | 1953 | 1 | 21 |
| 05-htmx transactions | change page | 2548 | 1 | 24 |
| 05-htmx transactions | search | 2102 | 1 | 21 |
| 05-htmx transactions | sort | 2153 | 1 | 23 |
| 05-htmx-css dashboard | refresh without change | 981 | 1 | 19 |
| 05-htmx-css dashboard | refresh with change | 1951 | 1 | 21 |
| 05-htmx-css transactions | change page | 2548 | 1 | 23 |
| 05-htmx-css transactions | search | 2102 | 1 | 22 |
| 05-htmx-css transactions | sort | 2153 | 1 | 21 |
| 03 DOM dashboard | refresh without change | 1042 | 1 | 17 |
| 03 DOM dashboard | refresh with change | 1280 | 1 | 18 |
| 03 DOM transactions | change page | 2358 | 1 | 24 |
| 03 DOM transactions | search | 1953 | 1 | 22 |
| 03 DOM transactions | sort | 2015 | 1 | 22 |

### 4G + CPU ×4 (round trip)

| View | Operation | Bytes (B) | Requests | Round trip (ms) |
|---|---|---:|---:|---:|
| 03 DOM guide | add a line | 1130 | 1 | 167 |
| 03 DOM guide | recalculate a line | 1113 | 1 | 171 |
| 03 DOM guide | remove a line | 1117 | 1 | 170 |
| 03 DOM guide | search agencies | 1052 | 1 | 164 |
| 03 DOM agencies | paginate | 1454 | 1 | 163 |
| 03 DOM agencies | search | 1666 | 1 | 165 |
| 03 DOM agencies | row action (toggle) | 1227 | 1 | 163 |
| 03 DOM cobranza | update the chart (2025) | 1620 | 1 | 164 |
| 03 DOM cobranza | update the chart (2026) | 1550 | 1 | 164 |
| 01-react-spa dashboard | refresh without change | 874 | 1 | 158 |
| 01-react-spa dashboard | refresh with change | 1440 | 1 | 157 |
| 01-react-spa transactions | change page | 2384 | 1 | 163 |
| 01-react-spa transactions | search | 1868 | 1 | 156 |
| 01-react-spa transactions | sort | 1930 | 1 | 156 |
| 02-react-astro dashboard | refresh without change | 874 | 1 | 156 |
| 02-react-astro dashboard | refresh with change | 1440 | 1 | 156 |
| 02-react-astro transactions | change page | 2384 | 1 | 163 |
| 02-react-astro transactions | search | 1868 | 1 | 156 |
| 02-react-astro transactions | sort | 1930 | 1 | 158 |
| 02-react-astro-css dashboard | refresh without change | 874 | 1 | 156 |
| 02-react-astro-css dashboard | refresh with change | 1441 | 1 | 156 |
| 02-react-astro-css transactions | change page | 2384 | 1 | 164 |
| 02-react-astro-css transactions | search | 1868 | 1 | 156 |
| 02-react-astro-css transactions | sort | 1930 | 1 | 157 |
| 04-vanilla dashboard | refresh without change | 874 | 1 | 157 |
| 04-vanilla dashboard | refresh with change | 1441 | 1 | 157 |
| 04-vanilla transactions | change page | 2384 | 1 | 163 |
| 04-vanilla transactions | search | 1868 | 1 | 155 |
| 04-vanilla transactions | sort | 1930 | 1 | 158 |
| 04-vanilla-css dashboard | refresh without change | 874 | 1 | 156 |
| 04-vanilla-css dashboard | refresh with change | 1441 | 1 | 155 |
| 04-vanilla-css transactions | change page | 2384 | 1 | 164 |
| 04-vanilla-css transactions | search | 1868 | 1 | 157 |
| 04-vanilla-css transactions | sort | 1930 | 1 | 155 |
| 05-htmx dashboard | refresh without change | 981 | 1 | 156 |
| 05-htmx dashboard | refresh with change | 1891 | 1 | 157 |
| 05-htmx transactions | change page | 2534 | 1 | 166 |
| 05-htmx transactions | search | 2102 | 1 | 154 |
| 05-htmx transactions | sort | 2153 | 1 | 156 |
| 05-htmx-css dashboard | refresh without change | 981 | 1 | 157 |
| 05-htmx-css dashboard | refresh with change | 1890 | 1 | 156 |
| 05-htmx-css transactions | change page | 2534 | 1 | 166 |
| 05-htmx-css transactions | search | 2102 | 1 | 157 |
| 05-htmx-css transactions | sort | 2153 | 1 | 156 |
| 03 DOM dashboard | refresh without change | 1042 | 1 | 169 |
| 03 DOM dashboard | refresh with change | 1281 | 1 | 169 |
| 03 DOM transactions | change page | 2341 | 1 | 173 |
| 03 DOM transactions | search | 1953 | 1 | 165 |
| 03 DOM transactions | sort | 2015 | 1 | 167 |

## H-INFO-MIN — bytes per session after n updates (bytes-only series, informative)

| Target | start | B(1) | B(5) | B(20) | B(100) |
|---|---|---:|---:|---:|---:|
| 01-react-spa | cold | 77332 | 82036 | 99687 | 193848 |
| 01-react-spa | warm | 4831 | 9535 | 27186 | 121347 |
| 02-react-astro | cold | 83747 | 88451 | 106102 | 200263 |
| 02-react-astro | warm | 5959 | 10663 | 28314 | 122475 |
| 02-react-astro (CSS control) | cold | 81919 | 86623 | 104274 | 198435 |
| 02-react-astro (CSS control) | warm | 7483 | 12187 | 29838 | 123999 |
| 04-vanilla | cold | 12983 | 17687 | 35338 | 129499 |
| 04-vanilla | warm | 7545 | 12249 | 29900 | 124061 |
| 04-vanilla (CSS control) | cold | 9785 | 14489 | 32140 | 126301 |
| 04-vanilla (CSS control) | warm | 6331 | 11035 | 28686 | 122847 |
| 05-htmx | cold | 26782 | 34241 | 62270 | 211831 |
| 05-htmx | warm | 8152 | 15622 | 43667 | 193346 |
| 05-htmx (CSS control) | cold | 23959 | 31424 | 59454 | 209010 |
| 05-htmx (CSS control) | warm | 8308 | 15774 | 43811 | 193379 |
| 03 DOM | cold | 16966 | 21654 | 39256 | 133178 |
| 03 DOM | warm | 4885 | 9573 | 27175 | 121097 |
| 03 Visual | cold | 33751 | 38439 | 56041 | 149963 |
| 03 Visual | warm | 4108 | 8796 | 26398 | 120320 |
| 03 Pure | cold | 31063 | 35751 | 53353 | 147275 |
| 03 Pure | warm | 4059 | 8747 | 26349 | 120271 |
| 05-htmx (D-mini) | cold | 28651 | 35147 | 59492 | 189526 |
| 05-htmx (D-mini) | warm | 9629 | 16125 | 40470 | 170504 |
| 05-htmx (CSS control) (D-mini) | cold | 24099 | 30595 | 54940 | 184974 |
| 05-htmx (CSS control) (D-mini) | warm | 8455 | 14951 | 39296 | 169330 |
| 03 DOM (D-mini) | cold | 19606 | 24553 | 43119 | 142322 |
| 03 DOM (D-mini) | warm | 5323 | 10278 | 28842 | 128038 |
| 03 Visual (D-mini) | cold | 36113 | 41057 | 59626 | 158828 |
| 03 Visual (D-mini) | warm | 4594 | 9549 | 28113 | 127309 |
| 03 Pure (D-mini) | cold | 33425 | 38366 | 56935 | 156140 |
| 03 Pure (D-mini) | warm | 4544 | 9499 | 28063 | 127259 |

## Measured criteria (ADR-029 §4)

| Criterion | Numbers | Verdict |
|---|---|---|
| H-BOOT-ARCH | cold FVP 4G: Luxel DOM 212 ms; controls 02-react-astro (CSS control) 209, 05-htmx (CSS control) 213, 04-vanilla (CSS control) 567 ms; best 02-react-astro (CSS control); ratio 1.02 | PARTIALLY VERIFIED |
| (CSS share) | originals: 02-react-astro 365 → control 209 ms; 05-htmx 367 → control 213 ms; 04-vanilla 584 → control 567 ms | informative |
| Regression H-BOOT v3 | cold FVP 4G: Luxel 212 ms, Astro 365 ms, ratio 0.58 | HOLDS |
| Regression H-INTERACTIVE v2 | cold interactive from TTFB 4G: Luxel 270 ms, Astro 865 ms | VERIFIED |
| Regression H-WIRE-A | warm bytes per update: Luxel 1174 B; 01 1177, 02 1177, 04 1177; HTMX 1871 B | VERIFIED |
| Regression H-WIRE-D | warm bytes per update: d̄ 1240 B, f̄ 1625 B | VERIFIED |
| H-MODULE-BUDGETS (Scenario A downloads) | NOT MEASURED; inline scripts NOT MEASURED | NOT MEASURED |

## Critical path of a cold first paint (4G + CPU ×4)

NOT MEASURED.

## Server cost per page view (informative)

NOT MEASURED.

## Scenario A, data latency 0 ms — 4G + CPU ×4

| Metric | 01-react-spa | 02-react-astro | 02-react-astro (CSS control) | 04-vanilla | 04-vanilla (CSS control) | 05-htmx | 05-htmx (CSS control) | 03 DOM |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1056 (1080) | 400 (408) | 256 (264) | 452 (464) | 240 (248) | 404 (420) | 244 (252) | 244 (264) |
| cold FVP (ms) | 1220 (1241) | 365 (381) | 209 (222) | 584 (608) | 567 (585) | 367 (370) | 213 (219) | 212 (229) |
| cold interactive from TTFB (ms) | 1092 (1122) | 865 (880) | 740 (757) | 272 (295) | 263 (271) | 302 (306) | 295 (303) | 270 (273) |
| cold CLS | 0.0203 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 579 (593) | 178 (192) | 173 (182) | 501 (514) | 489 (498) | 324 (331) | 181 (204) | 185 (210) |
| cold load (KiB) | 74.4 | 80.6 (80.6) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.4 (15.4) |

## Scenario B (dashboard), data latency 0 ms — 4G + CPU ×4

| Metric | 01-react-spa dashboard | 02-react-astro dashboard | 02-react-astro-css dashboard | 04-vanilla dashboard | 04-vanilla-css dashboard | 05-htmx dashboard | 05-htmx-css dashboard | 03 DOM dashboard |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1056 (1076) | 372 (376) | 268 (288) | 404 (412) | 228 (232) | 428 (436) | 256 (272) | 260 (284) |
| cold FVP (ms) | 1217 (1233) | 370 (373) | 213 (218) | 603 (619) | 584 (589) | 375 (388) | 212 (218) | 214 (220) |
| cold interactive from TTFB (ms) | 1102 (1120) | 853 (868) | 721 (733) | 296 (305) | 268 (281) | 316 (318) | 296 (304) | 294 (298) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 580 (589) | 177 (202) | 179 (203) | 500 (510) | 491 (504) | 330 (343) | 181 (202) | 184 (209) |
| cold load (KiB) | 74.6 (74.6) | 81.0 (81.1) | 78.3 (78.4) | 13.2 (13.2) | 7.8 (7.8) | 26.9 (27.0) | 21.7 (21.8) | 20.1 (20.2) |

## Scenario C (/transactions), data latency 0 ms — 4G + CPU ×4

| Metric | 01-react-spa transactions | 02-react-astro transactions | 02-react-astro-css transactions | 04-vanilla transactions | 04-vanilla-css transactions | 05-htmx transactions | 05-htmx-css transactions | 03 DOM transactions |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1080 (1100) | 376 (380) | 304 (316) | 412 (420) | 240 (252) | 452 (460) | 296 (308) | 300 (320) |
| cold FVP (ms) | 1248 (1276) | 373 (384) | 212 (223) | 625 (635) | 588 (598) | 381 (387) | 218 (245) | 224 (249) |
| cold interactive from TTFB (ms) | 1133 (1167) | 862 (889) | 725 (737) | 308 (315) | 269 (279) | 318 (320) | 301 (311) | 332 (337) |
| cold CLS | 0.0002 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 604 (622) | 179 (206) | 194 (211) | 518 (525) | 501 (513) | 335 (346) | 180 (224) | 185 (228) |
| cold load (KiB) | 75.4 (75.5) | 82.8 (82.9) | 80.2 (80.4) | 14.3 (14.4) | 9.0 (9.1) | 27.8 (27.9) | 22.8 (22.9) | 25.5 (25.5) |

## Sprint 7 views, data latency 0 ms — 4G + CPU ×4

| Metric | 03 DOM guide | 03 DOM agencies | 03 DOM cobranza |
|---|---:|---:|---:|
| cold FCP (ms) | 284 (300) | 264 (288) | 252 (260) |
| cold FVP (ms) | 213 (216) | 210 (234) | 212 (216) |
| cold interactive from TTFB (ms) | 325 (328) | 287 (293) | 294 (296) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 185 (210) | 185 (210) | 181 (209) |
| cold load (KiB) | 24.6 (24.6) | 18.6 (18.6) | 20.0 (20.0) |

## Scenario A, data latency 30 ms — 4G + CPU ×4

| Metric | 01-react-spa @30ms | 02-react-astro @30ms | 02-react-astro-css @30ms | 04-vanilla @30ms | 04-vanilla-css @30ms | 05-htmx @30ms | 05-htmx-css @30ms | 03 DOM @30ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1064 (1084) | 464 (468) | 276 (284) | 404 (460) | 256 (264) | 448 (456) | 260 (280) | 296 (316) |
| cold FVP (ms) | 1277 (1296) | 437 (443) | 230 (240) | 635 (650) | 643 (650) | 402 (411) | 228 (241) | 265 (277) |
| cold interactive from TTFB (ms) | 1129 (1159) | 865 (889) | 726 (739) | 276 (284) | 271 (276) | 277 (282) | 295 (313) | 265 (271) |
| cold CLS | 0.0203 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 633 (650) | 239 (262) | 221 (228) | 551 (556) | 542 (548) | 373 (382) | 198 (216) | 233 (240) |
| cold load (KiB) | 74.4 | 80.7 (80.7) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.4 (15.4) |

## Scenario B (dashboard), data latency 30 ms — 4G + CPU ×4

| Metric | 01-react-spa dashboard @30ms | 02-react-astro dashboard @30ms | 02-react-astro-css dashboard @30ms | 04-vanilla dashboard @30ms | 04-vanilla-css dashboard @30ms | 05-htmx dashboard @30ms | 05-htmx-css dashboard @30ms | 03 DOM dashboard @30ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1068 (1084) | 476 (484) | 244 (248) | 392 (448) | 244 (248) | 484 (488) | 280 (284) | 348 (368) |
| cold FVP (ms) | 1301 (1325) | 475 (481) | 254 (259) | 659 (669) | 669 (681) | 427 (433) | 234 (246) | 299 (313) |
| cold interactive from TTFB (ms) | 1168 (1195) | 865 (885) | 734 (742) | 267 (272) | 269 (275) | 279 (286) | 326 (330) | 269 (278) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 647 (664) | 269 (287) | 227 (251) | 567 (576) | 560 (565) | 399 (405) | 216 (222) | 260 (282) |
| cold load (KiB) | 74.7 | 81.1 | 78.4 | 13.2 | 7.8 | 27.0 | 21.8 | 20.2 (20.2) |

## Scenario C (/transactions), data latency 30 ms — 4G + CPU ×4

| Metric | 01-react-spa transactions @30ms | 02-react-astro transactions @30ms | 02-react-astro-css transactions @30ms | 04-vanilla transactions @30ms | 04-vanilla-css transactions @30ms | 05-htmx transactions @30ms | 05-htmx-css transactions @30ms | 03 DOM transactions @30ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1092 (1116) | 480 (488) | 244 (252) | 400 (412) | 260 (276) | 492 (504) | 312 (332) | 384 (400) |
| cold FVP (ms) | 1313 (1341) | 483 (498) | 261 (266) | 670 (680) | 669 (680) | 417 (429) | 225 (243) | 311 (330) |
| cold interactive from TTFB (ms) | 1189 (1217) | 874 (917) | 778 (799) | 280 (284) | 272 (276) | 281 (286) | 332 (337) | 285 (295) |
| cold CLS | 0.0002 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 676 (693) | 286 (310) | 251 (264) | 587 (615) | 572 (578) | 407 (415) | 216 (237) | 268 (297) |
| cold load (KiB) | 75.5 | 83.0 | 80.4 | 14.4 | 9.1 | 27.9 | 22.9 | 25.6 (25.6) |

## Sprint 7 views, data latency 30 ms — 4G + CPU ×4

| Metric | 03 DOM guide @30ms | 03 DOM agencies @30ms |
|---|---:|---:|
| cold FCP (ms) | 356 (368) | 316 (332) |
| cold FVP (ms) | 284 (314) | 271 (286) |
| cold interactive from TTFB (ms) | 278 (284) | 267 (319) |
| cold CLS | 0.0000 | 0.0000 |
| warm FVP (ms) | 241 (264) | 240 (264) |
| cold load (KiB) | 24.6 (24.6) | 18.6 (18.6) |

## Scenario A, data latency 100 ms — 4G + CPU ×4

| Metric | 01-react-spa @100ms | 02-react-astro @100ms | 02-react-astro-css @100ms | 04-vanilla @100ms | 04-vanilla-css @100ms | 05-htmx @100ms | 05-htmx-css @100ms | 03 DOM @100ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1056 (1072) | 536 (540) | 328 (332) | 400 (452) | 252 (260) | 516 (524) | 308 (312) | 368 (384) |
| cold FVP (ms) | 1336 (1353) | 506 (515) | 291 (304) | 710 (722) | 711 (719) | 477 (481) | 278 (285) | 330 (341) |
| cold interactive from TTFB (ms) | 1189 (1211) | 859 (870) | 780 (794) | 274 (283) | 269 (276) | 279 (282) | 366 (372) | 263 (269) |
| cold CLS | 0.0203 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 705 (712) | 309 (321) | 273 (280) | 617 (626) | 612 (619) | 449 (458) | 258 (268) | 300 (328) |
| cold load (KiB) | 74.4 | 80.7 (80.7) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.4 (15.4) |

## Scenario B (dashboard), data latency 100 ms — 4G + CPU ×4

| Metric | 01-react-spa dashboard @100ms | 02-react-astro dashboard @100ms | 02-react-astro-css dashboard @100ms | 04-vanilla dashboard @100ms | 04-vanilla-css dashboard @100ms | 05-htmx dashboard @100ms | 05-htmx-css dashboard @100ms | 03 DOM dashboard @100ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1068 (1084) | 544 (556) | 244 (256) | 392 (452) | 240 (248) | 552 (564) | 348 (356) | 420 (436) |
| cold FVP (ms) | 1371 (1390) | 543 (552) | 327 (336) | 730 (743) | 740 (752) | 497 (507) | 300 (310) | 373 (392) |
| cold interactive from TTFB (ms) | 1240 (1257) | 862 (881) | 803 (816) | 266 (275) | 270 (278) | 281 (292) | 396 (402) | 269 (290) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 720 (737) | 337 (348) | 296 (301) | 634 (650) | 629 (637) | 468 (475) | 277 (285) | 327 (335) |
| cold load (KiB) | 74.7 | 81.1 | 78.4 | 13.2 | 7.8 | 27.0 | 21.8 | 20.2 (20.2) |

## Scenario C (/transactions), data latency 100 ms — 4G + CPU ×4

| Metric | 01-react-spa transactions @100ms | 02-react-astro transactions @100ms | 02-react-astro-css transactions @100ms | 04-vanilla transactions @100ms | 04-vanilla-css transactions @100ms | 05-htmx transactions @100ms | 05-htmx-css transactions @100ms | 03 DOM transactions @100ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1084 (1104) | 552 (568) | 244 (252) | 408 (468) | 260 (276) | 564 (588) | 368 (380) | 452 (472) |
| cold FVP (ms) | 1379 (1403) | 556 (565) | 332 (343) | 739 (750) | 738 (746) | 494 (500) | 300 (311) | 378 (401) |
| cold interactive from TTFB (ms) | 1256 (1281) | 870 (894) | 851 (877) | 278 (287) | 270 (278) | 283 (295) | 396 (401) | 285 (294) |
| cold CLS | 0.0002 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 741 (760) | 357 (372) | 312 (320) | 650 (677) | 643 (668) | 478 (485) | 287 (294) | 340 (372) |
| cold load (KiB) | 75.5 | 83.0 | 80.4 | 14.4 | 9.1 | 27.9 | 22.9 | 25.6 (25.6) |

## Sprint 7 views, data latency 100 ms — 4G + CPU ×4

| Metric | 03 DOM guide @100ms | 03 DOM agencies @100ms |
|---|---:|---:|
| cold FCP (ms) | 424 (440) | 392 (408) |
| cold FVP (ms) | 352 (392) | 341 (358) |
| cold interactive from TTFB (ms) | 277 (280) | 268 (274) |
| cold CLS | 0.0000 | 0.0000 |
| warm FVP (ms) | 311 (338) | 310 (335) |
| cold load (KiB) | 24.6 (24.6) | 18.6 (18.6) |

## Scenarios B and C — bytes per operation (request + response, wire; bytes-only series) and round trip (4G)

| dashboard | refresh without change (B) | refresh with change (B) | refresh without change 4G (ms) | refresh with change 4G (ms) |
|---|---:|---:|---:|---:|
| 01-react-spa | 874 | 1491 | 158 | 157 |
| 02-react-astro | 874 | 1492 | 156 | 156 |
| 02-react-astro (CSS control) | 874 | 1491 | 156 | 156 |
| 04-vanilla | 874 | 1491 | 157 | 157 |
| 04-vanilla (CSS control) | 874 | 1491 | 156 | 155 |
| 05-htmx | 981 | 1953 | 156 | 157 |
| 05-htmx (CSS control) | 981 | 1951 | 157 | 156 |
| 03 DOM | 1042 | 1280 | 169 | 169 |

| transactions | change page (B) | search (B) | sort (B) | change page 4G (ms) | search 4G (ms) | sort 4G (ms) |
|---|---:|---:|---:|---:|---:|---:|
| 01-react-spa | 2423 | 1868 | 1930 | 163 | 156 | 156 |
| 02-react-astro | 2423 | 1868 | 1930 | 163 | 156 | 158 |
| 02-react-astro (CSS control) | 2423 | 1868 | 1930 | 164 | 156 | 157 |
| 04-vanilla | 2423 | 1868 | 1930 | 163 | 155 | 158 |
| 04-vanilla (CSS control) | 2423 | 1868 | 1930 | 164 | 157 | 155 |
| 05-htmx | 2548 | 2102 | 2153 | 166 | 154 | 156 |
| 05-htmx (CSS control) | 2548 | 2102 | 2153 | 166 | 157 | 156 |
| 03 DOM | 2358 | 1953 | 2015 | 173 | 165 | 167 |

## Sprint 8 criteria — measured numbers (ADR-036)

| Criterion | Numbers | Verdict from these numbers |
|---|---|---|
| H-STREAM | 30 ms: Luxel 265 ms vs best control 05-htmx (CSS control) (02-react-astro (CSS control) 230, 05-htmx (CSS control) 228, 04-vanilla (CSS control) 643), ratio 1.16; 100 ms: Luxel 330 ms vs best 05-htmx (CSS control) (02-react-astro (CSS control) 291, 05-htmx (CSS control) 278, 04-vanilla (CSS control) 711), ratio 1.19 | REFUTED |
| H-CSS-CRITICAL | cold FVP: guide 213, agencies 210, cobranza 212 ms; ratios 1.01 / 0.99; CLS p95 max 0.0000 | VERIFIED |
| H-DASH (bytes) | with a change: Luxel 1280 B vs best 01-react-spa 1491 B, ratio 0.86; without a change: 01-react-spa 874, 02-react-astro 874, 02-react-astro (CSS control) 874, 04-vanilla 874, 04-vanilla (CSS control) 874, 05-htmx 981, 05-htmx (CSS control) 981, 03 DOM 1042 B | VERIFIED |
| H-TRANSACTIONS | change page: Luxel 2358 B vs 01-react-spa 2423 B (0.97); search: Luxel 1953 B vs 01-react-spa 1868 B (1.05); sort: Luxel 2015 B vs 01-react-spa 1930 B (1.04); cold FVP @30 ms: Luxel 311 ms vs 05-htmx (CSS control) (1.38) | REFUTED |
| H-INTERACTIVE-B-C | dashboard: Luxel 294 ms vs Astro control 721 ms (0.41); transactions: 332 vs 725 ms (0.46) | VERIFIED |

## Bytes per operation on the wire behind Caddy (TLS), HTTP/2 vs HTTP/1.1 (informative)

| Operation | 01-react-spa h2 | 01-react-spa h1 | 02-react-astro (CSS control) h2 | 02-react-astro (CSS control) h1 | 04-vanilla (CSS control) h2 | 04-vanilla (CSS control) h1 | 05-htmx (CSS control) h2 | 05-htmx (CSS control) h1 | 03 DOM h2 | 03 DOM h1 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A: a valid transfer | 428 | 1202 | 501 | 1202 | 428 | 1202 | 1165 | 1936 | 477 | 1193 |
| A2: a valid transfer | 360 | 1206 | 338 | 1206 | 337 | 1206 | 967 | 1944 | 362 | 1202 |
| B: refresh without change | 166 | 889 | 166 | 889 | 166 | 889 | 166 | 998 | 233 | 1055 |
| B: refresh with change | 727 | 1496 | 729 | 1497 | 728 | 1496 | 1089 | 1944 | 503 | 1289 |
| C: change page | 1668 | 2442 | 1753 | 2443 | 1668 | 2443 | 1846 | 2585 | 1614 | 2353 |
| C: search | 1112 | 1927 | 1197 | 1927 | 1112 | 1927 | 1394 | 2163 | 1187 | 1966 |
| C: sort | 1143 | 1957 | 1228 | 1957 | 1143 | 1957 | 1425 | 2193 | 1288 | 2045 |
| C2: change page | 1549 | 2384 | 1570 | 2384 | 1558 | 2384 | 1652 | 2535 | 1452 | 2321 |
| C2: search | 1546 | 2384 | 1569 | 2384 | 1546 | 2384 | 1646 | 2560 | 1440 | 2300 |
| C2: sort | 1256 | 2093 | 1279 | 2093 | 1256 | 2093 | 1418 | 2331 | 1294 | 2155 |
| guide: add a line | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 429 | 1143 |
| guide: recalculate a line | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 400 | 1114 |
| agencies: paginate | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 707 | 1464 |
| cobranza: update the chart | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 919 | 1633 |

## Server cost with 50 concurrent clients: cluster (3 nodes) and one node, behind Caddy (informative)

NOT MEASURED.

## First-paint diagnosis, replay ablation from a fresh tab (the bench’s cold load) (informative)

NOT MEASURED.

## First-paint diagnosis, replay ablation from another site’s page (informative)

NOT MEASURED.

