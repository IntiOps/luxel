# Phase 0 — derived tables

Source: phase0-local.json (commit f623bfc0d56c5fd1da47aea9be86e08789cc701b, dirty, 2026-11-29T13:55:02.472Z) and phase0-4g.json (commit f623bfc0d56c5fd1da47aea9be86e08789cc701b, dirty, 2026-11-29T14:32:11.513Z). Chromium 159.0.8154.6, Node v26.13.1, darwin 27.3.0 arm64, Apple M5 Max ×18, 36 GiB. 5 runs per case (+1 discarded warm-up), p50 and p95, nearest rank (with n = 5, p95 is the maximum).

## Series local


#### Scenario A (/secure-transfer)

### Loads (local; p50 / p95 in ms; bytes p50 in KiB)

| Target | scenario | TTFB | FCP | FVP | interactive | paint from TTFB | FVP from TTFB | interactive from TTFB | requests | wire KiB | app payload KiB (encoded) | HTTP overhead KiB |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 01-react-spa | cold | 1 / 1 | 48 / 48 | 54 / 54 | 48 / 54 | 47 / 47 | 52 / 53 | 47 / 53 | 5 | 73.3 | 66.7 | 6.7 |
| 01-react-spa | warm | 1 / 2 | 28 / 32 | 24 / 24 | 21 / 23 | 27 / 30 | 22 / 23 | 20 / 22 | 5 | 4.4 | 0.4 | 3.9 |
| 02-react-astro | cold | 11 / 13 | 40 / 40 | 31 / 32 | 50 / 51 | 29 / 29 | 19 / 20 | 38 / 39 | 11 | 80.7 | 66.7 | 14.1 |
| 02-react-astro | warm | 5 / 7 | 16 / 16 | 9 / 11 | 13 / 15 | 11 / 11 | 4 / 6 | 8 / 8 | 11 | 4.6 | 2.8 | 1.8 |
| 04-vanilla | cold | 1 / 1 | 20 / 20 | 37 / 37 | 20 / 20 | 19 / 19 | 36 / 36 | 19 / 19 | 5 | 12.3 | 5.7 | 6.6 |
| 04-vanilla | warm | 1 / 2 | 12 / 16 | 24 / 25 | 8 / 9 | 11 / 15 | 22 / 24 | 7 / 8 | 5 | 7.1 | 0.4 | 6.6 |
| 05-htmx | cold | 9 / 11 | 28 / 28 | 12 / 13 | 25 / 26 | 19 / 19 | 3 / 3 | 15 / 17 | 4 | 24.3 | 18.9 | 5.3 |
| 05-htmx | warm | 4 / 4 | 16 / 16 | 10 / 12 | 12 / 12 | 12 / 13 | 6 / 8 | 8 / 8 | 4 | 6.2 | 0.8 | 5.4 |
| 03-aegis-dom | cold | 3 / 3 | 68 / 84 | 53 / 72 | 55 / 57 | 65 / 81 | 50 / 68 | 52 / 54 | 5 | 25.0 | 17.5 | 7.5 |
| 03-aegis-dom | warm | 4 / 4 | 32 / 32 | 25 / 27 | 13 / 16 | 28 / 28 | 21 / 24 | 10 / 12 | 5 | 3.4 | 0.4 | 3.0 |
| 03-aegis-visual | cold | 3 / 3 | 80 / 84 | 69 / 70 | 64 / 66 | 77 / 81 | 66 / 67 | 61 / 63 | 6 | 26.8 | 17.8 | 9.0 |
| 03-aegis-visual | warm | 4 / 4 | 32 / 32 | 25 / 27 | 14 / 16 | 28 / 28 | 22 / 23 | 11 / 12 | 6 | 3.4 | 0.4 | 3.0 |
| 03-aegis-visual-pure | cold | 3 / 3 | 72 / 84 | 69 / 70 | 60 / 62 | 69 / 81 | 66 / 67 | 57 / 59 | 6 | 26.8 | 17.8 | 9.0 |
| 03-aegis-visual-pure | warm | 4 / 4 | 32 / 32 | 25 / 26 | 13 / 15 | 28 / 29 | 22 / 22 | 10 / 12 | 6 | 3.5 | 0.4 | 3.0 |

### Typical session (local; p50 / p95)

> **Invalid values:** for 03-aegis on Scenario A, the `duplicate` latency (and every intensive-session update after the first) is NOT a valid latency. The runtime repaints the previous server-side confirmation while the new event is in flight (finding F6 in docs/phase0-report.md), and the harness detects that stale text as the result. The first valid transfer is not affected.

| Target | session wire KiB | requests | POST requests | INP ms | latency per action (input → result frame), ms p50 |
|---|---|---|---|---|---|
| 01-react-spa | 76.4 / 76.4 | 7 | 2 | 16 / 16 | valid 31, invalid 14, duplicate 30 |
| 02-react-astro | 83.5 / 83.5 | 13 | 2 | 16 / 16 | valid 29, invalid 14, duplicate 30 |
| 04-vanilla | 15.4 / 15.4 | 7 | 2 | 16 / 16 | valid 30, invalid 14, duplicate 30 |
| 05-htmx | 31.5 / 31.5 | 7 | 3 | 16 / 16 | valid 27, invalid 32, duplicate 30 |
| 03-aegis-dom | 32.5 / 32.5 | 8 | 3 | 16 / 16 | valid 30, invalid 31, duplicate 13 |
| 03-aegis-visual | 34.2 / 34.2 | 9 | 3 | 32 / 32 | valid 30, invalid 30, duplicate 14 |
| 03-aegis-visual-pure | 34.2 / 34.2 | 9 | 3 | 32 / 32 | valid 30, invalid 29, duplicate 13 |

#### D-mini (/device-panel)

### Loads (local; p50 / p95 in ms; bytes p50 in KiB)

| Target | scenario | TTFB | FCP | FVP | interactive | paint from TTFB | FVP from TTFB | interactive from TTFB | requests | wire KiB | app payload KiB (encoded) | HTTP overhead KiB |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 03-aegis-dom device-panel | cold | 3 / 3 | 88 / 88 | 70 / 70 | 57 / 59 | 85 / 85 | 67 / 67 | 55 / 56 | 6 | 27.3 | 18.3 | 9.0 |
| 03-aegis-dom device-panel | warm | 3 / 4 | 28 / 36 | 24 / 28 | 17 / 18 | 26 / 32 | 21 / 24 | 13 / 15 | 6 | 3.7 | 0.6 | 3.1 |
| 03-aegis-visual device-panel | cold | 3 / 3 | 92 / 92 | 69 / 69 | 73 / 74 | 89 / 90 | 66 / 66 | 71 / 71 | 7 | 29.1 | 18.5 | 10.5 |
| 03-aegis-visual device-panel | warm | 3 / 3 | 36 / 36 | 26 / 28 | 18 / 24 | 33 / 33 | 23 / 25 | 15 / 21 | 7 | 3.7 | 0.6 | 3.1 |
| 03-aegis-visual-pure device-panel | cold | 3 / 3 | 88 / 88 | 69 / 69 | 58 / 60 | 85 / 85 | 66 / 67 | 55 / 58 | 7 | 29.1 | 18.5 | 10.5 |
| 03-aegis-visual-pure device-panel | warm | 3 / 4 | 32 / 36 | 25 / 28 | 18 / 19 | 30 / 33 | 21 / 24 | 14 / 16 | 7 | 3.7 | 0.6 | 3.1 |

### Typical session (local; p50 / p95)

| Target | session wire KiB | requests | POST requests | INP ms | latency per action (input → result frame), ms p50 |
|---|---|---|---|---|---|
| 03-aegis-dom device-panel | 39.9 / 39.9 | 11 | 5 | 16 / 32 | select1 30, select2 31, valid 31, invalid 30, duplicate 31 |
| 03-aegis-visual device-panel | 41.6 / 41.6 | 12 | 5 | 32 / 32 | select1 29, select2 31, valid 31, invalid 31, duplicate 30 |
| 03-aegis-visual-pure device-panel | 41.6 / 41.6 | 12 | 5 | 32 / 32 | select1 28, select2 29, valid 30, invalid 30, duplicate 30 |

#### Informative: DOM-only and Canvas-only runtime builds (not used for verdicts)

### Loads (local; p50 / p95 in ms; bytes p50 in KiB)

| Target | scenario | TTFB | FCP | FVP | interactive | paint from TTFB | FVP from TTFB | interactive from TTFB | requests | wire KiB | app payload KiB (encoded) | HTTP overhead KiB |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 03-aegis-dom [dom build] | cold | 3 / 3 | 68 / 84 | 52 / 71 | 55 / 62 | 65 / 81 | 49 / 69 | 52 / 59 | 5 | 20.3 | 12.8 | 7.5 |
| 03-aegis-dom [dom build] | warm | 4 / 4 | 28 / 32 | 25 / 27 | 13 / 16 | 25 / 28 | 21 / 22 | 10 / 11 | 5 | 3.4 | 0.4 | 3.0 |
| 03-aegis-dom device-panel [dom build] | cold | 3 / 3 | 88 / 88 | 68 / 71 | 57 / 58 | 85 / 85 | 66 / 68 | 54 / 55 | 6 | 22.7 | 13.6 | 9.0 |
| 03-aegis-dom device-panel [dom build] | warm | 3 / 4 | 32 / 32 | 24 / 27 | 15 / 17 | 28 / 29 | 21 / 23 | 12 / 13 | 6 | 3.7 | 0.6 | 3.1 |
| 03-aegis-visual [canvas build] | cold | 3 / 3 | 64 / 88 | 70 / 73 | 64 / 68 | 61 / 85 | 67 / 69 | 60 / 65 | 6 | 25.7 | 16.6 | 9.0 |
| 03-aegis-visual [canvas build] | warm | 3 / 4 | 32 / 32 | 25 / 27 | 14 / 16 | 29 / 29 | 21 / 23 | 11 / 13 | 6 | 3.4 | 0.4 | 3.0 |
| 03-aegis-visual device-panel [canvas build] | cold | 3 / 3 | 92 / 96 | 69 / 86 | 72 / 77 | 89 / 93 | 67 / 83 | 69 / 74 | 7 | 28.0 | 17.4 | 10.5 |
| 03-aegis-visual device-panel [canvas build] | warm | 3 / 4 | 36 / 40 | 28 / 30 | 19 / 22 | 33 / 36 | 23 / 26 | 15 / 17 | 7 | 3.7 | 0.6 | 3.1 |
| 03-aegis-visual-pure [canvas build] | cold | 3 / 3 | 64 / 80 | 69 / 70 | 60 / 62 | 61 / 77 | 66 / 67 | 57 / 59 | 6 | 25.7 | 16.6 | 9.1 |
| 03-aegis-visual-pure [canvas build] | warm | 4 / 4 | 32 / 32 | 26 / 26 | 15 / 16 | 28 / 28 | 22 / 22 | 11 / 12 | 6 | 3.5 | 0.4 | 3.0 |
| 03-aegis-visual-pure device-panel [canvas build] | cold | 3 / 3 | 88 / 88 | 70 / 70 | 58 / 58 | 85 / 85 | 67 / 67 | 55 / 56 | 7 | 28.0 | 17.4 | 10.6 |
| 03-aegis-visual-pure device-panel [canvas build] | warm | 4 / 4 | 32 / 32 | 26 / 27 | 19 / 25 | 28 / 29 | 22 / 23 | 15 / 21 | 7 | 3.7 | 0.6 | 3.1 |

### Typical session (local; p50 / p95)

> **Invalid values:** for 03-aegis on Scenario A, the `duplicate` latency (and every intensive-session update after the first) is NOT a valid latency. The runtime repaints the previous server-side confirmation while the new event is in flight (finding F6 in docs/phase0-report.md), and the harness detects that stale text as the result. The first valid transfer is not affected.

| Target | session wire KiB | requests | POST requests | INP ms | latency per action (input → result frame), ms p50 |
|---|---|---|---|---|---|
| 03-aegis-dom [dom build] | 27.8 / 27.8 | 8 | 3 | 16 / 16 | valid 30, invalid 31, duplicate 13 |
| 03-aegis-dom device-panel [dom build] | 35.2 / 35.2 | 11 | 5 | 16 / 32 | select1 30, select2 31, valid 31, invalid 31, duplicate 30 |
| 03-aegis-visual [canvas build] | 33.1 / 33.1 | 9 | 3 | 32 / 32 | valid 30, invalid 31, duplicate 14 |
| 03-aegis-visual device-panel [canvas build] | 40.5 / 40.5 | 12 | 5 | 32 / 32 | select1 29, select2 31, valid 30, invalid 30, duplicate 30 |
| 03-aegis-visual-pure [canvas build] | 33.1 / 33.1 | 9 | 3 | 32 / 32 | valid 29, invalid 29, duplicate 13 |
| 03-aegis-visual-pure device-panel [canvas build] | 40.5 / 40.5 | 12 | 5 | 16 / 32 | select1 28, select2 29, valid 29, invalid 29, duplicate 29 |

### H-AMORTIZATION, Scenario A (local): B(n) = bytes on the wire per session after n transfers (p50, both directions)


**warm** — B(0), B(1), B(5), B(10), B(20) in bytes; bytes per update; where Aegis − HTMX changes sign

| Target | B(0) | B(1) | B(5) | B(10) | B(20) | bytes / update | Aegis − HTMX at n = 0 / 20 | sign changes (n) |
|---|---|---|---|---|---|---|---|---|
| 01-react-spa | 4491 | 6077 | 12421 | 20352 | 36222 | 1587 | -1855 / -14795 | none |
| 02-react-astro | 4745 | 6163 | 11835 | 18926 | 33116 | 1419 | -1601 / -17901 | none |
| 04-vanilla | 7237 | 8823 | 15167 | 23098 | 38968 | 1587 | 891 / -12049 | 2 |
| 05-htmx | 6346 | 8578 | 17505 | 28670 | 51017 | 2234 | — | — |
| 03-aegis-dom | 3528 | 6251 | 17143 | 30760 | 58010 | 2724 | -2818 / 6993 | 6 |
| 03-aegis-visual | 3531 | 6254 | 17146 | 30763 | 58013 | 2724 | -2815 / 6996 | 6 |
| 03-aegis-visual-pure | 3536 | 6259 | 17151 | 30768 | 58018 | 2724 | -2810 / 7001 | 6 |

**cold** — B(0), B(1), B(5), B(10), B(20) in bytes; bytes per update; where Aegis − HTMX changes sign

| Target | B(0) | B(1) | B(5) | B(10) | B(20) | bytes / update | Aegis − HTMX at n = 0 / 20 | sign changes (n) |
|---|---|---|---|---|---|---|---|---|
| 01-react-spa | 75084 | 76670 | 83014 | 90945 | 106815 | 1587 | 50216 / 37267 | none |
| 02-react-astro | 82675 | 84093 | 89765 | 96856 | 111046 | 1419 | 57807 / 41498 | none |
| 04-vanilla | 12599 | 14185 | 20529 | 28460 | 44330 | 1587 | -12269 / -25218 | none |
| 05-htmx | 24868 | 27099 | 36027 | 47193 | 69548 | 2234 | — | — |
| 03-aegis-dom | 25614 | 28337 | 39229 | 52846 | 80096 | 2724 | 746 / 10548 | none |
| 03-aegis-visual | 27436 | 30159 | 41051 | 54668 | 81918 | 2724 | 2568 / 12370 | none |
| 03-aegis-visual-pure | 27445 | 30168 | 41060 | 54677 | 81927 | 2724 | 2577 / 12379 | none |

D-mini (no HTMX device panel exists in Phase 0, so there is no comparison):

| Target | warm B(0) | warm B(20) | warm bytes / update | cold B(0) | cold B(20) |
|---|---|---|---|---|---|
| 03-aegis-dom device-panel | 3763 | 56480 | 2636 | 27996 | 80683 |
| 03-aegis-visual device-panel | 3765 | 56477 | 2636 | 29766 | 82457 |
| 03-aegis-visual-pure device-panel | 3769 | 56483 | 2636 | 29772 | 82459 |

## Series 4g


#### Scenario A (/secure-transfer)

### Loads (4g; p50 / p95 in ms; bytes p50 in KiB)

| Target | scenario | TTFB | FCP | FVP | interactive | paint from TTFB | FVP from TTFB | interactive from TTFB | requests | wire KiB | app payload KiB (encoded) | HTTP overhead KiB |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 01-react-spa | cold | 151 / 151 | 968 / 980 | 1127 / 1143 | 1158 / 1182 | 817 / 829 | 976 / 992 | 1007 / 1031 | 5 | 73.3 | 66.7 | 6.7 |
| 01-react-spa | warm | 151 / 151 | 380 / 392 | 538 / 542 | 543 / 554 | 230 / 242 | 388 / 391 | 392 / 404 | 5 | 4.4 | 0.4 | 3.9 |
| 02-react-astro | cold | 151 / 151 | 412 / 416 | 372 / 375 | 954 / 969 | 261 / 265 | 222 / 225 | 803 / 818 | 11 | 80.7 | 66.7 | 14.1 |
| 02-react-astro | warm | 151 / 151 | 196 / 200 | 187 / 190 | 193 / 197 | 45 / 50 | 36 / 40 | 42 / 46 | 11 | 4.6 | 2.8 | 1.8 |
| 04-vanilla | cold | 151 / 151 | 440 / 448 | 559 / 593 | 401 / 434 | 289 / 297 | 408 / 442 | 250 / 283 | 5 | 12.3 | 5.7 | 6.6 |
| 04-vanilla | warm | 151 / 151 | 336 / 344 | 507 / 525 | 340 / 349 | 186 / 194 | 357 / 374 | 190 / 198 | 5 | 7.1 | 0.4 | 6.6 |
| 05-htmx | cold | 151 / 151 | 424 / 444 | 357 / 374 | 446 / 452 | 273 / 293 | 207 / 223 | 295 / 302 | 4 | 24.3 | 18.9 | 5.3 |
| 05-htmx | warm | 151 / 151 | 340 / 344 | 323 / 329 | 350 / 354 | 190 / 194 | 172 / 179 | 200 / 204 | 4 | 6.2 | 0.8 | 5.4 |
| 03-aegis-dom | cold | 151 / 151 | 700 / 708 | 657 / 657 | 660 / 663 | 549 / 557 | 506 / 506 | 509 / 512 | 5 | 25.0 | 17.5 | 7.5 |
| 03-aegis-dom | warm | 150 / 151 | 352 / 356 | 335 / 340 | 342 / 348 | 202 / 205 | 185 / 190 | 192 / 198 | 5 | 3.4 | 0.4 | 3.0 |
| 03-aegis-visual | cold | 151 / 151 | 684 / 700 | 814 / 824 | 816 / 842 | 533 / 549 | 664 / 673 | 666 / 691 | 6 | 26.8 | 17.8 | 9.0 |
| 03-aegis-visual | warm | 151 / 151 | 360 / 364 | 337 / 340 | 346 / 353 | 210 / 214 | 186 / 190 | 195 / 202 | 6 | 3.4 | 0.4 | 3.0 |
| 03-aegis-visual-pure | cold | 151 / 151 | 684 / 684 | 815 / 826 | 818 / 832 | 533 / 533 | 664 / 675 | 668 / 681 | 6 | 26.8 | 17.8 | 9.0 |
| 03-aegis-visual-pure | warm | 151 / 151 | 356 / 364 | 341 / 342 | 348 / 352 | 206 / 214 | 190 / 191 | 197 / 202 | 6 | 3.5 | 0.4 | 3.0 |

### Typical session (4g; p50 / p95)

> **Invalid values:** for 03-aegis on Scenario A, the `duplicate` latency (and every intensive-session update after the first) is NOT a valid latency. The runtime repaints the previous server-side confirmation while the new event is in flight (finding F6 in docs/phase0-report.md), and the harness detects that stale text as the result. The first valid transfer is not affected.

| Target | session wire KiB | requests | POST requests | INP ms | latency per action (input → result frame), ms p50 |
|---|---|---|---|---|---|
| 01-react-spa | 76.4 / 76.4 | 7 | 2 | 16 / 24 | valid 194, invalid 13, duplicate 180 |
| 02-react-astro | 83.5 / 83.5 | 13 | 2 | 16 / 16 | valid 194, invalid 13, duplicate 194 |
| 04-vanilla | 15.4 / 15.4 | 7 | 2 | 16 / 16 | valid 193, invalid 12, duplicate 195 |
| 05-htmx | 31.5 / 31.5 | 7 | 3 | 16 / 16 | valid 212, invalid 195, duplicate 178 |
| 03-aegis-dom | 32.5 / 32.5 | 8 | 3 | 16 / 16 | valid 195, invalid 179, duplicate 10 |
| 03-aegis-visual | 34.2 / 34.2 | 9 | 3 | 32 / 32 | valid 195, invalid 180, duplicate 12 |
| 03-aegis-visual-pure | 34.2 / 34.2 | 9 | 3 | 24 / 24 | valid 192, invalid 191, duplicate 8 |

#### D-mini (/device-panel)

### Loads (4g; p50 / p95 in ms; bytes p50 in KiB)

| Target | scenario | TTFB | FCP | FVP | interactive | paint from TTFB | FVP from TTFB | interactive from TTFB | requests | wire KiB | app payload KiB (encoded) | HTTP overhead KiB |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 03-aegis-dom device-panel | cold | 151 / 151 | 720 / 728 | 660 / 672 | 674 / 676 | 569 / 577 | 509 / 522 | 523 / 525 | 6 | 27.3 | 18.3 | 9.0 |
| 03-aegis-dom device-panel | warm | 150 / 151 | 360 / 368 | 339 / 355 | 352 / 360 | 210 / 218 | 189 / 205 | 202 / 210 | 6 | 3.7 | 0.6 | 3.1 |
| 03-aegis-visual device-panel | cold | 151 / 151 | 744 / 764 | 832 / 841 | 839 / 848 | 593 / 613 | 681 / 691 | 688 / 698 | 7 | 29.1 | 18.5 | 10.5 |
| 03-aegis-visual device-panel | warm | 150 / 151 | 380 / 384 | 341 / 357 | 359 / 363 | 229 / 234 | 190 / 206 | 209 / 213 | 7 | 3.7 | 0.6 | 3.1 |
| 03-aegis-visual-pure device-panel | cold | 151 / 151 | 912 / 916 | 823 / 838 | 831 / 842 | 761 / 765 | 672 / 687 | 680 / 691 | 7 | 29.1 | 18.5 | 10.5 |
| 03-aegis-visual-pure device-panel | warm | 151 / 151 | 376 / 384 | 344 / 357 | 360 / 361 | 226 / 234 | 193 / 207 | 209 / 211 | 7 | 3.7 | 0.6 | 3.1 |

### Typical session (4g; p50 / p95)

| Target | session wire KiB | requests | POST requests | INP ms | latency per action (input → result frame), ms p50 |
|---|---|---|---|---|---|
| 03-aegis-dom device-panel | 39.9 / 39.9 | 11 | 5 | 16 / 32 | select1 194, select2 195, valid 195, invalid 195, duplicate 195 |
| 03-aegis-visual device-panel | 41.6 / 41.6 | 12 | 5 | 32 / 32 | select1 193, select2 195, valid 195, invalid 180, duplicate 194 |
| 03-aegis-visual-pure device-panel | 41.6 / 41.6 | 12 | 5 | 24 / 24 | select1 192, select2 190, valid 192, invalid 193, duplicate 192 |

#### Informative: DOM-only and Canvas-only runtime builds (not used for verdicts)

### Loads (4g; p50 / p95 in ms; bytes p50 in KiB)

| Target | scenario | TTFB | FCP | FVP | interactive | paint from TTFB | FVP from TTFB | interactive from TTFB | requests | wire KiB | app payload KiB (encoded) | HTTP overhead KiB |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 03-aegis-dom [dom build] | cold | 151 / 151 | 668 / 680 | 621 / 623 | 629 / 633 | 517 / 529 | 470 / 472 | 479 / 482 | 5 | 20.3 | 12.8 | 7.5 |
| 03-aegis-dom [dom build] | warm | 150 / 151 | 352 / 356 | 337 / 340 | 345 / 346 | 202 / 206 | 186 / 189 | 194 / 195 | 5 | 3.4 | 0.4 | 3.0 |
| 03-aegis-dom device-panel [dom build] | cold | 151 / 151 | 688 / 704 | 641 / 652 | 645 / 654 | 537 / 553 | 490 / 501 | 495 / 504 | 6 | 22.7 | 13.6 | 9.0 |
| 03-aegis-dom device-panel [dom build] | warm | 151 / 151 | 364 / 368 | 339 / 355 | 354 / 356 | 214 / 218 | 188 / 204 | 204 / 206 | 6 | 3.7 | 0.6 | 3.1 |
| 03-aegis-visual [canvas build] | cold | 151 / 151 | 672 / 692 | 798 / 824 | 807 / 829 | 521 / 541 | 647 / 673 | 657 / 679 | 6 | 25.7 | 16.6 | 9.0 |
| 03-aegis-visual [canvas build] | warm | 151 / 151 | 364 / 368 | 338 / 349 | 353 / 360 | 214 / 218 | 187 / 199 | 203 / 210 | 6 | 3.4 | 0.4 | 3.0 |
| 03-aegis-visual device-panel [canvas build] | cold | 151 / 151 | 740 / 752 | 823 / 842 | 837 / 846 | 589 / 601 | 672 / 691 | 686 / 696 | 7 | 28.0 | 17.4 | 10.5 |
| 03-aegis-visual device-panel [canvas build] | warm | 151 / 151 | 380 / 388 | 343 / 356 | 362 / 366 | 230 / 238 | 192 / 205 | 211 / 216 | 7 | 3.7 | 0.6 | 3.1 |
| 03-aegis-visual-pure [canvas build] | cold | 151 / 151 | 668 / 676 | 807 / 823 | 816 / 824 | 517 / 525 | 656 / 672 | 665 / 674 | 6 | 25.7 | 16.6 | 9.1 |
| 03-aegis-visual-pure [canvas build] | warm | 151 / 151 | 356 / 368 | 337 / 344 | 347 / 355 | 206 / 218 | 187 / 193 | 197 / 205 | 6 | 3.5 | 0.4 | 3.0 |
| 03-aegis-visual-pure device-panel [canvas build] | cold | 151 / 151 | 920 / 920 | 823 / 826 | 834 / 840 | 769 / 769 | 672 / 676 | 683 / 690 | 7 | 28.0 | 17.4 | 10.6 |
| 03-aegis-visual-pure device-panel [canvas build] | warm | 151 / 151 | 368 / 372 | 338 / 339 | 353 / 356 | 218 / 221 | 187 / 188 | 203 / 206 | 7 | 3.7 | 0.6 | 3.1 |

### Typical session (4g; p50 / p95)

> **Invalid values:** for 03-aegis on Scenario A, the `duplicate` latency (and every intensive-session update after the first) is NOT a valid latency. The runtime repaints the previous server-side confirmation while the new event is in flight (finding F6 in docs/phase0-report.md), and the harness detects that stale text as the result. The first valid transfer is not affected.

| Target | session wire KiB | requests | POST requests | INP ms | latency per action (input → result frame), ms p50 |
|---|---|---|---|---|---|
| 03-aegis-dom [dom build] | 27.8 / 27.8 | 8 | 3 | 16 / 16 | valid 195, invalid 194, duplicate 11 |
| 03-aegis-dom device-panel [dom build] | 35.2 / 35.2 | 11 | 5 | 16 / 32 | select1 193, select2 195, valid 196, invalid 196, duplicate 195 |
| 03-aegis-visual [canvas build] | 33.1 / 33.1 | 9 | 3 | 32 / 32 | valid 195, invalid 196, duplicate 13 |
| 03-aegis-visual device-panel [canvas build] | 40.5 / 40.5 | 12 | 5 | 24 / 32 | select1 192, select2 195, valid 195, invalid 179, duplicate 196 |
| 03-aegis-visual-pure [canvas build] | 33.1 / 33.1 | 9 | 3 | 24 / 32 | valid 192, invalid 176, duplicate 8 |
| 03-aegis-visual-pure device-panel [canvas build] | 40.5 / 40.5 | 12 | 5 | 24 / 24 | select1 191, select2 191, valid 193, invalid 190, duplicate 193 |

### H-AMORTIZATION, Scenario A (4g): B(n) = bytes on the wire per session after n transfers (p50, both directions)


**warm** — B(0), B(1), B(5), B(10), B(20) in bytes; bytes per update; where Aegis − HTMX changes sign

| Target | B(0) | B(1) | B(5) | B(10) | B(20) | bytes / update | Aegis − HTMX at n = 0 / 20 | sign changes (n) |
|---|---|---|---|---|---|---|---|---|
| 01-react-spa | 4491 | 6077 | 12421 | 20352 | 36222 | 1587 | -1855 / -14821 | none |
| 02-react-astro | 4746 | 6164 | 11836 | 18927 | 33117 | 1419 | -1600 / -17926 | none |
| 04-vanilla | 7237 | 8823 | 15167 | 23098 | 38968 | 1587 | 891 / -12075 | 2 |
| 05-htmx | 6346 | 8579 | 17512 | 28681 | 51043 | 2235 | — | — |
| 03-aegis-dom | 3528 | 6251 | 17143 | 30760 | 58010 | 2724 | -2818 / 6967 | 6 |
| 03-aegis-visual | 3531 | 6254 | 17146 | 30763 | 58013 | 2724 | -2815 / 6970 | 6 |
| 03-aegis-visual-pure | 3536 | 6259 | 17151 | 30768 | 58018 | 2724 | -2810 / 6975 | 6 |

**cold** — B(0), B(1), B(5), B(10), B(20) in bytes; bytes per update; where Aegis − HTMX changes sign

| Target | B(0) | B(1) | B(5) | B(10) | B(20) | bytes / update | Aegis − HTMX at n = 0 / 20 | sign changes (n) |
|---|---|---|---|---|---|---|---|---|
| 01-react-spa | 75084 | 76670 | 83014 | 90945 | 106815 | 1587 | 50218 / 37279 | none |
| 02-react-astro | 82677 | 84095 | 89767 | 96858 | 111048 | 1419 | 57811 / 41512 | none |
| 04-vanilla | 12599 | 14185 | 20529 | 28460 | 44330 | 1587 | -12267 / -25206 | none |
| 05-htmx | 24866 | 27098 | 36022 | 47185 | 69536 | 2234 | — | — |
| 03-aegis-dom | 25614 | 28337 | 39229 | 52846 | 80096 | 2724 | 748 / 10560 | none |
| 03-aegis-visual | 27436 | 30159 | 41051 | 54668 | 81918 | 2724 | 2570 / 12382 | none |
| 03-aegis-visual-pure | 27445 | 30168 | 41060 | 54677 | 81927 | 2724 | 2579 / 12391 | none |

D-mini (no HTMX device panel exists in Phase 0, so there is no comparison):

| Target | warm B(0) | warm B(20) | warm bytes / update | cold B(0) | cold B(20) |
|---|---|---|---|---|---|
| 03-aegis-dom device-panel | 3761 | 56478 | 2636 | 27996 | 80685 |
| 03-aegis-visual device-panel | 3763 | 56480 | 2636 | 29767 | 82456 |
| 03-aegis-visual-pure device-panel | 3771 | 56483 | 2636 | 29773 | 82458 |

### H-DELTA-REL / H-DELTA-ABS: the response to one valid transfer (HAR, local series, p50 of 5 runs)

| Target | response on the wire, negotiated encoding (B) | encoding | headers / body (B, run 1) | response with Accept-Encoding: identity (B) | delta ops array (B) | balance op only (B) |
|---|---|---|---|---|---|---|
| 01-react-spa | 757 | none | 666 / 91 | 757 | — | — |
| 02-react-astro | 589 | none | 498 / 91 | 589 | — | — |
| 04-vanilla | 757 | none | 666 / 91 | 757 | — | — |
| 05-htmx | 1312 | br | 668 / 644 | 2045 | — | — |
| 03-aegis-dom | 1630 | none | 844 / 786 | 1630 | 340 | 81 |
| 03-aegis-visual | 1630 | none | 844 / 786 | 1630 | 340 | 81 |
| 03-aegis-visual-pure | 1630 | none | 844 / 786 | 1630 | 340 | 81 |

Aegis against HTMX (transferred size, the basis of the verdict): (Aegis − HTMX) / HTMX

- 03-aegis-dom: 24.2 % (identity: -20.3 %)
- 03-aegis-visual: 24.2 % (identity: -20.3 %)
- 03-aegis-visual-pure: 24.2 % (identity: -20.3 %)

### ASEF and executable inventory (cold load of each page; decoded bytes)

Portfolio P = the six apps of the lab. ASEF(a) = executables of app a whose hash no other app of P loads.

| App | executables (external + inline) | total bytes | ASEF (bytes) | shared with another app | unmodified published library |
|---|---|---|---|---|---|
| 01-react-spa · transfer | 1 (0 inline) | 245043 | **245043** | — | — |
| 02-react-astro · transfer | 11 (2 inline) | 232492 | **232492** | — | — |
| 04-vanilla · transfer | 1 (0 inline) | 6410 | **6410** | — | — |
| 05-htmx · transfer | 2 (0 inline) | 52993 | **52993** | — | /static/htmx.min.js (52182 B, = htmx.org npm file) |
| 03-aegis · secure-transfer | 1 (0 inline) | 41948 | **0** | /_aegis/r/aegis-runtime.043fe5c9d843.js | — |
| 03-aegis · device-panel | 1 (0 inline) | 41948 | **0** | /_aegis/r/aegis-runtime.043fe5c9d843.js | — |

IEC (distinct executables in P): 16 artifacts, 578886 bytes.
