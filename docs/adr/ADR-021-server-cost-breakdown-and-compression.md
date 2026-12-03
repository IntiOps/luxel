# ADR-021 — Server cost breakdown, version-first reads, dynamic compression review

- Status: accepted (Sprint 6, 2026-11-29). Informative: no verdict depends on it.
- Changes:
  - `examples/shared/server/timing.mjs` and `packages/gateway/src/timing.ts`: one tiny
    collector, shared through `globalThis[Symbol.for('aegis.server-timing')]`, with
    `AsyncLocalStorage`;
  - spans:
    - `session` (`session.mjs` `getSession`);
    - `query` (`postgres.mjs` `getAccount`, `devices.mjs` `getPanel`, `event-store.mjs` `read`);
    - `token` (gateway mint);
    - `projection` (host `fillPage`);
    - `compress` (both servers);
    - `send` and the total (`timing().request(res, …)` in both servers);
  - `GET /__aegis_timing` (only with `AEGIS_SERVER_TIMING=1`);
  - `examples/bench/server-cost.mjs`: a breakdown pass, the compression evaluation, `--s5`,
    and the encoded-bytes fix (below);
  - `examples/shared/server/vsa/event-store.mjs`: reads become version-first, without a
    transaction.

## Context

The brief asks to break down the time of an Aegis page and an Astro page into session,
PostgreSQL query, token signing, projection or render, compression and send. It also asks to
review the quality of dynamic compression, which must be the same rule for every
implementation.

## Decision

1. **Measure in a second pass.**
   - The measurement of record runs with the collector off: `AEGIS_SERVER_TIMING` unset makes
     `request` and `span` call through.
   - A second pass per target, on a fresh server with `AEGIS_SERVER_TIMING=1`, gives the
     breakdown, so the instrumentation never affects the numbers of record.
   - `remainder` = total − spans: for the baselines it is their handler and render; for Aegis
     the routing and assembly not inside a span.
2. **One collector for every process shape.**
   - Astro bundles the shared modules into its server (`ssr.noExternal`), so its copy of
     `session.mjs` and the stores is not the copy `server.mjs` loads. The collector, and its
     `AsyncLocalStorage`, live on a global symbol, so both copies record into the same request.
   - The first local run showed no `session` or `query` for Astro. The cause was a stale Astro
     bundle from before the spans existed; rebuilt, the spans appear.
3. **Aegis reads: version first, no transaction.**
   - The breakdown showed the Aegis `query` span at about twice Astro's (1.67 ms against
     0.84 ms p50, local). The defineLoad read was a connect, the account `ensure`, `BEGIN
     ISOLATION LEVEL REPEATABLE READ`, the version `SELECT`, the handler's `SELECT`, and
     `COMMIT`: five round trips and a connect. Astro does two (`ensure`, `SELECT`).
   - Now the read is `ensure`, the version `SELECT`, then the handler's reads, on pooled
     queries: three round trips.
   - Correct without a snapshot because every write moves the version in the same transaction
     as the state:
     - the state read after the version is never older than that version;
     - if a write lands between the two reads, the page shows newer state with the older
       version, and the next event gets `STATE_CONFLICT` (refresh);
     - an event is never accepted against state the user did not see.
   - The `EventStore` contract in `@aegis/server` states this (ADR-018).
4. **Compression: the rule stays the same for all.**
   - Dynamic responses of at least 1 024 B are compressed with Brotli quality 4 (or gzip 6)
     by both servers. The lab's server streams through `createBrotliCompress`; the Aegis host
     compresses the whole body.
   - For the same page the two give the same size within a few bytes (local: Astro page 2 839
     B streamed against 2 842 B whole-body).
   - The evaluation of other qualities is informative and changes nothing in Sprint 6.
5. **Encoded bytes, fixed.** `server-cost.mjs` measured `encodedBytesPerView` with `fetch`,
   which decodes `Content-Encoding`. The field held decoded bytes in Sprint 5 too. Now:
   - `decodedBytesPerView` is what `fetch` returns;
   - `encodedBytesPerView` is read with `node:http`, which does not decode.

   The time per view is still measured with `fetch`, as in Sprint 5, so the S5 → S6 time
   comparison uses the same client.

## Results (local Mac, 300 requests after 50 warm-up; NOT the measurement of record)

Breakdown p50 (ms), second pass:

| Target | session | query | token | projection | compress | send | remainder | total |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 02-react-astro `/secure-transfer` | 0.002 | 0.773 | — | (in remainder) | 0.190 | 0.019 | 0.469 | 1.457 |
| 03-aegis-dom `/dom/secure-transfer` (version-first reads) | 0.002 | 1.033 | 0.015 | 0.024 | 0.089 | 0.025 | 0.039 | 1.230 |
| 03-aegis-dom `/dom/secure-transfer` (snapshot reads, before) | 0.003 | 1.669 | 0.023 | 0.033 | 0.110 | 0.030 | 0.055 | 1.935 |

The remaining `query` gap (≈ 0.26 ms) is the version `SELECT`, one round trip more than Astro.

Compression of the page bodies (local, 1 page, mean of the evaluation loop):

| Page (identity bytes) | br q4 (the rule) | br q5 | br q6 | br q11 | gzip 6 |
|---|---:|---:|---:|---:|---:|
| Astro `/secure-transfer` (6 793 B) | 2 842 B · 0.079 ms | 2 648 B · 0.097 ms | 2 642 B · 0.104 ms | 2 426 B · 7.8 ms | 2 882 B · 0.052 ms |
| Aegis `/dom/secure-transfer` (5 469 B) | 2 217 B · 0.070 ms | 2 072 B · 0.080 ms | 2 072 B · 0.083 ms | 1 900 B · 5.8 ms | 2 338 B · 0.043 ms |
| Aegis `/dom/device-panel` (8 965 B) | 2 466 B · 0.078 ms | 2 308 B · 0.093 ms | 2 308 B · 0.097 ms | 2 150 B · 10.3 ms | 2 580 B · 0.053 ms |

## Consequences

- Quality 5 would save about 7 % of a dynamic page for about 0.02 ms more per page, for every
  implementation alike. It is a candidate for Sprint 7: changing the shared rule changes every
  implementation's bytes, so it waits for a sprint that re-measures all of them. Quality 11 is
  70–130 times slower and is not suitable for per-request compression.
- The benchmark machine numbers (`examples/bench/results/sprint6/server-cost.json`) are in the Sprint
  6 report.
