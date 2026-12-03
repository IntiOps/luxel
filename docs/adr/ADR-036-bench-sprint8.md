# ADR-036 — Sprint 8 bench (what each criterion is measured with)

- Status: accepted (Sprint 8, 2026-11-30), BEFORE measuring; amended before the timing series
  (§ "Amendment"). A change in `examples/bench/`.
- Changes: `phase0.mjs` (scenarios B and C, `AEGIS_DATA_LATENCY_MS`, CLS, operations of B and C),
  `h2-bytes.mjs`, `cluster-cost.mjs`, `server-cost.mjs` (B and C), `first-paint-diagnosis.mjs`,
  `sprint8-summary.mjs`, `the benchmark machine/run-sprint8.sh`, `the benchmark machine/diagnosis-sprint8.sh`.

## Targets

Every implementation and control variant (01, 02, 02-css, 04, 04-css, 05, 05-css, Aegis DOM) for
Scenario B (`/dashboard`) and C (`/transactions`) at data latency 0, 30 and 100 ms; Scenario A at
30 and 100 ms (0 is the Sprint 7 set, unchanged); guide and agencies at 30 and 100 ms. Latency 0
also measures operations; 30 and 100 ms measure cold and warm loads.

## Which number decides each criterion (fixed before measuring)

| Criterion | Number | Series |
|---|---|---|
| H-STREAM | cold FVP p50, Scenario A, `<impl> @30ms` and `@100ms`, Aegis DOM / the lowest of the three control variants | 4G + CPU ×4 |
| H-STREAM-SAFE | `tests/security/sprint8.test.mjs` (headers, early part, error state, no session) and CLS: E2E (100 ms and 1 500 ms reads) and the bench's cold CLS p95 for every Aegis view and latency | E2E, 4G |
| H-CSS-CRITICAL | cold FVP p50 of guide and agencies / cobranza (latency 0); CLS p95 of the three | 4G |
| H-DASH | bytes per refresh with a change (request + response on the wire), Aegis / the lowest baseline of all seven; plus the E2E with blocked answers | bytes-only |
| H-TRANSACTIONS | bytes per change of page, search and sort, Aegis / the lowest baseline (each operation); cold FVP p50 of `transactions @30ms` / the lowest control variant; the equivalence E2E | bytes-only, 4G |
| H-INTERACTIVE-B-C | cold interactive from TTFB p50 (latency 0), Aegis / 02-react-astro-css, for B and for C | 4G |
| H-MULTI | `tests/cluster/cluster.test.mjs` and the E2E with `AEGIS_E2E_CLUSTER=1` | the benchmark machine |
| SEC-CACHE | `tests/cluster/cache.test.mjs` (correct cache) | the benchmark machine |
| H-MODULE-BUDGETS v2 | `runtime-manifest.json` Brotli sizes and the E2E | build, E2E |
| Regressions | as Sprint 7 (`sprint7-summary.mjs` definitions), from the same files | as Sprint 7 |

"The best baseline" for bytes is over all seven baseline targets (originals and control variants);
for timing, over the three control variants (the Sprint 7 lesson; the defaults are reported apart).

## Informative

Bytes per operation behind Caddy (TLS, HTTP/2 and HTTP/1.1, counted on the wire by a TCP relay;
Chromium trusts Caddy's certificate by its SPKI so the baselines' HTTP cache works); server cost at
concurrency 50 against the cluster and one node; server cost with breakdown for B and C; the
first-paint diagnosis on the benchmark machine.

## Amendment (before the timing series): the 4G link of the data-latency targets is emulated on the wire

A smoke test showed that Chromium's DevTools network emulation absorbs server time below its
emulated latency: it holds each response until 150 ms after the request was sent, so a read delayed
30 or 100 ms overlapped the emulated round trip instead of adding to it (Aegis DOM /transactions at
0, 30 and 100 ms: 217, 216 and 221 ms; the HTMX control 366 and 384 ms at 0 and 100 ms). On a real
network the round trip and the server's time add up, and that is what the data-latency series is for
(brief, Step 4; H-STREAM).

So, in the 4G series, every data-latency target (`@30ms`, `@100ms`) is reached through
`examples/bench/net-relay.mjs`, a TCP relay that delays each chunk by half the round trip in its
direction and limits each direction's throughput (the same 4G parameters: 150 ms round trip,
1.6 Mbit/s down, 750 kbit/s up); the browser then throttles only the CPU (×4). Every implementation
and control variant goes through the same relay. The latency-0 targets keep the DevTools emulation of
the earlier sprints (the regressions compare with them). **A 0 ms number and a 30 / 100 ms number come
from different link emulations and are never compared;** every criterion compares implementations at
the same latency. The data-latency targets run in the 4G series only (bytes do not depend on latency;
the criteria read 4G).

