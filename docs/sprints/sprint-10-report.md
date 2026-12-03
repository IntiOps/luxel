# Sprint 10 (Phase 2) — Report: developer experience and static public views

Date: 2026-11-30 / 2026-12-01. Scope: the Sprint 10 brief.

- **Step 0.** The tree was clean at the start (`git status` empty at 789cf35). Frozen criteria:
  `docs/criteria-phase2b.md`, the literal table, committed in `026bb0b`; its date and hash in `5f8dce3`;
  not touched since. Security tests: no assertion of `tests/security` changed; the one adaptation is
  in its own commit (§6). Core held at 8 144 B with no check removed (§1).
- **Code measured:** the functional suites ran on the benchmark machine at `12328ba`; every series (bytes, 4G,
  HTTP/2, headers, create-aegis, dev reload, the pilot application) ran at `0d0746d`, which differs from `12328ba` only by
  one line of `tests/sessions` (§3). The commits after `a5a4af1` ("before measuring") are: the lockfile
  listing the new workspace (`5c800aa`, npm ci refused it), the two defects H-DX-AGENT found
  (`12328ba`), and that test line (`0d0746d`). Each series started from a clean tree; the bench reports
  "+ uncommitted changes" only because its own results directory is untracked while it writes.
- **The pilot application:** read only. Pinned `git archive` copies of `a commit in the private pilot repository` (the pilot's latest commit, `origin/main`)
  and `a commit in the private pilot repository` (Next.js); two worktrees for reading, removed at the end (§8). No `.env`, no real data:
  the synthetic seed of Sprint 9.
- **Out of scope, not started:** reads without an event id and the GET route, provenance and the formal
  VSA specification (Sprint 11), npm publication, push, A2UI, Canvas, Vue, Angular, full
  multi-language, new network profiles, any change to the pilot application's repository, any computation in the browser.

## 1. Verdicts against `docs/criteria-phase2b.md`

| Criterion | Verdict | Evidence |
|---|---|---|
| **H-WIRE-A v2** | **VERIFIED** | HTTP/1.1 (bytes-only): a Scenario A update costs **1 173.8 B vs 1 176.9 B** for the JSON baselines (×0.997; Sprint 9: 1 182.8 B, ×1.005). HTTP/2, on the wire, second transfer (informative): 361 vs 337 B (×1.07) |
| **H-PUBLIC-STATIC** | **VERIFIED** | CPU per view of the login, 100 warm views each: **Aegis 1.2 ms vs Next.js 1.5 ms (×0.80)** (Sprint 9: 4.8 vs 1.8). No `Set-Cookie` and no session before a successful login (the store's `createAnonymous` and `rotate` are counted: 0 and 0 until success); `Cache-Control: public, no-cache`, an ETag, a 304 on revalidation, the same bytes with or without a cookie. Every SEC-S10 test green |
| **SEC-S10** | **VERIFIED** | `tests/security/sprint10.test.mjs`, 8/8 on the benchmark machine (security suite 103/103). Refused with no effect and no session: no Origin, another site's Origin, no Fetch Metadata, cross-site or navigate Fetch Metadata, no `Avt`, a text/plain body, an expired token, another form's, another build's, another key's, a tampered MAC/nonce/expiry, a session view token, the page's placeholder, `X-Aegis-View` (alone and beside `Avt`, also on a session view), a token in the URL, a **reused** token. Fixation: a new id after login, the carried id stops resolving, a made-up id is never adopted. Enumeration: byte-identical answers, medians **37.9 vs 40.1 ms**. Login limit: the 11th attempt refused per account and per address; **3 nodes over one PostgreSQL limiter (capacity 6): 6 of 12 accepted**. `aegis dev` errors escaped under a closed CSP (a hostile payload); `aegis dev` refuses `AEGIS_ENV=production` (exit 1) |
| **H-CREATE** | **VERIFIED** | `create-aegis-check.json` (the benchmark machine, a clean container): `npx --package=<packs>/create-aegis-0.1.0.tgz create-aegis my-app --packages <packs>`, `npm install`, `npm run build` (`aegis check: ok — 0 error(s), 0 warning(s)`), `npx playwright install chromium`, `npm run test:e2e` (green): every step exit 0. 10/10 of the H-DEFAULTS list on the signed-in page and the session cookie; the `asef` policy passes; no file of the app changed |
| **H-DEV-RELOAD** | **VERIFIED** | Save → reloaded page with its context mounted, p95 of 20 saves: lab **view 183, handler 220, CSS 162 ms**; internal pilot (22 views) **view 348, handler 360, CSS 322 ms**. Cold full build (5 fresh processes, outputs removed): lab max **351 ms**, pilot max **606 ms**. Limits: 500 ms and 30 s |
| **H-ERRORS** | **VERIFIED** | 26 React habits in `packages/compiler/test/react`, each with a diagnostic: code, file:line:column, an explanation of why Aegis does not do it, and a suggestion that names the alternative (checked by `react-mistakes.test.ts`; 2/2 on the benchmark machine). 12 different codes; generated page `docs/guide/react-mistakes.md` |
| **H-DX-AGENT** | **VERIFIED** | A fresh agent with only `guide/` and the tarballs built the 3 views; `npm run build` passes (`aegis check` 0 errors) and its 9 E2E tests pass — run by me, not taken from its word. Its transcript has no read of framework code (§1.1) |
| **H-DX-EXTERNAL** | **PENDING** | The protocol, task, time sheet and observation form are in `docs/dx-external/`. The session is the owner's; it did not take place in this sprint |
| **H-PILOT v2** | **VERIFIED** | On all 10 comparable screens (fixed in ADR-047 before measuring), none over a limit: interactivity **×0.29–0.35** (limit 0.8), FVP **×0.21–0.52** (1.0), JS **×0.06–0.07** (0.25), CPU **×0.02–0.84** (1.0) (§1.2) |
| **H-MODULE-BUDGETS v4** | **VERIFIED** | Core **8 144 B** (≤ 8 144). No module new or changed (their sources are untouched since Sprint 9) |
| **Informative** | no verdict | Documentation gaps found by the agent (§1.1, GAPS.md); build and reload times (above); bytes on HTTP/2 (§4.2) |
| **Regression** | **REFUTED (H-DEFAULTS, interactivity)** | **Aegis 275.0 ms vs vanilla 270.8 ms** interactive from TTFB (×1.016): an alternative as it ships beats Aegis as it ships. Every other item holds and every suite is green (§3) |

### 1.1 H-DX-AGENT, plainly

**The documentation was enough: a developer-shaped agent that had never seen Aegis built the three
specified views, with their tests, from the guide and the tarballs alone. On the way it found two
real framework defects, which it worked around; both are fixed now.**

- Views: `supplier-form` (validation on the server, money as cents), `suppliers` (23 seeded + registered,
  5 per page, server search kept by the pager, a status badge, Activate/Deactivate and Delete, object
  authorization through a scope function) and `purchases` (a `Chart` of 12 months in cents with the
  scale from the server, the values as text, a 2025/2026 switch). ≈ 13 minutes of work by its clock,
  which it suspected under-counts; stuck twice, both on `suppliers`.
- **Defect 1 (compiler):** a row action whose label is an item field had no text slot in the row template:
  the first paint showed the label, a new page showed blank buttons and a changed label never reached the
  page. The lab has the same pattern (agencies' Activar/Desactivar) and its E2E never looked at the
  labels. Fixed in `12328ba`; `tests/e2e/sprint10.spec.mjs` fails without the fix. The agent's
  workaround was two fixed-label buttons and CSS.
- **Defect 2 (aegis check):** a heading "Values" failed ASEF (E031) because the shipped core happens to
  contain that word. Fixed in `12328ba` (short plain words are not evidence when the module is the shipped
  file); the suggestion text now says what to do.
- What did not help or was missing: links in the guide's index that point outside the guide; what the
  generic answer to `required`/`maxLength` shows; sending a field from outside a row; the Collection
  `label` (not an `aria-label`); `pageSize` for a short fixed list (12 months) with no override; chart
  columns growing from the top (documented now); testing object authorization end to end (one dev user).
  AEGIS-E048 helped.
- **Framework code:** it states it read none. Its transcript's tool calls contain no read, listing or
  extraction of `node_modules/@aegis`, the tarballs or anything outside its workspace; it looked at the
  served HTML and the event bodies in Playwright. Evidence in `examples/bench/results/sprint10/dx-agent/`.
- What this does not show: an agent is not a person (H-DX-EXTERNAL is), the task was written by someone
  who knows the framework, and the agent tested object authorization by rewriting a request (the runtime
  refuses to send a key the server did not send).

### 1.2 H-PILOT v2, plainly

**The pilot application on Aegis now beats the pilot application on Next.js on every screen both have, the login included. The login's
CPU, which refuted Sprint 9, is now below Next.js's prerendered page: 1.2 vs 1.5 ms per view.**

Cold, 4G + CPU ×4, p50, from navigation start (ADR-045/047). Five runs; same backend, database, seed and
machine. Next.js `a commit in the private pilot repository` as committed; Aegis `a commit in the private pilot repository` with this sprint's framework and
`login: { public: true, static: true, identity: 'username' }` (the only change to the copy; its login
adapter needed none).

| Screen | Next FVP | Aegis FVP | Next int. | Aegis int. | Next JS (B) | Aegis JS (B) | Next CPU ms | Aegis CPU ms | int | FVP | JS | CPU |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| login | 389 | **202** | 1 364 | **460** | 154 539 | **9 983** | 1.5 | **1.2** | 0.34 | 0.52 | 0.065 | **0.80** |
| home ¹ | 1 509 | **391** | 1 574 | **519** | 171 737 | **10 635** | 54.2 | **3.1** | 0.33 | 0.26 | 0.062 | 0.057 |
| agencies | 1 759 | **391** | 1 586 | **550** | 171 737 | **11 641** | 56.7 | **3.6** | 0.35 | 0.22 | 0.068 | 0.063 |
| collections | 1 767 | **393** | 1 814 | **552** | 175 842 | **11 641** | 91.4 | **3.5** | 0.30 | 0.22 | 0.066 | 0.038 |
| products | 1 793 | **394** | 1 612 | **531** | 171 737 | **11 641** | 52.5 | **3.7** | 0.33 | 0.22 | 0.068 | 0.070 |
| guides | 1 791 | **401** | 1 613 | **555** | 179 707 | **11 641** | 97.2 | **3.8** | 0.34 | 0.22 | 0.065 | 0.039 |
| guide creation | 1 570 | **397** | 1 684 | **549** | 175 602 | **11 641** | 51.4 | **3.8** | 0.33 | 0.25 | 0.066 | 0.074 |
| liquidations | 1 789 | **385** | 1 854 | **543** | 176 535 | **10 635** | 130.1 | **3.1** | 0.29 | 0.22 | 0.060 | 0.024 |
| inventory | 1 809 | **385** | 1 623 | **520** | 171 737 | **10 635** | 44.3 | **3.2** | 0.32 | 0.21 | 0.062 | 0.072 |
| users | 1 785 | **388** | 1 794 | **519** | 171 737 | **10 635** | 35.9 | **3.0** | 0.29 | 0.22 | 0.062 | 0.084 |
| agency detail (Aegis only) | — | 365 | — | 510 | — | 10 635 | — | 3.2 | | | | |

¹ Loosely comparable (ADR-047): Next.js's `/` is a menu without data, Aegis's `/dom/dashboard` shows KPIs.

- **Why the login flipped:** the page is now one static, pre-compressed file that opens no session; the
  form token is fetched only when the person sends the form. Sprint 9's Aegis opened a session and signed
  a view token on every view.
- **Why every data screen is ×0.02–0.08 in CPU:** Next.js's server proxies every API call of a client
  component (35–130 ms per view); Aegis reads once on the server (3–4 ms).
- **Warm (informative):** the static login page is 916 B warm (revalidations of the page and its
  modules) against 374 B for Next.js's cached prerendered page. Agency search costs 1 124 B (Aegis) vs
  847 B (Next.js, ×1.33; Sprint 9 pilot: 915 B); the pilot's search form now sends more fields.
  The payment is NOT MEASURED in v2: the pilot moved it to its own form view.
- **The comparison is the framework, not the deployed pilot:** `a commit in the private pilot repository` vendors Aegis Sprint 8; the
  measured copy carries this sprint's packages (recorded in `pilot/pilot-patch.json`).

## 2. What was built

### Step 1 — VSA 0.8.1: the view token in `Avt` (ADR-046 §1)

- `Avt` replaces `X-Aegis-View`: three characters, no `X-` prefix (RFC 6648), not in the IANA registry
  nor a known header, not CORS-safelisted (a cross-origin sender still needs a preflight the gateway
  never grants). The runtime writes it in lower case (`avt`; HTTP/2 does anyway; 4 B less in the core).
- The gateway refuses `X-Aegis-View` (alone or beside `Avt`) with `INCOMPATIBLE`/`full-sync`.
- `specs/VSA-0001-core.md` now records 0.8.0 (Sprint 9, it was missing) and 0.8.1.
- The security senders were adapted in a separate commit (`42d2cf8`, §6).

### Step 2 — Static public views (ADR-046 §2)

- `views.<id>: { public: true, static: true, identity: 'username' }`. The host fills the page once
  at start-up and serves it without reading the cookie, without a session and without `Set-Cookie`:
  `Cache-Control: public, no-cache` and an ETag (the same bytes for everyone).
- The core: a page whose resume block has an empty CSRF token GETs a fresh form token before each
  event. Form token `f1.<kid>.<nonce>.<iat>.<exp>.<mac>` (view, build, 2 minutes, stored nowhere).
- The event of a static view needs Origin AND Fetch Metadata, the `Avt` header, a valid token, the
  login rate limit per address and per account (`identity`), and a replay guard that spends the token.
- `ctx.signIn(principal)` in defineEvent (and `signIn` for hand-written adapters): the framework opens
  a new session, drops the one the request carried and sets the cookie. `ctx.signOut()` too.
- `@aegis/postgres`: `createPgReplayGuard`; production refuses several nodes with static views and
  no shared replay guard or login limiter. `AEGIS_TRUST_PROXY=1` (validated) for rate-limit addresses.
- AEGIS-E051 for invalid setups. The lab's `login` stays session-based (§3 of ADR-046: every
  regression and the protected suites log in through it).
- The threat model and why this reopens neither login CSRF nor session fixation: ADR-046.

### Step 3 — create-aegis and aegis dev

- `packages/create-aegis` (generator + template): static login, contacts form validated on the
  server, a table paginated on the server with a row action under object authorization, sign-out,
  defineLoad/defineEvent, `aegis check` in `npm run build`, the production setup commented, a
  Playwright E2E. `npm run pack:local` packs every package (nothing published).
- `aegis dev`: recompiles only what changed (`createBuildCache`); the host runs in a child process,
  reloaded in place for a view or CSS change (sessions survive) and replaced for a server change (a
  pre-forked spare takes over); compiler errors shown on the page, escaped, under a closed CSP;
  refuses `AEGIS_ENV=production`; in development files are compressed on first request.

### Step 4 — Documentation

`docs/guide/`: README, getting started (English and Spanish), concepts, views, forms, collections,
charts, i18n, polling, server, sessions, production (links `docs/production.md`), security (with what
Aegis does NOT do), migrating from React/Next.js (internal pilot examples, no real data), tooling, the
React-mistakes page and the API reference (both generated by `scripts/gen-guide-reference.mjs`). The
prose pages were drafted by a documentation agent from the sources and reviewed; its gap list is in
GAPS.md (S10).

### Step 5 — Mistakes of a React developer

26 cases in `packages/compiler/test/react`, each with code, file:line:column, an explanation and the
alternative; three new codes (E052 fetch, E053 browser APIs, E054 process.env) caught while the view
runs; E026 caught at the call; better texts for E003 (by hook family), E010, E016, E028.

### Step 6 — Developer-experience test

H-DX-AGENT: a fresh agent with only `guide/` and the tarballs. H-DX-EXTERNAL: `docs/dx-external/`
(protocol, task, time sheet, observation form); the session is the owner's.

## 3. Tests run (real results)

| Command | Mac | the benchmark machine |
|---|---|---|
| `test:unit` | 72/72 | **72/72** |
| `test:conformance` | 75/75 | **75/75** |
| `test:security` | green (95 + SEC-S10 8) | **103/103** |
| `test:sessions` | 24/24 | **23/24** at `12328ba` (a flaky test, below), **24/24** at `0d0746d` |
| `test:consistency` | — | **4/4** (H-SNAPSHOT, H-TOMBSTONE 10 000 refreshes) |
| `test:cluster` | — | **12/12** (H-MULTI, SEC-CACHE, H-RESTART, H-PROD-CONFIG) |
| `test:e2e` | green | **79 + 65** (one node) |
| `test:e2e:cluster` | — | **79 + 65** (3 nodes) |
| `test:tamper` | — | **43/43** |
| `test:a11y` | — | **56/56** |
| `react-mistakes.test` (H-ERRORS) | 2/2 | **2/2** |
| create-aegis template E2E (in H-CREATE) | 1/1 | **1/1** |
| `npm run lint` | 1 warning (the protected `sprint7.test.mjs`, as in Sprint 9) | — |

- **The sessions failure:** `tests/sessions/session-store.test.mjs` built "another session's id" by replacing
  the last character of a random id with `A`; when the id already ended in `A` (1 run in 64), the two ids were
  the same. Found on the benchmark machine's first run; the construction now always changes the character, the
  assertion is unchanged (`0d0746d`). It is not in `tests/security`.
- **An E2E failure on `5c800aa`** (the benchmark machine, the run that preceded the fix of the two H-DX-AGENT defects)
  was not diagnosed: its logs were overwritten when the run was restarted on `12328ba`, where the E2E
  suites passed on one node and on three. Recorded as unexplained.

**Regressions (Sprint 8 and 9 definitions; `examples/bench/results/sprint10/regressions.md`,
`sprint9-definitions.md`):**

| Item | Sprint 9 | Sprint 10 | |
|---|---|---|---|
| H-DEFAULTS — FVP (Scenario A, 4G, cold, as shipped) | 213 ms, the lowest | **209.8 ms** vs Astro 365.4, HTMX 365.2, vanilla 579.4, SPA 1 209.7 | holds |
| H-DEFAULTS — interactive from TTFB | 278 vs vanilla 284 | **275.0 vs vanilla 270.8** (HTMX 300.7, Astro 859.9, SPA 1 082.4) | **fails (×1.016)** |
| H-DEFAULTS — headers | 10/10, none missing | **10/10**; the alternatives 7–8/10; none has one Aegis lacks | holds |
| H-INTERACTIVE v2 (vs Astro) | 278 vs 863 ms | **275 vs 860 ms** | holds |
| H-INTERACTIVE-B-C (vs Astro control) | ×0.42 / ×0.46 | **×0.41 / ×0.46** (302 / 339 ms) | holds |
| H-WIRE-D | 1 249 vs 1 625 B | **1 240 vs 1 625 B** | holds |
| H-DASH (refresh with a change) | 1 314 vs 1 490 B | **1 305 vs 1 490 B (×0.88)** | holds |
| H-CSS-CRITICAL | guide 211, agencies 216 / cobranza 210 | **211, 216 / 216 ms, CLS 0** | holds |
| H-SNAPSHOT, H-NO-CLIENT-COMPUTE, H-FORMS, H-MULTI, SEC-CACHE, H-STREAM-SAFE, H-SESSION-CONTRACT, H-RESTART, H-PROD-CONFIG, H-TOMBSTONE, H-AUTHZ-MATRIX, H-I18N-BASE, H-RESUME, H-NO-DUP, ASEF = 0 | — | suites green | hold |

**H-DEFAULTS, plainly.** Aegis did not get slower (278 → 275 ms); vanilla's deferred script measured
271 ms this time (284 in Sprint 9). Sprint 9 already called this a tie (×0.98); this time the tie went
4 ms the other way, and the rule "an alternative beats Aegis" refutes it. Claim 21 is limited (§9).

**Defects found during the sprint (all fixed before the series of record):**
- a `fetch` in a view called the network during the build and crashed the compiler (S10-1);
- `process.env` in a view went into the public template (S10-2);
- `aegis dev` ran with `AEGIS_ENV=production` (S10-3);
- handlers and bindings held two copies of the app's own modules, so the scope function read other data
  than the handlers (S10-4; found by the template's row action);
- `aegis dev` never loaded edited handler code (Node caches modules by URL);
- `aegis dev` spent ~200 ms per reload compressing every file at Brotli 11; repeated watch events rebuilt
  twice;
- the framework's default refusals were Spanish in an English app; a view with no state still needed a
  `defineLoad`; `aegis-host` hid the reason a setup failed outside production;
- E026 depended on two runs falling in different milliseconds;
- a module throwing while loading crashed the compiler instead of a diagnostic;
- found by H-DX-AGENT: row action labels from item fields (compiler) and the ASEF false positive;
- the root lockfile did not list the new workspace (npm ci refused it);
- the flaky sessions test (above).

## 4. Measurements (the benchmark machine; `examples/bench/results/sprint10/summary.md`)

### 4.1 Environment, isolation and method

- The benchmark machine (Xeon Platinum 8260, 96 vCPUs, WSL2 Ubuntu, Docker), `mcr.microsoft.com/playwright:v1.65.1-noble`
  (Node 26, Chromium), `--disable-gpu`, measurement container on vCPUs 0–47; PostgreSQL 17 (the
  repository's service). The pilot application: PostgreSQL 16 on vCPUs 48–55 and the FastAPI backend (built from
  `a commit in the private pilot repository`'s Dockerfile) on 56–63, in their own containers.
- **Isolation** (`isolation-and-restore.txt`, command lines removed): 22 application processes of the
  a second WSL distribution moved from nice 0 on vCPUs 0–95 to nice 19 on 48–95; 9 already at nice 19 on
  48–95 were left as found. Restored afterwards: 22 restored, none had ended.
- Order, one after another, nothing else running: suites → sessions again → bytes-only (11.2 min) →
  4G (72.2 min) → HTTP/2 bytes → headers → create-aegis → lab dev reload → the pilot application services → the pilot application
  bench → pilot dev reload.
- Dry runs on the Mac before the series (no verdict): dev reload (lab, pilot), create-aegis, the pilot application v2
  (both builds, every screen, markers). They found the dev-server costs above.

### 4.2 Bytes behind HTTP/2 (informative; Caddy, TLS; second request of the page)

| Operation | best alternative | **Aegis** | ratio |
|---|---:|---:|---:|
| A2: a valid transfer | 337 (Astro control) | **361** | 1.07 |
| C2: search | 1 546 | **1 464** | 0.95 |
| C2: sort | 1 256 | **1 319** | 1.05 |
| C2: change page | 1 549 | **1 476** | 0.95 |

### 4.3 Build and reload (informative detail of H-DEV-RELOAD)

| Project | cold build p50 / max | view p50 / p95 | handler p50 / p95 | CSS p50 / p95 |
|---|---:|---:|---:|---:|
| lab (10 views) | 284 / 351 ms | 166 / 183 ms | 209 / 220 ms | 143 / 162 ms |
| internal pilot (22 views) | 528 / 606 ms | 333 / 348 ms | 355 / 360 ms | 312 / 322 ms |

The reopening condition of the compilation graph (Gate 2 §4: build > 30 s or reload > 500 ms in the pilot application) is
not met.

## 5. Criterios cuestionados

1. **The H-DEFAULTS regression** is decided by 4 ms between two medians of a deferred script and a runtime
   module (275.0 vs 270.8). Sprint 9's same comparison went the other way by 6 ms. The rule has no tie
   band; the verdict stands, and the difference is within run-to-run variation of the baselines.
2. **H-PUBLIC-STATIC and H-PILOT v2 measure the framework on the pilot's latest commit, not the pilot as
   deployed:** `a commit in the private pilot repository` vendors Aegis Sprint 8; the copy carries this sprint's packages and one config
   line (`pilot-patch.json`). Without them its login would not be static.
3. **"home" is loosely comparable:** Next.js's landing page has no data. Without it H-PILOT v2 is still
   verified.
4. **SEC-S10 "token reutilizado" and "un token … que no se guarda en ningún sitio":** an issued token is
   stored nowhere, but refusing reuse needs memory: the nonce of a used token is kept (hashed) until it
   expires (ADR-046). "Tiempo similar" for enumeration was given a threshold by me (25 % or 15 ms).
5. **H-CREATE's "10 cabeceras de H-DEFAULTS"** are 7 headers and 3 cookie flags (the H-DEFAULTS list);
   Strict-Transport-Security is not among them (the TLS terminator's).
6. **H-DX-AGENT** is a proxy: an agent, a task written by someone who knows the framework, and a log
   kept by the agent itself. Its two stalls were framework defects, fixed after its run; its views use
   the workaround for the first.
7. **H-DEV-RELOAD "recompila solo lo que cambió":** a view with translations is always recompiled (its
   texts feed the catalog checks), and a server change starts a new host process (Node caches modules).
   Both are inside the measured times.

## 6. Cambios en tests de seguridad

One separate commit, for human review (Gate 2 §6). **No assertion was modified.**
- `42d2cf8` — encoding only: the hand-written senders (`matrix`, `authz-matrix`, `device-panel`,
  `wire-fuzz`, `sprint7`, `sprint9`) name the view token's header `Avt` instead of `X-Aegis-View`; the
  preflight case requests `avt`. 95/95 unchanged.
- **New:** `tests/security/sprint10.test.mjs` (SEC-S10, 8 tests).
- **Adapted outside `tests/security`, for transparency:** `packages/protocol/test`, `packages/runtime/test`,
  `scripts/fixtures.test.mjs`, `specs/fixtures/wire/requests/*` (header name, 0.8.1),
  `tests/conformance/compile.test.mjs` (0.8.1), `tests/cluster/wire.mjs`, `tests/consistency/tombstone.test.mjs`,
  `tests/e2e/phase0-apps.spec.mjs`, `examples/bench/aegis-login.mjs` (header name);
  `packages/server/test/server.test.ts` (its factory says `defaultLang: 'es-PE'`: the framework's defaults
  now follow the view's language); `packages/cli/test/cli.test.ts` (a broken save shows its errors instead
  of the last build, the behaviour the brief asks for); `packages/compiler/test/project/.../e026` (the
  position moved from the export to the call); `tests/sessions/session-store.test.mjs` (§3).
- **New outside `tests/security`:** `tests/e2e/sprint10.spec.mjs`, `packages/compiler/test/react-mistakes.test.ts`
  and its corpus, `tests/helpers/template-app.mjs`.

## 7. Risks

- **The static login's protections depend on browsers' Fetch Metadata**; an old browser cannot log in
  through it, and the per-account limit can be spent by anyone (ADR-046, GAPS.md). The design is for the
  security sprint to review.
- **A static view's load must not read user data;** nothing checks it.
- **H-DEFAULTS interactivity** is a tie with vanilla that this sprint measured on the wrong side.
- **The core is exactly at its budget** (8 144 of 8 144 B): the next change to it needs a saving first.
- **create-aegis needs local tarballs** until npm (Sprint 12), and installs no PostgreSQL adapter.
- **The pilot is two sprints behind** the framework it was measured with; its Sprint 8 adoption report
  lists open gaps (initial input values, submitter) that this sprint did not address.
- **The guide was drafted by an agent** from the sources and reviewed; the H-DX-AGENT run is its only
  end-to-end test so far. H-DX-EXTERNAL is pending.
- Nothing here protects data from whoever controls the browser; "production ready" is not claimed.

## 8. Left on the benchmark machine and on this machine

- **Restored:** the 22 processes moved by the isolation (nice 0, vCPUs 0–95).
- **As found, not changed:** 9 processes at nice 19 on 48–95 (workload B and workload A among them); the
  repository's `aegis-postgres-1` (still running). The workload C containers were not checked or touched.
- **Containers:** none left (`s10-run`, `s10-series`, `a pilot container`, `a pilot container`, `a pilot container`
  removed). **Images added:** `a pilot container` (built from the pilot application's own Dockerfile).
- **Files:** `the working directory on the benchmark machine/` in the Ubuntu distribution (bundles, the clone with the results, `bin/caddy`,
  `logs/`, `pilot/` with the two `git archive` copies, builds and `env` holding the synthetic database and
  admin credentials generated for the run, mode 600 — no real credential); `/root/isolate-s10.sh`,
  `/root/restore-s10.sh` and the isolation records in `second-distribution`; in the Windows home the transfer files
  (`aegis-s10*.bundle`, `pilot-s10-*.tgz`, `SHA256SUMS-s10*`, `s10-results.tgz`). **Nothing was deleted;**
  they can be removed with permission.
- **The pilot application (this Mac):** the four worktrees I had registered (two of this sprint, two left by Sprint 9) were
  removed with `git worktree remove`; the others (`a local temporary path`,
  `the pilot application-aegis-feature-parity`) are not mine and were left. The pilot application's working copy is as found
  (`a branch in the private pilot repository` a commit in the private pilot repository and its untracked files).
- **This Mac:** the dry-run containers (`s10dry-pilot-*`) and frontends were removed; a `next-server` on
  port 13100 that was already running before this sprint was left alone.

## 9. ADRs, docs and claims

- **ADRs:** 046 (static public views and VSA 0.8.1; for review in Sprint 11), 047 (Sprint 10 bench).
- **Docs:** `docs/guide/` (16 pages, Getting started also in Spanish, the API reference and the
  React-mistakes page generated by `scripts/gen-guide-reference.mjs`), `docs/dx-external/`,
  `docs/production.md`, `docs/security/CHANGELOG.md` (S10-1…S10-4), `specs/VSA-0001-core.md` (0.8.0, 0.8.1),
  `packages/compiler/DIAGNOSTICS.md` (E051–E054), GAPS.md, `docs/claims.md`.
- **Claims:** 5 restored (H-WIRE-A v2); 21 limited (interactivity ties vanilla); 26 replaced by H-PILOT v2;
  new: the static login (27), every comparable the pilot application screen (28), create-aegis (29), the development cycle
  (30), the React mistakes explained (31).
