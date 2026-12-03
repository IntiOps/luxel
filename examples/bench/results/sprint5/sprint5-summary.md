# Sprint 5 — measured results (the benchmark machine)

Derived by `examples/bench/sprint5-summary.mjs` from the JSON files in this directory. p50, with p95 in parentheses where it matters. Do not edit by hand.

## Series local

- Commit `24fa1aaa390d2ea930e62a7b489c3bef003d15b3` (**dirty**), Sprint 4 checkout `7f655ad4a08d3cb1a5be923ff5748b5ca1103da0`; 2026-11-29T18:23:06.177Z; 17.2 min.
- Intel(R) Xeon(R) Platinum 8260 CPU @ 2.40GHz ×96, 94 GiB, linux 5.15.167.4-microsoft-standard-WSL2 x64; Node v26.13.1; Chromium 159.0.8154.6 ["--disable-gpu"]; PostgreSQL 17.12 on x86_64-pc-linux-musl, compiled by gcc (Alpine 15.2.0) 15.2.0, 64-bit.
- Throttle: none (local); 5 runs + 1 warm-up; GPU NOT MEASURED; load average at the end [1.79,1.81,1.55].

### Scenario A

| Metric | 01-react-spa | 02-react-astro | 03 DOM (S4 model) | 03 DOM (slots) | 03 Visual | 03 Pure | 04-vanilla | 05-htmx |
|---|---|---|---|---|---|---|---|---|
| cold FCP (ms) | 80 | 48 | 72 | 68 | 84 | 60 | 24 | 36 |
| cold FVP (ms) | 88 (103) | 36 (41) | 51 (66) | 45 (47) | 53 (64) | 66 (67) | 53 (54) | 20 (20) |
| cold interactive from TTFB (ms) | 88 (94) | 68 (72) | 46 (49) | 51 (56) | 63 (71) | 52 (73) | 30 (33) | 21 (25) |
| warm FVP (ms) | 46 (48) | 13 (16) | 24 (28) | 6 (12) | 31 (34) | 31 (35) | 17 (37) | 10 (16) |
| cold load (KiB) | 72.5 | 80.6 | 26.3 | 26.5 | 28.9 | 28.9 | 11.5 | 24.3 |
| warm load (KiB) | 3.6 | 4.6 | 2.7 | 2.5 | 2.7 | 2.7 | 6.2 | 6.1 |
| typical session (KiB) | 74.8 | 82.9 | 31.0 | 31.2 | 33.6 | 33.6 | 13.9 | 30.5 |
| bytes per update, warm (B) | 1177 | 1177 | 1683 | 1683 | 1683 | 1683 | 1177 | 1870 |
| valid action latency (ms) | 30 | 30 | 30 | 30 | 30 | 27 | 29 | 30 |
| update latency, intensive warm (ms) | 30 | 30 | 30 | 30 | 30 | 27 | 30 | 30 |
| INP (ms) | 16 | 16 | 16 | 16 | 16 | 16 | 16 | 16 |
| transfer response on the wire (B, HAR) | 363 | 363 | 748 | 748 | 748 | 748 | 363 | 963 |

### D-mini

| Metric | 03 DOM (S4 model) | 03 DOM (slots) | 03 Visual | 03 Pure | 05-htmx |
|---|---|---|---|---|---|
| cold FCP (ms) | 80 | 80 | 96 | 88 | 48 |
| cold FVP (ms) | 52 (54) | 49 (52) | 53 (68) | 52 (70) | 18 (20) |
| cold interactive from TTFB (ms) | 48 (51) | 68 (71) | 65 (72) | 60 (65) | 28 (39) |
| warm FVP (ms) | 29 (35) | 9 (14) | 36 (65) | 25 (34) | 16 (18) |
| cold load (KiB) | 28.4 | 28.5 | 30.9 | 31.0 | 26.4 |
| warm load (KiB) | 3.0 | 2.6 | 3.0 | 3.0 | 7.8 |
| typical session (KiB) | 36.8 | 36.8 | 39.3 | 39.3 | 34.2 |
| bytes per update, warm (B) | 1754 | 1754 | 1754 | 1754 | 1624 |
| valid action latency (ms) | 30 | 30 | 30 | 27 | 30 |
| update latency, intensive warm (ms) | 30 | 30 | 30 | 27 | 30 |
| INP (ms) | 16 | 16 | 16 | 16 | 16 |

## Series 4g

- Commit `24fa1aaa390d2ea930e62a7b489c3bef003d15b3` (**dirty**), Sprint 4 checkout `7f655ad4a08d3cb1a5be923ff5748b5ca1103da0`; 2026-11-29T18:53:58.727Z; 30.9 min.
- Intel(R) Xeon(R) Platinum 8260 CPU @ 2.40GHz ×96, 94 GiB, linux 5.15.167.4-microsoft-standard-WSL2 x64; Node v26.13.1; Chromium 159.0.8154.6 ["--disable-gpu"]; PostgreSQL 17.12 on x86_64-pc-linux-musl, compiled by gcc (Alpine 15.2.0) 15.2.0, 64-bit.
- Throttle: 150 ms RTT, 1638 kbps down, CPU ×4; 5 runs + 1 warm-up; GPU NOT MEASURED; load average at the end [1.68,1.94,1.97].

### Scenario A

| Metric | 01-react-spa | 02-react-astro | 03 DOM (S4 model) | 03 DOM (slots) | 03 Visual | 03 Pure | 04-vanilla | 05-htmx |
|---|---|---|---|---|---|---|---|---|
| cold FCP (ms) | 1064 | 400 | 596 | 432 | 592 | 580 | 404 | 404 |
| cold FVP (ms) | 1221 (1247) | 363 (376) | 513 (543) | 396 (400) | 684 (692) | 692 (701) | 599 (599) | 367 (368) |
| cold interactive from TTFB (ms) | 1095 (1128) | 870 (882) | 371 (406) | 357 (358) | 545 (552) | 545 (557) | 284 (296) | 301 (304) |
| warm FVP (ms) | 588 (588) | 180 (183) | 334 (338) | 187 (190) | 333 (335) | 333 (341) | 498 (507) | 324 (328) |
| cold load (KiB) | 72.5 | 80.6 | 26.3 | 26.5 | 28.9 | 28.9 | 11.5 | 24.3 |
| warm load (KiB) | 3.6 | 4.6 | 2.7 | 2.5 | 2.7 | 2.7 | 6.2 | 6.1 |
| typical session (KiB) | 74.8 | 82.9 | 31.0 | 31.2 | 33.6 | 33.6 | 13.9 | 30.5 |
| bytes per update, warm (B) | 1177 | 1177 | 1683 | 1683 | 1683 | 1683 | 1177 | 1868 |
| valid action latency (ms) | 193 | 193 | 191 | 192 | 190 | 185 | 193 | 210 |
| update latency, intensive warm (ms) | 179 | 179 | 179 | 178 | 177 | 184 | 178 | 193 |
| INP (ms) | 24 | 32 | 24 | 24 | 24 | 24 | 16 | 32 |

### D-mini

| Metric | 03 DOM (S4 model) | 03 DOM (slots) | 03 Visual | 03 Pure | 05-htmx |
|---|---|---|---|---|---|
| cold FCP (ms) | 616 | 468 | 616 | 792 | 436 |
| cold FVP (ms) | 515 (522) | 403 (413) | 698 (712) | 698 (711) | 378 (385) |
| cold interactive from TTFB (ms) | 378 (381) | 365 (380) | 557 (566) | 558 (574) | 315 (322) |
| warm FVP (ms) | 333 (348) | 185 (194) | 334 (345) | 341 (364) | 337 (340) |
| cold load (KiB) | 28.4 | 28.5 | 30.9 | 31.0 | 26.4 |
| warm load (KiB) | 3.0 | 2.6 | 3.0 | 3.0 | 7.8 |
| typical session (KiB) | 36.8 | 36.8 | 39.3 | 39.3 | 34.2 |
| bytes per update, warm (B) | 1754 | 1754 | 1754 | 1754 | 1624 |
| valid action latency (ms) | 177 | 193 | 190 | 181 | 178 |
| update latency, intensive warm (ms) | 178 | 178 | 185 | 182 | 162 |
| INP (ms) | 16 | 16 | 32 | 24 | 32 |

## Server cost per page view (1,000 warm requests, sequential)

Commit `24fa1aaa390d2ea930e62a7b489c3bef003d15b3` (**dirty**); Intel(R) Xeon(R) Platinum 8260 CPU @ 2.40GHz ×96; Node v26.13.1; PostgreSQL 17.12 on x86_64-pc-linux-musl, compiled by gcc (Alpine 15.2.0) 15.2.0, 64-bit

| Target | p50 (ms) | p95 (ms) | mean (ms) | CPU per view (ms) | bytes per view |
|---|---|---|---|---|---|
| 02-react-astro | 3.313 | 4.351 | 3.455 | 2.46 | 6792 |
| 03-aegis-dom [slots] | 1.679 | 2.252 | 1.775 | 0.8 | 2113 |
| 03-aegis [sprint4 model] (informative) | 4.297 | 5.073 | 4.41 | 3.05 | 1310 |
| 03-aegis-dom device-panel [slots] (informative) | 2.651 | 3.335 | 2.736 | 1.29 | 5266 |

H-SLOT-COST: Aegis p50 / Astro p50 = **0.507** (refuted if > 0.25).

## Criteria computed from the measurements

```json
{
  "H-BOOT v2": {
    "aegisDom": 395.8,
    "astro": 363.1,
    "ratio": 1.09,
    "verdict": "PARTIALLY VERIFIED",
    "samples": {
      "aegis": [
        396.1,
        392.2,
        399.9,
        395.8,
        394.1
      ],
      "astro": [
        375.1,
        362.566,
        362.4,
        375.7,
        363.1
      ]
    }
  },
  "H-INTERACTIVE": {
    "aegisDom": 356.5,
    "astro": 870,
    "verdict": "VERIFIED"
  },
  "sprint4ModelInSameRun": {
    "coldFvp": 512.7,
    "coldInteractiveFromTtfb": 371.39999985694885
  },
  "H-SLOT-COST": {
    "ratio": 0.507,
    "verdict": "REFUTED"
  }
}
```

