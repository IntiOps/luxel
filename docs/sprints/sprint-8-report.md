# Sprint 8 (Phase 1) — Report: early send, scenarios B and C, multi-instance and Gate 2

Date: 2026-11-30. Scope: the Sprint 8 brief.

- **Frozen criteria:** `docs/criteria-phase1e.md`, the literal table, committed in `c857cfe`; its date
  and hash were written in `a852149`. The file has not been touched since.
- **Code measured:** `97b4dae` ("before measuring"), on the benchmark machine, in one execution on 2026-11-30,
  from a git bundle (SHA-256 checked) cloned into a fresh `the working directory on the benchmark machine`. The suites ran on `97b4dae` + `a4ab538` (a test-harness fix) and the timing series on `bac677a`, whose differences from `97b4dae` are bench and harness code only (`net-relay.mjs`, `phase0.mjs`, `tests/cluster/infra.mjs`, the run script); every series started from a clean tree (`tree-at-measurement.txt` empty). Commits after it
  are documentation and results only. Numbers from the Mac are never compared with these.
- **Gate 2:** the evidence is `docs/gate-2-evidence.md`; the claims, `docs/claims.md`. The decision is
  the owner's (`docs/gate-2-decision.md`, not written by me).
- **Out of scope, not started:** A2UI, compiled Canvas, full multi-language, Speculation Rules,
  create-aegis, Vue, Angular, npm, large-scale k6, any client computation.

## 1. Verdicts against `docs/criteria-phase1e.md`

Which number decides each criterion was fixed before measuring (ADR-036, amended before the timing
series, §4.1). Timing series on the benchmark machine with the machine isolated (§4.1).

| Criterion | Verdict | Evidence |
|---|---|---|
| **H-STREAM** | **REFUTED** | Cold FVP p50, Scenario A, 4G + CPU ×4, data read delayed on a 4G link emulated on the wire. **100 ms: Aegis DOM 277.4 ms against the HTMX control 276.5 ms (×1.003 > 1.0 → REFUTED)**; Astro control 296.9, vanilla control 717.0. 30 ms: 229.7 against 225.5 ms (×1.02) |
| **H-STREAM-SAFE** | **VERIFIED** | Headers and CSP identical with and without early send (10 pages); the early part identical for two users, no token, no data; a failure after the first byte → the compiled generic error state, no detail, no resume block, no runtime, logged; without a valid session a 302 with an empty body (`tests/security/sprint8.test.mjs`, 4/4 on the benchmark machine in the security suite 90/90). CLS: E2E ≤ 0.02 for every view with reads delayed 100 ms and 1 500 ms; bench: cold CLS p95 **0** in every Aegis DOM target at 0, 30 and 100 ms |
| **H-CSS-CRITICAL** | **VERIFIED** | Cold FVP p50 4G: guide **212**, agencies **219**, cobranza **214** ms (×0.99, ×1.02 ≤ 1.1); CLS p95 0. First paint with only the critical CSS pixel-identical to the whole CSS (E2E) |
| **H-DASH** | **VERIFIED** | A refresh after a change on the server: **Aegis 1 302 B** against the best baseline 1 477 B (×0.88; HTMX 1 949 B). With the answers blocked no value changes (E2E). Without a change (informative): Aegis 1 064 B against a 304 of 874 B (JSON baselines), 981 B (HTMX) |
| **H-TRANSACTIONS** | **REFUTED** | Bytes per operation against the best baseline (the SPA's JSON): change of page **2 380 B vs 2 395 B (×0.99)**, search **1 975 vs 1 839 B (×1.07)**, sort **2 037 vs 1 903 B (×1.07)** → search and sort above 1.0. Cold FVP @30 ms 229.4 ms against the HTMX control 221.9 ms (×1.03 ≤ 1.1). Equivalence E2E: 8/8 implementations |
| **H-INTERACTIVE-B-C** | **VERIFIED** | Cold interactive from TTFB 4G against the Astro control: dashboard **301 vs 719 ms (×0.42)**, transactions **339 vs 729 ms (×0.46)** (≤ 0.8) |
| **H-MULTI** | **VERIFIED** | the benchmark machine: the whole E2E suite with every aegis-host as 3 nodes behind Caddy (76 + 65 passed); 20 parallel submits over 3 nodes → 1 charge; a node killed mid-submit → retried, 1 charge; a node dead after its commit → the stored answer, 1 charge; key rotation node by node (old tokens valid throughout, new ones signed with the new key, a withdrawn key refused on every node, the session kept); a revoked session refused on every node (`tests/cluster`, 8/8) |
| **SEC-CACHE** | **VERIFIED** | Correct shared cache (nginx, key without cookie): over 2 rounds × 8 URLs, nothing of user A in user B's responses; every page, state and event answer `no-store`, never a cache HIT; the hashed modules and manifests HIT. (Misconfigured caches: informative, §4.8) |
| **H-MODULE-BUDGETS v2** | **VERIFIED** | Core **8 143 B** (≤ 8 144); new modules `poll` 106 B, `styles` 70 B; collection 726, forms 124, numeric 190 B; Scenario A downloads the core only (bench inventory: one executable, 8 143 B; E2E) |
| **Informative** | no verdict | Cause of the 38 ms (§2 Step 1, §4.2); bytes behind HTTP/2 (§4.6); cost at concurrency 50 (§4.7); misconfigured caches (§4.8); everything at latency 0 (§4) |
| **Regression** | **VERIFIED** | H-BOOT v3 207 / 367 ms = **0.56**; H-INTERACTIVE v2 **276 vs 864 ms**; H-WIRE-A **1 171 B** vs 1 177 B (JSON), HTMX 1 870 B; H-WIRE-D d̄ **1 237** vs f̄ 1 625 B; H-SNAPSHOT 0 mixed of 10 000; H-NO-CLIENT-COMPUTE (static and E2E); H-FORMS, SEC-S7, H-AUTHZ-MATRIX, H-I18N-BASE, H-RESUME, H-NO-DUP, ASEF = 0, IDLE, hover: suites green on the benchmark machine (§3) |

### H-STREAM, plainly

**Sending the head early does not make Aegis paint before the best baseline that does the same.**

- The brief's structural advantage — the compiled template is public and known before the data —
  could not be cashed in on the first paint: sending a partial template made layouts move (device
  panel CLS 0.129), which H-STREAM-SAFE forbids. What leaves before the data is the head and the
  critical CSS, and the HTMX control's early flush sends exactly that.
- With the same CSS treatment, the same security headers and the same flush, Aegis and the HTMX
  control paint within a millisecond of each other at 100 ms of data latency (277.4 vs 276.5 ms) and
  4 ms apart at 30 ms. The rule says "> 1.0 × → REFUTED"; 1.003 is above it. A tie is not a lead.
- Against Astro's control (streaming), Aegis paints first at 100 ms (277 vs 297 ms); vanilla cannot
  flush (717 ms).
- What survives clearly is **interactivity without hydration**: at 100 ms Aegis is interactive 332 ms
  after its first byte, against 785 ms for the Astro control.
- At latency 0, with the controls now sending Aegis's COOP header (ADR-030), Scenario A paints at 207
  ms against 203 ms (HTMX control) and 212 ms (Astro control): the 38 ms of Sprint 7 were the header
  and ~120 bytes, as the diagnosis said.

### H-TRANSACTIONS, plainly

The answers are not the problem: an Aegis page of 50 movements and a baseline's JSON page are about
the same size compressed (847 vs 859 B measured locally). Every Aegis read is an event — a POST with
its CSRF token, its view token and an event id, ≈ 140 B that a baseline's GET with a query string does
not carry. A page change, where the answer dominates, comes out 1 % below the best baseline; a search
or a sort, with smaller answers, 7 % above it.


## 2. What was built

### Step 0 — checks, criteria, policy, environment

- **Measured tree clean:** at the start, `git status` was empty at `e182533` (Sprint 7's final
  commit); the benchmark machine clone of `97b4dae` had no change (§4.1).
- **Criteria** frozen in two commits (above).
- **Protected security tests:** no assertion of `tests/security` or `docs/criteria*` was modified or
  adapted; new tests were added (§6).
- **Core policy:** ADR-037 — no more browser checks removed for bytes; every new capability in a
  module; the core budget stays 8 144 B. Sprint 8 added two modules (`poll`, `styles`); the core went
  from 8 144 to 8 143 B (a protocol change, VSA 0.7.1, not a removal for bytes).
- **Isolation** of the benchmark machine as in Sprint 7, recorded, restored (§4.1, §8). Nothing was pushed.

### Step 1 — diagnosis of the first paint (ADR-030)

A replay ablation (`examples/bench/first-paint-diagnosis.mjs`): the real documents of the HTMX
control and Aegis DOM, captured once and served with one change at a time. On the Mac:

- **≈ 35 ms of the 38 ms was `Cross-Origin-Opener-Policy: same-origin`**, a header Aegis pages send
  and the control variants did not. On the first navigation of a new tab (the bench's cold load) a
  COOP page needs a new browsing context group; from another site's page it costs nothing (there
  Aegis was within 3 ms of the HTMX control).
- **≈ 15 ms was bytes:** the resume block's last ~120 incompressible bytes land one delivery step of
  the throttled link later; incompressible padding of the same size does the same; moving the block
  does nothing.
- **Not the document's order** (content first, resume block and runtime last, since Sprint 6).
- **Owner's decision** (asked during the sprint): keep COOP on Aegis; give the CSS control variants
  the same COOP header, so verdicts compare the same security headers; originals unchanged; reported
  apart as a baseline security-header fix (ADR-030).
- The benchmark machine (15 runs per variant; §4.2): the same picture. From a fresh tab the HTMX control (now
  sending COOP) paints at 207.1 ms and Aegis DOM at 209.1 ms; Aegis without COOP at 177.7 ms. From
  another site's page every variant is within 175.6–179.3 ms.

### Step 2 — early send (ADR-033)

- Once the session is validated and the view authorized (redirects before any byte), aegis-host sends
  the headers (the CSP with its hashes is fixed by the page's modules and inline CSS, never by data),
  then the head with the critical CSS up to the empty context element, flushes, reads the data and
  writes the rest of the same document: the filled template, the resume block and the runtime last.
  No script inserts anything.
- **The template itself is not sent before the data.** The first version sent it up to its first
  slot; a centered layout painted that part and moved it when the rest arrived: the device panel
  measured CLS 0.129 (H-RESUME caught it), Scenario A 0.0166 with a 1.5 s read. The cut moved to the
  start of the content. What leaves early is the head and the critical CSS — the same thing a
  baseline's early flush sends.
- A failure after the first byte ends the document with the view's compiled generic error state (its
  `messages.unexpected`), no detail, no resume block, no runtime; it is logged. The status is 200.
- Control variants: 05-htmx-css flushes its head before the data (Scenario A, B, C); 02-react-astro-css
  streams (the data awaited in a child component, through a Vite plugin of the control build only);
  04-vanilla-css has nothing to flush (static documents, data by fetch after the script) — documented.
  The shared server's compressor flushes when a page pauses (ADR-031).

### Step 3 — critical CSS (ADR-034)

- A page CSS above 4 096 B is split: the first-paint rules are inlined (hash in style-src); the whole
  page CSS is applied after the paint by the `styles` module from a low-priority, integrity-checked
  preload (a parser-inserted stylesheet would make the deferred runtime wait).
- The compiler also drops custom properties no kept rule uses (as the control variants' PurgeCSS has
  since Sprint 7). Scenario A's inline CSS went from 3 515 to 3 055 B.
- With the shared ledger stylesheet, guide (4 150 B) and transactions (4 192 B) are split; agencies
  (4 035 B) and the dashboard (3 679 B) fit inline whole.

### Step 4 — data latency (ADR-031)

`AEGIS_DATA_LATENCY_MS` delays every read statement of every lab pool (all implementations), at 0,
30 and 100 ms in the bench.

### Step 5 — Scenario B, the dashboard (ADR-032, ADR-033)

- Ledger of 10 000 movements per user; one statement per read with versions from the rows.
- Every baseline and control variant: polling every 5 s with the browser's HTTP cache and `ETag` →
  304 when nothing changed (the one documented exception to ADR-006's `no-store`).
- Aegis: `<Action poll>` + `views.dashboard.pollMs` → a hidden button the `poll` module presses; the
  refresh answers with only what changed since the page's version (each KPI by its rows, recent
  movements as insert/remove item ops, chart sections by version); nothing changed → an answer with
  no op (VSA 0.7.1). The core did not change.
- **Push (SSE) does not exist in the code:** GAPS.md.

### Step 6 — Scenario C, /transactions (ADR-032)

Every implementation paginates (50), searches, filters and sorts on the server through
`ledgerOps.transactions` (closed lists, one statement); the equivalence E2E compares each with the
server's data. 01 and 02's v1-era table moved to `/transactions-v1`.

### Step 7 — several nodes without sticky sessions (ADR-035)

Sessions and CSRF tokens in PostgreSQL for aegis-host (`AEGIS_SESSION_STORE=postgres`), view keys from
the environment with rotation, idempotency in PostgreSQL (already), dynamic surfaces in a shared
store; Caddy round-robin without affinity; migrations under an advisory lock (S8-2).

### Step 8 — shared cache (SEC-CACHE)

nginx `proxy_cache` (default key, no cookie) in front of the cluster; two users of different zones
alternate; and two caches misconfigured on purpose (S8-1 found and fixed: the view state now varies by
cookie).

### Step 9 — bytes behind HTTP/2 (informative)

`examples/bench/h2-bytes.mjs` counts bytes on the wire (TLS, HTTP/2 frames, HPACK) through Caddy, with
HTTP/2 and HTTP/1.1. **Header review (ADR-006):** an event answer carries `Content-Type`,
`Cache-Control: no-store`, `X-Content-Type-Options`, `Cross-Origin-Resource-Policy`, `Content-Length`
(or `Content-Encoding`/`Vary` when compressed) and Node's `Date`, `Connection`, `Keep-Alive`. The first
four are the security set; `Date` is required of an origin server with a clock (RFC 9110); the last two
are HTTP/1.1 framing that HTTP/2 drops. Nothing to remove.

### Step 10 — measurement: §4. Step 11 — Gate 2 evidence: `docs/gate-2-evidence.md`, `docs/claims.md`.

## 3. Tests run (real results)

| Command | Mac | the benchmark machine |
|---|---|---|
| `test:unit` | 68/68 | 68/68 |
| `test:conformance` | 71/71 | 71/71 |
| `test:security` | 90/90 (the 86 of Sprint 7 with their assertions unchanged + H-STREAM-SAFE 4) | 90/90 |
| `test:consistency` (H-SNAPSHOT, 10 000 reads) | — | 3/3 |
| `test:cluster` (H-MULTI 5, SEC-CACHE 3) | 8/8 (Caddy and nginx from Docker) | 8/8 (Caddy binary, nginx from apt) — see the note |
| `test:e2e` (one node) | 76 + 65 | 76 + 65 |
| `test:e2e:cluster` (every aegis-host as 3 nodes) | 76 + 65 | 76 + 65 |
| `test:tamper` | NOT RUN on the Mac this sprint | 43/43 |
| `test:a11y` | NOT RUN on the Mac this sprint | 56/56 |
| `npm run lint` | 1 warning (a regex literal in the protected `tests/security/sprint7.test.mjs`, left as is) | — |

- The E2E counts include the new specs: `sprint8.spec.mjs` (5: CLS and screenshots, critical CSS,
  H-DASH, H-NO-CLIENT-COMPUTE on /transactions, H-MODULE-BUDGETS v2) and `scenarios-bc.spec.mjs`
  (32: 4 per implementation × 8, with Aegis).
- **Note (the benchmark machine, cluster):** the first run had SEC-CACHE 0/3: nginx from apt runs as root and
  its workers, dropped to `nobody`, could not write the cache directory the harness created (every
  request 500). A harness fix (`a4ab538`, test code only) and a re-run: 8/8. H-MULTI's 5 tests passed
  both times.
- **Defects the suites found during the sprint (fixed before measuring):** device panel CLS 0.129
  with a partial template sent early (H-RESUME); a dynamic surface tied to one node (E2E across 3
  nodes); S8-1 and S8-2 (`docs/security/CHANGELOG.md`).


## 4. Measurements (the benchmark machine, one execution; full tables in `examples/bench/results/sprint8/summary.md`)

### 4.1 Environment, isolation and method

- **Machine:** the benchmark machine (Intel Xeon Platinum 8260, 96 vCPUs, 94 GiB, WSL2 Ubuntu, Docker),
  `mcr.microsoft.com/playwright:v1.65.1-noble`, Chromium 159.0.8154.6 `--disable-gpu`, Node 26.13.1,
  PostgreSQL 17.12, Caddy v2.11.9 (binary copied from `caddy:2-alpine`), nginx 1.24 (apt). Five runs
  plus a warm-up, p50 and p95 by nearest rank. Measurement containers on vCPUs 0–47.
- **Isolation** (`isolation.txt`, `restore.txt`), as in Sprint 7: 13 processes of the `second-distribution`
  distribution moved from nice 0 on vCPUs 0–95 to nice 19 on 48–95 (`contexto.py servir` and `indexar`,
  the playground uvicorn and gunicorn servers, `broker.py`, a gateway uvicorn); two already at nice 19 on
  48–95 left as found; workload A and workload B still at nice 19 on 48–95 since Sprint 6; the workload C
  containers still stopped since Sprint 6. Load average during the series 0.2–1.9.
- **Order and durations:** bytes-only (11.2 min, servers in parallel), then alone: local (39.7 min),
  4G (72 min), critical path, first-paint diagnosis, server cost, bytes behind HTTP/2, cluster cost.
- **Interruptions (none affected a result of record):** the first bytes run failed at its last step (a
  wrong target kind in the bench) and was re-run whole; the first 4G run stopped in its warm-up round on
  a bench relay bug (bytes reordered on a streamed page); it was fixed and the 4G series re-run whole
  from its start; the 4G process then kept running after writing its results (the relays kept Node
  alive) and the remaining steps ran in a new container. Logs: `logs/phase0-4g-failed-1.log`,
  `logs/timing-failed-1.out`.
- **Data latency (ADR-036, amended before the timing series):** the `@30ms`/`@100ms` targets reach the
  server through a TCP relay that emulates the 4G link (DevTools absorbed server time); the browser
  throttles only the CPU for them. 0 ms numbers and 30/100 ms numbers are never compared.

### 4.2 Scenario A (4G + CPU ×4, cold FVP p50)

| Latency | 02 Astro | 02 Astro control | 04 vanilla control | 05 HTMX | 05 HTMX control | **03 DOM** |
|---|---:|---:|---:|---:|---:|---:|
| 0 ms (DevTools link) | 367 | 212 | 567 | 364 | 203 | **207** |
| 30 ms (relay) | — | 233 | 646 | — | 226 | **230** |
| 100 ms (relay) | 505 | 297 | 717 | 476 | 277 | **277** |

Cold interactive from TTFB at 100 ms: Aegis 332 ms, HTMX control 367, Astro control 785. CLS 0 for
Aegis at every latency (01-react-spa 0.020).

### 4.3 Scenarios B and C (4G + CPU ×4, latency 0, cold)

| | 01 | 02 | 02 ctl | 04 | 04 ctl | 05 | 05 ctl | **03 DOM** |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| B FVP (ms) | 1221 | 371 | 208 | 605 | 577 | 383 | 215 | **213** |
| B interactive from TTFB (ms) | 1099 | 852 | 719 | 297 | 271 | 316 | 302 | **301** |
| C FVP (ms) | 1245 | 384 | 215 | 623 | 586 | 380 | 213 | **219** |
| C interactive from TTFB (ms) | 1135 | 871 | 729 | 308 | 270 | 323 | 300 | **339** |
| C cold load (KiB) | 75.5 | 82.9 | 80.3 | 14.4 | 9.1 | 27.9 | 22.9 | **25.5** |

Bytes per operation (bytes-only series, request + response, HTTP/1.1): dashboard refresh without /
with a change — JSON baselines 874 / 1 477 B, HTMX 981 / 1 949 B, **Aegis 1 064 / 1 302 B**;
/transactions page / search / sort — JSON 2 395 / 1 839 / 1 903 B, HTMX 2 548 / 2 102 / 2 153 B,
**Aegis 2 380 / 1 975 / 2 037 B**. Round trip on 4G: 155–174 ms for every implementation.

### 4.4 Sprint 7 views (Aegis DOM, latency 0, 4G)

guide 212 ms (CSS split: 3 068 B inline + the rest after the paint), agencies 219 ms (4 035 B inline),
cobranza 214 ms; Sprint 7 had guide 371 and agencies 364 ms with their CSS linked. CLS 0.

### 4.5 Server cost per page view (1 000 requests after 100 warm-up; informative)

| Target | p50 | p95 | CPU per view |
|---|---:|---:|---:|
| 02 Astro `/secure-transfer` | 3.324 ms | 4.416 ms | 2.47 ms |
| 03 DOM `/dom/secure-transfer` | **1.821 ms** | 2.204 ms | 1.18 ms |
| 02 Astro `/dashboard` | 15.624 ms | 18.201 ms | 4.06 ms |
| 03 DOM `/dom/dashboard` | **13.290 ms** | 15.124 ms | 1.96 ms |
| 02 Astro `/transactions` | 22.769 ms | 26.073 ms | 6.89 ms |
| 03 DOM `/dom/transactions` | **18.133 ms** | 21.543 ms | 2.94 ms |

The dashboard and the page of 50 movements are dominated by their one SQL statement (≈ 10–15 ms),
the same for both. (Device panel, guide, agencies, cobranza: `summary.md`.)

### 4.6 Bytes per operation on the wire behind Caddy, TLS, HTTP/2 vs HTTP/1.1 (informative)

| Operation | SPA h2 | SPA h1 | HTMX ctl h2 | HTMX ctl h1 | **Aegis h2** | **Aegis h1** |
|---|---:|---:|---:|---:|---:|---:|
| A: a valid transfer | 427 | 1 202 | 1 162 | 1 935 | **483** | 1 188 |
| B: refresh without change | 166 | 889 | 166 | 998 | **301** | 1 077 |
| B: refresh with change | 718 | 1 487 | 1 088 | 1 946 | **571** | 1 311 |
| C: change page | 1 640 | 2 422 | 1 846 | 2 585 | **1 645** | 2 375 |
| C: search | 1 083 | 1 898 | 1 394 | 2 163 | **1 240** | 1 988 |
| C: sort | 1 133 | 1 947 | 1 425 | 2 193 | **1 320** | 2 067 |

HPACK removes most header bytes for everyone (a 304 refresh: 889 → 166 B). What is left in Aegis's
reads is the body's view token and event id, which header compression cannot remove: behind HTTP/2 a
search costs Aegis ×1.14 the SPA's, a dashboard change ×0.80. (Astro and vanilla controls: `summary.md`.)

### 4.7 Cost with 50 concurrent clients behind Caddy (informative)

| Page | 3 nodes: req/s, p50, p95 | 1 node: req/s, p50, p95 |
|---|---|---|
| `/dom/secure-transfer` | 4 153/s, 11.3 ms, 18.5 ms | 1 717/s, 28.2 ms, 34.8 ms |
| `/dom/dashboard` | 1 253/s, 39.3 ms, 54.8 ms | 697/s, 70.3 ms, 80.0 ms |
| `/dom/transactions` | 927/s, 52.3 ms, 76.5 ms | 508/s, 96.5 ms, 109.0 ms |

0 failed pages (a page counts only if it was completed). One shared PostgreSQL; sessions in it.
E2E across 3 nodes: requests per node 375 / 385 / 381.

### 4.8 Misconfigured shared caches (SEC-CACHE, informative)

- **Ignoring Cache-Control and Expires** (honouring Vary and Set-Cookie): nothing leaks; every response
  with data carries `Vary: Cookie` (the view state since S8-1).
- **Ignoring Cache-Control, Expires, Vary and Set-Cookie:** user B receives user A's filled pages and
  state (A's data, A's CSRF token, A's view token). What still holds: B cannot use them — the leaked CSRF
  token is refused (403) and the leaked view token too (TOKEN_INVALID); logging in through that cache
  fails. No header can protect a cache that ignores every standard header.


## 5. Criterios cuestionados

1. **H-STREAM measures early send of the head, not of the template.** The brief's structural
   advantage — "the compiled template is public and known before the data" — cannot be cashed in on
   the first paint without breaking H-STREAM-SAFE's CLS ≤ 0.02: a partial template paints and then
   moves (device panel 0.129). What can leave before the data is the head and the critical CSS, which a
   baseline's early flush or Astro's streaming can send too. The criterion compares the two as frozen.
2. **H-DASH's bytes depend on which values a change touches.** The bench books one spending movement
   (it changes the spending KPI, the net, the caption, the recent list and one chart section); an
   income, or a change that moves the chart's scale, gives other numbers. The criterion has one number.
   It also decides on the refresh WITH a change only; without a change Aegis sends more than a
   baseline's 304 (a POST with its security context against a GET answered with headers only).
3. **H-TRANSACTIONS compares requests with different security contexts.** An Aegis page change,
   search or sort is a POST event with its CSRF token, view token and event id (≈ 140 B); a baseline
   reads with a GET and a query string. The answers are as small or smaller; the criterion counts
   both directions.
4. **"La mejor baseline" for bytes** is read over all seven baseline targets (originals and control
   variants); for timing, over the control variants (the brief's Sprint 7 lesson). Both are stated
   before measuring (ADR-036).
5. **H-MULTI's "E2E completo"** is the whole E2E suite with every aegis-host started as a 3-node
   cluster (`AEGIS_E2E_CLUSTER=1`); the baselines stay single node.
6. **SEC-CACHE's "una respuesta con datos es almacenable"** is applied to Aegis's responses. The
   baselines' dashboards are `private, no-cache` (storable in the browser's private cache, never in a
   shared one) because their best "no change" technique needs it (ADR-032).
7. **The bench's cold load starts from a new tab**, where COOP costs a browsing-context-group swap
   (ADR-030). From another site's page it costs nothing. The criteria use the bench as frozen.
8. **04-vanilla cannot flush early** (static documents, data by fetch); it is still a control variant
   in H-STREAM's "best of three".
9. **"Latencia de datos 30 y 100 ms" with the bench's 4G emulation could not be measured as frozen.**
   Chromium's DevTools emulation holds each response until 150 ms after the request, so a server delay
   below that is absorbed (0, 30 and 100 ms painted at 217, 216 and 221 ms). The data-latency targets
   were measured through a relay that emulates the same 4G link on the wire (ADR-036, amended before
   the timing series); the criterion's threshold and comparison are unchanged.

## 6. Cambios en tests de seguridad

- **`tests/security/**` and `docs/criteria*`: no existing assertion modified and none adapted.** The
  suite ran unchanged with VSA 0.7.1 (its `'0.7.0'` values are message data, compatible with 0.7.1).
- **New:** `tests/security/sprint8.test.mjs` (H-STREAM-SAFE: headers, early part, error state, no
  session), `tests/cluster/cluster.test.mjs` (H-MULTI), `tests/cluster/cache.test.mjs` (SEC-CACHE).
- **Adapted outside `tests/security`, listed for transparency:**
  - `tests/e2e/sprint5-slots.spec.mjs`, SEC-SLOTS: a state refused by the grammar must answer 500.
    With early send the status leaves with the first byte; the page now ends with the compiled generic
    error state (200). The assertion accepts that form (and still 500 without early send); everything
    else it checks — no data, nothing of the hostile value, no resume block, no runtime, no dialog — is
    unchanged.
  - `tests/e2e/sprint7.spec.mjs`, H-MODULE-BUDGETS: guide now loads `styles` (its CSS is split).
  - `packages/runtime/test/runtime-units.test.ts`: the compact request's version string is
    `PROTOCOL_VERSION` (0.7.1), not the literal 0.7.0.
  - `packages/protocol/test/protocol.test.ts`: an answer with no op is valid in 0.7.1 (asserted);
    the "ops" refusal case is now a non-array.
  - `specs/fixtures/wire/answers/invalid/34-delta-empty-ops.json` → `valid/32-delta-empty-ops.json`.
  - `tests/conformance/compile.test.mjs`: the expected assets include the critical CSS and the ledger
    stylesheet; the documented version difference is 0.7.1.
  - `tests/e2e/{phase0-apps,sprint4-regressions,sprint5-slots,sprint6,sprint7,scenario-a}.spec.mjs`:
    start aegis-host through `tests/e2e/aegis-host.mjs` (the same spawn unless `AEGIS_E2E_CLUSTER=1`).

## 7. Risks

- **No first-paint lead.** Under equal CSS, headers and flush, Aegis ties the best baseline (H-BOOT-ARCH
  S7, H-STREAM S8). Any statement about painting first must name the baseline's configuration.
- **Reads carry a security context.** Search, sort and paging are POST events with a CSRF token, a view
  token and an event id; for small answers that is up to 7 % more bytes than a GET (H-TRANSACTIONS).
- **A failure after the first byte has status 200** (early send). Monitors that read the status miss it;
  the server logs it (`aegis.page.stream`). GAPS.md.
- **Polling, not push.** A dashboard change waits up to one interval (5 s); a quiet refresh costs more
  than a baseline's 304 (1 064 vs 874 B on HTTP/1.1).
- **Append-only assumption.** The dashboard's deltas are exact because movements are never updated or
  deleted in the lab; a real ledger with corrections needs tombstones.
- **Cluster:** sessions in PostgreSQL cost one read per request (and that read pays the injected data
  latency); the rate limiter is still per node (3× the burst on 3 nodes).
- **The bench changed during the sprint, before the timing series:** the data-latency targets reach the
  server through a TCP relay (DevTools' emulation absorbed server time); a 0 ms number and a 30/100 ms
  number come from different link emulations. Two bench bugs found on the benchmark machine (target kind, relay
  ordering) were fixed before the series of record; the local series ran before the relay fix and does
  not use the relay.
- **The core has 1 B of budget** (8 143 of 8 144 B); the next core feature needs a module.
- **Native control rendering** (select, date) differs by a few pixels between loads; screenshot tests
  mask them.
- **The baselines' new dashboards store user data in the browser's private cache** (`private,
  no-cache`), unlike Aegis (decision 9); a deliberate, documented difference (ADR-032).
- **Nothing here protects data from whoever controls the browser** (decision 4).


## 8. Left on the benchmark machine, and how to restore

- **Restored by me** (`restore.txt`): the 13 processes this sprint moved are back to their recorded
  nice and vCPUs; one (`contexto.py indexar`) finished on its own during the measurement.
- **As found, not changed by this sprint** (since Sprint 6): workload A and the workload B processes at
  nice 19 on vCPUs 48–95 (`renice -n 0 -p <pid>` and `taskset -a -cp 0-95 <pid>` to restore); the
  workload C containers stopped (`DOCKER_HOST=unix:///run/user/2000/docker.sock docker start
  a container of another team, numbered 1 a container of another team, numbered 2 a container of another team, numbered 3` in a second WSL distribution).
- **Sprint 8 files:** `the working directory on the benchmark machine/` (bundle, the clone at `bac677a` with the results, `bin/caddy`,
  `logs/`, `rest.sh`, `nginx-debug.sh`). No container is left running. `the working directory on the benchmark machine`, `aegis-s6`,
  `aegis-s7` untouched. The `caddy:2-alpine` image was pulled there.
- Nothing was deleted on the benchmark machine.

## 9. ADRs and files

- **ADRs:** ADR-030 (first-paint diagnosis, COOP on the controls), ADR-031 (data latency, streaming
  compression), ADR-032 (ledger, scenarios B and C), ADR-033 (early send, polling, VSA 0.7.1), ADR-034
  (critical CSS), ADR-035 (several nodes), ADR-036 (bench, amended before the timing series), ADR-037
  (core policy), ADR-038 (the baselines' control variants: early flush, streaming, CSS of B and C).
- **Specification:** VSA-0001 0.7.1. **Also:** `GAPS.md`, `docs/security/CHANGELOG.md` (S8-1, S8-2),
  `docs/claims.md`, `docs/gate-2-evidence.md`; results in `examples/bench/results/sprint8/`.
