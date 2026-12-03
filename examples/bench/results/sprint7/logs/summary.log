# Sprint 7 — measured results (the benchmark machine)

Derived by `examples/bench/sprint7-summary.mjs` from the JSON files in this directory. p50, with p95 in parentheses. Do not edit by hand.

## Scenario A — 4G + CPU ×4 (timing series)

| Metric | 01-react-spa | 02-react-astro | 02-react-astro (CSS control) | 04-vanilla | 04-vanilla (CSS control) | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1064 (1080) | 400 (416) | 240 (248) | 400 (456) | 224 | 408 (416) | 224 (228) | 252 | 604 (648) | 580 (608) |
| cold FVP (ms) | 1229 (1246) | 363 (375) | 208 (215) | 596 (611) | 561 (563) | 364 (368) | 181 (202) | 219 | 746 (775) | 729 (747) |
| cold interactive from TTFB (ms) | 1110 (1125) | 877 (888) | 716 (736) | 296 (304) | 252 (253) | 303 (308) | 282 (289) | 279 (287) | 597 (633) | 582 (601) |
| warm FVP (ms) | 589 (603) | 176 (190) | 178 (186) | 504 (514) | 499 (508) | 331 (336) | 186 (197) | 181 (208) | 339 (340) | 338 (343) |
| cold load (KiB) | 72.5 | 80.6 (80.6) | 78.3 (78.3) | 11.5 | 8.3 | 24.3 (24.3) | 21.4 (21.4) | 15.6 (15.6) | 31.8 | 29.2 |
| valid action latency (ms) | 192 (208) | 192 (205) | 193 (208) | 190 (192) | 192 (193) | 208 (223) | 210 (224) | 193 (207) | 189 (193) | 186 (201) |
| update latency, intensive warm (ms) | 179 (194) | 191 (195) | 188 (194) | 178 (195) | 178 (194) | 192 (196) | 191 (195) | 179 (195) | 177 (193) | 185 (188) |
| INP (ms) | 32 | 32 | 32 (40) | 24 | 16 (24) | 32 | 32 | 24 | 32 (40) | 24 (32) |

## Scenario A — local (timing series)

| Metric | 01-react-spa | 02-react-astro | 02-react-astro (CSS control) | 04-vanilla | 04-vanilla (CSS control) | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 96 (120) | 44 (60) | 44 (48) | 24 (36) | 24 (40) | 36 (40) | 36 (40) | 56 (60) | 88 (96) | 80 (92) |
| cold FVP (ms) | 90 (106) | 33 (47) | 17 (32) | 52 (66) | 51 (64) | 18 | 18 (20) | 35 (48) | 68 | 66 (79) |
| cold interactive from TTFB (ms) | 96 (112) | 60 (79) | 58 (59) | 30 (32) | 29 (41) | 22 (28) | 20 (23) | 42 (45) | 67 (72) | 63 (70) |
| warm FVP (ms) | 47 (108) | 15 (16) | 15 (19) | 32 (35) | 18 (24) | 4 (16) | 4 (10) | 6 (15) | 34 (37) | 35 (37) |
| cold load (KiB) | 72.5 | 80.6 | 78.3 (78.3) | 11.5 | 8.3 | 24.3 (24.3) | 21.4 (21.4) | 15.6 (15.6) | 31.8 | 29.2 |
| valid action latency (ms) | 29 | 29 (30) | 29 (30) | 29 (30) | 29 (30) | 29 (30) | 29 (30) | 30 | 29 (30) | 27 |
| update latency, intensive warm (ms) | 30 | 30 | 30 | 30 | 30 | 30 | 30 | 30 | 30 | 27 |
| INP (ms) | 16 | 16 | 16 | 16 | 16 | 16 | 16 | 16 | 16 (32) | 16 |

## Scenario A — bytes (bytes-only series)

| Metric | 01-react-spa | 02-react-astro | 02-react-astro (CSS control) | 04-vanilla | 04-vanilla (CSS control) | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| cold load (KiB) | 72.5 | 80.6 (80.6) | 78.3 (78.3) | 11.5 | 8.3 | 24.3 (24.3) | 21.4 (21.4) | 15.6 (15.6) | 31.8 | 29.2 |
| warm load (KiB) | 3.6 | 4.6 (4.6) | 6.0 (6.0) | 6.2 | 5.0 | 6.1 (6.1) | 6.1 (6.1) | 3.8 (3.8) | 2.8 | 2.8 |
| typical session (KiB) | 74.8 | 82.9 (82.9) | 80.6 (80.6) | 13.9 | 10.6 | 30.5 (30.5) | 27.6 (27.6) | 19.1 (19.1) | 35.3 | 32.6 |
| bytes per update, warm (B) | 1177 | 1177 | 1177 | 1177 | 1177 | 1871 (1872) | 1871 (1872) | 1171 | 1171 | 1171 |
| bytes per update, cold (B) | 1177 | 1177 | 1177 | 1177 | 1177 | 1870 (1872) | 1870 (1872) | 1171 | 1171 | 1171 |
| transfer response on the wire (B, HAR) | 363 | 363 | 363 | 363 | 363 | 958 (961) | 960 (963) | 365 | 365 | 365 |

## D-mini — 4G + CPU ×4 (timing series)

| Metric | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|
| cold FCP (ms) | 436 (444) | 256 | 284 | 676 (688) | 816 (844) |
| cold FVP (ms) | 367 (382) | 183 (197) | 212 (215) | 791 (811) | 730 (744) |
| cold interactive from TTFB (ms) | 316 (318) | 291 (297) | 296 (305) | 654 (661) | 580 (595) |
| warm FVP (ms) | 330 (342) | 185 (204) | 186 (189) | 347 (367) | 337 (356) |
| cold load (KiB) | 26.4 (26.4) | 21.8 (21.8) | 18.1 (18.1) | 34.1 (34.1) | 31.5 (31.5) |
| valid action latency (ms) | 193 (194) | 193 (194) | 177 (192) | 187 (189) | 181 (184) |
| update latency, intensive warm (ms) | 162 (178) | 175 (179) | 178 (195) | 187 (191) | 182 (186) |
| INP (ms) | 32 (48) | 32 | 24 | 32 | 24 |

## D-mini — local (timing series)

| Metric | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|
| cold FCP (ms) | 48 (52) | 48 (52) | 60 | 96 (100) | 92 (96) |
| cold FVP (ms) | 16 (18) | 16 (19) | 35 | 66 (68) | 66 (68) |
| cold interactive from TTFB (ms) | 30 (35) | 27 (30) | 48 (49) | 63 (64) | 57 (63) |
| warm FVP (ms) | 10 (14) | 9 (19) | 7 (8) | 34 (37) | 29 (36) |
| cold load (KiB) | 26.4 (26.4) | 21.8 (21.8) | 18.1 (18.1) | 34.1 (34.1) | 31.4 (31.5) |
| valid action latency (ms) | 30 | 30 | 30 | 30 | 26 (27) |
| update latency, intensive warm (ms) | 30 (31) | 30 (31) | 30 (31) | 30 | 27 |
| INP (ms) | 16 | 16 | 16 | 16 | 16 |

## D-mini — bytes (bytes-only series)

| Metric | 05-htmx | 05-htmx (CSS control) | 03 DOM | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|
| cold load (KiB) | 26.4 (26.4) | 21.8 (21.8) | 18.1 (18.1) | 34.1 (34.1) | 31.4 (31.5) |
| warm load (KiB) | 7.8 (7.8) | 6.5 (6.5) | 4.1 (4.2) | 3.2 (3.2) | 3.2 (3.2) |
| typical session (KiB) | 34.2 (34.3) | 29.7 (29.7) | 24.1 (24.2) | 40.1 (40.1) | 37.4 (37.5) |
| bytes per update, warm (B) | 1625 (1627) | 1625 (1627) | 1237 (1239) | 1237 (1239) | 1237 (1239) |
| bytes per update, cold (B) | 1625 (1627) | 1625 (1627) | 1237 (1238) | 1237 (1238) | 1237 (1238) |
| transfer response on the wire (B, HAR) | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED |

## Sprint 7 views (Aegis DOM) — 4G + CPU ×4 (timing series)

| Metric | 03 DOM guide | 03 DOM agencies | 03 DOM cobranza |
|---|---:|---:|---:|
| cold FCP (ms) | 444 | 420 (428) | 256 (264) |
| cold FVP (ms) | 371 | 364 (372) | 214 (223) |
| cold interactive from TTFB (ms) | 366 (369) | 319 (356) | 304 (305) |
| warm FVP (ms) | 186 (196) | 181 (194) | 183 (196) |
| cold load (KiB) | 22.0 | 19.9 (19.9) | 20.2 (20.2) |
| warm load (KiB) | 3.5 (3.5) | 3.2 (3.2) | 4.5 (4.5) |

## Sprint 7 views (Aegis DOM) — local (timing series)

| Metric | 03 DOM guide | 03 DOM agencies | 03 DOM cobranza |
|---|---:|---:|---:|
| cold FCP (ms) | 80 (84) | 68 (72) | 56 (60) |
| cold FVP (ms) | 49 (66) | 38 (40) | 39 (40) |
| cold interactive from TTFB (ms) | 62 (65) | 58 (62) | 44 (50) |
| warm FVP (ms) | 13 (17) | 16 (20) | 11 (13) |
| cold load (KiB) | 22.0 (22.0) | 19.9 (19.9) | 20.2 (20.2) |
| warm load (KiB) | 3.5 (3.5) | 3.2 (3.2) | 4.5 (4.5) |

## Sprint 7 views — bytes per operation (request + response, wire) and event round trip

### bytes-only (bytes)

| View | Operation | Bytes (B) | Requests | Round trip (ms) |
|---|---|---:|---:|---:|
| 03 DOM guide | add a line | 1152 | 1 | 4 |
| 03 DOM guide | recalculate a line | 1135 | 1 | 4 |
| 03 DOM guide | remove a line | 1139 | 1 | 4 |
| 03 DOM guide | search agencies | 1074 | 1 | 3 |
| 03 DOM agencies | paginate | 1473 | 1 | 4 |
| 03 DOM agencies | search | 1686 | 1 | 3 |
| 03 DOM agencies | row action (toggle) | 1220 | 1 | 5 |
| 03 DOM cobranza | update the chart (2025) | 1642 | 1 | 5 |
| 03 DOM cobranza | update the chart (2026) | 1572 | 1 | 5 |

### 4G + CPU ×4 (round trip)

| View | Operation | Bytes (B) | Requests | Round trip (ms) |
|---|---|---:|---:|---:|
| 03 DOM guide | add a line | 1152 | 1 | 164 |
| 03 DOM guide | recalculate a line | 1135 | 1 | 173 |
| 03 DOM guide | remove a line | 1139 | 1 | 169 |
| 03 DOM guide | search agencies | 1074 | 1 | 161 |
| 03 DOM agencies | paginate | 1473 | 1 | 166 |
| 03 DOM agencies | search | 1685 | 1 | 165 |
| 03 DOM agencies | row action (toggle) | 1218 | 1 | 163 |
| 03 DOM cobranza | update the chart (2025) | 1642 | 1 | 159 |
| 03 DOM cobranza | update the chart (2026) | 1572 | 1 | 168 |

## H-INFO-MIN — bytes per session after n updates (bytes-only series, informative)

| Target | start | B(1) | B(5) | B(20) | B(100) |
|---|---|---:|---:|---:|---:|
| 01-react-spa | cold | 75406 | 80110 | 97761 | 191922 |
| 01-react-spa | warm | 4831 | 9535 | 27186 | 121347 |
| 02-react-astro | cold | 83685 | 88389 | 106040 | 200201 |
| 02-react-astro | warm | 5903 | 10607 | 28258 | 122419 |
| 02-react-astro (CSS control) | cold | 81383 | 86087 | 103738 | 197899 |
| 02-react-astro (CSS control) | warm | 7325 | 12029 | 29680 | 123841 |
| 04-vanilla | cold | 12992 | 17696 | 35347 | 129508 |
| 04-vanilla | warm | 7545 | 12249 | 29900 | 124061 |
| 04-vanilla (CSS control) | cold | 9703 | 14407 | 32058 | 126219 |
| 04-vanilla (CSS control) | warm | 6249 | 10953 | 28604 | 122765 |
| 05-htmx | cold | 26793 | 34267 | 62314 | 211923 |
| 05-htmx | warm | 8150 | 15624 | 43687 | 193408 |
| 05-htmx (CSS control) | cold | 23800 | 31267 | 59308 | 208979 |
| 05-htmx (CSS control) | warm | 8146 | 15622 | 43683 | 193395 |
| 03 DOM | cold | 17159 | 21835 | 39392 | 133074 |
| 03 DOM | warm | 5046 | 9722 | 27279 | 120961 |
| 03 Visual | cold | 33780 | 38456 | 56013 | 149695 |
| 03 Visual | warm | 4062 | 8738 | 26295 | 119977 |
| 03 Pure | cold | 31067 | 35743 | 53300 | 146982 |
| 03 Pure | warm | 4013 | 8689 | 26246 | 119928 |
| 05-htmx (D-mini) | cold | 28659 | 35155 | 59500 | 189532 |
| 05-htmx (D-mini) | warm | 9626 | 16122 | 40467 | 170501 |
| 05-htmx (CSS control) (D-mini) | cold | 23973 | 30469 | 54814 | 184848 |
| 05-htmx (CSS control) (D-mini) | warm | 8330 | 14826 | 39171 | 169205 |
| 03 DOM (D-mini) | cold | 19816 | 24749 | 43273 | 142235 |
| 03 DOM (D-mini) | warm | 5501 | 10444 | 28963 | 127919 |
| 03 Visual (D-mini) | cold | 36134 | 41067 | 59591 | 158552 |
| 03 Visual (D-mini) | warm | 4554 | 9497 | 28016 | 126972 |
| 03 Pure (D-mini) | cold | 33441 | 38378 | 56902 | 155859 |
| 03 Pure (D-mini) | warm | 4505 | 9448 | 27967 | 126923 |

## Measured criteria (ADR-029 §4)

| Criterion | Numbers | Verdict |
|---|---|---|
| H-BOOT-ARCH | cold FVP 4G: Aegis DOM 219 ms; controls 02-react-astro (CSS control) 208, 05-htmx (CSS control) 181, 04-vanilla (CSS control) 561 ms; best 05-htmx (CSS control); ratio 1.21 | REFUTED |
| (CSS share) | originals: 02-react-astro 363 → control 208 ms; 05-htmx 364 → control 181 ms; 04-vanilla 596 → control 561 ms | informative |
| Regression H-BOOT v3 | cold FVP 4G: Aegis 219 ms, Astro 363 ms, ratio 0.60 | HOLDS |
| Regression H-INTERACTIVE v2 | cold interactive from TTFB 4G: Aegis 279 ms, Astro 877 ms | VERIFIED |
| Regression H-WIRE-A | warm bytes per update: Aegis 1171 B; 01 1177, 02 1177, 04 1177; HTMX 1871 B | VERIFIED |
| Regression H-WIRE-D | warm bytes per update: d̄ 1237 B, f̄ 1625 B | VERIFIED |
| H-MODULE-BUDGETS (Scenario A downloads) | /_aegis/r/aegis-core.553eb59b53b7.js 8144 B; inline scripts 0 | core only |

## Critical path of a cold first paint (4G + CPU ×4)

| Target | TTFB | document end | CSS requests | CSS bytes | CSS blocking | FCP | FVP | interactive from TTFB |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 02-react-astro | 151 | 172 | 1 | 3106 | 200 | 404 | 380 | 881 |
| 05-htmx | 151 | 158 | 1 | 3733 | 220 | 412 | 374 | 311 |
| 04-vanilla | 151 | 158 | 1 | 3733 | 214 | 408 | 608 | 299 |
| 02-react-astro (CSS control) | 151 | 178 | 0 | 0 | 0 | 244 | 211 | 712 |
| 04-vanilla (CSS control) | 151 | 165 | 0 | 0 | 0 | 220 | 567 | 254 |
| 05-htmx (CSS control) | 151 | 164 | 0 | 0 | 0 | 220 | 180 | 286 |
| 03 DOM | 151 | 172 | 0 | 0 | 0 | 244 | 210 | 284 |

### 02-react-astro — requests until interactive (first run)

| Path | Type | Priority (initial → final) | Render-blocking | Start | Response start | End | Encoded B |
|---|---|---|---|---:|---:|---:|---:|
| `/secure-transfer` | Document | VeryHigh → VeryHigh | — | 0 | 158 | 171 | 3999 |
| `/_astro/jsx-runtime.pP1DpbCq.css` | Stylesheet | VeryHigh → VeryHigh | blocking | 181 | 345 | 364 | 3106 |
| `/_astro/secure-transfer.astro_astro_type_script_index_0_lang.DiPHvPjR.js` | Script | High → High | non-blocking | 182 | 353 | 351 | 873 |
| `/_astro/SecureTransferView.Dq6lO1Zy.js` | Script | High → High | non-blocking | 380 | 538 | 537 | 1222 |
| `/_astro/client.Dnm24enK.js` | Script | High → High | non-blocking | 383 | 854 | 851 | 57306 |
| `/_astro/metrics.D3vdcCOl.js` | Script | High → High | non-blocking | 402 | 566 | 565 | 1070 |
| `/_astro/jsx-runtime.COVxbW7g.js` | Script | High → High | non-blocking | 540 | 703 | 701 | 1067 |
| `/_astro/TransferNotice.BImM5Xle.js` | Script | High → High | non-blocking | 540 | 731 | 729 | 1964 |
| `/_astro/useBenchmarkReport.Dz3zLjDU.js` | Script | High → High | non-blocking | 541 | 716 | 715 | 722 |
| `/_astro/rolldown-runtime.DN1TCW_I.js` | Script | High → High | non-blocking | 704 | 859 | 858 | 648 |
| `/_astro/react.Cg_pLmHK.js` | Script | High → High | non-blocking | 718 | 887 | 887 | 3294 |

### 05-htmx — requests until interactive (first run)

| Path | Type | Priority (initial → final) | Render-blocking | Start | Response start | End | Encoded B |
|---|---|---|---|---:|---:|---:|---:|
| `/secure-transfer` | Document | VeryHigh → VeryHigh | — | 0 | 159 | 158 | 1509 |
| `/static/styles.css` | Stylesheet | VeryHigh → VeryHigh | blocking | 178 | 338 | 372 | 3733 |
| `/static/htmx.min.js` | Script | High → High | non-blocking | 178 | 439 | 437 | 16000 |
| `/static/network-errors.js` | Script | High → High | non-blocking | 179 | 353 | 352 | 1158 |

### 04-vanilla — requests until interactive (first run)

| Path | Type | Priority (initial → final) | Render-blocking | Start | Response start | End | Encoded B |
|---|---|---|---|---:|---:|---:|---:|
| `/secure-transfer` | Document | VeryHigh → VeryHigh | — | 0 | 157 | 157 | 1144 |
| `/static/styles.css` | Stylesheet | VeryHigh → VeryHigh | blocking | 175 | 336 | 365 | 3733 |
| `/static/app.js` | Script | High → High | non-blocking | 176 | 358 | 357 | 2827 |
| `/api/session` | Fetch | High → High | non-blocking | 445 | 601 | 601 | 427 |
| `/api/accounts` | Fetch | High → High | non-blocking | 447 | 608 | 607 | 573 |

### 02-react-astro (CSS control) — requests until interactive (first run)

| Path | Type | Priority (initial → final) | Render-blocking | Start | Response start | End | Encoded B |
|---|---|---|---|---:|---:|---:|---:|
| `/secure-transfer` | Document | VeryHigh → VeryHigh | — | 0 | 157 | 178 | 5419 |
| `/_astro/SecureTransferView.Dq6lO1Zy.js` | Script | High → High | non-blocking | 212 | 380 | 379 | 1222 |
| `/_astro/client.Dnm24enK.js` | Script | High → High | non-blocking | 215 | 703 | 700 | 57306 |
| `/_astro/secure-transfer.astro_astro_type_script_index_0_lang.DiPHvPjR.js` | Script | High → High | non-blocking | 216 | 394 | 393 | 873 |
| `/_astro/jsx-runtime.COVxbW7g.js` | Script | High → High | non-blocking | 383 | 545 | 544 | 1067 |
| `/_astro/TransferNotice.BImM5Xle.js` | Script | High → High | non-blocking | 384 | 583 | 579 | 1964 |
| `/_astro/useBenchmarkReport.Dz3zLjDU.js` | Script | High → High | non-blocking | 384 | 559 | 558 | 722 |
| `/_astro/metrics.D3vdcCOl.js` | Script | High → High | non-blocking | 395 | 573 | 572 | 1070 |
| `/_astro/rolldown-runtime.DN1TCW_I.js` | Script | High → High | non-blocking | 547 | 714 | 708 | 648 |
| `/_astro/react.Cg_pLmHK.js` | Script | High → High | non-blocking | 561 | 730 | 729 | 3294 |

### 04-vanilla (CSS control) — requests until interactive (first run)

| Path | Type | Priority (initial → final) | Render-blocking | Start | Response start | End | Encoded B |
|---|---|---|---|---:|---:|---:|---:|
| `/secure-transfer` | Document | VeryHigh → VeryHigh | — | 0 | 158 | 164 | 2193 |
| `/static/app.js` | Script | High → High | non-blocking | 177 | 344 | 343 | 2827 |
| `/api/session` | Fetch | High → High | non-blocking | 403 | 558 | 557 | 427 |
| `/api/accounts` | Fetch | High → High | non-blocking | 404 | 566 | 565 | 573 |

### 05-htmx (CSS control) — requests until interactive (first run)

| Path | Type | Priority (initial → final) | Render-blocking | Start | Response start | End | Encoded B |
|---|---|---|---|---:|---:|---:|---:|
| `/secure-transfer` | Document | VeryHigh → VeryHigh | — | 0 | 158 | 165 | 2855 |
| `/static/htmx.min.js` | Script | High → High | non-blocking | 176 | 416 | 414 | 16000 |
| `/static/network-errors.js` | Script | High → High | non-blocking | 178 | 346 | 344 | 1158 |

### 03 DOM — requests until interactive (first run)

| Path | Type | Priority (initial → final) | Render-blocking | Start | Response start | End | Encoded B |
|---|---|---|---|---:|---:|---:|---:|
| `/dom/secure-transfer` | Document | VeryHigh → VeryHigh | — | 0 | 160 | 171 | 3147 |
| `/_aegis/m/secure-transfer.71dfad8bff41.json` | Other | Low → Low (preload) | non-blocking | 195 | 352 | 358 | 1903 |
| `/_aegis/r/aegis-core.553eb59b53b7.js` | Script | Low → Low | non-blocking | 197 | 408 | 408 | 9027 |

## Server cost per page view (informative)

| Target | p50 ms | p95 ms | CPU ms/view | encoded B | decoded B |
|---|---:|---:|---:|---:|---:|
| 02-react-astro | 3.276 | 4.574 | 2.53 | 2834 | 6792 |
| 03-aegis-dom [slots] | 2.003 | 2.391 | 1 | 2218 | 5469 |
| 03-aegis-dom device-panel [slots] | 2.552 | 2.937 | 1.27 | 2489 | 9436 |
| 03-aegis-dom guide | 1.98 | 2.352 | 1.26 | 1826 | 6513 |
| 03-aegis-dom agencies | 2.139 | 2.515 | 1.08 | 1588 | 8594 |
| 03-aegis-dom cobranza | 3.78 | 4.344 | 1.24 | 2840 | 8858 |

| Target (breakdown pass) | session | query | token | projection | compress | send | remainder | total |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 02-react-astro | 0.005 | 0.848 | — | — | 0.669 | 0.039 | 1.106 | 2.660 |
| 03-aegis-dom [slots] | 0.006 | 0.836 | 0.042 | 0.064 | 0.224 | 0.081 | 0.099 | 1.352 |
| 03-aegis-dom device-panel [slots] | 0.006 | 1.167 | 0.044 | 0.089 | 0.252 | 0.083 | 0.211 | 1.872 |
| 03-aegis-dom guide | 0.006 | 0.641 | 0.043 | 0.094 | 0.214 | 0.082 | 0.167 | 1.260 |
| 03-aegis-dom agencies | 0.006 | 0.922 | 0.043 | 0.083 | 0.200 | 0.082 | 0.174 | 1.523 |
| 03-aegis-dom cobranza | 0.006 | 2.346 | 0.044 | 0.100 | 0.269 | 0.088 | 0.190 | 3.066 |

