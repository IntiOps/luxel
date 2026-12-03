# Sprint 12.1 — the inline-CSS budget (window 6)

Written by the pilot harness (not published). Do not edit by hand. Cold loads, 4G + CPU ×4, Chromium; p50 / p75 / p95 [95 % CI of the median] n. LCP from `PerformanceObserver`.

- 4 096 B raw (Sprints 8–12): pilot 2026-12-02T14:11:51.574Z, commit `5d5860d` (+ uncommitted changes); lab 2026-12-02T13:35:11.937Z, commit `365119c`
- 4 KiB Brotli: pilot 2026-12-02T14:32:26.266Z, commit `5d5860d` (+ uncommitted changes); lab 2026-12-02T13:38:42.640Z, commit `365119c`
- 8 KiB Brotli: pilot 2026-12-02T14:52:56.268Z, commit `5d5860d` (+ uncommitted changes); lab 2026-12-02T13:42:12.859Z, commit `365119c`
- 12 KiB Brotli: pilot 2026-12-02T15:13:20.976Z, commit `5d5860d` (+ uncommitted changes); lab 2026-12-02T13:45:43.740Z, commit `365119c`
- 14 KiB Brotli: pilot 2026-12-02T15:33:44.330Z, commit `5d5860d` (+ uncommitted changes); lab 2026-12-02T13:49:14.219Z, commit `365119c`
- RSC baseline: 2026-12-02T13:31:44.311Z

## LCP per budget

| Where | 4 096 B raw (Sprints 8–12) | 4 KiB Brotli | 8 KiB Brotli | 12 KiB Brotli | 14 KiB Brotli |
|---|---|---|---|---|---|
| pilot login | 292 / 300 / 304 [288–300] n=20 | 292 / 296 / 304 [284–296] n=20 | 292 / 300 / 312 [288–300] n=20 | 288 / 292 / 296 [284–288] n=20 | 284 / 292 / 300 [280–292] n=20 |
| pilot home | 476 / 484 / 488 [472–484] n=20 | 316 / 316 / 320 [308–316] n=20 | 316 / 328 / 336 [312–324] n=20 | 312 / 320 / 324 [308–312] n=20 | 312 / 320 / 320 [308–316] n=20 |
| pilot agencies | 508 / 512 / 516 [504–508] n=20 | 332 / 336 / 344 [328–336] n=20 | 336 / 340 / 356 [328–340] n=20 | 336 / 340 / 348 [328–340] n=20 | 332 / 336 / 344 [328–336] n=20 |
| pilot collections | 504 / 508 / 528 [500–508] n=20 | 332 / 344 / 352 [332–340] n=20 | 336 / 340 / 344 [328–340] n=20 | 332 / 332 / 340 [328–332] n=20 | 332 / 336 / 344 [328–336] n=20 |
| pilot products | 476 / 492 / 500 [472–488] n=20 | 304 / 308 / 308 [300–304] n=20 | 300 / 312 / 320 [296–312] n=20 | 308 / 312 / 320 [304–312] n=20 | 300 / 308 / 320 [296–304] n=20 |
| pilot guides | 504 / 508 / 520 [496–508] n=20 | 324 / 328 / 336 [324–328] n=20 | 328 / 332 / 340 [324–332] n=20 | 328 / 332 / 340 [320–328] n=20 | 324 / 332 / 340 [320–328] n=20 |
| pilot guide-form | 504 / 512 / 584 [492–512] n=20 | 344 / 408 / 424 [328–408] n=20 | 328 / 404 / 416 [328–340] n=20 | 332 / 336 / 404 [328–336] n=20 | 340 / 404 / 408 [332–400] n=20 |
| pilot liquidations | 496 / 504 / 516 [492–500] n=20 | 324 / 328 / 336 [320–328] n=20 | 324 / 328 / 332 [320–328] n=20 | 324 / 328 / 340 [316–328] n=20 | 324 / 328 / 336 [316–328] n=20 |
| pilot inventory | 468 / 472 / 480 [464–472] n=20 | 300 / 308 / 320 [296–304] n=20 | 300 / 308 / 316 [296–308] n=20 | 304 / 308 / 312 [296–308] n=20 | 304 / 308 / 316 [296–308] n=20 |
| pilot users | 460 / 468 / 472 [456–464] n=20 | 292 / 296 / 308 [288–296] n=20 | 292 / 300 / 304 [288–300] n=20 | 292 / 296 / 300 [292–296] n=20 | 292 / 296 / 308 [292–296] n=20 |
| pilot agency-detail | 428 / 428 / 440 [428–428] n=20 | 292 / 296 / 296 [292–292] n=20 | 292 / 292 / 304 [288–292] n=20 | 292 / 292 / 296 [292–292] n=20 | 292 / 292 / 300 [288–292] n=20 |
| lab A | 264 / 268 / 276 [260–268] n=20 | 260 / 268 / 272 [256–268] n=20 | 256 / 256 / 264 [252–256] n=20 | 256 / 260 / 260 [252–256] n=20 | 256 / 260 / 268 [256–260] n=20 |
| lab B (informative) | 288 / 296 / 300 [284–292] n=20 | 276 / 292 / 296 [272–284] n=20 | 272 / 276 / 276 [272–276] n=20 | 276 / 280 / 292 [272–280] n=20 | 276 / 284 / 292 [276–284] n=20 |
| lab C (informative) | 316 / 320 / 328 [312–320] n=20 | 304 / 312 / 328 [300–312] n=20 | 308 / 316 / 324 [300–316] n=20 | 300 / 308 / 312 [300–308] n=20 | 312 / 316 / 324 [304–312] n=20 |

## What each page costs: bytes of the cold load (p50) and requests (p50)

| Where | 4 096 B raw (Sprints 8–12) | 4 KiB Brotli | 8 KiB Brotli | 12 KiB Brotli | 14 KiB Brotli |
|---|---|---|---|---|---|
| pilot login | 17107 B, 5 req | 13921 B, 3 req | 13921 B, 3 req | 13921 B, 3 req | 13921 B, 3 req |
| pilot home | 18989 B, 5 req | 18525 B, 4 req | 18524 B, 4 req | 18526 B, 4 req | 18524 B, 4 req |
| pilot agencies | 20072 B, 6 req | 19651 B, 5 req | 19650 B, 5 req | 19649 B, 5 req | 19650 B, 5 req |
| pilot collections | 20208 B, 6 req | 19771 B, 5 req | 19771 B, 5 req | 19768 B, 5 req | 19769 B, 5 req |
| pilot products | 19877 B, 6 req | 19463 B, 5 req | 19463 B, 5 req | 19462 B, 5 req | 19463 B, 5 req |
| pilot guides | 19931 B, 6 req | 19477 B, 5 req | 19478 B, 5 req | 19478 B, 5 req | 19478 B, 5 req |
| pilot guide-form | 21026 B, 7 req | 20583 B, 6 req | 20581 B, 6 req | 20583 B, 6 req | 20584 B, 6 req |
| pilot liquidations | 18541 B, 5 req | 18077 B, 4 req | 18077 B, 4 req | 18076 B, 4 req | 18076 B, 4 req |
| pilot inventory | 18430 B, 5 req | 17964 B, 4 req | 17964 B, 4 req | 17965 B, 4 req | 17964 B, 4 req |
| pilot users | 18425 B, 5 req | 17965 B, 4 req | 17965 B, 4 req | 17965 B, 4 req | 17964 B, 4 req |
| pilot agency-detail | 17660 B, 5 req | 17047 B, 4 req | 17045 B, 4 req | 17048 B, 4 req | 17046 B, 4 req |
| lab A | 13871 B, 3 req | 13871 B, 3 req | 13871 B, 3 req | 13871 B, 3 req | 13869 B, 3 req |
| lab B | 17624 B, 5 req | 17623 B, 5 req | 17619 B, 5 req | 17620 B, 5 req | 17619 B, 5 req |
| lab C | 21891 B, 7 req | 18799 B, 5 req | 18793 B, 5 req | 18794 B, 5 req | 18793 B, 5 req |

## H-INLINE-BUDGET per candidate (against the 4 KiB Brotli budget; the Sprint 8–12 rule beside it)

- 8 KiB Brotli: against 4 KiB Brotli **VERIFIED (tie, ±3 %)**; against the Sprint 8–12 rule VERIFIED (tie, ±3 %); H-NEXT-RSC-LCP VERIFIED (tie, ±3 %)
- 12 KiB Brotli: against 4 KiB Brotli **VERIFIED (tie, ±3 %)**; against the Sprint 8–12 rule VERIFIED (tie, ±3 %); H-NEXT-RSC-LCP VERIFIED (tie, ±3 %)
- 14 KiB Brotli: against 4 KiB Brotli **VERIFIED (tie, ±3 %)**; against the Sprint 8–12 rule VERIFIED (tie, ±3 %); H-NEXT-RSC-LCP VERIFIED (tie, ±3 %)
- 4 KiB Brotli: the reference; against the Sprint 8–12 rule VERIFIED (tie, ±3 %); H-NEXT-RSC-LCP VERIFIED (tie, ±3 %)
- 4 096 B raw (Sprints 8–12) (Sprints 8–12): H-NEXT-RSC-LCP REFUTED
