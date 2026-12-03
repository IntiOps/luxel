# Sprint 8 — measured results (the benchmark machine)

Derived by `examples/bench/sprint8-summary.mjs` from the JSON files in this directory. p50, with p95 in parentheses. Do not edit by hand.

## Scenario A — 4G + CPU ×4 (timing series)

| Metric | 01-react-spa | 02-react-astro | 02-react-astro (CSS control) | 04-vanilla | 04-vanilla (CSS control) | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1052 (1064) | 396 (400) | 252 (260) | 400 (452) | 240 (248) | 404 (416) | 244 | 248 (260) | 596 (600) | 560 (568) |
| cold FVP (ms) | 1215 (1240) | 366 (378) | 210 (215) | 596 (598) | 581 (584) | 365 (370) | 201 (213) | 213 (215) | 732 (734) | 709 (716) |
| cold interactive from TTFB (ms) | 1083 (1113) | 863 (867) | 736 (747) | 284 (290) | 267 (270) | 301 (302) | 294 (295) | 278 (284) | 588 (594) | 560 (568) |
| warm FVP (ms) | 582 (595) | 185 (193) | 179 (183) | 509 (511) | 497 (516) | 321 (330) | 187 (195) | 185 (206) | 330 (343) | 340 (342) |
| cold load (KiB) | 74.4 | 80.6 (80.6) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.4 | 31.8 | 29.2 |
| valid action latency (ms) | 191 (193) | 193 (210) | 194 | 193 (194) | 193 (194) | 193 (211) | 210 (211) | 193 | 190 (192) | 186 (187) |
| update latency, intensive warm (ms) | 179 (195) | 178 (195) | 178 (195) | 178 (195) | 178 (195) | 179 (196) | 179 (196) | 178 (194) | 177 (193) | 186 (189) |
| INP (ms) | 24 | 24 (32) | 32 | 16 (24) | 16 | 32 | 32 (40) | 24 | 24 (32) | 24 |

## Scenario A — local (timing series)

NOT MEASURED.

## Scenario A — bytes (bytes-only series)

| Metric | 01-react-spa | 02-react-astro | 02-react-astro (CSS control) | 04-vanilla | 04-vanilla (CSS control) | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cold load (KiB) | 74.4 | 80.6 (80.6) | 78.8 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.4 (15.4) | 31.8 | 29.2 |
| warm load (KiB) | 3.6 | 4.7 (4.7) | 6.2 (6.2) | 6.2 | 5.0 | 6.1 | 6.3 (6.3) | 3.6 (3.6) | 2.8 | 2.8 |
| typical session (KiB) | 76.7 | 83.0 (83.0) | 81.2 (81.2) | 13.9 | 10.7 | 30.5 (30.5) | 27.7 (27.7) | 18.9 (18.9) | 35.3 | 32.7 |
| bytes per update, warm (B) | 1177 | 1177 | 1177 | 1177 | 1177 | 1871 (1872) | 1870 (1871) | 1183 | 1183 | 1183 |
| bytes per update, cold (B) | 1177 | 1177 | 1177 | 1177 | 1177 | 1871 | 1870 (1871) | 1183 | 1183 | 1183 |
| transfer response on the wire (B, HAR) | 363 | 363 | 363 | 363 | 363 | 959 (962) | 960 (961) | 365 | 365 | 365 |

## D-mini — 4G + CPU ×4 (timing series)

| Metric | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|
| cold FCP (ms) | 440 (460) | 268 (276) | 272 (288) | 664 (672) | 804 (820) |
| cold FVP (ms) | 371 (400) | 212 (216) | 215 (217) | 794 (800) | 715 (726) |
| cold interactive from TTFB (ms) | 315 (340) | 301 (307) | 293 (296) | 646 (655) | 573 (587) |
| warm FVP (ms) | 332 (338) | 178 (202) | 176 (186) | 344 (362) | 341 (359) |
| cold load (KiB) | 26.4 (26.4) | 21.9 (21.9) | 18.0 (18.0) | 34.1 (34.1) | 31.5 (31.5) |
| valid action latency (ms) | 193 (194) | 178 (193) | 194 (195) | 174 (191) | 181 (185) |
| update latency, intensive warm (ms) | 162 (179) | 162 (179) | 178 (195) | 185 (191) | 182 (186) |
| INP (ms) | 32 | 32 | 24 | 24 (32) | 24 |

## D-mini — local (timing series)

NOT MEASURED.

## D-mini — bytes (bytes-only series)

| Metric | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|
| cold load (KiB) | 26.4 (26.4) | 21.9 (21.9) | 18.0 (18.0) | 34.1 (34.1) | 31.5 (31.5) |
| warm load (KiB) | 7.8 (7.8) | 6.7 (6.7) | 4.0 (4.0) | 3.2 (3.3) | 3.2 (3.2) |
| typical session (KiB) | 34.2 (34.3) | 29.8 (29.8) | 24.0 (24.0) | 40.1 (40.2) | 37.5 (37.5) |
| bytes per update, warm (B) | 1625 (1627) | 1625 (1627) | 1249 (1251) | 1249 (1251) | 1249 (1251) |
| bytes per update, cold (B) | 1625 (1627) | 1625 (1627) | 1249 (1250) | 1249 (1250) | 1249 (1250) |
| transfer response on the wire (B, HAR) | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED |

## Sprint 7 views (Aegis DOM) — 4G + CPU ×4 (timing series)

| Metric | 03 DOM guide | 03 DOM agencies | 03 DOM cobranza |
|---|---:|---:|---:|
| cold FCP (ms) | 284 (296) | 264 (292) | 248 (260) |
| cold FVP (ms) | 211 (227) | 216 (220) | 210 (227) |
| cold interactive from TTFB (ms) | 332 (335) | 295 (301) | 301 (306) |
| warm FVP (ms) | 190 (206) | 194 (214) | 185 (202) |
| cold load (KiB) | 24.6 (24.6) | 18.6 (18.6) | 20.0 (20.0) |
| warm load (KiB) | 4.8 (4.8) | 4.6 | 4.3 (4.3) |

## Sprint 7 views (Aegis DOM) — local (timing series)

NOT MEASURED.

## Sprint 7 views — bytes per operation (request + response, wire) and event round trip

### bytes-only (bytes)

| View | Operation | Bytes (B) | Requests | Round trip (ms) |
|---|---|---:|---:|---:|
| 03 DOM guide | add a line | 1164 | 1 | 4 |
| 03 DOM guide | recalculate a line | 1147 | 1 | 4 |
| 03 DOM guide | remove a line | 1151 | 1 | 3 |
| 03 DOM guide | search agencies | 1086 | 1 | 3 |
| 03 DOM agencies | paginate | 1488 | 1 | 4 |
| 03 DOM agencies | search | 1700 | 1 | 3 |
| 03 DOM agencies | row action (toggle) | 1236 | 1 | 5 |
| 03 DOM cobranza | update the chart (2025) | 1654 | 1 | 5 |
| 03 DOM cobranza | update the chart (2026) | 1584 | 1 | 5 |
| 01-react-spa dashboard | refresh without change | 874 | 1 | 19 |
| 01-react-spa dashboard | refresh with change | 1491 | 1 | 21 |
| 01-react-spa transactions | change page | 2423 | 1 | 23 |
| 01-react-spa transactions | search | 1868 | 1 | 24 |
| 01-react-spa transactions | sort | 1930 | 1 | 22 |
| 02-react-astro dashboard | refresh without change | 874 | 1 | 19 |
| 02-react-astro dashboard | refresh with change | 1490 | 1 | 21 |
| 02-react-astro transactions | change page | 2423 | 1 | 24 |
| 02-react-astro transactions | search | 1868 | 1 | 22 |
| 02-react-astro transactions | sort | 1930 | 1 | 21 |
| 02-react-astro-css dashboard | refresh without change | 874 | 1 | 19 |
| 02-react-astro-css dashboard | refresh with change | 1490 | 1 | 20 |
| 02-react-astro-css transactions | change page | 2423 | 1 | 25 |
| 02-react-astro-css transactions | search | 1868 | 1 | 22 |
| 02-react-astro-css transactions | sort | 1930 | 1 | 22 |
| 04-vanilla dashboard | refresh without change | 874 | 1 | 19 |
| 04-vanilla dashboard | refresh with change | 1493 | 1 | 20 |
| 04-vanilla transactions | change page | 2423 | 1 | 23 |
| 04-vanilla transactions | search | 1868 | 1 | 23 |
| 04-vanilla transactions | sort | 1930 | 1 | 21 |
| 04-vanilla-css dashboard | refresh without change | 874 | 1 | 19 |
| 04-vanilla-css dashboard | refresh with change | 1491 | 1 | 20 |
| 04-vanilla-css transactions | change page | 2423 | 1 | 23 |
| 04-vanilla-css transactions | search | 1868 | 1 | 22 |
| 04-vanilla-css transactions | sort | 1930 | 1 | 21 |
| 05-htmx dashboard | refresh without change | 981 | 1 | 19 |
| 05-htmx dashboard | refresh with change | 1952 | 1 | 21 |
| 05-htmx transactions | change page | 2548 | 1 | 25 |
| 05-htmx transactions | search | 2102 | 1 | 22 |
| 05-htmx transactions | sort | 2153 | 1 | 21 |
| 05-htmx-css dashboard | refresh without change | 981 | 1 | 20 |
| 05-htmx-css dashboard | refresh with change | 1951 | 1 | 21 |
| 05-htmx-css transactions | change page | 2548 | 1 | 23 |
| 05-htmx-css transactions | search | 2102 | 1 | 23 |
| 05-htmx-css transactions | sort | 2153 | 1 | 22 |
| 03 DOM dashboard | refresh without change | 1076 | 1 | 18 |
| 03 DOM dashboard | refresh with change | 1314 | 1 | 18 |
| 03 DOM transactions | change page | 2392 | 1 | 25 |
| 03 DOM transactions | search | 1987 | 1 | 23 |
| 03 DOM transactions | sort | 2049 | 1 | 22 |

### 4G + CPU ×4 (round trip)

| View | Operation | Bytes (B) | Requests | Round trip (ms) |
|---|---|---:|---:|---:|
| 03 DOM guide | add a line | 1164 | 1 | 174 |
| 03 DOM guide | recalculate a line | 1147 | 1 | 167 |
| 03 DOM guide | remove a line | 1151 | 1 | 170 |
| 03 DOM guide | search agencies | 1086 | 1 | 170 |
| 03 DOM agencies | paginate | 1488 | 1 | 162 |
| 03 DOM agencies | search | 1700 | 1 | 166 |
| 03 DOM agencies | row action (toggle) | 1236 | 1 | 167 |
| 03 DOM cobranza | update the chart (2025) | 1654 | 1 | 162 |
| 03 DOM cobranza | update the chart (2026) | 1584 | 1 | 170 |
| 01-react-spa dashboard | refresh without change | 874 | 1 | 158 |
| 01-react-spa dashboard | refresh with change | 1460 | 1 | 157 |
| 01-react-spa transactions | change page | 2406 | 1 | 161 |
| 01-react-spa transactions | search | 1868 | 1 | 157 |
| 01-react-spa transactions | sort | 1930 | 1 | 156 |
| 02-react-astro dashboard | refresh without change | 874 | 1 | 156 |
| 02-react-astro dashboard | refresh with change | 1458 | 1 | 156 |
| 02-react-astro transactions | change page | 2406 | 1 | 163 |
| 02-react-astro transactions | search | 1868 | 1 | 156 |
| 02-react-astro transactions | sort | 1930 | 1 | 156 |
| 02-react-astro-css dashboard | refresh without change | 874 | 1 | 155 |
| 02-react-astro-css dashboard | refresh with change | 1459 | 1 | 160 |
| 02-react-astro-css transactions | change page | 2406 | 1 | 166 |
| 02-react-astro-css transactions | search | 1868 | 1 | 156 |
| 02-react-astro-css transactions | sort | 1930 | 1 | 158 |
| 04-vanilla dashboard | refresh without change | 874 | 1 | 156 |
| 04-vanilla dashboard | refresh with change | 1458 | 1 | 156 |
| 04-vanilla transactions | change page | 2406 | 1 | 166 |
| 04-vanilla transactions | search | 1868 | 1 | 156 |
| 04-vanilla transactions | sort | 1930 | 1 | 157 |
| 04-vanilla-css dashboard | refresh without change | 874 | 1 | 156 |
| 04-vanilla-css dashboard | refresh with change | 1458 | 1 | 160 |
| 04-vanilla-css transactions | change page | 2406 | 1 | 163 |
| 04-vanilla-css transactions | search | 1868 | 1 | 158 |
| 04-vanilla-css transactions | sort | 1930 | 1 | 156 |
| 05-htmx dashboard | refresh without change | 981 | 1 | 155 |
| 05-htmx dashboard | refresh with change | 1907 | 1 | 157 |
| 05-htmx transactions | change page | 2547 | 1 | 168 |
| 05-htmx transactions | search | 2102 | 1 | 155 |
| 05-htmx transactions | sort | 2153 | 1 | 154 |
| 05-htmx-css dashboard | refresh without change | 981 | 1 | 154 |
| 05-htmx-css dashboard | refresh with change | 1908 | 1 | 156 |
| 05-htmx-css transactions | change page | 2547 | 1 | 167 |
| 05-htmx-css transactions | search | 2102 | 1 | 155 |
| 05-htmx-css transactions | sort | 2153 | 1 | 156 |
| 03 DOM dashboard | refresh without change | 1076 | 1 | 161 |
| 03 DOM dashboard | refresh with change | 1314 | 1 | 161 |
| 03 DOM transactions | change page | 2389 | 1 | 175 |
| 03 DOM transactions | search | 1987 | 1 | 166 |
| 03 DOM transactions | sort | 2049 | 1 | 167 |

## H-INFO-MIN — bytes per session after n updates (bytes-only series, informative)

| Target | start | B(1) | B(5) | B(20) | B(100) |
|---|---|---:|---:|---:|---:|
| 01-react-spa | cold | 77358 | 82062 | 99713 | 193874 |
| 01-react-spa | warm | 4831 | 9535 | 27186 | 121347 |
| 02-react-astro | cold | 83752 | 88456 | 106107 | 200268 |
| 02-react-astro | warm | 5961 | 10665 | 28316 | 122477 |
| 02-react-astro (CSS control) | cold | 81919 | 86623 | 104274 | 198435 |
| 02-react-astro (CSS control) | warm | 7481 | 12185 | 29836 | 123997 |
| 04-vanilla | cold | 12992 | 17696 | 35347 | 129508 |
| 04-vanilla | warm | 7545 | 12249 | 29900 | 124061 |
| 04-vanilla (CSS control) | cold | 9785 | 14489 | 32140 | 126301 |
| 04-vanilla (CSS control) | warm | 6331 | 11035 | 28686 | 122847 |
| 05-htmx | cold | 26793 | 34268 | 62322 | 212039 |
| 05-htmx | warm | 8151 | 15626 | 43681 | 193360 |
| 05-htmx (CSS control) | cold | 23960 | 31423 | 59453 | 209062 |
| 05-htmx (CSS control) | warm | 8310 | 15775 | 43819 | 193441 |
| 03 DOM | cold | 16994 | 21718 | 39455 | 134097 |
| 03 DOM | warm | 4886 | 9610 | 27347 | 121989 |
| 03 Visual | cold | 33782 | 38506 | 56243 | 150885 |
| 03 Visual | warm | 4088 | 8812 | 26549 | 121191 |
| 03 Pure | cold | 31089 | 35813 | 53550 | 148192 |
| 03 Pure | warm | 4039 | 8763 | 26500 | 121142 |
| 05-htmx (D-mini) | cold | 28665 | 35161 | 59506 | 189540 |
| 05-htmx (D-mini) | warm | 9624 | 16120 | 40465 | 170499 |
| 05-htmx (CSS control) (D-mini) | cold | 24096 | 30592 | 54937 | 184972 |
| 05-htmx (CSS control) (D-mini) | warm | 8451 | 14947 | 39292 | 169326 |
| 03 DOM (D-mini) | cold | 19637 | 24620 | 43321 | 143246 |
| 03 DOM (D-mini) | warm | 5334 | 10325 | 29024 | 128940 |
| 03 Visual (D-mini) | cold | 36139 | 41124 | 59828 | 159745 |
| 03 Visual (D-mini) | warm | 4572 | 9563 | 28262 | 128178 |
| 03 Pure (D-mini) | cold | 33454 | 38436 | 57140 | 157060 |
| 03 Pure (D-mini) | warm | 4524 | 9515 | 28214 | 128130 |

## Measured criteria (ADR-029 §4)

| Criterion | Numbers | Verdict |
|---|---|---|
| H-BOOT-ARCH | cold FVP 4G: Aegis DOM 213 ms; controls 02-react-astro (CSS control) 210, 05-htmx (CSS control) 201, 04-vanilla (CSS control) 581 ms; best 05-htmx (CSS control); ratio 1.06 | PARTIALLY VERIFIED |
| (CSS share) | originals: 02-react-astro 366 → control 210 ms; 05-htmx 365 → control 201 ms; 04-vanilla 596 → control 581 ms | informative |
| Regression H-BOOT v3 | cold FVP 4G: Aegis 213 ms, Astro 366 ms, ratio 0.58 | HOLDS |
| Regression H-INTERACTIVE v2 | cold interactive from TTFB 4G: Aegis 278 ms, Astro 863 ms | VERIFIED |
| Regression H-WIRE-A | warm bytes per update: Aegis 1183 B; 01 1177, 02 1177, 04 1177; HTMX 1871 B | PARTIALLY VERIFIED |
| Regression H-WIRE-D | warm bytes per update: d̄ 1249 B, f̄ 1625 B | VERIFIED |
| H-MODULE-BUDGETS (Scenario A downloads) | NOT MEASURED; inline scripts NOT MEASURED | NOT MEASURED |

## Critical path of a cold first paint (4G + CPU ×4)

NOT MEASURED.

## Server cost per page view (informative)

NOT MEASURED.

## Scenario A, data latency 0 ms — 4G + CPU ×4

| Metric | 01-react-spa | 02-react-astro | 02-react-astro (CSS control) | 04-vanilla | 04-vanilla (CSS control) | 05-htmx | 05-htmx (CSS control) | 03 DOM |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1052 (1064) | 396 (400) | 252 (260) | 400 (452) | 240 (248) | 404 (416) | 244 | 248 (260) |
| cold FVP (ms) | 1215 (1240) | 366 (378) | 210 (215) | 596 (598) | 581 (584) | 365 (370) | 201 (213) | 213 (215) |
| cold interactive from TTFB (ms) | 1083 (1113) | 863 (867) | 736 (747) | 284 (290) | 267 (270) | 301 (302) | 294 (295) | 278 (284) |
| cold CLS | 0.0203 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 582 (595) | 185 (193) | 179 (183) | 509 (511) | 497 (516) | 321 (330) | 187 (195) | 185 (206) |
| cold load (KiB) | 74.4 | 80.6 (80.6) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.4 |

## Scenario B (dashboard), data latency 0 ms — 4G + CPU ×4

| Metric | 01-react-spa dashboard | 02-react-astro dashboard | 02-react-astro-css dashboard | 04-vanilla dashboard | 04-vanilla-css dashboard | 05-htmx dashboard | 05-htmx-css dashboard | 03 DOM dashboard |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1060 (1068) | 376 (388) | 272 (292) | 404 (408) | 228 | 432 (440) | 264 | 264 (280) |
| cold FVP (ms) | 1226 (1235) | 373 (385) | 212 (220) | 604 (615) | 577 (587) | 373 (385) | 214 (231) | 218 (225) |
| cold interactive from TTFB (ms) | 1110 (1120) | 852 (864) | 722 (724) | 298 (299) | 266 (277) | 315 (320) | 300 (306) | 301 (305) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 578 (585) | 197 (205) | 175 (200) | 499 (510) | 501 (502) | 336 (341) | 175 (207) | 179 (199) |
| cold load (KiB) | 74.7 (74.7) | 81.1 (81.1) | 78.4 (78.4) | 13.2 (13.3) | 7.8 (7.8) | 27.0 (27.0) | 21.8 (21.8) | 20.2 (20.2) |

## Scenario C (/transactions), data latency 0 ms — 4G + CPU ×4

| Metric | 01-react-spa transactions | 02-react-astro transactions | 02-react-astro-css transactions | 04-vanilla transactions | 04-vanilla-css transactions | 05-htmx transactions | 05-htmx-css transactions | 03 DOM transactions |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1080 (1096) | 372 (380) | 304 (312) | 412 (420) | 244 (256) | 452 (460) | 288 (308) | 300 (308) |
| cold FVP (ms) | 1243 (1268) | 375 (380) | 216 (221) | 623 (630) | 588 (603) | 379 (387) | 216 (225) | 220 (228) |
| cold interactive from TTFB (ms) | 1129 (1163) | 866 (873) | 731 (735) | 307 (311) | 271 (285) | 318 (319) | 304 (310) | 339 (349) |
| cold CLS | 0.0002 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 606 (615) | 188 (207) | 203 (209) | 526 (527) | 494 (506) | 336 (346) | 184 (192) | 184 (207) |
| cold load (KiB) | 75.5 (75.6) | 82.9 (82.9) | 80.3 (80.4) | 14.4 (14.4) | 9.1 (9.1) | 27.9 (27.9) | 22.9 (22.9) | 25.5 (25.5) |

## Sprint 7 views, data latency 0 ms — 4G + CPU ×4

| Metric | 03 DOM guide | 03 DOM agencies | 03 DOM cobranza |
|---|---:|---:|---:|
| cold FCP (ms) | 284 (296) | 264 (292) | 248 (260) |
| cold FVP (ms) | 211 (227) | 216 (220) | 210 (227) |
| cold interactive from TTFB (ms) | 332 (335) | 295 (301) | 301 (306) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 190 (206) | 194 (214) | 185 (202) |
| cold load (KiB) | 24.6 (24.6) | 18.6 (18.6) | 20.0 (20.0) |

## Scenario A, data latency 30 ms — 4G + CPU ×4

| Metric | 01-react-spa @30ms | 02-react-astro @30ms | 02-react-astro-css @30ms | 04-vanilla @30ms | 04-vanilla-css @30ms | 05-htmx @30ms | 05-htmx-css @30ms | 03 DOM @30ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1064 (1072) | 468 | 284 | 400 (408) | 252 (256) | 440 (464) | 260 (264) | 300 (312) |
| cold FVP (ms) | 1275 (1287) | 434 (442) | 235 (241) | 644 (649) | 638 (646) | 404 (415) | 224 (229) | 257 (272) |
| cold interactive from TTFB (ms) | 1133 (1143) | 865 (870) | 730 (740) | 279 (282) | 269 (272) | 279 (282) | 295 (316) | 266 (272) |
| cold CLS | 0.0203 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 632 (639) | 239 (247) | 221 (226) | 551 (556) | 543 (548) | 381 (384) | 194 (196) | 234 (238) |
| cold load (KiB) | 74.4 | 80.7 (80.7) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.4) | 21.6 (21.6) | 15.4 |

## Scenario B (dashboard), data latency 30 ms — 4G + CPU ×4

| Metric | 01-react-spa dashboard @30ms | 02-react-astro dashboard @30ms | 02-react-astro-css dashboard @30ms | 04-vanilla dashboard @30ms | 04-vanilla-css dashboard @30ms | 05-htmx dashboard @30ms | 05-htmx-css dashboard @30ms | 03 DOM dashboard @30ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1068 (1076) | 476 (504) | 244 (256) | 392 (396) | 244 | 484 (488) | 280 (284) | 348 (356) |
| cold FVP (ms) | 1308 (1311) | 473 (500) | 259 (270) | 660 (675) | 674 (679) | 432 (440) | 232 (238) | 300 (307) |
| cold interactive from TTFB (ms) | 1169 (1178) | 868 (889) | 737 (745) | 269 (276) | 272 (273) | 281 (283) | 327 (335) | 270 (273) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 645 (659) | 271 (294) | 248 (253) | 571 (579) | 559 (562) | 396 (398) | 211 (226) | 256 (281) |
| cold load (KiB) | 74.7 | 81.1 | 78.4 (78.4) | 13.3 | 7.8 | 27.0 | 21.8 | 20.2 (20.2) |

## Scenario C (/transactions), data latency 30 ms — 4G + CPU ×4

| Metric | 01-react-spa transactions @30ms | 02-react-astro transactions @30ms | 02-react-astro-css transactions @30ms | 04-vanilla transactions @30ms | 04-vanilla-css transactions @30ms | 05-htmx transactions @30ms | 05-htmx-css transactions @30ms | 03 DOM transactions @30ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1080 (1108) | 484 (488) | 244 (252) | 460 (472) | 260 (280) | 492 (500) | 316 (320) | 380 (396) |
| cold FVP (ms) | 1314 (1335) | 482 (501) | 266 (274) | 651 (668) | 670 (675) | 421 (430) | 224 (236) | 305 (325) |
| cold interactive from TTFB (ms) | 1185 (1218) | 869 (923) | 752 (796) | 263 (278) | 270 (274) | 282 (284) | 332 (333) | 285 (291) |
| cold CLS | 0.0002 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 686 (712) | 282 (291) | 255 (264) | 593 (620) | 571 (583) | 410 (413) | 210 (232) | 273 (294) |
| cold load (KiB) | 75.6 | 83.0 | 80.4 | 14.4 | 9.1 | 27.9 | 22.9 | 25.6 (25.6) |

## Sprint 7 views, data latency 30 ms — 4G + CPU ×4

| Metric | 03 DOM guide @30ms | 03 DOM agencies @30ms |
|---|---:|---:|
| cold FCP (ms) | 360 (380) | 324 (340) |
| cold FVP (ms) | 284 (291) | 273 (281) |
| cold interactive from TTFB (ms) | 280 (286) | 271 (275) |
| cold CLS | 0.0000 | 0.0000 |
| warm FVP (ms) | 243 (268) | 241 (265) |
| cold load (KiB) | 24.6 (24.7) | 18.6 (18.6) |

## Scenario A, data latency 100 ms — 4G + CPU ×4

| Metric | 01-react-spa @100ms | 02-react-astro @100ms | 02-react-astro-css @100ms | 04-vanilla @100ms | 04-vanilla-css @100ms | 05-htmx @100ms | 05-htmx-css @100ms | 03 DOM @100ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1056 (1068) | 540 (544) | 328 (332) | 400 (464) | 256 (260) | 512 (520) | 312 (316) | 368 (384) |
| cold FVP (ms) | 1335 (1344) | 506 (516) | 293 (299) | 710 (823) | 710 (716) | 476 (482) | 276 (279) | 330 (336) |
| cold interactive from TTFB (ms) | 1194 (1213) | 860 (865) | 780 (790) | 276 (369) | 272 (275) | 278 (280) | 368 (371) | 267 (269) |
| cold CLS | 0.0203 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 703 (711) | 312 (315) | 272 (282) | 618 (626) | 616 (619) | 452 (456) | 259 (267) | 302 (308) |
| cold load (KiB) | 74.4 | 80.7 (80.7) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.4 (15.5) |

## Scenario B (dashboard), data latency 100 ms — 4G + CPU ×4

| Metric | 01-react-spa dashboard @100ms | 02-react-astro dashboard @100ms | 02-react-astro-css dashboard @100ms | 04-vanilla dashboard @100ms | 04-vanilla-css dashboard @100ms | 05-htmx dashboard @100ms | 05-htmx-css dashboard @100ms | 03 DOM dashboard @100ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1060 (1076) | 552 (556) | 248 | 400 (448) | 240 (244) | 552 (560) | 348 (356) | 444 (452) |
| cold FVP (ms) | 1359 (1390) | 550 (553) | 323 (336) | 745 (790) | 741 (748) | 498 (511) | 306 (311) | 377 (380) |
| cold interactive from TTFB (ms) | 1230 (1254) | 867 (874) | 808 (818) | 276 (313) | 272 (279) | 280 (282) | 398 (401) | 271 (273) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 719 (731) | 337 (353) | 300 (305) | 637 (766) | 634 (637) | 468 (473) | 279 (287) | 346 (351) |
| cold load (KiB) | 74.7 | 81.1 | 78.4 | 13.3 | 7.8 | 27.0 | 21.8 | 20.2 (20.2) |

## Scenario C (/transactions), data latency 100 ms — 4G + CPU ×4

| Metric | 01-react-spa transactions @100ms | 02-react-astro transactions @100ms | 02-react-astro-css transactions @100ms | 04-vanilla transactions @100ms | 04-vanilla-css transactions @100ms | 05-htmx transactions @100ms | 05-htmx-css transactions @100ms | 03 DOM transactions @100ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1088 (1100) | 552 (560) | 244 (252) | 408 (468) | 264 (276) | 568 (580) | 372 (376) | 456 (464) |
| cold FVP (ms) | 1390 (1409) | 557 (564) | 333 (339) | 752 (832) | 738 (744) | 492 (496) | 304 (315) | 376 (381) |
| cold interactive from TTFB (ms) | 1265 (1283) | 873 (920) | 859 (873) | 281 (327) | 273 (275) | 281 (288) | 398 (404) | 287 (298) |
| cold CLS | 0.0002 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 742 (750) | 357 (361) | 317 (319) | 656 (700) | 651 (664) | 479 (480) | 292 (297) | 342 (367) |
| cold load (KiB) | 75.6 | 83.0 | 80.4 | 14.4 | 9.1 | 27.9 | 22.9 | 25.6 (25.6) |

## Sprint 7 views, data latency 100 ms — 4G + CPU ×4

| Metric | 03 DOM guide @100ms | 03 DOM agencies @100ms |
|---|---:|---:|
| cold FCP (ms) | 424 (444) | 392 |
| cold FVP (ms) | 348 (357) | 338 (344) |
| cold interactive from TTFB (ms) | 278 (285) | 272 (315) |
| cold CLS | 0.0000 | 0.0000 |
| warm FVP (ms) | 318 (342) | 312 (335) |
| cold load (KiB) | 24.6 (24.7) | 18.6 (18.6) |

## Scenarios B and C — bytes per operation (request + response, wire; bytes-only series) and round trip (4G)

| dashboard | refresh without change (B) | refresh with change (B) | refresh without change 4G (ms) | refresh with change 4G (ms) |
|---|---:|---:|---:|---:|
| 01-react-spa | 874 | 1491 | 158 | 157 |
| 02-react-astro | 874 | 1490 | 156 | 156 |
| 02-react-astro (CSS control) | 874 | 1490 | 155 | 160 |
| 04-vanilla | 874 | 1493 | 156 | 156 |
| 04-vanilla (CSS control) | 874 | 1491 | 156 | 160 |
| 05-htmx | 981 | 1952 | 155 | 157 |
| 05-htmx (CSS control) | 981 | 1951 | 154 | 156 |
| 03 DOM | 1076 | 1314 | 161 | 161 |

| transactions | change page (B) | search (B) | sort (B) | change page 4G (ms) | search 4G (ms) | sort 4G (ms) |
|---|---:|---:|---:|---:|---:|---:|
| 01-react-spa | 2423 | 1868 | 1930 | 161 | 157 | 156 |
| 02-react-astro | 2423 | 1868 | 1930 | 163 | 156 | 156 |
| 02-react-astro (CSS control) | 2423 | 1868 | 1930 | 166 | 156 | 158 |
| 04-vanilla | 2423 | 1868 | 1930 | 166 | 156 | 157 |
| 04-vanilla (CSS control) | 2423 | 1868 | 1930 | 163 | 158 | 156 |
| 05-htmx | 2548 | 2102 | 2153 | 168 | 155 | 154 |
| 05-htmx (CSS control) | 2548 | 2102 | 2153 | 167 | 155 | 156 |
| 03 DOM | 2392 | 1987 | 2049 | 175 | 166 | 167 |

## Sprint 8 criteria — measured numbers (ADR-036)

| Criterion | Numbers | Verdict from these numbers |
|---|---|---|
| H-STREAM | 30 ms: Aegis 257 ms vs best control 05-htmx (CSS control) (02-react-astro (CSS control) 235, 05-htmx (CSS control) 224, 04-vanilla (CSS control) 638), ratio 1.15; 100 ms: Aegis 330 ms vs best 05-htmx (CSS control) (02-react-astro (CSS control) 293, 05-htmx (CSS control) 276, 04-vanilla (CSS control) 710), ratio 1.19 | REFUTED |
| H-CSS-CRITICAL | cold FVP: guide 211, agencies 216, cobranza 210 ms; ratios 1.01 / 1.03; CLS p95 max 0.0000 | VERIFIED |
| H-DASH (bytes) | with a change: Aegis 1314 B vs best 02-react-astro 1490 B, ratio 0.88; without a change: 01-react-spa 874, 02-react-astro 874, 02-react-astro (CSS control) 874, 04-vanilla 874, 04-vanilla (CSS control) 874, 05-htmx 981, 05-htmx (CSS control) 981, 03 DOM 1076 B | VERIFIED |
| H-TRANSACTIONS | change page: Aegis 2392 B vs 01-react-spa 2423 B (0.99); search: Aegis 1987 B vs 01-react-spa 1868 B (1.06); sort: Aegis 2049 B vs 01-react-spa 1930 B (1.06); cold FVP @30 ms: Aegis 305 ms vs 05-htmx (CSS control) (1.36) | REFUTED |
| H-INTERACTIVE-B-C | dashboard: Aegis 301 ms vs Astro control 722 ms (0.42); transactions: 339 vs 731 ms (0.46) | VERIFIED |

## Bytes per operation on the wire behind Caddy (TLS), HTTP/2 vs HTTP/1.1 (informative)

| Operation | 01-react-spa h2 | 01-react-spa h1 | 02-react-astro (CSS control) h2 | 02-react-astro (CSS control) h1 | 04-vanilla (CSS control) h2 | 04-vanilla (CSS control) h1 | 05-htmx (CSS control) h2 | 05-htmx (CSS control) h1 | 03 DOM h2 | 03 DOM h1 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A: a valid transfer | 428 | 1202 | 501 | 1202 | 428 | 1202 | 1164 | 1939 | 482 | 1200 |
| B: refresh without change | 166 | 889 | 166 | 889 | 166 | 889 | 166 | 998 | 292 | 1089 |
| B: refresh with change | 729 | 1495 | 728 | 1496 | 728 | 1497 | 1088 | 1945 | 527 | 1323 |
| C: change page | 1668 | 2443 | 1753 | 2443 | 1668 | 2443 | 1846 | 2585 | 1639 | 2387 |
| C: search | 1112 | 1927 | 1197 | 1927 | 1112 | 1927 | 1394 | 2163 | 1240 | 2000 |
| C: sort | 1143 | 1957 | 1228 | 1957 | 1143 | 1957 | 1425 | 2193 | 1319 | 2079 |
| C2: change page | 1549 | 2374 | 1556 | 2384 | 1556 | 2374 | 1635 | 2535 | 1454 | 2355 |
| C2: search | 1569 | 2384 | 1546 | 2384 | 1546 | 2384 | 1646 | 2560 | 1441 | 2334 |
| C2: sort | 1278 | 2093 | 1256 | 2093 | 1256 | 2093 | 1418 | 2331 | 1296 | 2189 |
| guide: add a line | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 459 | 1177 |
| guide: recalculate a line | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 430 | 1148 |
| agencies: paginate | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 737 | 1498 |
| cobranza: update the chart | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 949 | 1667 |

## Server cost with 50 concurrent clients: cluster (3 nodes) and one node, behind Caddy (informative)

NOT MEASURED.

## First-paint diagnosis, replay ablation from a fresh tab (the bench’s cold load) (informative)

NOT MEASURED.

## First-paint diagnosis, replay ablation from another site’s page (informative)

NOT MEASURED.

