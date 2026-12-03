# Sprint 9 (Phase 2) — Report: production with the pilot application and the default advantage

Date: 2026-11-30. Scope: the Sprint 9 brief.

- **Step 0.** `docs/gate-2-decision.md` exists and is committed (9f37cce). The tree was clean at the start
  (`git status` empty at 9f37cce). Frozen criteria: `docs/criteria-phase2a.md`, the literal table,
  committed in `2d79120`; its date and hash in `0be10ca`; not touched since.
- **Code measured:** the suites ran on `94d5dfd` (the benchmark machine, "prepare"). Unit and conformance were run
  again on `2c3fb3b` after the fix they found (§3). The bytes, 4G, HTTP/2 and defaults series ran on
  `2c3fb3b`, and H-PILOT on `36e72bf`. The commits after `65bb5d8` ("before measuring") change only the
  bench harness (the pilot harness (not published)), one diagnostics table and one fixture. Every series started
  from a clean tree. The bench reports "+ uncommitted changes" only because its own results directory
  is untracked while it is written.
- **Out of scope, not started:** the GET read path, create-aegis, provenance, npm, push, A2UI, Canvas,
  Vue, Angular, full multi-language, new network profiles, any change to the pilot application's repository,
  any computation in the browser.

## 1. Verdicts against `docs/criteria-phase2a.md`

| Criterion | Verdict | Evidence |
|---|---|---|
| **H-SESSION-CONTRACT** | **VERIFIED** | `tests/sessions/session-store.test.mjs`, 24/24 on the benchmark machine: memory, PostgreSQL and delegated pass the same 8 cases. The cases cover rotation at login, logout on every node, revocation of a user, expiry and purge, malformed ids and the cookie. The tables hold hashes: the id and the CSRF token never appear in what a store keeps |
| **H-RESTART** | **VERIFIED** | `tests/cluster/production.test.mjs`. Three users kept refreshing through Caddy while each of the 3 nodes was restarted gracefully, one by one, and then each was restarted again with the keys `[k2, k1]`. **192 events, 0 failed**; every session was still valid; new tokens are signed with k2. A first version without a drain delay failed 3 of 39 events (502/503) — a defect found and fixed (ADR-040 §3) |
| **H-PROD-CONFIG** | **VERIFIED** | 7 unsafe setups refused, exit 1, with a reason and no secret (no keys; 3 nodes with sessions in memory; 3 nodes with an in-memory limiter; a short key; an invalid setting; a measurement override; an unknown config field). The same 3-node setup with shared stores starts. A session's logs (login, page, events, logout) contain no session id, CSRF token, view token, password, cookie or key. Rate limit with capacity 6 over 3 nodes: **6 accepted, 12 refused** (the in-memory limiter, informative: 18 accepted) |
| **H-READ-H2** | **REFUTED** | On the wire (Caddy, TLS, HTTP/2), second request of the page, against the best alternative: **search 1 441 vs 1 546 B (×0.93)**, **sort 1 296 vs 1 256 B (×1.03 > 1.0)**, page change 1 454 vs 1 549 B (×0.94). SEC-S7, SEC-WIRE and SEC-CACHE are green, so no guarantee was lost |
| **H-TOMBSTONE** | **VERIFIED** | `tests/consistency/tombstone.test.mjs` on the benchmark machine: **10 000 refreshes** of four dashboards held at older versions, while a writer booked 5 196, annulled 5 196 and corrected 5 195 movements: **0 mismatches** against the truth at each answer's version. A mutation check (Sprint 8's append-only rule restored) fails it in 3 refreshes. E2E `tests/e2e/sprint9.spec.mjs`: a stale page that corrects also loses the movement another page annulled; the dashboard's poll reaches a fresh load; /transactions never lists an annulled movement |
| **H-DEFAULTS** | **VERIFIED** | 4G + CPU ×4, Scenario A, cold, each implementation as it ships. Aegis FVP **213 ms** against 365 (Astro), 365 (HTMX), 596 (vanilla) and 1 215 ms (SPA). Interactive from TTFB **278 ms** against 284 (vanilla, ×0.98), 301 (HTMX), 863 (Astro), 1 083 ms (SPA). Headers: no baseline has a listed header Aegis lacks; Aegis has all ten (§4.3). To tie, the alternatives needed 3–4 extra files, 153–321 lines and two tools (§4.3) |
| **H-PILOT** | **REFUTED** | On every screen both have, Aegis is far ahead in interactivity (×0.26–0.34), FVP (×0.12–0.57) and JS (×0.05–0.06), and in frontend CPU on the agency list (×0.13) and collection detail (×0.06). **Login: CPU 4.8 vs 1.8 ms per view (×2.67 > 1.0)**: Next.js serves a prerendered static page, while Aegis opens a session and fills the page. One screen over the limit refutes the criterion (§1.1) |
| **H-NESTING** | **VERIFIED** | All 11 lab views compile. The internal pilot's 10 views (a branch in the private pilot repository a commit in the private pilot repository) compile with this sprint's compiler (5–6 elements, JSON depth 10–12). A table in a panel in a grid (JSON depth 18) compiles now; the Sprint 8 limit (12) refused it. 17 levels fail with AEGIS-E050. Cost: validating every lab manifest takes 1.24 ms on the benchmark machine; the core is unchanged |
| **SEC-S9** | **VERIFIED** | `tests/security/sprint9.test.mjs` (5 tests) and the authorization matrix with the corrections view. Header context: absent, empty, from another page, from another session, duplicated, in the URL (with and without a header), in the old body position, a 0.7 request → each refused with no effect. The headers are never reflected or logged; a cross-origin preflight is never granted. Logout needs Origin, Fetch Metadata and CSRF, and afterwards page, state and event are refused. Annulling or correcting another user's movement → VALIDATION, answered like an unknown id, no effect |
| **H-MODULE-BUDGETS v3** | **VERIFIED** | Core **8 139 B** (≤ 8 144). No new runtime module (the H2 change lives in the transport inside the core). The canvas module changed its constant only (same length) |
| **Informative** | no verdict | Lines of code per the pilot application screen (§4.4); bytes on HTTP/1.1 (§4.2); delegated store cost (§4.6); the pilot application gaps (the pilot's gap list (not published)) |
| **Regression** | **REFUTED (H-WIRE-A)** | **H-WIRE-A: 1 183 vs 1 177 B** (JSON baselines): Aegis is now 6 B above them on HTTP/1.1 (Sprint 8: 1 171). Every other item holds (§3) |

### H-READ-H2, plainly

**With the context in headers, a read behind HTTP/2 costs less than before, and less than the best
alternative for a search and a page change, but not for a sort.**

- Sprint 8 measured each read as the page's first event: a search cost ×1.14 the SPA's. The same
  first-event read now costs ×1.12 (search) and ×1.15 (sort) — the token moved, but the first request
  still has to send it once. From the second request on, HPACK sends the context as an index of one or
  two bytes. Search falls to ×0.93 and page change to ×0.94.
- A sort's answer is small, and on it the baselines' GET is almost all compressed header. Aegis's POST
  still carries a JSON body of about 84 B; **24 B of that is the event id**, which changes with every
  intent, so HPACK cannot index it. Aegis is 40 B (×1.03) above the best baseline. The rule says
  "> 1.0 × → REFUTED".
- The only way to shrink the event id further is for the browser to count (a stable part plus a
  counter), and the rule "no computation in the browser" forbids that (ADR-042 §4). The GET read path
  would remove the body; it is the security sprint's decision.

### H-DEFAULTS, plainly

**As each framework ships, Aegis paints first and is interactive first, and has every listed
security header. Its interactivity lead over vanilla is small.**

- First paint: 0.58 × Astro and HTMX, 0.36 × vanilla, 0.18 × the SPA.
- Interactive: 0.32 × Astro (hydration), 0.26 × the SPA, 0.92 × HTMX and **0.98 × vanilla**. Vanilla's
  deferred script is interactive almost as soon as Aegis's runtime. The criterion holds ("igual o
  mejor"), but against vanilla this is a tie, not a lead.
- Headers: COOP and CORP are missing in all four baselines, frame-ancestors in Astro and Trusted Types in
  HTMX. Aegis has all ten.
- What the baselines needed to tie in Sprints 7–8 (ADR-023/030/031/038): Astro 4 files and 321 lines
  (purgecss, esbuild, an Astro config); vanilla 3 files, 153 lines and 4 changed build lines; HTMX
  3 files, 190 lines and its build. The SPA could not tie: it renders its page in the browser. For
  Aegis this is zero: it was always measured as it ships.

### 1.1 H-PILOT

**The pilot application on Aegis is far faster and lighter than the pilot application on Next.js on every screen both have, except
the server CPU of the login page, where Next.js serves a static file. That one number refutes the
criterion.**

Cold, 4G + CPU ×4, p50, from navigation start (ADR-045). Five runs; same backend, database and machine.

| Screen | | FVP | interactive | JS (B) | page (B) | CPU ms / view |
|---|---|---:|---:|---:|---:|---:|
| Login | Next.js | 388 | 1 371 | 154 539 | 161 835 | **1.8** |
| | **Aegis** | **220** | **465** | **9 026** | **14 378** | **4.8** |
| | ratio | 0.57 | 0.34 | 0.058 | 0.09 | **2.67 ✗** |
| Agency list | Next.js | 1 779 | 1 600 | 171 737 | 211 853 | 67.2 |
| | **Aegis** | **205** | **488** | **10 634** | **16 053** | **8.7** |
| | ratio | 0.12 | 0.31 | 0.062 | 0.08 | 0.13 |
| Collection detail (Next.js: /cobranzas) | Next.js | 1 791 | 1 836 | 175 842 | 235 411 | 107.9 |
| | **Aegis** | **208** | **469** | **9 026** | **13 585** | **6.3** |
| | ratio | 0.12 | 0.26 | 0.051 | 0.06 | 0.06 |
| Agency detail | Next.js | NOT MEASURED (the screen does not exist) | | | | |
| | Aegis | 207 | 487 | 10 634 | 15 434 | 7.1 |

- **Why Next.js is slow here:** every page is a client component. The browser downloads about 155–176 KB
  of JavaScript, hydrates, and only then fetches its data through Next's `/api` proxy. Its first paint
  with data is therefore after scripts plus a round trip (1.8 s). Aegis's page arrives with its data
  (about 0.2 s).
- **Why the login refutes it:** Next.js's `/login` is prerendered HTML, served from the standalone
  server's cache at 1.8 ms of CPU per view. Aegis opens an anonymous session and signs a view token for
  every view of its login page: 4.8 ms. On the screens that read data the order flips. Next.js's server
  proxies every API call of the page (67–108 ms of CPU per view), while Aegis reads once on the server
  (6–9 ms).
- **Warm loads** (informative): Aegis sends its filled page again (2.8–3.5 KB) where Next.js serves a
  cached static login (373 B). Next.js's data pages are 33–53 KB warm, because it re-fetches whole lists.
- **Operations** (bytes, warm): agency search 915 B (Aegis) vs 847 B (Next.js, ×1.08). Paying a balance:
  845 B vs 4 900 B (×0.17), because Next.js re-fetches the whole list after its PUT. Next page: 1 797 B
  (Aegis only; Next.js has no paging).
- **Lines of code per screen** (non-blank, attribution by line range in `pilot/loc.json`): login 76
  (Next.js) vs 62 (Aegis); agency list 186 vs 95; collection detail 88 vs 76; agency detail – vs 66.
  Plus 420 backend lines written only for the Aegis pilot (`aegis_router`, `aegis_service`,
  `aegis_repository`); Next.js reuses the generic REST API.
- Seed: 1 product, 60 agencies, 40 pending collections, through the pilot application's API (`pilot/seed.json`).

## 2. What was built

### Step 1 — SessionStore (ADR-039)

- Contract in `@aegis/gateway` (`session-store.ts`): `resolve`, `createAnonymous`, `rotate`, `logout`,
  `revokeUser`, `purgeExpired`, `kind`, `shared`; `storeSessions()` gives the host its `resolveSession`,
  `startSession`, `login` and `logout`, with the `__Host-` cookie.
- No id in any store: the key is `hashSessionId(id)`, and the CSRF token is derived from the id, so
  nothing stores it and every node agrees.
- Adapters: memory (default); `@aegis/postgres` (new optional package, takes a pool, no dependency);
  delegated (`SessionDelegate`, or `httpSessionDelegate` with a shared secret). For the pilot application: FastAPI keeps
  its JWT keyed by the hash. The lab's stand-in backend is `examples/shared/server/session-backend.mjs`.
- Logout: `POST /_aegis/logout` (event checks, clears the cookie) and `endSession` for handlers.
  Recovery after a restart: shared store plus stable keys (H-RESTART).
- The lab's `session-pg.mjs` is superseded by `@aegis/postgres` and marked as such (not deleted).
  Dynamic surfaces in a shared store record the owner's hash.

### Step 2 — Production configuration (ADR-040, `docs/production.md`)

- Production start checks (`AEGIS_ENV=production`), the rate-limit contract with a global PostgreSQL
  limiter, `/healthz` (503 while draining), graceful stop with a drain delay, logs without tokens.
- `docs/production.md`: the checklist, key rotation, logout and revocation, logs.

### Step 3 — Context in headers, VSA 0.8.0 (ADR-042)

- The view token moved to `X-Aegis-View`; the body is `[vsa, viewId, event, eventId, stateVersion,
  inputs, param?]`. A 0.7 request is INCOMPATIBLE; an event with a query string is refused; the token is
  no longer logged, not even a prefix.
- The core held its budget through two same-behaviour simplifications in the transport (ADR-042 §5). No
  check was removed.
- The event id stays in the body (measured: 24 of 84 B).

### Step 4 — Tombstones (ADR-043)

`@aegis/server` gains `keyedDelta` and `ctx.sync`. The lab ledger keeps annulled movements as
tombstones and books corrections as reversals. Rows carry `created_version` and `voided_version`;
writes take a per-user lock, so versions commit in order. The dashboard's recent list uses `sync`. New
lab view: **corrections** (annul, correct; the movement scope).

### Step 5 — Early send opt-in and the nesting limit (ADR-041, ADR-044)

`views.<id>.stream` (off by default); the nesting limit is raised to 16 elements, with diagnostic
AEGIS-E050.

### Steps 6–8 — Measurement

`h2-bytes.mjs` C2 operations, `defaults.mjs`, the pilot harness (not published), `sprint9-summary.mjs`,
`the benchmark machine/run-sprint9.sh` (ADR-045, before measuring).

## 3. Tests run (real results)

| Command | Mac | the benchmark machine |
|---|---|---|
| `test:unit` | 70/70 | 68/70 on `94d5dfd` (AEGIS-E050 missing in DIAGNOSTICS.md; a fixture below the new depth bound), **70/70 on `2c3fb3b`** |
| `test:conformance` | 75/75 | 75/75 (and again on `2c3fb3b`) |
| `test:security` | 95/95 + matrix | **95/95** (the 90 of Sprint 8 + sprint9 5) |
| `test:sessions` (new) | 24/24 | 24/24 |
| `test:consistency` | — | 4/4 (H-SNAPSHOT 3, H-TOMBSTONE 10 000) |
| `test:cluster` | 12/12 | 12/12 (H-MULTI 5, SEC-CACHE 3, production 4) |
| `test:e2e` | 78 + 65 | 78 + 65 |
| `test:e2e:cluster` | — | 78 + 65 |
| `test:tamper` | — | 43/43 |
| `test:a11y` | — | 56/56 |
| `npm run lint` | 1 warning (the protected `sprint7.test.mjs`) | — |

**Regressions (Sprint 8 definitions, `examples/bench/results/sprint9/regressions.md`):**

| Item | Sprint 8 | Sprint 9 | |
|---|---|---|---|
| H-INTERACTIVE v2 (A, from TTFB, vs Astro) | 276 vs 864 ms | **278 vs 863 ms** | holds |
| H-INTERACTIVE-B-C (vs Astro control) | ×0.42 / ×0.46 | **×0.42 / ×0.46** (301 / 339 ms) | holds |
| H-WIRE-A | 1 171 vs 1 177 B | **1 183 vs 1 177 B** | **fails (+6 B)** |
| H-WIRE-D | 1 237 vs 1 625 B | 1 249 vs 1 625 B | holds |
| H-DASH (refresh with a change) | 1 302 vs 1 477 B | **1 314 vs 1 490 B (×0.88)** | holds |
| H-CSS-CRITICAL | guide 212, agencies 219 / cobranza 214 | guide 211, agencies 216 / cobranza 210, CLS 0 | holds |
| H-SNAPSHOT, H-NO-CLIENT-COMPUTE, H-FORMS, H-MULTI, SEC-CACHE, H-STREAM-SAFE (on), H-AUTHZ-MATRIX, H-I18N-BASE, H-RESUME, H-NO-DUP, ASEF = 0 | — | suites green | hold |

**H-WIRE-A, plainly.** On HTTP/1.1 a header name costs bytes that the old body position did not
(`X-Aegis-View: ` plus a line end, against two quotes and a comma). A transfer is now 6 B (0.5 %) above
the JSON baselines. It is the price of the HTTP/2 change, not a defect. The owner decides whether to keep
it or to shorten the header name.

**Defects the suites and series found during the sprint (all fixed before the series of record):**
- a rolling restart without a drain delay failed 3 of 39 events (502/503) → ADR-040 §3;
- `stopNode` used as a `map` callback received the index as its signal (node 0 never stopped);
- the test's traffic exceeded the (now global) rate limit;
- the dashboard query compared a row with a one-column subquery (500);
- the corrections lock had the wrong shape for "not-newer";
- E050 was undocumented and the depth fixture was below the new bound;
- in the pilot application seed, `pago_a_cuenta: 0` records the collection as collected;
- the pilot's list state lives in the server session;
- port 18000 is taken on the benchmark machine (the pilot application backend now uses 18765 and refuses a busy port).

## 4. Measurements (the benchmark machine; tables in `examples/bench/results/sprint9/summary.md`)

### 4.1 Environment, isolation and method

- The benchmark machine (Xeon Platinum 8260, 96 vCPUs, WSL2 Ubuntu, Docker); `mcr.microsoft.com/playwright:v1.65.1-noble`
  (Node 26.13.1, Chromium), `--disable-gpu`, measurement container on vCPUs 0–47; PostgreSQL 17 (the
  repository's service) for the lab. For the pilot application: PostgreSQL 16 on vCPUs 48–55 and the FastAPI backend on
  56–63, both in their own containers.
- **Isolation** (`isolation-and-restore.txt`, redacted: command lines of workload B carry connection
  tokens; only pids, nice values, vCPUs and program names are kept): 22 application processes of the `second-distribution`
  distribution moved from nice 0 on vCPUs 0–95 to nice 19 on 48–95. workload B and workload A were already
  at nice 19 on 48–95 and were left as found. Restored afterwards (§8).
- Order: suites → bytes-only (11.2 min) → 4G (72.1 min) → HTTP/2 bytes → defaults → H-PILOT, one after
  another, nothing else running.

### 4.2 Bytes per read on the wire (Caddy, TLS), /transactions

| Operation | best alternative h2 | **Aegis h2** | ratio | best h1 | **Aegis h1** | ratio |
|---|---:|---:|---:|---:|---:|---:|
| 2nd request: search | 1 546 | **1 441** | 0.93 | 2 384 | 2 334 | 0.98 |
| 2nd request: sort | 1 256 | **1 296** | 1.03 | 2 093 | 2 189 | 1.05 |
| 2nd request: page | 1 549 | **1 454** | 0.94 | 2 374 | 2 355 | 0.99 |
| 1st request: search | 1 112 | 1 240 | 1.12 | — | 2 000 | — |
| 1st request: sort | 1 143 | 1 319 | 1.15 | — | 2 079 | — |

Event id: 24 B of a request body of 84 B (search).

### 4.3 Defaults (Scenario A, 4G + CPU ×4, cold; headers)

| As shipped | FVP | interactive from TTFB | cold KiB | CSP | TT | COOP | CORP | nosniff | frame-anc. | Referrer | cookie H/S/SS |
|---|---:|---:|---:|---|---|---|---|---|---|---|---|
| **03 Aegis** | **213** | **278** | 15.4 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 01 SPA | 1 215 | 1 083 | 74.4 | ✓ | ✓ | ✗ | ✗ | ✓ | ✓ | ✓ | ✓ |
| 02 Astro | 366 | 863 | 80.6 | ✓ | ✓ | ✗ | ✗ | ✓ | ✗ | ✓ | ✓ |
| 04 vanilla | 596 | 284 | 11.5 | ✓ | ✓ | ✗ | ✗ | ✓ | ✓ | ✓ | ✓ |
| 05 HTMX | 365 | 301 | 24.3 | ✓ | ✗ | ✗ | ✗ | ✓ | ✓ | ✓ | ✓ |

Configuration the alternatives needed to tie (Sprints 7–8, counted in `defaults.json`): Astro 4 files and
321 lines (tools: purgecss, esbuild, an Astro config), vanilla 3 files, 153 lines and 4 build lines, HTMX
3 files and 190 lines; plus `build:css-control` and `serve:css-control` scripts in each. Aegis: 0.

**Informative: early send off by default.** At 30 ms of data latency Aegis paints in 257 ms against 224 ms
for the HTMX control (×1.15; Sprint 8, with early send on: 230 vs 226). At 100 ms: 330 vs 276 ms. This
is the cost of the Gate's decision; `stream: true` per view recovers it.

### 4.4 H-PILOT — see §1.1 (`pilot/pilot.json`, `pilot/loc.json`)

### 4.5 Nesting (informative)

The internal pilot's 10 views compile with this sprint's compiler: 5–6 elements (JSON depth 10–12), with
the panels flattened as written. Lab views reach 8 elements, JSON depth 12.

### 4.6 Delegated store (informative)

NOT MEASURED as a timing series. The conformance test runs it over HTTP on loopback: each `resolve` is
one HTTP call from aegis-host to the app's backend, against one SQL statement for the PostgreSQL
store. Its cost in a real deployment is that round trip per request.

## 5. Criterios cuestionados

1. **H-READ-H2 "desde la segunda petición".** It measures what HPACK can do once the context is indexed.
   The first read of a page still pays the context once (×1.12–1.15). A person who makes one read per
   page pays the first-request price.
2. **H-READ-H2 counts the best alternative per operation.** For sort that is Astro's and vanilla's
   control variants, 1 256 B; the SPA, 1 278 B, would have given ×1.014. Either way it is above 1.0.
3. **H-DEFAULTS "interactividad".** As in every sprint, the number is "interactive from TTFB". From
   navigation start Aegis is 429 ms against vanilla's 436 ms: the same tie.
4. **H-DEFAULTS's header list** checks presence; it does not compare the strength of each CSP (the
   baselines' CSPs differ in their sources).
5. **H-PILOT compares screens that are not the same screen.** Next.js has no agency detail and no
   collection detail. Its payment is a dialog inside /cobranzas, which loads the whole list. The
   criterion's "pantallas comunes" are therefore login and the agency list, and collection detail only
   loosely (ADR-045). Agency detail is NOT MEASURED for Next.js.
6. **H-PILOT from navigation start** (fixed before measuring, ADR-045): Aegis reads the backend before
   its first byte, Next.js after its scripts, so only the person's whole wait compares them fairly.
7. **H-WIRE-A** was verified on HTTP/1.1 only; the change it now fails by was made for HTTP/2, where the
   same transfer costs 482 B against the SPA's 428 B (informative).

## 6. Cambios en tests de seguridad

Two separate commits, for human review (Gate 2 §6). **No assertion was modified.**
- `7e60289` — encoding only: the five hand-written senders (`matrix`, `authz-matrix`, `device-panel`,
  `wire-fuzz`, `sprint7`) send the view token in `X-Aegis-View` instead of body position 5. The fuzzer
  mutates the inputs at their new index. The security host selects the lab session store
  (`AEGIS_SESSION_STORE=lab`), because the baselines' `/api` login and the gateway share one store in
  that process.
- `b88bc2c` — `authz-matrix`: ids for the new resource kind `movement` (own, other user's, unknown),
  scoped per user, and the ledger in the digest that detects an effect.
- **New:** `tests/security/sprint9.test.mjs` (SEC-S9, early send).
- **Adapted outside `tests/security`, for transparency:** `tests/cluster/cluster.test.mjs` (revocation
  by the hashed id; events encoded by `tests/cluster/wire.mjs`); `tests/cluster/cache.test.mjs`
  (encoder); `tests/cluster/infra.mjs` (shared rate limiter, declared nodes, drain delay, Caddy health
  checks, graceful restart, the `stopNode` fix); `tests/e2e/phase0-apps.spec.mjs` (the multicontext
  smoke reads the token from the header); `tests/conformance/compile.test.mjs` (version 0.8.0);
  `packages/protocol/test`, `packages/runtime/test`, `scripts/fixtures.test.mjs` and
  `specs/fixtures/wire/requests/*` (0.8 wire); `specs/fixtures/invalid/63-extension-too-deep.json`
  (depth beyond 40).

## 7. Risks

- **H-WIRE-A regressed** on HTTP/1.1 (+6 B). Every HTTP/1.1 request pays the header name.
- **Reads still carry a body.** A sort behind HTTP/2 costs 3 % more than the best GET; the event id is
  the part that stays.
- **Version order** (ADR-043 §3): exact only while a scope's writes commit in version order. The lab
  locks per user; an app with concurrent writers per scope must too (GAPS.md).
- **Early send off by default** costs 30–55 ms of first paint at 30–100 ms of data latency.
- **A deploy needs the drain delay** and a balancer health check (docs/production.md). Without them, 3
  of 39 events failed in a rolling restart.
- **The delegated store needs five endpoints in the pilot application's FastAPI** (the pilot's gap list (not published)); nothing in the pilot application
  was changed.
- **H-PILOT compares different screens** (§5.5), on Node 26 for both frontends (their Dockerfiles use
  Node 22).
- **The core has 5 B of budget** (8 139 of 8 144 B).
- Nothing here protects data from whoever controls the browser (decision 4); "production ready" is not
  claimed.

## 8. Left on the benchmark machine, and how to restore

- **Restored by me** (`isolation-and-restore.txt`; command lines redacted): the 22 processes this
  sprint moved are back to nice 0 on vCPUs 0–95; none had ended.
- **As found, not changed by this sprint:** workload B and workload A processes at nice 19 on vCPUs 48–95
  (`renice -n 0 -p <pid>` and `taskset -a -cp 0-95 <pid>` to restore them). The workload C containers were
  not checked or touched this sprint (Gate 2 §8 asks the owner to restore them).
- **Containers:** none left (`s9-run`, `a pilot container`, `a pilot container`, `a pilot container` removed). The
  repository's `aegis-postgres-1` was already running and still is.
- **Images added:** `python:3.14-slim`, `postgres:16-alpine` (pulled), `a pilot container` (built from
  the pilot application's own Dockerfile).
- **Files:** `the working directory on the benchmark machine/` in the Ubuntu distribution: bundles, the clone with the results, `bin/caddy`,
  `logs/`, `rest9.sh`, `setup.sh`. Also `pilot/` (the two `git archive` copies, builds, and `env` with the
  synthetic database and admin credentials generated for the run, mode 600 — no real credential).
  `the working directory on the benchmark machine`, `-restore.txt` and `isolate.sh`/`restore.sh` live in the second-distribution
  distribution. In the Windows home are the transfer files (`aegis-s9*.bundle`, `pilot-*.tgz`,
  `SHA256SUMS*`, `isolate.sh`, `restore.sh`, `s9-*.json`, `s9-results.tgz`). **Nothing was deleted**;
  they can be removed with permission. The pilot application worktrees in my scratchpad are registered in the pilot application's
  `.git/worktrees` (`git worktree prune` after the scratchpad is cleared; nothing in the pilot application's working
  copy changed).

## 9. ADRs and files

- **ADRs:** 039 (SessionStore), 040 (production configuration), 041 (early send opt-in), 042 (VSA 0.8),
  043 (tombstones), 044 (nesting limit), 045 (Sprint 9 bench).
- **Docs:** `docs/production.md`, the pilot's gap list (not published), `GAPS.md`, `docs/claims.md`; results in
  `examples/bench/results/sprint9/`.
