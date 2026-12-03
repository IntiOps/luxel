# Sprint 8 — measured results (the benchmark machine)

Derived by `examples/bench/sprint8-summary.mjs` from the JSON files in this directory. p50, with p95 in parentheses. Do not edit by hand.

## Scenario A — 4G + CPU ×4 (timing series)

| Metric | 01-react-spa | 02-react-astro | 02-react-astro (CSS control) | 04-vanilla | 04-vanilla (CSS control) | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1048 (1056) | 400 (404) | 260 (264) | 448 (456) | 244 (248) | 404 (420) | 244 (248) | 248 (252) | 592 (600) | 568 (572) |
| cold FVP (ms) | 1210 (1227) | 365 (375) | 217 (219) | 579 (609) | 566 (580) | 365 (367) | 216 (217) | 210 (233) | 733 (744) | 708 (721) |
| cold interactive from TTFB (ms) | 1082 (1098) | 860 (863) | 750 (766) | 271 (293) | 262 (274) | 301 (302) | 295 (297) | 275 (278) | 588 (595) | 567 (575) |
| warm FVP (ms) | 580 (583) | 182 (193) | 181 (202) | 504 (517) | 491 (506) | 327 (336) | 184 (205) | 182 (188) | 339 (350) | 341 (345) |
| cold load (KiB) | 74.4 | 80.6 (80.6) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.4 (15.4) | 31.8 | 29.2 |
| valid action latency (ms) | 192 (193) | 193 (209) | 193 (208) | 191 (192) | 190 (194) | 209 (210) | 208 (209) | 194 (210) | 190 (191) | 188 (189) |
| update latency, intensive warm (ms) | 178 (195) | 178 (196) | 178 (195) | 178 (195) | 178 (195) | 179 (196) | 179 (196) | 178 (195) | 177 (194) | 185 (188) |
| INP (ms) | 24 (32) | 24 (32) | 32 (40) | 16 (24) | 16 (24) | 32 (40) | 32 | 24 | 32 | 24 |

## Scenario A — local (timing series)

NOT MEASURED.

## Scenario A — bytes (bytes-only series)

| Metric | 01-react-spa | 02-react-astro | 02-react-astro (CSS control) | 04-vanilla | 04-vanilla (CSS control) | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cold load (KiB) | 74.4 | 80.6 (80.6) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.5 (15.5) | 31.8 | 29.2 |
| warm load (KiB) | 3.6 | 4.7 (4.7) | 6.2 (6.2) | 6.2 | 5.0 | 6.1 (6.1) | 6.3 (6.3) | 3.6 (3.6) | 2.8 | 2.8 |
| typical session (KiB) | 76.7 | 83.0 (83.0) | 81.2 (81.2) | 13.9 | 10.7 | 30.5 (30.5) | 27.7 (27.7) | 18.9 (18.9) | 35.3 | 32.7 |
| bytes per update, warm (B) | 1177 | 1177 | 1177 | 1177 | 1177 | 1869 (1871) | 1869 (1871) | 1174 | 1174 | 1174 |
| bytes per update, cold (B) | 1177 | 1177 | 1177 | 1177 | 1177 | 1869 (1871) | 1869 | 1174 | 1174 | 1174 |
| transfer response on the wire (B, HAR) | 363 | 363 | 363 | 363 | 363 | 961 (962) | 961 (963) | 365 | 365 | 365 |

## D-mini — 4G + CPU ×4 (timing series)

| Metric | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|
| cold FCP (ms) | 436 | 268 (272) | 272 (288) | 668 (676) | 812 (816) |
| cold FVP (ms) | 364 (378) | 212 (236) | 214 (249) | 781 (796) | 714 (727) |
| cold interactive from TTFB (ms) | 316 (318) | 304 (307) | 293 (350) | 644 (652) | 573 (580) |
| warm FVP (ms) | 329 (334) | 177 (181) | 178 (181) | 343 (348) | 336 (354) |
| cold load (KiB) | 26.4 (26.4) | 21.9 (21.9) | 18.0 (18.0) | 34.1 (34.1) | 31.5 (31.5) |
| valid action latency (ms) | 178 (195) | 177 (196) | 191 (195) | 189 (190) | 184 (198) |
| update latency, intensive warm (ms) | 162 (179) | 162 (179) | 178 (195) | 185 (191) | 182 (186) |
| INP (ms) | 32 | 32 | 16 (24) | 24 (32) | 24 |

## D-mini — local (timing series)

NOT MEASURED.

## D-mini — bytes (bytes-only series)

| Metric | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|
| cold load (KiB) | 26.4 (26.4) | 21.9 (22.0) | 18.0 (18.0) | 34.1 (34.1) | 31.5 (31.5) |
| warm load (KiB) | 7.8 (7.8) | 6.7 (6.7) | 4.0 (4.0) | 3.2 (3.2) | 3.2 (3.2) |
| typical session (KiB) | 34.2 (34.3) | 29.8 (29.8) | 24.0 (24.0) | 40.1 (40.1) | 37.5 (37.5) |
| bytes per update, warm (B) | 1625 (1627) | 1625 (1627) | 1240 (1242) | 1240 (1242) | 1240 (1242) |
| bytes per update, cold (B) | 1625 (1627) | 1625 (1627) | 1240 (1241) | 1240 (1241) | 1240 (1241) |
| transfer response on the wire (B, HAR) | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED |

## Sprint 7 views (Aegis DOM) — 4G + CPU ×4 (timing series)

| Metric | 03 DOM guide | 03 DOM agencies | 03 DOM cobranza |
|---|---:|---:|---:|
| cold FCP (ms) | 300 (312) | 264 (280) | 260 (264) |
| cold FVP (ms) | 211 (225) | 216 (218) | 216 (223) |
| cold interactive from TTFB (ms) | 333 (335) | 294 (295) | 302 (313) |
| warm FVP (ms) | 206 (211) | 198 (209) | 184 (203) |
| cold load (KiB) | 24.6 (24.6) | 18.6 (18.6) | 20.0 (20.0) |
| warm load (KiB) | 4.8 (4.8) | 4.6 (4.6) | 4.3 (4.3) |

## Sprint 7 views (Aegis DOM) — local (timing series)

NOT MEASURED.

## Sprint 7 views — bytes per operation (request + response, wire) and event round trip

### bytes-only (bytes)

| View | Operation | Bytes (B) | Requests | Round trip (ms) |
|---|---|---:|---:|---:|
| 03 DOM guide | add a line | 1155 | 1 | 4 |
| 03 DOM guide | recalculate a line | 1138 | 1 | 4 |
| 03 DOM guide | remove a line | 1142 | 1 | 4 |
| 03 DOM guide | search agencies | 1077 | 1 | 3 |
| 03 DOM agencies | paginate | 1479 | 1 | 5 |
| 03 DOM agencies | search | 1691 | 1 | 4 |
| 03 DOM agencies | row action (toggle) | 1227 | 1 | 5 |
| 03 DOM cobranza | update the chart (2025) | 1645 | 1 | 5 |
| 03 DOM cobranza | update the chart (2026) | 1575 | 1 | 5 |
| 01-react-spa dashboard | refresh without change | 874 | 1 | 21 |
| 01-react-spa dashboard | refresh with change | 1491 | 1 | 20 |
| 01-react-spa transactions | change page | 2423 | 1 | 23 |
| 01-react-spa transactions | search | 1868 | 1 | 23 |
| 01-react-spa transactions | sort | 1930 | 1 | 25 |
| 02-react-astro dashboard | refresh without change | 874 | 1 | 19 |
| 02-react-astro dashboard | refresh with change | 1491 | 1 | 22 |
| 02-react-astro transactions | change page | 2423 | 1 | 25 |
| 02-react-astro transactions | search | 1868 | 1 | 21 |
| 02-react-astro transactions | sort | 1930 | 1 | 22 |
| 02-react-astro-css dashboard | refresh without change | 874 | 1 | 19 |
| 02-react-astro-css dashboard | refresh with change | 1490 | 1 | 20 |
| 02-react-astro-css transactions | change page | 2423 | 1 | 25 |
| 02-react-astro-css transactions | search | 1868 | 1 | 22 |
| 02-react-astro-css transactions | sort | 1930 | 1 | 23 |
| 04-vanilla dashboard | refresh without change | 874 | 1 | 21 |
| 04-vanilla dashboard | refresh with change | 1490 | 1 | 20 |
| 04-vanilla transactions | change page | 2423 | 1 | 24 |
| 04-vanilla transactions | search | 1868 | 1 | 23 |
| 04-vanilla transactions | sort | 1930 | 1 | 22 |
| 04-vanilla-css dashboard | refresh without change | 874 | 1 | 19 |
| 04-vanilla-css dashboard | refresh with change | 1491 | 1 | 21 |
| 04-vanilla-css transactions | change page | 2423 | 1 | 25 |
| 04-vanilla-css transactions | search | 1868 | 1 | 23 |
| 04-vanilla-css transactions | sort | 1930 | 1 | 21 |
| 05-htmx dashboard | refresh without change | 981 | 1 | 19 |
| 05-htmx dashboard | refresh with change | 1952 | 1 | 22 |
| 05-htmx transactions | change page | 2548 | 1 | 23 |
| 05-htmx transactions | search | 2102 | 1 | 23 |
| 05-htmx transactions | sort | 2153 | 1 | 22 |
| 05-htmx-css dashboard | refresh without change | 981 | 1 | 20 |
| 05-htmx-css dashboard | refresh with change | 1951 | 1 | 21 |
| 05-htmx-css transactions | change page | 2548 | 1 | 25 |
| 05-htmx-css transactions | search | 2102 | 1 | 22 |
| 05-htmx-css transactions | sort | 2153 | 1 | 23 |
| 03 DOM dashboard | refresh without change | 1067 | 1 | 18 |
| 03 DOM dashboard | refresh with change | 1305 | 1 | 19 |
| 03 DOM transactions | change page | 2383 | 1 | 24 |
| 03 DOM transactions | search | 1978 | 1 | 22 |
| 03 DOM transactions | sort | 2040 | 1 | 23 |

### 4G + CPU ×4 (round trip)

| View | Operation | Bytes (B) | Requests | Round trip (ms) |
|---|---|---:|---:|---:|
| 03 DOM guide | add a line | 1155 | 1 | 176 |
| 03 DOM guide | recalculate a line | 1138 | 1 | 169 |
| 03 DOM guide | remove a line | 1142 | 1 | 164 |
| 03 DOM guide | search agencies | 1077 | 1 | 173 |
| 03 DOM agencies | paginate | 1479 | 1 | 168 |
| 03 DOM agencies | search | 1691 | 1 | 167 |
| 03 DOM agencies | row action (toggle) | 1227 | 1 | 167 |
| 03 DOM cobranza | update the chart (2025) | 1645 | 1 | 166 |
| 03 DOM cobranza | update the chart (2026) | 1575 | 1 | 166 |
| 01-react-spa dashboard | refresh without change | 874 | 1 | 159 |
| 01-react-spa dashboard | refresh with change | 1458 | 1 | 157 |
| 01-react-spa transactions | change page | 2406 | 1 | 164 |
| 01-react-spa transactions | search | 1868 | 1 | 159 |
| 01-react-spa transactions | sort | 1930 | 1 | 159 |
| 02-react-astro dashboard | refresh without change | 874 | 1 | 157 |
| 02-react-astro dashboard | refresh with change | 1456 | 1 | 157 |
| 02-react-astro transactions | change page | 2406 | 1 | 163 |
| 02-react-astro transactions | search | 1868 | 1 | 159 |
| 02-react-astro transactions | sort | 1930 | 1 | 157 |
| 02-react-astro-css dashboard | refresh without change | 874 | 1 | 155 |
| 02-react-astro-css dashboard | refresh with change | 1458 | 1 | 154 |
| 02-react-astro-css transactions | change page | 2406 | 1 | 166 |
| 02-react-astro-css transactions | search | 1868 | 1 | 159 |
| 02-react-astro-css transactions | sort | 1930 | 1 | 157 |
| 04-vanilla dashboard | refresh without change | 874 | 1 | 156 |
| 04-vanilla dashboard | refresh with change | 1457 | 1 | 155 |
| 04-vanilla transactions | change page | 2406 | 1 | 163 |
| 04-vanilla transactions | search | 1868 | 1 | 160 |
| 04-vanilla transactions | sort | 1930 | 1 | 155 |
| 04-vanilla-css dashboard | refresh without change | 874 | 1 | 156 |
| 04-vanilla-css dashboard | refresh with change | 1456 | 1 | 155 |
| 04-vanilla-css transactions | change page | 2406 | 1 | 164 |
| 04-vanilla-css transactions | search | 1868 | 1 | 155 |
| 04-vanilla-css transactions | sort | 1930 | 1 | 157 |
| 05-htmx dashboard | refresh without change | 981 | 1 | 157 |
| 05-htmx dashboard | refresh with change | 1911 | 1 | 156 |
| 05-htmx transactions | change page | 2547 | 1 | 166 |
| 05-htmx transactions | search | 2102 | 1 | 158 |
| 05-htmx transactions | sort | 2153 | 1 | 155 |
| 05-htmx-css dashboard | refresh without change | 981 | 1 | 159 |
| 05-htmx-css dashboard | refresh with change | 1911 | 1 | 156 |
| 05-htmx-css transactions | change page | 2547 | 1 | 167 |
| 05-htmx-css transactions | search | 2102 | 1 | 155 |
| 05-htmx-css transactions | sort | 2153 | 1 | 156 |
| 03 DOM dashboard | refresh without change | 1067 | 1 | 163 |
| 03 DOM dashboard | refresh with change | 1305 | 1 | 167 |
| 03 DOM transactions | change page | 2380 | 1 | 176 |
| 03 DOM transactions | search | 1978 | 1 | 162 |
| 03 DOM transactions | sort | 2040 | 1 | 166 |

## H-INFO-MIN — bytes per session after n updates (bytes-only series, informative)

| Target | start | B(1) | B(5) | B(20) | B(100) |
|---|---|---:|---:|---:|---:|
| 01-react-spa | cold | 77358 | 82062 | 99713 | 193874 |
| 01-react-spa | warm | 4831 | 9535 | 27186 | 121347 |
| 02-react-astro | cold | 83749 | 88453 | 106104 | 200265 |
| 02-react-astro | warm | 5957 | 10661 | 28312 | 122473 |
| 02-react-astro (CSS control) | cold | 81918 | 86622 | 104273 | 198434 |
| 02-react-astro (CSS control) | warm | 7485 | 12189 | 29840 | 124001 |
| 04-vanilla | cold | 12992 | 17696 | 35347 | 129508 |
| 04-vanilla | warm | 7545 | 12249 | 29900 | 124061 |
| 04-vanilla (CSS control) | cold | 9785 | 14489 | 32140 | 126301 |
| 04-vanilla (CSS control) | warm | 6331 | 11035 | 28686 | 122847 |
| 05-htmx | cold | 26790 | 34261 | 62288 | 211854 |
| 05-htmx | warm | 8149 | 15617 | 43650 | 193231 |
| 05-htmx (CSS control) | cold | 23959 | 31426 | 59454 | 209035 |
| 05-htmx (CSS control) | warm | 8306 | 15769 | 43788 | 193332 |
| 03 DOM | cold | 16994 | 21682 | 39284 | 133206 |
| 03 DOM | warm | 4878 | 9566 | 27168 | 121091 |
| 03 Visual | cold | 33781 | 38469 | 56071 | 149993 |
| 03 Visual | warm | 4079 | 8767 | 26369 | 120291 |
| 03 Pure | cold | 31086 | 35774 | 53376 | 147298 |
| 03 Pure | warm | 4030 | 8718 | 26320 | 120242 |
| 05-htmx (D-mini) | cold | 28664 | 35160 | 59505 | 189539 |
| 05-htmx (D-mini) | warm | 9625 | 16121 | 40466 | 170502 |
| 05-htmx (CSS control) (D-mini) | cold | 24098 | 30594 | 54939 | 184976 |
| 05-htmx (CSS control) (D-mini) | warm | 8454 | 14950 | 39295 | 169329 |
| 03 DOM (D-mini) | cold | 19635 | 24580 | 43144 | 142351 |
| 03 DOM (D-mini) | warm | 5323 | 10278 | 28842 | 128038 |
| 03 Visual (D-mini) | cold | 36146 | 41092 | 59661 | 158861 |
| 03 Visual (D-mini) | warm | 4566 | 9521 | 28085 | 127281 |
| 03 Pure (D-mini) | cold | 33458 | 38404 | 56973 | 156173 |
| 03 Pure (D-mini) | warm | 4516 | 9471 | 28035 | 127231 |

## Measured criteria (ADR-029 §4)

| Criterion | Numbers | Verdict |
|---|---|---|
| H-BOOT-ARCH | cold FVP 4G: Aegis DOM 210 ms; controls 02-react-astro (CSS control) 217, 05-htmx (CSS control) 216, 04-vanilla (CSS control) 566 ms; best 05-htmx (CSS control); ratio 0.97 | VERIFIED |
| (CSS share) | originals: 02-react-astro 365 → control 217 ms; 05-htmx 365 → control 216 ms; 04-vanilla 579 → control 566 ms | informative |
| Regression H-BOOT v3 | cold FVP 4G: Aegis 210 ms, Astro 365 ms, ratio 0.57 | HOLDS |
| Regression H-INTERACTIVE v2 | cold interactive from TTFB 4G: Aegis 275 ms, Astro 860 ms | VERIFIED |
| Regression H-WIRE-A | warm bytes per update: Aegis 1174 B; 01 1177, 02 1177, 04 1177; HTMX 1869 B | VERIFIED |
| Regression H-WIRE-D | warm bytes per update: d̄ 1240 B, f̄ 1625 B | VERIFIED |
| H-MODULE-BUDGETS (Scenario A downloads) | NOT MEASURED; inline scripts NOT MEASURED | NOT MEASURED |

## Critical path of a cold first paint (4G + CPU ×4)

NOT MEASURED.

## Server cost per page view (informative)

NOT MEASURED.

## Scenario A, data latency 0 ms — 4G + CPU ×4

| Metric | 01-react-spa | 02-react-astro | 02-react-astro (CSS control) | 04-vanilla | 04-vanilla (CSS control) | 05-htmx | 05-htmx (CSS control) | 03 DOM |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1048 (1056) | 400 (404) | 260 (264) | 448 (456) | 244 (248) | 404 (420) | 244 (248) | 248 (252) |
| cold FVP (ms) | 1210 (1227) | 365 (375) | 217 (219) | 579 (609) | 566 (580) | 365 (367) | 216 (217) | 210 (233) |
| cold interactive from TTFB (ms) | 1082 (1098) | 860 (863) | 750 (766) | 271 (293) | 262 (274) | 301 (302) | 295 (297) | 275 (278) |
| cold CLS | 0.0203 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 580 (583) | 182 (193) | 181 (202) | 504 (517) | 491 (506) | 327 (336) | 184 (205) | 182 (188) |
| cold load (KiB) | 74.4 | 80.6 (80.6) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.4 (15.4) |

## Scenario B (dashboard), data latency 0 ms — 4G + CPU ×4

| Metric | 01-react-spa dashboard | 02-react-astro dashboard | 02-react-astro-css dashboard | 04-vanilla dashboard | 04-vanilla-css dashboard | 05-htmx dashboard | 05-htmx-css dashboard | 03 DOM dashboard |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1060 (1080) | 372 (376) | 272 (284) | 408 | 232 (236) | 432 (444) | 276 (296) | 280 (284) |
| cold FVP (ms) | 1222 (1246) | 369 (371) | 216 (219) | 615 (622) | 576 (595) | 384 (388) | 213 (239) | 228 (239) |
| cold interactive from TTFB (ms) | 1105 (1128) | 853 (867) | 729 (739) | 298 (307) | 271 (276) | 318 (323) | 302 (330) | 302 (308) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 581 (594) | 178 (191) | 183 (189) | 512 (520) | 488 (503) | 330 (335) | 185 (202) | 184 (208) |
| cold load (KiB) | 74.7 (74.7) | 81.0 (81.1) | 78.4 (78.4) | 13.2 (13.3) | 7.8 (7.8) | 27.0 (27.0) | 21.8 (21.8) | 20.2 (20.2) |

## Scenario C (/transactions), data latency 0 ms — 4G + CPU ×4

| Metric | 01-react-spa transactions | 02-react-astro transactions | 02-react-astro-css transactions | 04-vanilla transactions | 04-vanilla-css transactions | 05-htmx transactions | 05-htmx-css transactions | 03 DOM transactions |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1084 (1088) | 372 (376) | 308 (320) | 416 (424) | 244 (260) | 452 (456) | 292 (304) | 300 (308) |
| cold FVP (ms) | 1256 (1260) | 382 (386) | 213 (218) | 626 (639) | 594 (601) | 377 (381) | 215 (224) | 224 (227) |
| cold interactive from TTFB (ms) | 1145 (1147) | 871 (901) | 730 (737) | 310 (313) | 269 (279) | 317 (318) | 297 (303) | 339 (343) |
| cold CLS | 0.0002 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 614 (620) | 180 (189) | 196 (207) | 510 (520) | 507 (524) | 339 (352) | 184 (211) | 188 (237) |
| cold load (KiB) | 75.5 (75.6) | 82.9 (82.9) | 80.3 (80.4) | 14.4 (14.4) | 9.1 (9.1) | 27.9 (27.9) | 22.9 (22.9) | 25.5 (25.6) |

## Sprint 7 views, data latency 0 ms — 4G + CPU ×4

| Metric | 03 DOM guide | 03 DOM agencies | 03 DOM cobranza |
|---|---:|---:|---:|
| cold FCP (ms) | 300 (312) | 264 (280) | 260 (264) |
| cold FVP (ms) | 211 (225) | 216 (218) | 216 (223) |
| cold interactive from TTFB (ms) | 333 (335) | 294 (295) | 302 (313) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 206 (211) | 198 (209) | 184 (203) |
| cold load (KiB) | 24.6 (24.6) | 18.6 (18.6) | 20.0 (20.0) |

## Scenario A, data latency 30 ms — 4G + CPU ×4

| Metric | 01-react-spa @30ms | 02-react-astro @30ms | 02-react-astro-css @30ms | 04-vanilla @30ms | 04-vanilla-css @30ms | 05-htmx @30ms | 05-htmx-css @30ms | 03 DOM @30ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1052 (1076) | 472 | 280 (284) | 404 (444) | 260 (264) | 452 (460) | 264 (276) | 304 (316) |
| cold FVP (ms) | 1267 (1287) | 442 (446) | 234 (237) | 640 (649) | 641 (649) | 401 (411) | 231 (241) | 263 (270) |
| cold interactive from TTFB (ms) | 1123 (1144) | 867 (877) | 728 (735) | 276 (280) | 271 (276) | 280 (282) | 301 (319) | 267 (271) |
| cold CLS | 0.0203 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 634 (645) | 240 (263) | 217 (226) | 552 (557) | 545 (551) | 377 (382) | 193 (203) | 229 (237) |
| cold load (KiB) | 74.4 | 80.7 | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 | 15.5 (15.5) |

## Scenario B (dashboard), data latency 30 ms — 4G + CPU ×4

| Metric | 01-react-spa dashboard @30ms | 02-react-astro dashboard @30ms | 02-react-astro-css dashboard @30ms | 04-vanilla dashboard @30ms | 04-vanilla-css dashboard @30ms | 05-htmx dashboard @30ms | 05-htmx-css dashboard @30ms | 03 DOM dashboard @30ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1076 | 480 (488) | 248 (256) | 392 (396) | 248 (256) | 488 (492) | 280 (288) | 356 (372) |
| cold FVP (ms) | 1306 (1310) | 478 (486) | 260 (271) | 670 (676) | 679 (685) | 429 (435) | 238 (243) | 308 (311) |
| cold interactive from TTFB (ms) | 1169 (1181) | 865 (878) | 745 (751) | 271 (276) | 273 (277) | 280 (286) | 329 (335) | 270 (273) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 653 (657) | 264 (273) | 236 (253) | 572 (577) | 563 (572) | 402 (408) | 211 (217) | 263 (268) |
| cold load (KiB) | 74.7 | 81.1 | 78.4 | 13.3 | 7.8 | 27.0 | 21.8 | 20.3 (20.3) |

## Scenario C (/transactions), data latency 30 ms — 4G + CPU ×4

| Metric | 01-react-spa transactions @30ms | 02-react-astro transactions @30ms | 02-react-astro-css transactions @30ms | 04-vanilla transactions @30ms | 04-vanilla-css transactions @30ms | 05-htmx transactions @30ms | 05-htmx-css transactions @30ms | 03 DOM transactions @30ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1092 (1112) | 488 (492) | 248 (252) | 400 (468) | 276 | 500 (512) | 308 (324) | 392 (400) |
| cold FVP (ms) | 1325 (1349) | 486 (489) | 269 (275) | 668 (681) | 673 (690) | 424 (430) | 225 (234) | 310 (314) |
| cold interactive from TTFB (ms) | 1198 (1221) | 882 (934) | 790 (797) | 280 (287) | 274 (286) | 283 | 332 (345) | 288 (291) |
| cold CLS | 0.0002 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 678 (689) | 292 (307) | 253 (259) | 594 (629) | 573 (582) | 404 (410) | 223 (246) | 269 (279) |
| cold load (KiB) | 75.6 | 83.0 | 80.4 | 14.4 | 9.1 | 27.9 | 22.9 | 25.6 (25.6) |

## Sprint 7 views, data latency 30 ms — 4G + CPU ×4

| Metric | 03 DOM guide @30ms | 03 DOM agencies @30ms |
|---|---:|---:|
| cold FCP (ms) | 364 (380) | 336 |
| cold FVP (ms) | 277 (293) | 277 (282) |
| cold interactive from TTFB (ms) | 277 (290) | 271 (317) |
| cold CLS | 0.0000 | 0.0000 |
| warm FVP (ms) | 250 (268) | 237 (251) |
| cold load (KiB) | 24.7 (24.7) | 18.6 (18.6) |

## Scenario A, data latency 100 ms — 4G + CPU ×4

| Metric | 01-react-spa @100ms | 02-react-astro @100ms | 02-react-astro-css @100ms | 04-vanilla @100ms | 04-vanilla-css @100ms | 05-htmx @100ms | 05-htmx-css @100ms | 03 DOM @100ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1052 (1076) | 540 (544) | 332 (344) | 404 (448) | 260 | 520 (528) | 308 (312) | 376 (436) |
| cold FVP (ms) | 1330 (1353) | 516 (519) | 296 (303) | 716 (722) | 712 (722) | 474 (481) | 276 (278) | 345 (397) |
| cold interactive from TTFB (ms) | 1191 (1217) | 864 (876) | 786 (793) | 280 (282) | 270 (280) | 279 (283) | 369 (373) | 266 (309) |
| cold CLS | 0.0203 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 707 (712) | 304 (317) | 271 (275) | 625 (643) | 612 (620) | 447 (454) | 259 (265) | 306 (349) |
| cold load (KiB) | 74.4 | 80.7 (80.7) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.4 (15.5) |

## Scenario B (dashboard), data latency 100 ms — 4G + CPU ×4

| Metric | 01-react-spa dashboard @100ms | 02-react-astro dashboard @100ms | 02-react-astro-css dashboard @100ms | 04-vanilla dashboard @100ms | 04-vanilla-css dashboard @100ms | 05-htmx dashboard @100ms | 05-htmx-css dashboard @100ms | 03 DOM dashboard @100ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1056 (1084) | 556 (560) | 248 (256) | 392 | 248 | 552 (560) | 348 (356) | 448 (456) |
| cold FVP (ms) | 1368 (1384) | 554 | 326 (336) | 738 (756) | 748 (756) | 504 | 294 (309) | 374 (398) |
| cold interactive from TTFB (ms) | 1235 (1246) | 860 (887) | 809 (826) | 269 (282) | 272 (276) | 282 (283) | 396 (399) | 274 (287) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 726 (743) | 342 (366) | 300 (305) | 639 (653) | 634 (648) | 467 (470) | 276 (283) | 327 (388) |
| cold load (KiB) | 74.7 | 81.1 | 78.4 | 13.3 | 7.8 | 27.0 | 21.8 | 20.3 (20.3) |

## Scenario C (/transactions), data latency 100 ms — 4G + CPU ×4

| Metric | 01-react-spa transactions @100ms | 02-react-astro transactions @100ms | 02-react-astro-css transactions @100ms | 04-vanilla transactions @100ms | 04-vanilla-css transactions @100ms | 05-htmx transactions @100ms | 05-htmx-css transactions @100ms | 03 DOM transactions @100ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1080 (1096) | 556 (564) | 252 | 408 (416) | 264 (268) | 568 (576) | 368 (376) | 464 (576) |
| cold FVP (ms) | 1378 (1398) | 558 (567) | 331 (339) | 739 (746) | 738 (748) | 493 (501) | 295 (309) | 381 (480) |
| cold interactive from TTFB (ms) | 1255 (1273) | 874 (881) | 855 (863) | 281 (289) | 272 (275) | 281 (282) | 395 (402) | 291 (324) |
| cold CLS | 0.0002 | 0.0000 | 0.0010 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 750 (759) | 354 (379) | 309 (315) | 659 (680) | 648 (665) | 477 (480) | 291 (295) | 339 (382) |
| cold load (KiB) | 75.6 | 83.0 | 80.4 | 14.4 | 9.1 | 27.9 | 22.9 | 25.6 (25.6) |

## Sprint 7 views, data latency 100 ms — 4G + CPU ×4

| Metric | 03 DOM guide @100ms | 03 DOM agencies @100ms |
|---|---:|---:|
| cold FCP (ms) | 440 (448) | 396 (420) |
| cold FVP (ms) | 357 (400) | 348 (362) |
| cold interactive from TTFB (ms) | 279 (289) | 270 (272) |
| cold CLS | 0.0000 | 0.0000 |
| warm FVP (ms) | 316 (336) | 314 (336) |
| cold load (KiB) | 24.6 (24.7) | 18.6 (18.6) |

## Scenarios B and C — bytes per operation (request + response, wire; bytes-only series) and round trip (4G)

| dashboard | refresh without change (B) | refresh with change (B) | refresh without change 4G (ms) | refresh with change 4G (ms) |
|---|---:|---:|---:|---:|
| 01-react-spa | 874 | 1491 | 159 | 157 |
| 02-react-astro | 874 | 1491 | 157 | 157 |
| 02-react-astro (CSS control) | 874 | 1490 | 155 | 154 |
| 04-vanilla | 874 | 1490 | 156 | 155 |
| 04-vanilla (CSS control) | 874 | 1491 | 156 | 155 |
| 05-htmx | 981 | 1952 | 157 | 156 |
| 05-htmx (CSS control) | 981 | 1951 | 159 | 156 |
| 03 DOM | 1067 | 1305 | 163 | 167 |

| transactions | change page (B) | search (B) | sort (B) | change page 4G (ms) | search 4G (ms) | sort 4G (ms) |
|---|---:|---:|---:|---:|---:|---:|
| 01-react-spa | 2423 | 1868 | 1930 | 164 | 159 | 159 |
| 02-react-astro | 2423 | 1868 | 1930 | 163 | 159 | 157 |
| 02-react-astro (CSS control) | 2423 | 1868 | 1930 | 166 | 159 | 157 |
| 04-vanilla | 2423 | 1868 | 1930 | 163 | 160 | 155 |
| 04-vanilla (CSS control) | 2423 | 1868 | 1930 | 164 | 155 | 157 |
| 05-htmx | 2548 | 2102 | 2153 | 166 | 158 | 155 |
| 05-htmx (CSS control) | 2548 | 2102 | 2153 | 167 | 155 | 156 |
| 03 DOM | 2383 | 1978 | 2040 | 176 | 162 | 166 |

## Sprint 8 criteria — measured numbers (ADR-036)

| Criterion | Numbers | Verdict from these numbers |
|---|---|---|
| H-STREAM | 30 ms: Aegis 263 ms vs best control 05-htmx (CSS control) (02-react-astro (CSS control) 234, 05-htmx (CSS control) 231, 04-vanilla (CSS control) 641), ratio 1.14; 100 ms: Aegis 345 ms vs best 05-htmx (CSS control) (02-react-astro (CSS control) 296, 05-htmx (CSS control) 276, 04-vanilla (CSS control) 712), ratio 1.25 | REFUTED |
| H-CSS-CRITICAL | cold FVP: guide 211, agencies 216, cobranza 216 ms; ratios 0.98 / 1.00; CLS p95 max 0.0000 | VERIFIED |
| H-DASH (bytes) | with a change: Aegis 1305 B vs best 02-react-astro (CSS control) 1490 B, ratio 0.88; without a change: 01-react-spa 874, 02-react-astro 874, 02-react-astro (CSS control) 874, 04-vanilla 874, 04-vanilla (CSS control) 874, 05-htmx 981, 05-htmx (CSS control) 981, 03 DOM 1067 B | VERIFIED |
| H-TRANSACTIONS | change page: Aegis 2383 B vs 01-react-spa 2423 B (0.98); search: Aegis 1978 B vs 01-react-spa 1868 B (1.06); sort: Aegis 2040 B vs 01-react-spa 1930 B (1.06); cold FVP @30 ms: Aegis 310 ms vs 05-htmx (CSS control) (1.38) | REFUTED |
| H-INTERACTIVE-B-C | dashboard: Aegis 302 ms vs Astro control 729 ms (0.41); transactions: 339 vs 730 ms (0.46) | VERIFIED |

## Bytes per operation on the wire behind Caddy (TLS), HTTP/2 vs HTTP/1.1 (informative)

| Operation | 01-react-spa h2 | 01-react-spa h1 | 02-react-astro (CSS control) h2 | 02-react-astro (CSS control) h1 | 04-vanilla (CSS control) h2 | 04-vanilla (CSS control) h1 | 05-htmx (CSS control) h2 | 05-htmx (CSS control) h1 | 03 DOM h2 | 03 DOM h1 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A: a valid transfer | 428 | 1202 | 500 | 1202 | 427 | 1202 | 1166 | 1939 | 476 | 1193 |
| A2: a valid transfer | 338 | 1206 | 337 | 1206 | 360 | 1206 | 971 | 1941 | 361 | 1202 |
| B: refresh without change | 166 | 889 | 166 | 889 | 166 | 889 | 166 | 998 | 257 | 1080 |
| B: refresh with change | 728 | 1497 | 727 | 1496 | 729 | 1496 | 1088 | 1945 | 528 | 1314 |
| C: change page | 1668 | 2442 | 1753 | 2443 | 1668 | 2442 | 1846 | 2585 | 1638 | 2378 |
| C: search | 1112 | 1927 | 1197 | 1927 | 1112 | 1927 | 1394 | 2163 | 1233 | 1991 |
| C: sort | 1143 | 1957 | 1228 | 1957 | 1143 | 1957 | 1425 | 2193 | 1313 | 2070 |
| C2: change page | 1549 | 2384 | 1558 | 2384 | 1549 | 2384 | 1635 | 2535 | 1476 | 2346 |
| C2: search | 1546 | 2384 | 1569 | 2384 | 1546 | 2384 | 1623 | 2560 | 1464 | 2325 |
| C2: sort | 1256 | 2093 | 1278 | 2093 | 1256 | 2093 | 1395 | 2331 | 1319 | 2180 |
| guide: add a line | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 453 | 1168 |
| guide: recalculate a line | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 424 | 1139 |
| agencies: paginate | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 732 | 1489 |
| cobranza: update the chart | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 943 | 1658 |

## Server cost with 50 concurrent clients: cluster (3 nodes) and one node, behind Caddy (informative)

NOT MEASURED.

## First-paint diagnosis, replay ablation from a fresh tab (the bench’s cold load) (informative)

NOT MEASURED.

## First-paint diagnosis, replay ablation from another site’s page (informative)

NOT MEASURED.

