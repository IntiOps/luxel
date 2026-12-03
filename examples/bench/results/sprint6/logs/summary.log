# Sprint 6 — measured results (the benchmark machine)

Derived by `examples/bench/sprint6-summary.mjs` from the JSON files in this directory. p50, with p95 in parentheses. Do not edit by hand.

## Scenario A — 4G + CPU ×4 (timing series)

| Metric | 01-react-spa | 02-react-astro | 04-vanilla | 05-htmx | 03 DOM (S5 model) | 03 DOM (S6) | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1064 (1080) | 400 (408) | 456 | 404 (420) | 444 | 244 (256) | 584 (592) | 568 (576) |
| cold FVP (ms) | 1229 (1247) | 374 (379) | 582 (598) | 365 | 398 (407) | 210 (214) | 718 (731) | 706 (721) |
| cold interactive from TTFB (ms) | 1100 (1111) | 873 (886) | 269 (287) | 300 (307) | 367 (369) | 274 (276) | 574 (586) | 565 (574) |
| warm FVP (ms) | 591 (611) | 180 (185) | 507 (516) | 316 (332) | 185 (191) | 180 (208) | 330 (344) | 328 (339) |
| cold load (KiB) | 72.5 | 80.6 (80.6) | 11.5 | 24.3 (24.3) | 26.5 (26.5) | 15.6 (15.6) | 31.8 | 29.2 |
| valid action latency (ms) | 192 (207) | 192 (193) | 177 (194) | 193 (211) | 192 (207) | 193 (208) | 189 (193) | 186 (187) |
| update latency, intensive warm (ms) | 178 (195) | 179 (196) | 178 (195) | 179 (196) | 178 (194) | 178 (195) | 177 (194) | 185 (189) |
| INP (ms) | 24 (32) | 32 | 16 (24) | 32 | 24 | 24 | 24 (32) | 24 (32) |

## Scenario A — local (timing series)

| Metric | 01-react-spa | 02-react-astro | 04-vanilla | 05-htmx | 03 DOM (S5 model) | 03 DOM (S6) | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 92 (112) | 48 (52) | 24 | 36 (44) | 68 (76) | 60 (68) | 84 (116) | 80 (84) |
| cold FVP (ms) | 101 (119) | 34 (38) | 54 (67) | 21 (28) | 36 (51) | 37 (48) | 70 (89) | 72 (86) |
| cold interactive from TTFB (ms) | 89 (129) | 62 (69) | 30 (31) | 21 (29) | 51 (59) | 43 (52) | 64 (78) | 65 (73) |
| warm FVP (ms) | 38 (48) | 15 (18) | 24 (28) | 6 (14) | 9 (14) | 7 (11) | 23 (35) | 23 (36) |
| cold load (KiB) | 72.5 | 80.6 (80.6) | 11.5 | 24.3 (24.3) | 26.5 (26.5) | 15.6 (15.6) | 31.8 | 29.2 |
| valid action latency (ms) | 30 | 30 | 30 | 29 (30) | 30 | 30 | 29 (30) | 27 (28) |
| update latency, intensive warm (ms) | 30 (31) | 30 | 30 (31) | 30 (31) | 30 (31) | 30 | 30 | 27 (28) |
| INP (ms) | 16 | 16 | 16 | 16 | 16 | 16 | 16 (32) | 16 (32) |

## Scenario A — bytes (bytes-only series)

| Metric | 01-react-spa | 02-react-astro | 04-vanilla | 05-htmx | 03 DOM (S5 model) | 03 DOM (S6) | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold load (KiB) | 72.5 | 80.6 (80.6) | 11.5 | 24.3 (24.3) | 26.5 (26.5) | 15.6 (15.6) | 31.8 | 29.2 |
| warm load (KiB) | 3.6 | 4.6 (4.6) | 6.2 | 6.1 (6.1) | 2.5 (2.5) | 3.8 (3.8) | 2.8 | 2.8 |
| typical session (KiB) | 74.8 | 82.9 (82.9) | 13.9 | 30.5 (30.5) | 31.2 (31.2) | 19.1 (19.1) | 35.3 | 32.6 |
| bytes per update, warm (B) | 1177 | 1177 | 1177 | 1869 (1870) | 1684 | 1171 | 1171 | 1171 |
| bytes per update, cold (B) | 1177 | 1177 | 1177 | 1869 (1872) | 1684 | 1171 | 1171 | 1171 |
| transfer response on the wire (B, HAR) | 363 | 363 | 363 | 960 (962) | 751 | 365 | 365 | 365 |

## D-mini — 4G + CPU ×4 (timing series)

| Metric | 05-htmx | 03 DOM (S5 model) | 03 DOM (S6) | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|
| cold FCP (ms) | 436 (440) | 468 (472) | 268 (280) | 660 (672) | 808 (836) |
| cold FVP (ms) | 378 (379) | 412 | 216 (236) | 783 (796) | 715 (746) |
| cold interactive from TTFB (ms) | 313 (314) | 373 (381) | 284 (285) | 638 (653) | 569 (595) |
| warm FVP (ms) | 326 (335) | 180 (190) | 185 (195) | 338 (343) | 333 (341) |
| cold load (KiB) | 26.4 (26.4) | 28.5 (28.5) | 17.8 (17.8) | 34.1 (34.1) | 31.4 (31.4) |
| valid action latency (ms) | 178 (195) | 193 (194) | 194 | 189 (190) | 183 (187) |
| update latency, intensive warm (ms) | 162 (178) | 178 (195) | 178 (194) | 185 (191) | 181 (187) |
| INP (ms) | 32 | 24 | 16 (24) | 24 | 24 |

## D-mini — local (timing series)

| Metric | 05-htmx | 03 DOM (S5 model) | 03 DOM (S6) | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|
| cold FCP (ms) | 48 (56) | 76 (80) | 60 (64) | 72 (96) | 88 (96) |
| cold FVP (ms) | 19 (28) | 37 (53) | 36 (47) | 65 (67) | 53 (63) |
| cold interactive from TTFB (ms) | 29 (37) | 65 (67) | 46 (52) | 61 (62) | 54 (61) |
| warm FVP (ms) | 13 (18) | 10 (15) | 13 (15) | 33 (40) | 33 (36) |
| cold load (KiB) | 26.4 (26.4) | 28.5 (28.5) | 17.8 (17.8) | 34.1 (34.1) | 31.4 (31.5) |
| valid action latency (ms) | 30 (31) | 30 | 30 | 30 | 27 (28) |
| update latency, intensive warm (ms) | 30 (31) | 30 (31) | 30 (31) | 30 | 27 (28) |
| INP (ms) | 16 | 16 | 16 | 32 | 16 |

## D-mini — bytes (bytes-only series)

| Metric | 05-htmx | 03 DOM (S5 model) | 03 DOM (S6) | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|
| cold load (KiB) | 26.4 (26.4) | 28.5 (28.5) | 17.8 (17.8) | 34.1 (34.1) | 31.4 (31.5) |
| warm load (KiB) | 7.8 (7.8) | 2.6 (2.7) | 4.1 (4.1) | 3.2 (3.2) | 3.2 (3.2) |
| typical session (KiB) | 34.2 (34.3) | 36.8 (36.8) | 23.8 (23.8) | 40.1 (40.1) | 37.4 (37.5) |
| bytes per update, warm (B) | 1625 (1627) | 1756 (1758) | 1237 (1239) | 1237 (1239) | 1237 (1239) |
| bytes per update, cold (B) | 1625 (1627) | 1755 (1757) | 1237 (1238) | 1237 (1238) | 1237 (1238) |
| transfer response on the wire (B, HAR) | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED | NOT MEASURED |

## H-INFO-MIN — bytes per session after n updates (bytes-only series, informative)

| Target | start | B(1) | B(5) | B(20) | B(100) |
|---|---|---:|---:|---:|---:|
| 01-react-spa | cold | 75406 | 80110 | 97761 | 191922 |
| 01-react-spa | warm | 4831 | 9535 | 27186 | 121347 |
| 02-react-astro | cold | 83686 | 88390 | 106041 | 200202 |
| 02-react-astro | warm | 5905 | 10609 | 28260 | 122421 |
| 04-vanilla | cold | 12992 | 17696 | 35347 | 129508 |
| 04-vanilla | warm | 7545 | 12249 | 29900 | 124061 |
| 05-htmx | cold | 26790 | 34258 | 62291 | 211819 |
| 05-htmx | warm | 8147 | 15611 | 43633 | 193190 |
| 03 DOM (S5 model) | cold | 28806 | 35534 | 60786 | 195508 |
| 03 DOM (S5 model) | warm | 4208 | 10936 | 36188 | 170911 |
| 03 DOM (S6) | cold | 17182 | 21858 | 39415 | 133097 |
| 03 DOM (S6) | warm | 5046 | 9722 | 27279 | 120962 |
| 03 Visual | cold | 33733 | 38409 | 55966 | 149648 |
| 03 Visual | warm | 4062 | 8738 | 26295 | 119977 |
| 03 Pure | cold | 31051 | 35727 | 53284 | 146966 |
| 03 Pure | warm | 4013 | 8689 | 26246 | 119928 |
| 05-htmx (D-mini) | cold | 28665 | 35161 | 59506 | 189540 |
| 05-htmx (D-mini) | warm | 9628 | 16124 | 40469 | 170503 |
| 03 DOM (S5 model) (D-mini) | cold | 30911 | 37920 | 64230 | 204630 |
| 03 DOM (S5 model) (D-mini) | warm | 4474 | 11494 | 37804 | 178318 |
| 03 DOM (S6) (D-mini) | cold | 19479 | 24416 | 42935 | 141897 |
| 03 DOM (S6) (D-mini) | warm | 5475 | 10418 | 28937 | 127893 |
| 03 Visual (D-mini) | cold | 36108 | 41037 | 59559 | 158527 |
| 03 Visual (D-mini) | warm | 4556 | 9499 | 28018 | 126974 |
| 03 Pure (D-mini) | cold | 33430 | 38366 | 56890 | 155848 |
| 03 Pure (D-mini) | warm | 4507 | 9450 | 27969 | 126925 |

## Measured criteria (ADR-022 §6)

| Criterion | Numbers | Verdict |
|---|---|---|
| H-BOOT v3 | cold FVP 4G: Aegis 210 ms, Astro 374 ms, ratio 0.56 | VERIFIED |
| H-INTERACTIVE v2 | cold interactive from TTFB 4G: Aegis 274 ms, Astro 873 ms | VERIFIED |
| H-RUNTIME-MODULES | executables of /dom/secure-transfer: 8168 B on the wire (budget 8 192 B), inline scripts: 0 | bytes within budget — hashes across apps and app strings: see the E2E and conformance results |
| H-WIRE-A | warm bytes per update: Aegis 1171 B; 01 1177, 02 1177, 04 1177; HTMX 1869 B | VERIFIED |
| H-WIRE-D | warm bytes per update: d̄ 1237 B, f̄ 1625 B | VERIFIED |
| Regression: warm FVP | local S6 7 / S5 9 ms (×0.80); 4G S6 180 / S5 185 ms (×0.98) | HOLDS |

## Critical path of a cold first paint (4G + CPU ×4)

| Target | TTFB | document end | CSS requests | CSS bytes | CSS blocking | FCP | FVP | interactive from TTFB |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 02-react-astro | 151 | 172 | 1 | 3106 | 199 | 408 | 376 | 874 |
| 05-htmx | 151 | 158 | 1 | 3733 | 214 | 404 | 367 | 306 |
| 03 DOM (S6) | 151 | 172 | 0 | 0 | 0 | 244 | 211 | 282 |
| 03 DOM (S5 model) | 151 | 165 | 1 | 3923 | 247 | 440 | 403 | 371 |

### 02-react-astro — requests until interactive (first run)

| Path | Type | Priority (initial → final) | Render-blocking | Start | Response start | End | Encoded B |
|---|---|---|---|---:|---:|---:|---:|
| `/secure-transfer` | Document | VeryHigh → VeryHigh | — | 0 | 158 | 171 | 3998 |
| `/_astro/jsx-runtime.pP1DpbCq.css` | Stylesheet | VeryHigh → VeryHigh | blocking | 183 | 344 | 364 | 3106 |
| `/_astro/secure-transfer.astro_astro_type_script_index_0_lang.DiPHvPjR.js` | Script | High → High | non-blocking | 184 | 352 | 350 | 873 |
| `/_astro/SecureTransferView.Dq6lO1Zy.js` | Script | High → High | non-blocking | 384 | 544 | 543 | 1222 |
| `/_astro/client.Dnm24enK.js` | Script | High → High | non-blocking | 387 | 860 | 857 | 57306 |
| `/_astro/metrics.D3vdcCOl.js` | Script | High → High | non-blocking | 412 | 572 | 572 | 1070 |
| `/_astro/jsx-runtime.COVxbW7g.js` | Script | High → High | non-blocking | 546 | 708 | 708 | 1067 |
| `/_astro/TransferNotice.BImM5Xle.js` | Script | High → High | non-blocking | 546 | 736 | 736 | 1964 |
| `/_astro/useBenchmarkReport.Dz3zLjDU.js` | Script | High → High | non-blocking | 547 | 723 | 722 | 722 |
| `/_astro/rolldown-runtime.DN1TCW_I.js` | Script | High → High | non-blocking | 710 | 872 | 865 | 648 |
| `/_astro/react.Cg_pLmHK.js` | Script | High → High | non-blocking | 724 | 895 | 894 | 3294 |

### 05-htmx — requests until interactive (first run)

| Path | Type | Priority (initial → final) | Render-blocking | Start | Response start | End | Encoded B |
|---|---|---|---|---:|---:|---:|---:|
| `/secure-transfer` | Document | VeryHigh → VeryHigh | — | 0 | 158 | 158 | 1509 |
| `/static/styles.css` | Stylesheet | VeryHigh → VeryHigh | blocking | 176 | 338 | 372 | 3733 |
| `/static/htmx.min.js` | Script | High → High | non-blocking | 177 | 438 | 436 | 16000 |
| `/static/network-errors.js` | Script | High → High | non-blocking | 177 | 352 | 351 | 1158 |

### 03 DOM (S6) — requests until interactive (first run)

| Path | Type | Priority (initial → final) | Render-blocking | Start | Response start | End | Encoded B |
|---|---|---|---|---:|---:|---:|---:|
| `/dom/secure-transfer` | Document | VeryHigh → VeryHigh | — | 0 | 159 | 171 | 3139 |
| `/_aegis/m/secure-transfer.27bcd8f7369c.json` | Other | Low → Low (preload) | non-blocking | 193 | 351 | 365 | 1903 |
| `/_aegis/r/aegis-core.3624f6eb3a4f.js` | Script | Low → Low | non-blocking | 194 | 409 | 407 | 9051 |

### 03 DOM (S5 model) — requests until interactive (first run)

| Path | Type | Priority (initial → final) | Render-blocking | Start | Response start | End | Encoded B |
|---|---|---|---|---:|---:|---:|---:|
| `/dom/secure-transfer` | Document | VeryHigh → VeryHigh | — | 0 | 161 | 165 | 1787 |
| `/_aegis/r/aegis-runtime.f0a62a6eb423.js` | Script | High → High (preload) | non-blocking | 196 | 474 | 472 | 17053 |
| `/_aegis/m/secure-transfer.63110b1ffc7e.json` | Other | High → High (preload) | non-blocking | 197 | 373 | 394 | 1893 |
| `/_aegis/a/styles.a3216d17cdbb.css` | Stylesheet | VeryHigh → VeryHigh | blocking | 197 | 366 | 408 | 3923 |

## Server cost per page view (informative)

| Target | p50 ms | p95 ms | CPU ms/view | encoded B | decoded B |
|---|---:|---:|---:|---:|---:|
| 02-react-astro | 3.385 | 4.395 | 2.56 | 2838 | 6792 |
| 03-aegis-dom [slots] | 2.305 | 2.999 | 1.13 | 2212 | 5469 |
| 03-aegis-dom [sprint5 model] | 1.71 | 2.164 | 0.83 | 926 | 2113 |
| 03-aegis-dom device-panel [slots] | 2.946 | 3.463 | 1.62 | 2467 | 8965 |

| Target (breakdown pass) | session | query | token | projection | compress | send | remainder | total |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 02-react-astro | 0.005 | 0.822 | — | — | 0.631 | 0.038 | 1.076 | 2.566 |
| 03-aegis-dom [slots] | 0.005 | 1.118 | 0.043 | 0.060 | 0.224 | 0.077 | 0.095 | 1.634 |
| 03-aegis-dom device-panel [slots] | 0.006 | 1.489 | 0.045 | 0.088 | 0.243 | 0.081 | 0.229 | 2.208 |

