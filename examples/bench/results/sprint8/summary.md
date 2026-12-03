# Sprint 8 — measured results (the benchmark machine)

Derived by `examples/bench/sprint8-summary.mjs` from the JSON files in this directory. p50, with p95 in parentheses. Do not edit by hand.

## Scenario A — 4G + CPU ×4 (timing series)

| Metric | 01-react-spa | 02-react-astro | 02-react-astro (CSS control) | 04-vanilla | 04-vanilla (CSS control) | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1064 (1084) | 396 (416) | 256 (260) | 404 (452) | 240 (244) | 400 (404) | 248 (256) | 244 (260) | 592 (600) | 568 (588) |
| cold FVP (ms) | 1222 (1255) | 367 (378) | 212 (215) | 599 (601) | 567 (579) | 364 (365) | 203 (215) | 207 (209) | 731 (732) | 719 (739) |
| cold interactive from TTFB (ms) | 1085 (1110) | 864 (888) | 745 (755) | 291 (296) | 264 (267) | 300 (302) | 295 (302) | 276 (277) | 587 (596) | 573 (588) |
| warm FVP (ms) | 581 (597) | 179 (185) | 185 (200) | 500 (536) | 488 (507) | 328 (330) | 181 (213) | 181 (202) | 333 (339) | 327 (335) |
| cold load (KiB) | 74.4 | 80.6 (80.6) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 | 15.5 (15.5) | 31.8 | 29.2 |
| valid action latency (ms) | 193 (208) | 193 (209) | 192 (193) | 192 (194) | 193 (194) | 209 (211) | 209 | 193 (194) | 191 (192) | 186 (187) |
| update latency, intensive warm (ms) | 178 (196) | 179 (196) | 178 (195) | 178 (195) | 178 (194) | 179 (196) | 191 (196) | 178 (195) | 177 (194) | 185 (188) |
| INP (ms) | 24 (32) | 32 | 24 (32) | 16 (24) | 16 | 32 | 32 | 24 | 24 (32) | 24 (32) |

## Scenario A — local (timing series)

| Metric | 01-react-spa | 02-react-astro | 02-react-astro (CSS control) | 04-vanilla | 04-vanilla (CSS control) | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 88 (96) | 48 (56) | 52 (56) | 24 (28) | 44 (56) | 36 | 48 | 44 (48) | 88 (92) | 80 (84) |
| cold FVP (ms) | 99 (100) | 36 (48) | 34 (42) | 54 (68) | 70 (71) | 19 (20) | 33 (36) | 34 (36) | 70 (72) | 68 (70) |
| cold interactive from TTFB (ms) | 90 (93) | 68 (76) | 81 (82) | 31 | 47 (48) | 21 (22) | 39 (41) | 41 (43) | 67 (70) | 61 (63) |
| warm FVP (ms) | 45 (50) | 12 (15) | 6 (14) | 20 (28) | 19 (22) | 6 (13) | 1 (12) | 0 (3) | 24 (35) | 22 (25) |
| cold load (KiB) | 74.4 | 80.6 (80.6) | 78.8 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.5 (15.5) | 31.8 | 29.2 |
| valid action latency (ms) | 29 (30) | 30 | 30 | 30 | 30 | 29 (30) | 30 | 30 | 30 | 27 |
| update latency, intensive warm (ms) | 30 | 30 (31) | 30 | 30 (31) | 30 (31) | 30 | 30 (31) | 30 | 30 | 27 (28) |
| INP (ms) | 16 | 16 | 16 | 16 | 16 | 16 | 16 | 16 | 16 | 16 |

## Scenario A — bytes (bytes-only series)

| Metric | 01-react-spa | 02-react-astro | 02-react-astro (CSS control) | 04-vanilla | 04-vanilla (CSS control) | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cold load (KiB) | 74.4 | 80.6 (80.6) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 (21.6) | 15.5 (15.5) | 31.8 | 29.2 |
| warm load (KiB) | 3.6 | 4.7 (4.7) | 6.2 (6.2) | 6.2 | 5.0 | 6.1 (6.1) | 6.3 | 3.7 (3.7) | 2.8 | 2.8 |
| typical session (KiB) | 76.7 | 83.0 (83.0) | 81.2 (81.2) | 13.9 | 10.7 | 30.5 (30.5) | 27.7 (27.7) | 19.0 (19.0) | 35.3 | 32.7 |
| bytes per update, warm (B) | 1177 | 1177 | 1177 | 1177 | 1177 | 1870 (1871) | 1870 (1871) | 1171 | 1171 | 1171 |
| bytes per update, cold (B) | 1177 | 1177 | 1177 | 1177 | 1177 | 1869 (1872) | 1869 (1872) | 1171 | 1171 | 1171 |
| transfer response on the wire (B, HAR) | 363 | 363 | 363 | 363 | 363 | 960 (964) | 960 (963) | 365 | 365 | 365 |

## D-mini — 4G + CPU ×4 (timing series)

| Metric | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|
| cold FCP (ms) | 440 | 264 (268) | 268 (288) | 668 (680) | 812 (828) |
| cold FVP (ms) | 366 (368) | 216 (217) | 214 (216) | 792 (799) | 731 (734) |
| cold interactive from TTFB (ms) | 315 (316) | 300 (303) | 294 | 644 (656) | 580 (595) |
| warm FVP (ms) | 331 (333) | 181 (184) | 178 (181) | 337 (349) | 338 (342) |
| cold load (KiB) | 26.4 (26.4) | 21.9 (22.0) | 18.0 (18.0) | 34.1 (34.1) | 31.5 (31.5) |
| valid action latency (ms) | 177 (194) | 178 (195) | 178 (195) | 189 (192) | 167 (186) |
| update latency, intensive warm (ms) | 162 (179) | 162 (179) | 178 (195) | 186 (191) | 182 (186) |
| INP (ms) | 32 (40) | 32 | 16 (24) | 24 (32) | 24 |

## D-mini — local (timing series)

| Metric | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|
| cold FCP (ms) | 52 | 68 | 52 (56) | 88 (92) | 84 |
| cold FVP (ms) | 19 (20) | 50 (53) | 36 (38) | 54 (68) | 53 (55) |
| cold interactive from TTFB (ms) | 34 (35) | 46 (49) | 46 (50) | 59 (62) | 56 |
| warm FVP (ms) | 12 (17) | 12 (16) | 5 (13) | 37 (39) | 31 (33) |
| cold load (KiB) | 26.4 (26.4) | 21.9 (22.0) | 18.0 (18.0) | 34.1 (34.1) | 31.5 (31.5) |
| valid action latency (ms) | 30 | 30 | 30 | 30 | 27 (28) |
| update latency, intensive warm (ms) | 30 (31) | 30 (31) | 30 (31) | 30 | 27 (28) |
| INP (ms) | 16 | 16 | 16 | 32 | 16 (32) |

## D-mini — bytes (bytes-only series)

| Metric | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|
| cold load (KiB) | 26.4 (26.4) | 21.9 (21.9) | 18.0 (18.0) | 34.1 (34.1) | 31.5 (31.5) |
| warm load (KiB) | 7.8 (7.8) | 6.7 (6.7) | 4.0 (4.0) | 3.2 (3.2) | 3.2 (3.2) |
| typical session (KiB) | 34.2 (34.3) | 29.8 (29.8) | 24.0 (24.0) | 40.1 (40.1) | 37.5 (37.5) |
| bytes per update, warm (B) | 1625 (1627) | 1625 (1627) | 1237 (1239) | 1237 (1239) | 1237 (1239) |
| bytes per update, cold (B) | 1625 (1627) | 1625 (1627) | 1237 (1238) | 1237 (1238) | 1237 (1238) |
| transfer response on the wire (B, HAR) | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED |

## Sprint 7 views (Aegis DOM) — 4G + CPU ×4 (timing series)

| Metric | 03 DOM guide | 03 DOM agencies | 03 DOM cobranza |
|---|---:|---:|---:|
| cold FCP (ms) | 300 (304) | 280 (296) | 260 |
| cold FVP (ms) | 212 (248) | 219 (225) | 214 (220) |
| cold interactive from TTFB (ms) | 332 (338) | 295 (297) | 301 |
| warm FVP (ms) | 180 (188) | 181 (182) | 186 (203) |
| cold load (KiB) | 24.7 (24.7) | 18.6 (18.6) | 20.0 (20.0) |
| warm load (KiB) | 4.8 (4.9) | 4.6 (4.6) | 4.4 (4.4) |

## Sprint 7 views (Aegis DOM) — local (timing series)

| Metric | 03 DOM guide | 03 DOM agencies | 03 DOM cobranza |
|---|---:|---:|---:|
| cold FCP (ms) | 60 (64) | 52 (56) | 52 (56) |
| cold FVP (ms) | 36 (37) | 26 (39) | 24 (40) |
| cold interactive from TTFB (ms) | 58 (62) | 47 (48) | 47 (49) |
| warm FVP (ms) | 14 (17) | 6 (16) | 2 (15) |
| cold load (KiB) | 24.7 (24.7) | 18.6 | 20.0 (20.0) |
| warm load (KiB) | 4.8 | 4.6 (4.6) | 4.4 (4.4) |

## Sprint 7 views — bytes per operation (request + response, wire) and event round trip

### bytes-only (bytes)

| View | Operation | Bytes (B) | Requests | Round trip (ms) |
|---|---|---:|---:|---:|
| 03 DOM guide | add a line | 1152 | 1 | 4 |
| 03 DOM guide | recalculate a line | 1135 | 1 | 4 |
| 03 DOM guide | remove a line | 1139 | 1 | 4 |
| 03 DOM guide | search agencies | 1074 | 1 | 3 |
| 03 DOM agencies | paginate | 1476 | 1 | 4 |
| 03 DOM agencies | search | 1688 | 1 | 4 |
| 03 DOM agencies | row action (toggle) | 1224 | 1 | 6 |
| 03 DOM cobranza | update the chart (2025) | 1642 | 1 | 5 |
| 03 DOM cobranza | update the chart (2026) | 1572 | 1 | 5 |
| 01-react-spa dashboard | refresh without change | 874 | 1 | 16 |
| 01-react-spa dashboard | refresh with change | 1478 | 1 | 17 |
| 01-react-spa transactions | change page | 2395 | 1 | 23 |
| 01-react-spa transactions | search | 1839 | 1 | 22 |
| 01-react-spa transactions | sort | 1903 | 1 | 20 |
| 02-react-astro dashboard | refresh without change | 874 | 1 | 15 |
| 02-react-astro dashboard | refresh with change | 1478 | 1 | 17 |
| 02-react-astro transactions | change page | 2395 | 1 | 23 |
| 02-react-astro transactions | search | 1839 | 1 | 22 |
| 02-react-astro transactions | sort | 1903 | 1 | 20 |
| 02-react-astro-css dashboard | refresh without change | 874 | 1 | 15 |
| 02-react-astro-css dashboard | refresh with change | 1477 | 1 | 16 |
| 02-react-astro-css transactions | change page | 2395 | 1 | 25 |
| 02-react-astro-css transactions | search | 1839 | 1 | 20 |
| 02-react-astro-css transactions | sort | 1903 | 1 | 21 |
| 04-vanilla dashboard | refresh without change | 874 | 1 | 16 |
| 04-vanilla dashboard | refresh with change | 1477 | 1 | 16 |
| 04-vanilla transactions | change page | 2395 | 1 | 22 |
| 04-vanilla transactions | search | 1839 | 1 | 22 |
| 04-vanilla transactions | sort | 1903 | 1 | 22 |
| 04-vanilla-css dashboard | refresh without change | 874 | 1 | 15 |
| 04-vanilla-css dashboard | refresh with change | 1477 | 1 | 17 |
| 04-vanilla-css transactions | change page | 2395 | 1 | 22 |
| 04-vanilla-css transactions | search | 1839 | 1 | 21 |
| 04-vanilla-css transactions | sort | 1903 | 1 | 22 |
| 05-htmx dashboard | refresh without change | 981 | 1 | 16 |
| 05-htmx dashboard | refresh with change | 1949 | 1 | 16 |
| 05-htmx transactions | change page | 2548 | 1 | 23 |
| 05-htmx transactions | search | 2102 | 1 | 21 |
| 05-htmx transactions | sort | 2153 | 1 | 21 |
| 05-htmx-css dashboard | refresh without change | 981 | 1 | 15 |
| 05-htmx-css dashboard | refresh with change | 1950 | 1 | 16 |
| 05-htmx-css transactions | change page | 2548 | 1 | 22 |
| 05-htmx-css transactions | search | 2102 | 1 | 20 |
| 05-htmx-css transactions | sort | 2153 | 1 | 20 |
| 03 DOM dashboard | refresh without change | 1064 | 1 | 14 |
| 03 DOM dashboard | refresh with change | 1302 | 1 | 15 |
| 03 DOM transactions | change page | 2380 | 1 | 24 |
| 03 DOM transactions | search | 1975 | 1 | 22 |
| 03 DOM transactions | sort | 2037 | 1 | 21 |

### 4G + CPU ×4 (round trip)

| View | Operation | Bytes (B) | Requests | Round trip (ms) |
|---|---|---:|---:|---:|
| 03 DOM guide | add a line | 1152 | 1 | 171 |
| 03 DOM guide | recalculate a line | 1135 | 1 | 168 |
| 03 DOM guide | remove a line | 1139 | 1 | 171 |
| 03 DOM guide | search agencies | 1074 | 1 | 169 |
| 03 DOM agencies | paginate | 1476 | 1 | 169 |
| 03 DOM agencies | search | 1688 | 1 | 167 |
| 03 DOM agencies | row action (toggle) | 1224 | 1 | 168 |
| 03 DOM cobranza | update the chart (2025) | 1642 | 1 | 164 |
| 03 DOM cobranza | update the chart (2026) | 1572 | 1 | 170 |
| 01-react-spa dashboard | refresh without change | 874 | 1 | 155 |
| 01-react-spa dashboard | refresh with change | 1446 | 1 | 158 |
| 01-react-spa transactions | change page | 2384 | 1 | 164 |
| 01-react-spa transactions | search | 1839 | 1 | 158 |
| 01-react-spa transactions | sort | 1903 | 1 | 158 |
| 02-react-astro dashboard | refresh without change | 874 | 1 | 158 |
| 02-react-astro dashboard | refresh with change | 1447 | 1 | 156 |
| 02-react-astro transactions | change page | 2384 | 1 | 165 |
| 02-react-astro transactions | search | 1839 | 1 | 157 |
| 02-react-astro transactions | sort | 1903 | 1 | 157 |
| 02-react-astro-css dashboard | refresh without change | 874 | 1 | 156 |
| 02-react-astro-css dashboard | refresh with change | 1445 | 1 | 155 |
| 02-react-astro-css transactions | change page | 2384 | 1 | 162 |
| 02-react-astro-css transactions | search | 1839 | 1 | 160 |
| 02-react-astro-css transactions | sort | 1903 | 1 | 157 |
| 04-vanilla dashboard | refresh without change | 874 | 1 | 156 |
| 04-vanilla dashboard | refresh with change | 1446 | 1 | 155 |
| 04-vanilla transactions | change page | 2384 | 1 | 165 |
| 04-vanilla transactions | search | 1839 | 1 | 155 |
| 04-vanilla transactions | sort | 1903 | 1 | 157 |
| 04-vanilla-css dashboard | refresh without change | 874 | 1 | 155 |
| 04-vanilla-css dashboard | refresh with change | 1447 | 1 | 155 |
| 04-vanilla-css transactions | change page | 2384 | 1 | 163 |
| 04-vanilla-css transactions | search | 1839 | 1 | 156 |
| 04-vanilla-css transactions | sort | 1903 | 1 | 156 |
| 05-htmx dashboard | refresh without change | 981 | 1 | 156 |
| 05-htmx dashboard | refresh with change | 1910 | 1 | 158 |
| 05-htmx transactions | change page | 2547 | 1 | 168 |
| 05-htmx transactions | search | 2102 | 1 | 157 |
| 05-htmx transactions | sort | 2153 | 1 | 159 |
| 05-htmx-css dashboard | refresh without change | 981 | 1 | 156 |
| 05-htmx-css dashboard | refresh with change | 1910 | 1 | 157 |
| 05-htmx-css transactions | change page | 2547 | 1 | 166 |
| 05-htmx-css transactions | search | 2102 | 1 | 156 |
| 05-htmx-css transactions | sort | 2153 | 1 | 158 |
| 03 DOM dashboard | refresh without change | 1064 | 1 | 161 |
| 03 DOM dashboard | refresh with change | 1302 | 1 | 167 |
| 03 DOM transactions | change page | 2377 | 1 | 174 |
| 03 DOM transactions | search | 1975 | 1 | 163 |
| 03 DOM transactions | sort | 2037 | 1 | 166 |

## H-INFO-MIN — bytes per session after n updates (bytes-only series, informative)

| Target | start | B(1) | B(5) | B(20) | B(100) |
|---|---|---:|---:|---:|---:|
| 01-react-spa | cold | 77358 | 82062 | 99713 | 193874 |
| 01-react-spa | warm | 4831 | 9535 | 27186 | 121347 |
| 02-react-astro | cold | 83751 | 88455 | 106106 | 200267 |
| 02-react-astro | warm | 5959 | 10663 | 28314 | 122475 |
| 02-react-astro (CSS control) | cold | 81920 | 86624 | 104275 | 198436 |
| 02-react-astro (CSS control) | warm | 7482 | 12186 | 29837 | 123998 |
| 04-vanilla | cold | 12992 | 17696 | 35347 | 129508 |
| 04-vanilla | warm | 7545 | 12249 | 29900 | 124061 |
| 04-vanilla (CSS control) | cold | 9785 | 14489 | 32140 | 126301 |
| 04-vanilla (CSS control) | warm | 6331 | 11035 | 28686 | 122847 |
| 05-htmx | cold | 26791 | 34261 | 62281 | 211830 |
| 05-htmx | warm | 8150 | 15620 | 43662 | 193274 |
| 05-htmx (CSS control) | cold | 23959 | 31426 | 59456 | 209034 |
| 05-htmx (CSS control) | warm | 8307 | 15778 | 43819 | 193464 |
| 03 DOM | cold | 17050 | 21726 | 39283 | 132965 |
| 03 DOM | warm | 4936 | 9612 | 27169 | 120851 |
| 03 Visual | cold | 33780 | 38456 | 56013 | 149695 |
| 03 Visual | warm | 4076 | 8752 | 26309 | 119991 |
| 03 Pure | cold | 31087 | 35763 | 53320 | 147002 |
| 03 Pure | warm | 4027 | 8703 | 26260 | 119942 |
| 05-htmx (D-mini) | cold | 28662 | 35158 | 59503 | 189537 |
| 05-htmx (D-mini) | warm | 9627 | 16123 | 40468 | 170502 |
| 05-htmx (CSS control) (D-mini) | cold | 24094 | 30590 | 54935 | 184972 |
| 05-htmx (CSS control) (D-mini) | warm | 8455 | 14951 | 39296 | 169330 |
| 03 DOM (D-mini) | cold | 19675 | 24603 | 43126 | 142095 |
| 03 DOM (D-mini) | warm | 5364 | 10307 | 28826 | 127782 |
| 03 Visual (D-mini) | cold | 36141 | 41075 | 59599 | 158559 |
| 03 Visual (D-mini) | warm | 4562 | 9505 | 28024 | 126980 |
| 03 Pure (D-mini) | cold | 33450 | 38388 | 56912 | 155868 |
| 03 Pure (D-mini) | warm | 4513 | 9456 | 27975 | 126931 |

## Measured criteria (ADR-029 §4)

| Criterion | Numbers | Verdict |
|---|---|---|
| H-BOOT-ARCH | cold FVP 4G: Aegis DOM 207 ms; controls 02-react-astro (CSS control) 212, 05-htmx (CSS control) 203, 04-vanilla (CSS control) 567 ms; best 05-htmx (CSS control); ratio 1.02 | PARTIALLY VERIFIED |
| (CSS share) | originals: 02-react-astro 367 → control 212 ms; 05-htmx 364 → control 203 ms; 04-vanilla 599 → control 567 ms | informative |
| Regression H-BOOT v3 | cold FVP 4G: Aegis 207 ms, Astro 367 ms, ratio 0.56 | HOLDS |
| Regression H-INTERACTIVE v2 | cold interactive from TTFB 4G: Aegis 276 ms, Astro 864 ms | VERIFIED |
| Regression H-WIRE-A | warm bytes per update: Aegis 1171 B; 01 1177, 02 1177, 04 1177; HTMX 1870 B | VERIFIED |
| Regression H-WIRE-D | warm bytes per update: d̄ 1237 B, f̄ 1625 B | VERIFIED |
| H-MODULE-BUDGETS (Scenario A downloads) | /_aegis/r/aegis-core.937b0d1d161b.js 8143 B; inline scripts 0 | core only |

## Critical path of a cold first paint (4G + CPU ×4)

| Target | TTFB | document end | CSS requests | CSS bytes | CSS blocking | FCP | FVP | interactive from TTFB |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 02-react-astro | 151 | 172 | 1 | 3106 | 199 | 400 | 373 | 863 |
| 05-htmx | 151 | 158 | 1 | 3733 | 214 | 408 | 367 | 305 |
| 04-vanilla | 151 | 158 | 1 | 3733 | 207 | 400 | 593 | 287 |
| 02-react-astro (CSS control) | 151 | 179 | 0 | 0 | 0 | 248 | 207 | 739 |
| 04-vanilla (CSS control) | 151 | 165 | 0 | 0 | 0 | 240 | 573 | 266 |
| 05-htmx (CSS control) | 151 | 165 | 0 | 0 | 0 | 244 | 206 | 298 |
| 03 DOM | 151 | 172 | 0 | 0 | 0 | 240 | 213 | 282 |

### 02-react-astro — requests until interactive (first run)

| Path | Type | Priority (initial → final) | Render-blocking | Start | Response start | End | Encoded B |
|---|---|---|---|---:|---:|---:|---:|
| `/secure-transfer` | Document | VeryHigh → VeryHigh | — | 0 | 159 | 172 | 4050 |
| `/_astro/jsx-runtime.pP1DpbCq.css` | Stylesheet | VeryHigh → VeryHigh | blocking | 179 | 344 | 365 | 3106 |
| `/_astro/secure-transfer.astro_astro_type_script_index_0_lang.DiPHvPjR.js` | Script | High → High | non-blocking | 181 | 353 | 351 | 873 |
| `/_astro/SecureTransferView.BR2I9Uwt.js` | Script | High → High | non-blocking | 379 | 538 | 537 | 1223 |
| `/_astro/client.Dnm24enK.js` | Script | High → High | non-blocking | 382 | 855 | 851 | 57306 |
| `/_astro/metrics.D3vdcCOl.js` | Script | High → High | non-blocking | 404 | 567 | 566 | 1070 |
| `/_astro/jsx-runtime.Bkqj8_DS.js` | Script | High → High | non-blocking | 539 | 703 | 702 | 1080 |
| `/_astro/TransferNotice.IYh9HZNX.js` | Script | High → High | non-blocking | 540 | 731 | 730 | 1960 |
| `/_astro/useBenchmarkReport.Dz3zLjDU.js` | Script | High → High | non-blocking | 540 | 717 | 716 | 722 |
| `/_astro/rolldown-runtime.DN1TCW_I.js` | Script | High → High | non-blocking | 704 | 859 | 858 | 648 |
| `/_astro/react.Cg_pLmHK.js` | Script | High → High | non-blocking | 718 | 889 | 888 | 3294 |

### 05-htmx — requests until interactive (first run)

| Path | Type | Priority (initial → final) | Render-blocking | Start | Response start | End | Encoded B |
|---|---|---|---|---:|---:|---:|---:|
| `/secure-transfer` | Document | VeryHigh → VeryHigh | — | 0 | 159 | 158 | 1509 |
| `/static/styles.css` | Stylesheet | VeryHigh → VeryHigh | blocking | 175 | 338 | 373 | 3733 |
| `/static/htmx.min.js` | Script | High → High | non-blocking | 176 | 438 | 437 | 16000 |
| `/static/network-errors.js` | Script | High → High | non-blocking | 176 | 353 | 352 | 1158 |

### 04-vanilla — requests until interactive (first run)

| Path | Type | Priority (initial → final) | Render-blocking | Start | Response start | End | Encoded B |
|---|---|---|---|---:|---:|---:|---:|
| `/secure-transfer` | Document | VeryHigh → VeryHigh | — | 0 | 158 | 158 | 1144 |
| `/static/styles.css` | Stylesheet | VeryHigh → VeryHigh | blocking | 174 | 337 | 365 | 3733 |
| `/static/app.js` | Script | High → High | non-blocking | 175 | 359 | 357 | 2827 |
| `/api/session` | Fetch | High → High | non-blocking | 437 | 594 | 594 | 427 |
| `/api/accounts` | Fetch | High → High | non-blocking | 438 | 602 | 601 | 573 |

### 02-react-astro (CSS control) — requests until interactive (first run)

| Path | Type | Priority (initial → final) | Render-blocking | Start | Response start | End | Encoded B |
|---|---|---|---|---:|---:|---:|---:|
| `/secure-transfer` | Document | VeryHigh → VeryHigh | — | 0 | 162 | 180 | 5575 |
| `/_astro/secure-transfer.astro_astro_type_script_index_0_lang.DiPHvPjR.js` | Script | High → High | non-blocking | 197 | 361 | 360 | 914 |
| `/_astro/SecureTransferView.BR2I9Uwt.js` | Script | High → High | non-blocking | 225 | 381 | 381 | 1264 |
| `/_astro/client.Dnm24enK.js` | Script | High → High | non-blocking | 227 | 699 | 696 | 57347 |
| `/_astro/metrics.D3vdcCOl.js` | Script | High → High | non-blocking | 364 | 525 | 524 | 1111 |
| `/_astro/jsx-runtime.Bkqj8_DS.js` | Script | High → High | non-blocking | 384 | 579 | 546 | 1121 |
| `/_astro/TransferNotice.IYh9HZNX.js` | Script | High → High | non-blocking | 384 | 583 | 574 | 2001 |
| `/_astro/useBenchmarkReport.Dz3zLjDU.js` | Script | High → High | non-blocking | 384 | 580 | 560 | 763 |
| `/_astro/rolldown-runtime.DN1TCW_I.js` | Script | High → High | non-blocking | 585 | 739 | 739 | 689 |
| `/_astro/react.Cg_pLmHK.js` | Script | High → High | non-blocking | 585 | 761 | 760 | 3335 |

### 04-vanilla (CSS control) — requests until interactive (first run)

| Path | Type | Priority (initial → final) | Render-blocking | Start | Response start | End | Encoded B |
|---|---|---|---|---:|---:|---:|---:|
| `/secure-transfer` | Document | VeryHigh → VeryHigh | — | 0 | 159 | 165 | 2234 |
| `/static/app.js` | Script | High → High | non-blocking | 192 | 360 | 358 | 2868 |
| `/api/session` | Fetch | High → High | non-blocking | 414 | 573 | 573 | 427 |
| `/api/accounts` | Fetch | High → High | non-blocking | 415 | 580 | 579 | 573 |

### 05-htmx (CSS control) — requests until interactive (first run)

| Path | Type | Priority (initial → final) | Render-blocking | Start | Response start | End | Encoded B |
|---|---|---|---|---:|---:|---:|---:|
| `/secure-transfer` | Document | VeryHigh → VeryHigh | — | 0 | 160 | 166 | 2934 |
| `/static/htmx.min.js` | Script | High → High | non-blocking | 194 | 438 | 437 | 16041 |
| `/static/network-errors.js` | Script | High → High | non-blocking | 195 | 367 | 366 | 1199 |

### 03 DOM — requests until interactive (first run)

| Path | Type | Priority (initial → final) | Render-blocking | Start | Response start | End | Encoded B |
|---|---|---|---|---:|---:|---:|---:|
| `/dom/secure-transfer` | Document | VeryHigh → VeryHigh | — | 0 | 161 | 173 | 3022 |
| `/_aegis/m/secure-transfer.7a514dd4cfc3.json` | Other | Low → Low (preload) | non-blocking | 194 | 352 | 365 | 1905 |
| `/_aegis/r/aegis-core.937b0d1d161b.js` | Script | Low → Low | non-blocking | 196 | 409 | 409 | 9026 |

## Server cost per page view (informative)

| Target | p50 ms | p95 ms | CPU ms/view | encoded B | decoded B |
|---|---:|---:|---:|---:|---:|
| 02-react-astro | 3.324 | 4.416 | 2.47 | 2842 | 6793 |
| 03-aegis-dom [slots] | 1.821 | 2.204 | 1.18 | 2077 | 5009 |
| 03-aegis-dom device-panel [slots] | 2.424 | 3.086 | 1.85 | 2320 | 8976 |
| 03-aegis-dom guide | 1.858 | 2.231 | 1.7 | 3076 | 9863 |
| 03-aegis-dom agencies | 2.031 | 2.417 | 1.41 | 2966 | 12573 |
| 03-aegis-dom cobranza | 3.777 | 4.265 | 1.87 | 2645 | 8314 |
| 02-react-astro dashboard | 15.624 | 18.201 | 4.06 | 4553 | 15660 |
| 02-react-astro transactions | 22.769 | 26.073 | 6.89 | 6320 | 39091 |
| 03-aegis-dom dashboard | 13.29 | 15.124 | 1.96 | 3120 | 11777 |
| 03-aegis-dom transactions | 18.133 | 21.543 | 2.94 | 4197 | 25036 |

| Target (breakdown pass) | session | query | token | projection | compress | send | remainder | total |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 02-react-astro | 0.005 | 0.860 | — | — | 0.649 | 0.039 | 1.065 | 2.599 |
| 03-aegis-dom [slots] | 0.005 | 0.861 | 0.041 | 0.011 | — | 0.030 | 0.505 | 1.468 |
| 03-aegis-dom device-panel [slots] | 0.005 | 1.212 | 0.041 | 0.025 | — | 0.029 | 0.611 | 1.932 |
| 03-aegis-dom guide | 0.005 | 0.591 | 0.042 | 0.038 | — | 0.033 | 0.587 | 1.318 |
| 03-aegis-dom agencies | 0.005 | 0.964 | 0.044 | 0.036 | — | 0.034 | 0.589 | 1.676 |
| 03-aegis-dom cobranza | 0.005 | 2.470 | 0.043 | 0.027 | — | 0.033 | 0.693 | 3.286 |
| 02-react-astro dashboard | 0.006 | — | — | — | 0.809 | 0.041 | 14.758 | 15.622 |
| 02-react-astro transactions | 0.006 | — | — | — | 0.953 | 0.049 | 21.739 | 22.756 |
| 03-aegis-dom dashboard | 0.006 | 12.439 | 0.060 | 0.036 | — | 0.041 | 0.763 | 13.355 |
| 03-aegis-dom transactions | 0.007 | 16.213 | 0.067 | 0.097 | — | 0.046 | 1.134 | 17.588 |

## Scenario A, data latency 0 ms — 4G + CPU ×4

| Metric | 01-react-spa | 02-react-astro | 02-react-astro (CSS control) | 04-vanilla | 04-vanilla (CSS control) | 05-htmx | 05-htmx (CSS control) | 03 DOM |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1064 (1084) | 396 (416) | 256 (260) | 404 (452) | 240 (244) | 400 (404) | 248 (256) | 244 (260) |
| cold FVP (ms) | 1222 (1255) | 367 (378) | 212 (215) | 599 (601) | 567 (579) | 364 (365) | 203 (215) | 207 (209) |
| cold interactive from TTFB (ms) | 1085 (1110) | 864 (888) | 745 (755) | 291 (296) | 264 (267) | 300 (302) | 295 (302) | 276 (277) |
| cold CLS | 0.0203 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 581 (597) | 179 (185) | 185 (200) | 500 (536) | 488 (507) | 328 (330) | 181 (213) | 181 (202) |
| cold load (KiB) | 74.4 | 80.6 (80.6) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 (24.3) | 21.6 | 15.5 (15.5) |

## Scenario B (dashboard), data latency 0 ms — 4G + CPU ×4

| Metric | 01-react-spa dashboard | 02-react-astro dashboard | 02-react-astro-css dashboard | 04-vanilla dashboard | 04-vanilla-css dashboard | 05-htmx dashboard | 05-htmx-css dashboard | 03 DOM dashboard |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1056 (1072) | 372 (376) | 280 (312) | 408 (412) | 232 (236) | 428 (440) | 264 (284) | 264 (276) |
| cold FVP (ms) | 1221 (1238) | 371 (372) | 208 (220) | 605 (616) | 577 (589) | 383 (387) | 215 (228) | 213 (221) |
| cold interactive from TTFB (ms) | 1099 (1117) | 852 (854) | 719 (731) | 297 (300) | 271 (277) | 316 (317) | 302 (309) | 301 (306) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 582 (587) | 177 (202) | 181 (207) | 503 (507) | 490 (507) | 332 (341) | 178 (180) | 205 (216) |
| cold load (KiB) | 74.7 (74.7) | 81.0 (81.1) | 78.4 (78.4) | 13.2 (13.2) | 7.8 (7.8) | 27.0 (27.0) | 21.8 (21.8) | 20.3 (20.3) |

## Scenario C (/transactions), data latency 0 ms — 4G + CPU ×4

| Metric | 01-react-spa transactions | 02-react-astro transactions | 02-react-astro-css transactions | 04-vanilla transactions | 04-vanilla-css transactions | 05-htmx transactions | 05-htmx-css transactions | 03 DOM transactions |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1072 (1100) | 372 (376) | 304 (324) | 412 (420) | 248 (260) | 452 (464) | 300 (304) | 300 (308) |
| cold FVP (ms) | 1245 (1263) | 384 (389) | 215 (217) | 623 (634) | 586 (591) | 380 (385) | 213 (224) | 219 (230) |
| cold interactive from TTFB (ms) | 1135 (1161) | 871 (980) | 729 (734) | 308 (311) | 270 (274) | 323 (327) | 300 (304) | 339 (340) |
| cold CLS | 0.0002 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 600 (624) | 182 (207) | 189 (206) | 522 (530) | 502 (505) | 339 (347) | 189 (217) | 180 (226) |
| cold load (KiB) | 75.5 (75.6) | 82.9 (82.9) | 80.3 (80.4) | 14.4 (14.4) | 9.1 (9.1) | 27.9 (27.9) | 22.9 (22.9) | 25.5 (25.6) |

## Sprint 7 views, data latency 0 ms — 4G + CPU ×4

| Metric | 03 DOM guide | 03 DOM agencies | 03 DOM cobranza |
|---|---:|---:|---:|
| cold FCP (ms) | 300 (304) | 280 (296) | 260 |
| cold FVP (ms) | 212 (248) | 219 (225) | 214 (220) |
| cold interactive from TTFB (ms) | 332 (338) | 295 (297) | 301 |
| cold CLS | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 180 (188) | 181 (182) | 186 (203) |
| cold load (KiB) | 24.7 (24.7) | 18.6 (18.6) | 20.0 (20.0) |

## Scenario A, data latency 30 ms — 4G + CPU ×4

| Metric | 01-react-spa @30ms | 02-react-astro @30ms | 02-react-astro-css @30ms | 04-vanilla @30ms | 04-vanilla-css @30ms | 05-htmx @30ms | 05-htmx-css @30ms | 03 DOM @30ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1064 (1068) | 468 (472) | 280 (312) | 400 (460) | 256 (288) | 440 (456) | 260 (264) | 264 (280) |
| cold FVP (ms) | 1280 (1288) | 442 (445) | 233 (242) | 645 (649) | 646 (715) | 403 (410) | 226 (244) | 230 (241) |
| cold interactive from TTFB (ms) | 1137 (1146) | 858 (874) | 722 (745) | 275 (285) | 270 (333) | 276 (285) | 293 (315) | 270 (284) |
| cold CLS | 0.0203 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 627 (651) | 237 (256) | 217 (224) | 542 (544) | 540 (545) | 371 (380) | 198 (217) | 194 (200) |
| cold load (KiB) | 74.4 | 80.7 (80.7) | 78.9 (78.9) | 11.5 | 8.4 | 24.3 | 21.6 (21.6) | 15.5 (15.5) |

## Scenario B (dashboard), data latency 30 ms — 4G + CPU ×4

| Metric | 01-react-spa dashboard @30ms | 02-react-astro dashboard @30ms | 02-react-astro-css dashboard @30ms | 04-vanilla dashboard @30ms | 04-vanilla-css dashboard @30ms | 05-htmx dashboard @30ms | 05-htmx-css dashboard @30ms | 03 DOM dashboard @30ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1064 (1080) | 476 (484) | 244 (248) | 392 (440) | 244 | 480 (536) | 276 (296) | 280 (348) |
| cold FVP (ms) | 1297 (1314) | 474 (482) | 249 (252) | 654 (662) | 666 (672) | 428 (474) | 218 (242) | 241 (323) |
| cold interactive from TTFB (ms) | 1161 (1176) | 860 (872) | 732 (735) | 268 (270) | 269 (272) | 281 (317) | 324 (334) | 299 (307) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 650 (657) | 278 (285) | 217 (223) | 560 (568) | 553 (557) | 398 (400) | 211 (228) | 219 (228) |
| cold load (KiB) | 74.7 | 81.1 | 78.4 | 13.2 | 7.8 | 27.0 | 21.8 | 20.3 (20.3) |

## Scenario C (/transactions), data latency 30 ms — 4G + CPU ×4

| Metric | 01-react-spa transactions @30ms | 02-react-astro transactions @30ms | 02-react-astro-css transactions @30ms | 04-vanilla transactions @30ms | 04-vanilla-css transactions @30ms | 05-htmx transactions @30ms | 05-htmx-css transactions @30ms | 03 DOM transactions @30ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1088 (1128) | 480 (488) | 248 | 404 (452) | 276 (320) | 496 (504) | 312 (316) | 300 (316) |
| cold FVP (ms) | 1320 (1357) | 489 (500) | 266 (274) | 667 (675) | 663 (799) | 424 (428) | 222 (227) | 229 (244) |
| cold interactive from TTFB (ms) | 1201 (1229) | 871 (888) | 746 (790) | 277 (282) | 273 (343) | 280 (283) | 330 (336) | 371 (384) |
| cold CLS | 0.0002 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 661 (673) | 282 (292) | 251 (263) | 584 (608) | 575 (643) | 409 (412) | 219 (242) | 238 (247) |
| cold load (KiB) | 75.5 | 82.9 | 80.4 | 14.4 | 9.1 | 27.9 | 22.9 | 25.6 (25.6) |

## Sprint 7 views, data latency 30 ms — 4G + CPU ×4

| Metric | 03 DOM guide @30ms | 03 DOM agencies @30ms |
|---|---:|---:|
| cold FCP (ms) | 316 (324) | 288 (304) |
| cold FVP (ms) | 225 (235) | 236 (263) |
| cold interactive from TTFB (ms) | 311 (312) | 272 (319) |
| cold CLS | 0.0000 | 0.0000 |
| warm FVP (ms) | 213 (215) | 208 (221) |
| cold load (KiB) | 24.7 (24.7) | 18.6 (18.6) |

## Scenario A, data latency 100 ms — 4G + CPU ×4

| Metric | 01-react-spa @100ms | 02-react-astro @100ms | 02-react-astro-css @100ms | 04-vanilla @100ms | 04-vanilla-css @100ms | 05-htmx @100ms | 05-htmx-css @100ms | 03 DOM @100ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1052 (1076) | 536 (540) | 328 (332) | 400 (412) | 256 (276) | 516 (528) | 308 (316) | 300 (304) |
| cold FVP (ms) | 1342 (1357) | 505 (514) | 297 (300) | 722 (725) | 717 (726) | 476 (480) | 277 (280) | 277 (279) |
| cold interactive from TTFB (ms) | 1192 (1217) | 865 (872) | 785 (799) | 281 (285) | 270 (285) | 278 (284) | 367 (370) | 332 (334) |
| cold CLS | 0.0203 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 702 (711) | 303 (313) | 272 (278) | 612 (623) | 616 (619) | 444 (447) | 259 (263) | 262 (267) |
| cold load (KiB) | 74.4 | 80.7 (80.7) | 78.9 (78.9) | 11.5 | 8.4 | 24.4 (24.4) | 21.6 (21.6) | 15.5 (15.5) |

## Scenario B (dashboard), data latency 100 ms — 4G + CPU ×4

| Metric | 01-react-spa dashboard @100ms | 02-react-astro dashboard @100ms | 02-react-astro-css dashboard @100ms | 04-vanilla dashboard @100ms | 04-vanilla-css dashboard @100ms | 05-htmx dashboard @100ms | 05-htmx-css dashboard @100ms | 03 DOM dashboard @100ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1060 (1080) | 540 (556) | 248 (260) | 388 (460) | 240 (248) | 548 (560) | 348 (352) | 348 (352) |
| cold FVP (ms) | 1368 (1381) | 539 (554) | 316 (327) | 729 (734) | 735 (742) | 492 (504) | 294 (307) | 297 (307) |
| cold interactive from TTFB (ms) | 1231 (1264) | 864 (870) | 796 (818) | 267 (271) | 270 (275) | 281 (284) | 394 (399) | 369 (375) |
| cold CLS | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 719 (728) | 334 (343) | 289 (297) | 637 (646) | 626 (630) | 461 (463) | 273 (281) | 283 (286) |
| cold load (KiB) | 74.7 | 81.1 | 78.4 | 13.2 | 7.8 | 27.0 | 21.8 | 20.3 (20.3) |

## Scenario C (/transactions), data latency 100 ms — 4G + CPU ×4

| Metric | 01-react-spa transactions @100ms | 02-react-astro transactions @100ms | 02-react-astro-css transactions @100ms | 04-vanilla transactions @100ms | 04-vanilla-css transactions @100ms | 05-htmx transactions @100ms | 05-htmx-css transactions @100ms | 03 DOM transactions @100ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1084 (1092) | 564 | 252 (256) | 456 (464) | 260 (276) | 568 | 376 (384) | 368 (376) |
| cold FVP (ms) | 1376 (1399) | 559 (560) | 331 (339) | 725 (740) | 739 (741) | 493 (503) | 308 (310) | 301 (306) |
| cold interactive from TTFB (ms) | 1257 (1269) | 868 (887) | 852 (866) | 259 (284) | 270 (273) | 283 (288) | 400 (401) | 438 (447) |
| cold CLS | 0.0002 | 0.0000 | 0.0010 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |
| warm FVP (ms) | 748 (752) | 350 (354) | 316 (322) | 659 (676) | 642 (674) | 469 (484) | 290 (293) | 294 (298) |
| cold load (KiB) | 75.5 | 82.9 | 80.4 | 14.4 | 9.1 | 27.9 | 22.9 | 25.6 (25.6) |

## Sprint 7 views, data latency 100 ms — 4G + CPU ×4

| Metric | 03 DOM guide @100ms | 03 DOM agencies @100ms |
|---|---:|---:|
| cold FCP (ms) | 352 (360) | 320 (328) |
| cold FVP (ms) | 301 (310) | 277 (284) |
| cold interactive from TTFB (ms) | 365 (367) | 339 (343) |
| cold CLS | 0.0000 | 0.0000 |
| warm FVP (ms) | 266 (275) | 262 (272) |
| cold load (KiB) | 24.7 (24.7) | 18.6 (18.6) |

## Scenarios B and C — bytes per operation (request + response, wire; bytes-only series) and round trip (4G)

| dashboard | refresh without change (B) | refresh with change (B) | refresh without change 4G (ms) | refresh with change 4G (ms) |
|---|---:|---:|---:|---:|
| 01-react-spa | 874 | 1478 | 155 | 158 |
| 02-react-astro | 874 | 1478 | 158 | 156 |
| 02-react-astro (CSS control) | 874 | 1477 | 156 | 155 |
| 04-vanilla | 874 | 1477 | 156 | 155 |
| 04-vanilla (CSS control) | 874 | 1477 | 155 | 155 |
| 05-htmx | 981 | 1949 | 156 | 158 |
| 05-htmx (CSS control) | 981 | 1950 | 156 | 157 |
| 03 DOM | 1064 | 1302 | 161 | 167 |

| transactions | change page (B) | search (B) | sort (B) | change page 4G (ms) | search 4G (ms) | sort 4G (ms) |
|---|---:|---:|---:|---:|---:|---:|
| 01-react-spa | 2395 | 1839 | 1903 | 164 | 158 | 158 |
| 02-react-astro | 2395 | 1839 | 1903 | 165 | 157 | 157 |
| 02-react-astro (CSS control) | 2395 | 1839 | 1903 | 162 | 160 | 157 |
| 04-vanilla | 2395 | 1839 | 1903 | 165 | 155 | 157 |
| 04-vanilla (CSS control) | 2395 | 1839 | 1903 | 163 | 156 | 156 |
| 05-htmx | 2548 | 2102 | 2153 | 168 | 157 | 159 |
| 05-htmx (CSS control) | 2548 | 2102 | 2153 | 166 | 156 | 158 |
| 03 DOM | 2380 | 1975 | 2037 | 174 | 163 | 166 |

## Sprint 8 criteria — measured numbers (ADR-036)

| Criterion | Numbers | Verdict from these numbers |
|---|---|---|
| H-STREAM | 30 ms: Aegis 230 ms vs best control 05-htmx (CSS control) (02-react-astro (CSS control) 233, 05-htmx (CSS control) 226, 04-vanilla (CSS control) 646), ratio 1.02; 100 ms: Aegis 277 ms vs best 05-htmx (CSS control) (02-react-astro (CSS control) 297, 05-htmx (CSS control) 277, 04-vanilla (CSS control) 717), ratio 1.00 | REFUTED |
| H-CSS-CRITICAL | cold FVP: guide 212, agencies 219, cobranza 214 ms; ratios 0.99 / 1.02; CLS p95 max 0.0000 | VERIFIED |
| H-DASH (bytes) | with a change: Aegis 1302 B vs best 02-react-astro (CSS control) 1477 B, ratio 0.88; without a change: 01-react-spa 874, 02-react-astro 874, 02-react-astro (CSS control) 874, 04-vanilla 874, 04-vanilla (CSS control) 874, 05-htmx 981, 05-htmx (CSS control) 981, 03 DOM 1064 B | VERIFIED |
| H-TRANSACTIONS | change page: Aegis 2380 B vs 01-react-spa 2395 B (0.99); search: Aegis 1975 B vs 01-react-spa 1839 B (1.07); sort: Aegis 2037 B vs 01-react-spa 1903 B (1.07); cold FVP @30 ms: Aegis 229 ms vs 05-htmx (CSS control) (1.03) | REFUTED |
| H-INTERACTIVE-B-C | dashboard: Aegis 301 ms vs Astro control 719 ms (0.42); transactions: 339 vs 729 ms (0.46) | VERIFIED |

## Bytes per operation on the wire behind Caddy (TLS), HTTP/2 vs HTTP/1.1 (informative)

| Operation | 01-react-spa h2 | 01-react-spa h1 | 02-react-astro (CSS control) h2 | 02-react-astro (CSS control) h1 | 04-vanilla (CSS control) h2 | 04-vanilla (CSS control) h1 | 05-htmx (CSS control) h2 | 05-htmx (CSS control) h1 | 03 DOM h2 | 03 DOM h1 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A: a valid transfer | 427 | 1202 | 501 | 1202 | 428 | 1202 | 1162 | 1935 | 483 | 1188 |
| B: refresh without change | 166 | 889 | 166 | 889 | 166 | 889 | 166 | 998 | 301 | 1077 |
| B: refresh with change | 718 | 1487 | 717 | 1486 | 719 | 1487 | 1088 | 1946 | 571 | 1311 |
| C: change page | 1640 | 2422 | 1725 | 2422 | 1629 | 2422 | 1846 | 2585 | 1645 | 2375 |
| C: search | 1083 | 1898 | 1168 | 1898 | 1083 | 1898 | 1394 | 2163 | 1240 | 1988 |
| C: sort | 1133 | 1947 | 1218 | 1947 | 1133 | 1947 | 1425 | 2193 | 1320 | 2067 |
| guide: add a line | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 460 | 1165 |
| guide: recalculate a line | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 431 | 1136 |
| agencies: paginate | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 738 | 1486 |
| cobranza: update the chart | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | 950 | 1655 |

## Server cost with 50 concurrent clients: cluster (3 nodes) and one node, behind Caddy (informative)

| Run | Page | requests/s | p50 ms | p95 ms | p99 ms | failed |
|---|---|---:|---:|---:|---:|---:|
| cluster (3 nodes) | /dom/secure-transfer | 4152.6 | 11.27 | 18.52 | 22.74 | 0 |
| cluster (3 nodes) | /dom/dashboard | 1252.9 | 39.28 | 54.77 | 60.06 | 0 |
| cluster (3 nodes) | /dom/transactions | 926.7 | 52.31 | 76.52 | 85.03 | 0 |
| one node | /dom/secure-transfer | 1717 | 28.19 | 34.83 | 41.75 | 0 |
| one node | /dom/dashboard | 696.5 | 70.3 | 79.95 | 84.65 | 0 |
| one node | /dom/transactions | 507.5 | 96.48 | 109.04 | 112.52 | 0 |

## First-paint diagnosis, replay ablation from a fresh tab (the bench’s cold load) (informative)

| Variant | Encoded B | TTFB | response end | FCP | FVP | FVP − response end |
|---|---:|---:|---:|---:|---:|---:|
| htmx-control | 2120 | 151.10 | 163.50 | 236.00 | 207.10 | 44.00 |
| htmx-control + COOP | 2120 | 151.10 | 163.90 | 240.00 | 208.00 | 44.50 |
| aegis-dom | 2052 | 151.10 | 163.70 | 244.00 | 209.10 | 45.30 |
| aegis-dom − COOP | 2052 | 151.10 | 163.40 | 216.00 | 177.70 | 14.30 |
| aegis-dom − COOP − resume/runtime | 1789 | 151.10 | 163.60 | 212.00 | 173.30 | 10.40 |
| aegis-dom − COOP − resume block | 1927 | 151.10 | 163.40 | 216.00 | 182.70 | 18.60 |
| aegis-dom − COOP − preload | 2011 | 151.00 | 163.40 | 216.00 | 186.30 | 23.10 |
| aegis-dom − COOP − module script | 1962 | 151.10 | 163.70 | 220.00 | 183.30 | 19.80 |
| aegis-dom − COOP − resume block + padding | 2050 | 151.00 | 163.60 | 220.00 | 175.90 | 12.60 |
| aegis-dom − COOP, resume block after the runtime | 2039 | 151.10 | 163.70 | 220.00 | 182.80 | 19.30 |
| aegis-dom − COOP, minified | 2025 | 151.10 | 163.80 | 216.00 | 177.10 | 13.80 |
| aegis-dom with HTMX headers | 2052 | 151.10 | 163.40 | 240.00 | 207.50 | 44.20 |

## First-paint diagnosis, replay ablation from another site’s page (informative)

| Variant | Encoded B | TTFB | response end | FCP | FVP | FVP − response end |
|---|---:|---:|---:|---:|---:|---:|
| htmx-control | 2123 | 151.00 | 162.30 | 216.00 | 177.10 | 15.70 |
| htmx-control + COOP | 2123 | 151.00 | 161.40 | 212.00 | 178.00 | 16.80 |
| aegis-dom | 2050 | 151.00 | 162.60 | 216.00 | 179.30 | 17.20 |
| aegis-dom − COOP | 2050 | 151.00 | 162.20 | 216.00 | 176.90 | 15.10 |
| aegis-dom − COOP − resume block | 1927 | 151.00 | 162.50 | 216.00 | 175.60 | 13.80 |

