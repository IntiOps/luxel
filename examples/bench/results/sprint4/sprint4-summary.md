# Sprint 4 — derived tables

Sprint 4: local commit 9917266c6e1ad05839494194d56c64f3eba8d263 (dirty), 2026-11-29T16:03:50.514Z; 4g commit 9917266c6e1ad05839494194d56c64f3eba8d263 (dirty), 2026-11-29T16:42:12.348Z. Phase 0: commit f623bfc0d56c5fd1da47aea9be86e08789cc701b.

## Frozen Sprint 4 criteria, computed

- **H-DELTA-REL v2:** VERIFIED. 03-aegis-dom: 748 B against HTMX 961 B (22.2 % smaller); 03-aegis-visual: 748 B against HTMX 961 B (22.2 % smaller); 03-aegis-visual-pure: 748 B against HTMX 961 B (22.2 % smaller).
- **H-AMORTIZATION v2, A:** f̄ (HTMX) = 1884 B. 03-aegis-dom: d̄ = 1699 B (d̄ < f̄), below HTMX from n = 0 (B(0) 2801 vs 6347, B(20) 36783 vs 44026); 03-aegis-visual: d̄ = 1699 B (d̄ < f̄), below HTMX from n = 0 (B(0) 2804 vs 6347, B(20) 36786 vs 44026).
- **H-AMORTIZATION v2, D-mini:** f̄ (HTMX) = 1640 B. 03-aegis-dom device-panel: d̄ = 1770 B (d̄ ≥ f̄), below HTMX from n = 0 (B(0) 3095 vs 8063, B(20) 38486 vs 40849); 03-aegis-visual device-panel: d̄ = 1770 B (d̄ ≥ f̄), below HTMX from n = 0 (B(0) 3099 vs 8063, B(20) 38488 vs 40849).
  → **PARTIALLY VERIFIED**
- **H-BOOT:** REFUTED. Aegis DOM cold FVP 497 ms against Astro 366 ms (limit 1.2 × = 439 ms; ratio 1.36).
- **ASEF (informative):** the six Aegis pages load 1 distinct executable(s): /_aegis/r/aegis-runtime.bb05875b0ffc.js.

### Scenario A — series local: Phase 0 → Sprint 4 (p50)

| Metric | 01-react-spa | 02-react-astro | 03-aegis-dom | 03-aegis-visual | 03-aegis-visual-pure | 04-vanilla | 05-htmx |
|---|---|---|---|---|---|---|---|
| cold FCP (ms) | 48 → **48** | 40 → **40** | 68 → **68** | 80 → **68** | 72 → **64** | 20 → **20** | 28 → **28** |
| cold FVP (ms) | 54 → **54** | 31 → **33** | 53 → **55** | 69 → **72** | 69 → **70** | 37 → **37** | 12 → **12** |
| cold interactive from TTFB (ms) | 47 → **50** | 38 → **38** | 52 → **53** | 61 → **62** | 57 → **57** | 19 → **19** | 15 → **16** |
| warm FVP (ms) | 24 → **22** | 9 → **12** | 25 → **26** | 25 → **26** | 25 → **25** | 24 → **22** | 10 → **9** |
| cold load (KiB) | 73.3 → **72.6** | 80.7 → **80.7** | 25.0 → **26.4** | 26.8 → **28.2** | 26.8 → **28.2** | 12.3 → **11.6** | 24.3 → **24.4** |
| warm load (KiB) | 4.4 → **3.6** | 4.6 → **4.6** | 3.4 → **2.7** | 3.4 → **2.7** | 3.5 → **2.7** | 7.1 → **6.3** | 6.2 → **6.2** |
| typical session (KiB) | 76.4 → **74.9** | 83.5 → **83.1** | 32.5 → **31.1** | 34.2 → **32.9** | 34.2 → **32.9** | 15.4 → **14.0** | 31.5 → **30.6** |
| bytes per update, warm (B) | 1587 → **1193** | 1419 → **1193** | 2724 → **1699** | 2724 → **1699** | 2724 → **1699** | 1587 → **1193** | 2234 → **1884** |
| valid action latency (ms) | 31 → **31** | 29 → **28** | 30 → **31** | 30 → **30** | 30 → **30** | 30 → **31** | 27 → **26** |
| duplicate latency (ms) | 30 → **29** | 30 → **30** | 13 → **30** | 14 → **31** | 13 → **30** | 30 → **30** | 30 → **30** |
| update latency, intensive warm (ms) | 31 → **31** | 30 → **30** | 14 → **30** | 14 → **31** | 13 → **29** | 31 → **31** | 31 → **30** |
| INP (ms) | 16 → **16** | 16 → **16** | 16 → **16** | 32 → **32** | 32 → **32** | 16 → **16** | 16 → **16** |
| transfer response on the wire (B, HAR) | 757 → **363** | 589 → **363** | 1630 → **748** | 1630 → **748** | 1630 → **748** | 757 → **363** | 1312 → **961** |

### D-mini — series local: Phase 0 → Sprint 4 (p50)

| Metric | 03-aegis-dom device-panel | 03-aegis-visual device-panel | 03-aegis-visual-pure device-panel | 05-htmx device-panel |
|---|---|---|---|---|
| cold FCP (ms) | 88 → **72** | 92 → **80** | 88 → **92** | NOT MEASURED → **36** |
| cold FVP (ms) | 70 → **54** | 69 → **86** | 69 → **70** | NOT MEASURED → **16** |
| cold interactive from TTFB (ms) | 55 → **52** | 71 → **73** | 55 → **54** | NOT MEASURED → **17** |
| warm FVP (ms) | 24 → **24** | 26 → **30** | 25 → **27** | NOT MEASURED → **9** |
| cold load (KiB) | 27.3 → **28.5** | 29.1 → **30.2** | 29.1 → **30.3** | NOT MEASURED → **26.5** |
| warm load (KiB) | 3.7 → **3.0** | 3.7 → **3.0** | 3.7 → **3.0** | NOT MEASURED → **7.9** |
| typical session (KiB) | 39.9 → **36.9** | 41.6 → **38.7** | 41.6 → **38.7** | NOT MEASURED → **34.4** |
| bytes per update, warm (B) | 2636 → **1770** | 2636 → **1770** | 2636 → **1770** | NOT MEASURED → **1640** |
| valid action latency (ms) | 31 → **31** | 31 → **31** | 30 → **28** | NOT MEASURED → **31** |
| duplicate latency (ms) | 31 → **30** | 30 → **30** | 30 → **29** | NOT MEASURED → **31** |
| update latency, intensive warm (ms) | 31 → **31** | 31 → **31** | 28 → **29** | NOT MEASURED → **31** |
| INP (ms) | 16 → **16** | 32 → **32** | 32 → **16** | NOT MEASURED → **48** |
| transfer response on the wire (B, HAR) | — | — | — | — |

### Scenario A — series 4g: Phase 0 → Sprint 4 (p50)

| Metric | 01-react-spa | 02-react-astro | 03-aegis-dom | 03-aegis-visual | 03-aegis-visual-pure | 04-vanilla | 05-htmx |
|---|---|---|---|---|---|---|---|
| cold FCP (ms) | 968 → **952** | 412 → **408** | 700 → **560** | 684 → **556** | 684 → **548** | 440 → **432** | 424 → **408** |
| cold FVP (ms) | 1127 → **1115** | 372 → **366** | 657 → **497** | 814 → **663** | 815 → **665** | 559 → **548** | 357 → **365** |
| cold interactive from TTFB (ms) | 1007 → **978** | 803 → **790** | 509 → **349** | 666 → **521** | 668 → **521** | 250 → **238** | 295 → **288** |
| warm FVP (ms) | 538 → **532** | 187 → **183** | 335 → **320** | 337 → **315** | 341 → **318** | 507 → **483** | 323 → **318** |
| cold load (KiB) | 73.3 → **72.6** | 80.7 → **80.8** | 25.0 → **26.4** | 26.8 → **28.2** | 26.8 → **28.2** | 12.3 → **11.6** | 24.3 → **24.4** |
| warm load (KiB) | 4.4 → **3.6** | 4.6 → **4.6** | 3.4 → **2.7** | 3.4 → **2.7** | 3.5 → **2.7** | 7.1 → **6.3** | 6.2 → **6.2** |
| typical session (KiB) | 76.4 → **74.9** | 83.5 → **83.1** | 32.5 → **31.1** | 34.2 → **32.9** | 34.2 → **32.9** | 15.4 → **14.0** | 31.5 → **30.6** |
| bytes per update, warm (B) | 1587 → **1193** | 1419 → **1193** | 2724 → **1699** | 2724 → **1699** | 2724 → **1699** | 1587 → **1193** | 2235 → **1884** |
| valid action latency (ms) | 194 → **195** | 194 → **179** | 195 → **179** | 195 → **178** | 192 → **192** | 193 → **179** | 212 → **195** |
| duplicate latency (ms) | 180 → **179** | 194 → **179** | 10 → **179** | 12 → **180** | 8 → **190** | 195 → **180** | 178 → **179** |
| update latency, intensive warm (ms) | 180 → **180** | 180 → **180** | 13 → **180** | 13 → **179** | 9 → **177** | 180 → **180** | 180 → **180** |
| INP (ms) | 16 → **16** | 16 → **16** | 16 → **16** | 32 → **32** | 24 → **24** | 16 → **16** | 16 → **16** |
| transfer response on the wire (B, HAR) | — | — | — | — | — | — | — |

### D-mini — series 4g: Phase 0 → Sprint 4 (p50)

| Metric | 03-aegis-dom device-panel | 03-aegis-visual device-panel | 03-aegis-visual-pure device-panel | 05-htmx device-panel |
|---|---|---|---|---|
| cold FCP (ms) | 720 → **580** | 744 → **608** | 912 → **756** | NOT MEASURED → **428** |
| cold FVP (ms) | 660 → **515** | 832 → **667** | 823 → **666** | NOT MEASURED → **366** |
| cold interactive from TTFB (ms) | 523 → **364** | 688 → **529** | 680 → **527** | NOT MEASURED → **298** |
| warm FVP (ms) | 339 → **317** | 341 → **320** | 344 → **323** | NOT MEASURED → **337** |
| cold load (KiB) | 27.3 → **28.5** | 29.1 → **30.2** | 29.1 → **30.3** | NOT MEASURED → **26.5** |
| warm load (KiB) | 3.7 → **3.0** | 3.7 → **3.0** | 3.7 → **3.0** | NOT MEASURED → **7.9** |
| typical session (KiB) | 39.9 → **36.9** | 41.6 → **38.7** | 41.6 → **38.7** | NOT MEASURED → **34.4** |
| bytes per update, warm (B) | 2636 → **1770** | 2636 → **1770** | 2636 → **1770** | NOT MEASURED → **1640** |
| valid action latency (ms) | 195 → **180** | 195 → **180** | 192 → **177** | NOT MEASURED → **180** |
| duplicate latency (ms) | 195 → **179** | 194 → **180** | 192 → **176** | NOT MEASURED → **162** |
| update latency, intensive warm (ms) | 196 → **180** | 194 → **179** | 192 → **177** | NOT MEASURED → **163** |
| INP (ms) | 16 → **16** | 32 → **32** | 24 → **24** | NOT MEASURED → **56** |
| transfer response on the wire (B, HAR) | — | — | — | — |

### Informative builds (local; not used for verdicts)

| Target | cold load KiB | cold FVP ms |
|---|---|---|
| 03-aegis-dom [dom build] | 20.9 | 54 |
| 03-aegis-dom device-panel [dom build] | 23.0 | 54 |
| 03-aegis-visual [canvas build] | 26.8 | 70 |
| 03-aegis-visual device-panel [canvas build] | 28.9 | 87 |
| 03-aegis-visual-pure [canvas build] | 26.8 | 71 |
| 03-aegis-visual-pure device-panel [canvas build] | 28.9 | 72 |
