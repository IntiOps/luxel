# Sprint 12 (Phase 2) — Report: indisputable measurements, security debt and v0.1 ready to publish

Date: 2026-12-02. Scope: the Sprint 12 brief ("LUXEL — SPRINT 12 (Fase 2): mediciones indiscutibles, deuda
de seguridad y v0.1 lista para publicar").

- **Step 0.** Frozen criteria: `docs/criteria-phase2d.md`, the literal table and the rules of Step 0 (3–8),
  committed in `d557d7c`; its date and hash in `9269bfe`; not touched since. Security tests: assertions
  changed only where §6 says, each change in its own commit. Core: **8 106 B** at the start and at the end;
  all nine runtime modules have the same hash as in Sprint 11 (no module new or enlarged).
- **Code measured.** The product code (`packages/`, `site/`) is the same from `b49a511` to the end of the
  sprint: every later commit changes the bench harness, tests, docs or results. The suites and the reproducible
  builds ran at `3658d7b`; H-CREATE, the bytes series, the pilot application, the lab's Block A, the defaults and dev reload at
  `e4c8854`;
  the 4G regression series and window 4 (dev reload on the pilot) at `8af4b2d`; window 5 (the Sprint 10 the pilot application
  probes) at `b6e75ef`. The commits between them change only the harness (§2, Step 11) and one test's environment
  (§6). The two differential fuzzing runs were on this Mac (markup at `8af4b2d`, protocol at `34d2bdc`; same
  product code). Which file comes from which commit: `examples/bench/results/sprint12/INDEX.md`.
- **The pilot application:** read only. `git archive` copies of `a commit in the private pilot repository` (the pilot) and `a commit in the private pilot repository` (Next.js); synthetic
  seed; generated secrets (§8).
- **Not started (out of scope):** publishing (npm, a public repository, a tag, Sigstore against the public
  services), progressive enhancement, Early Hints, View Transitions, animations, native OIDC, SSE push, A2UI,
  Canvas, Vue, Angular, full multi-language, new network profiles, real mobile devices, any change
  to the pilot application, any computation in the browser. Nothing was pushed or published.

## 1. Verdicts against `docs/criteria-phase2d.md`

| ID | Verdict | Evidence |
|---|---|---|
| H-PAINT-REAL | **REFUTED** | Lab half VERIFIED with the tie rule: Scenario A FCP, Luxel DOM 264 ms vs the best control variant (04-vanilla-css) 260 ms (×1.015). The pilot application half REFUTED by one screen: the static login's LCP is 296 vs 420 ms (**×0.705**, limit 0.5); the 9 data screens are at ×0.27–0.32 |
| H-TASK | **REFUTED** | The pilot application half VERIFIED: log in → first screen ×0.705 (1 764.8 vs 2 502.4 ms), search agencies ×0.478 (1 063.7 vs 2 224.7 ms). Lab half REFUTED by one task: transfer ties (936.7 vs 909.7 ms, ×1.030, within ±3 %), **search on /transactions ×1.124** (974.5 vs 867.3 ms, 04-vanilla-css) |
| H-NEXT-RSC | **REFUTED** | Against the optimized Next.js 16 RSC baseline (ADR-055): JS ×0.072–0.081 ✓, task times ×0.758 (log in) and ×0.779 (open an agency) ✓, total CPU per view ×0.16–0.50 ✓, LCP login ×0.974 (tie) ✓; **LCP agencies 516 vs 348 ms (×1.48) and agency detail 436 vs 304 ms (×1.43)** ✗ |
| H-TOTAL-COST | **VERIFIED** | Frontend + backend + database CPU per view, the pilot application on Luxel ÷ the pilot application on Next.js: ×0.053–0.189 on the 9 data screens, ×0.783 on the static login |
| SEC-MARKUP | **VERIFIED** | The regular expressions are gone (ADR-054); the corpus (S11-8, mXSS, public vectors: 155 + 21 vectors in every position, 653 refusals) is refused; differential fuzzing against the browsers' parsers: 1 000 000 inputs, 382 227 accepted, **0 discrepancies** in Chromium 159, Firefox 159 and WebKit 27.2 (this Mac, `8af4b2d`, a control discrepancy seen) |
| SEC-S12 | **VERIFIED** | RT-6 (loads take a rate-limit token; global over 3 nodes: `tests/cluster/production.test.mjs`), RT-13 (normalization), `LUXEL_HOSTS` required in production, loads without a policy → LUXEL-E058, a read's event id → LUXEL-E055 at run time, dependencies hashed in the provenance: each with tests (`tests/security/s12-debt.test.mjs`), all green on the benchmark machine (§3) |
| H-REPRO-CROSS | **VERIFIED** | `3658d7b` built on this Mac (darwin-arm64) and in a container on the benchmark machine (linux-x64), Node v26.13.1: the same 401 files, byte for byte, the runtime manifest included (digest `f1c2f462…`) |
| H-RELEASE-READY | **VERIFIED** | The exported tree: 0 real secrets (gitleaks, trufflehog, history and tree) and 0 internal references (§2, Step 7; final run on the final tree); Apache-2.0 `LICENSE`, `NOTICE`, DCO in `CONTRIBUTING.md`, code of conduct, issue templates, `SECURITY.md`; the ten packages pack at 0.1.0 with metadata; create-luxel from the 0.1.0 tarballs passes H-CREATE (the benchmark machine, act, and the export's own tarballs on this Mac); the CI and release workflows checked with act, and what cannot be checked locally explained (`docs/release/ci-local-check.md`) |
| H-DOCS-SITE | **VERIFIED** | `site/`: 22 pages as static public views built with Luxel (no app JavaScript); the H-DEFAULTS headers; `luxel check` 0/0 and ASEF = 0; its a11y tests pass inside the a11y suite (65/65) |
| H-MODULE-BUDGETS v6 | **VERIFIED** | Core 8 106 B ≤ 8 144; no module new or enlarged (the nine hashes are Sprint 11's); Canvas frozen, not counted |
| H-DX-EXTERNAL | **PENDING** | `docs/dx-external/` has no results from the owner |
| H-EXTERNAL-REVIEW | **PENDING** | The owner commissions it; the review pack is ready |
| Informative | — | Old FVP beside FCP and LCP; Event Timing (the largest interaction of a task: 32–40 ms in every implementation); the structural check costs 3.4 ms in a 151 ms build and 7.5 ms at host start (ADR-054) |
| Regression | **VERIFIED** | Every suite green (§3: one failure under load, re-run; one test's environment adapted to RT-6); every verified criterion of Sprints 5–11 holds (§4.4), H-BOOT-ARCH with the tie rule as in Sprint 11 |

### In plain words

- **H-PAINT-REAL.** In the lab, Luxel paints at the same time as the fastest alternative configured the
  same way (264 vs 260 ms: a tie). On the pilot application, the data screens paint at about a third of the time of the pilot application's
  Next.js frontend, but the hypothesis asked for half the time on *every* comparable screen, and the login
  is one of them. It is light in both versions (a form and a stylesheet), and Luxel's paints at 0.7 × the
  Next.js time, not 0.5 ×. The hypothesis is refuted by the login.
- **H-NEXT-RSC.** Against a Next.js 16 app written by an expert (Server Components, no client fetching,
  one inlined stylesheet), Luxel downloads 7–8 % of the JavaScript, finishes the two tasks in about three
  quarters of the time and spends about a sixth to a half of the CPU per view. But it paints the agencies
  list and the agency detail later: 516 vs 348 ms and 436 vs 304 ms. The cause is identified (§4.2): those
  two Luxel pages link their whole stylesheet (about 10 KB) in the head, and the browser waits for it, one
  more 4G round trip, before it paints anything. The compiler warned about it (LUXEL-W003, first-paint CSS
  above 4 096 B), and the baseline inlines its CSS. Luxel does not beat a well-built Next.js app on
  first paint of those screens; it is refuted.
- **H-TASK.** On the pilot application both tasks finish in 0.48–0.71 × the time. In the lab, a transfer ties with the
  fastest alternative, and a search on /transactions takes 12 % longer than plain JavaScript with its CSS
  inlined: Luxel's page becomes ready to type about 70 ms later (it loads 12.6 KB of runtime against 3.1 KB)
  and its answer arrives 16 ms later.
- **H-TOTAL-COST.** Counting the frontend, the backend and the database together, a the pilot application page view costs
  5–19 % of the CPU of the Next.js version on the data screens and 78 % on the login.

## 2. What was built

### Block A — measurements that hold up (Steps 1–4, ADR-057)

- **Browser metrics** (`examples/bench/lib/real-metrics.mjs`, 15 unit tests): FCP and LCP from
  `PerformanceObserver` (the trace's values recorded beside them), a filmstrip from the Chrome trace's
  screenshots (first visual change, visually complete, speed index), the old requestAnimationFrame probe
  (FVP) as an informative column, Event Timing per interaction, the JavaScript downloaded, and the
  statistics of rule 4 (p50, p75, p95 by nearest rank, a 95 % bootstrap interval of the median with 2 000
  seeded resamples). `examples/bench/lib/sprint12-verdicts.mjs` is the only place where the frozen texts
  become verdicts; a series with fewer than 20 runs gives none.
- **Real tasks** (Step 2): a task runs from navigation start to the first filmstrip frame after its result's
  text is in the DOM, with a screenshot at the end of every run. Lab: a transfer and a search on
  /transactions; the pilot application: log in → first screen with data, and agencies → search → (detail).
- **Total CPU** (Step 3): the frontend, the backend and the database each in their own container, their
  cgroup counters read by a bench container that mounts the host's `/sys/fs/cgroup` read-only; 100 views in
  20 batches per screen.
- **An optimized Next.js baseline** (Step 4): the pilot's Next.js baseline (not published), three the pilot application screens
  (login, agencies, agency detail) in Next.js 16.4.6 with Server Components, built by a separate agent asked
  to work as a Next.js expert and reviewed here; ADR-055 (written before measuring) records why it is fair
  and the asymmetries left in its favour. Not published (part of the pilot application harness).
- **Harnesses:** `examples/bench/lab-real.mjs`, the pilot harness (not published) and
  `run-pilot-s12.sh`, `prepare-pilot-s12.mjs` (the pilot copy: rename keeping the pilot application's backend route, reads
  without an event id, a load policy per view derived from its events' roles), `sprint12-summary.mjs`.

### Block B — security debt (Steps 5–6, ADR-054, ADR-056)

- **Structural markup check (SEC-MARKUP, ADR-054).** `@luxel/check/markup` parses compiled templates, item
  parts and number-list children with parse5 8.1.1 (pinned) and walks the tree against allowlists of what
  the compiler writes; it requires literal markup (nothing the parser would imply, move, ignore or close)
  and unambiguous character references, and fills every hole with escaped hostile data to check the tree
  keeps its shape. It runs in `luxel build`, `luxel check` and at luxel-host start-up, never in the runtime
  (core unchanged). The regular expressions are removed, with no fallback. Found on the way: **S12-8**
  (Chromium decodes `&amp` + letters inside attribute values, unlike the specification, parse5, Firefox and
  WebKit: only six named references, each with its ";", are now accepted) and **S12-9** (a `tbody` outside a
  table compiled to markup browsers drop; now LUXEL-E022).
- **Differential fuzzing against the browsers** (`tests/fuzz/markup-diff.mjs`): every accepted input is
  parsed by Chromium, Firefox and WebKit and its tree compared with parse5's. Final run (this Mac,
  `8af4b2d`): 1 000 000 inputs (seed 20261202), 382 227 accepted, 617 773 refused, **0 discrepancies** in each
  browser, a planted control discrepancy seen (1 min 58 s).
- **The known debt (SEC-S12, ADR-056):** S12-1 (RT-6: page and state loads take a rate-limit token per
  session or address; luxel-host uses its configured limiter, so loads are global when it is shared; 429
  with Retry-After), S12-2 (`LUXEL_HOSTS`, required in production; any other Host gets 421), S12-3
  (LUXEL-E055 at run time: reading a read's event id throws, in the server's context and in a hand-written
  adapter's event), S12-4 (RT-13: `views.<id>.normalize` per input, NFKC for identity inputs by default,
  zero-width and control characters removed before the limits and the handler), S12-5 (every view declares
  `load: allow([...])` or `load: publicLoad()`, LUXEL-E058 otherwise; checked before every load), S12-6 (the
  provenance hashes every file of the production dependencies, luxel-host's own included; a changed, added
  or missing file stops the host). Each in `docs/security/CHANGELOG.md` with its tests.
- **Cross-platform reproducible build (H-REPRO-CROSS):** the runtime manifest no longer records gzip sizes
  (zlib differs between platforms; they are printed at build time instead).
- **"a Luxel"** in compiler diagnostics, source headers and the guide (the rename had left "an Luxel").
- **`luxel check`** (found while building the documentation site): in the shipped runtime a text without a
  space is a code token, not app input; a secret read from `process.env` is not a secret.

### Block C — v0.1 ready to publish, not published (Steps 7–10)

- **Public export** (`scripts/export-public.mjs`, Step 7): `git archive` of `HEAD`, one table of rules
  (paths excluded, renamed, texts rewritten, each with its reason), a new repository with one commit and a
  neutral author at `./`. The pilot application harness, results,
  backlog and RSC baseline are not exported; the pilot is cited as "a real business application (internal
  pilot)". Scans: `scripts/scan-internal-refs.mjs`, gitleaks and trufflehog on history and tree, and on the
  ten unpacked tarballs (`docs/release/export-scan.md`). Final run on the final tree: §4.5. **Not pushed.**
- **License and packages** (Step 8): Apache-2.0, `NOTICE`, DCO; every package at 0.1.0 with repository,
  license, files and engines; `npm run pack:local`; `.github/workflows/ci.yml` (unit, lint, conformance,
  security, e2e, create-luxel) and `release.yml` (build → npm trusted publishing → Sigstore signing), checked
  with act (`docs/release/ci-local-check.md`). The two act failures were fixed in the code: the lint error on
  the normalization's control-character class (`af9c66d`) and the authorization matrix's 403s (its state
  loads hit RT-6's new limit: the lab got its own load limiter, `332abcd`).
- **Documentation site** (Step 9, H-DOCS-SITE): `site/` is a Luxel app; `site/scripts/generate.mjs` turns
  `docs/guide`, `docs/claims.md` and the security docs into 35 static public views on 22 pages (an English
  guide and a Spanish getting started; home: "Zero app JavaScript. The server decides."). Navigation is by
  server actions: @luxel/ui has no link component (GAPS.md). The compiler gained `views.<id>.lang` for the
  Spanish page.
- **Community files and launch drafts** (Step 10): `README.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`,
  issue templates, `ROADMAP.md`, `CHANGELOG.md` (0.1.0), `docs/launch/` (the article in English and
  Spanish, drafts for LinkedIn, X, Reddit and Hacker News), `docs/release-checklist.md`. The ⟨S12⟩
  placeholders are filled with this report's numbers (§9).

### Step 11 — Measurement

On the benchmark machine, after committing (`3658d7b`): the benchmark scripts (not published) (prepare,
timing, bytes, create, repro, markup, summary). Four isolated timing windows (rule 7), each recorded and
restored:

| Window | Server time (-05:00) | What | Result |
|---|---|---|---|
| 1 | 12-01 19:53 → 23:27 | The pilot application Block A (62.4 min), then the lab: Block A (28.9 min), the 4G regression series, defaults, dev reload | All but the 4G series: it stopped at run 10 |
| 2 | 12-01 23:29 → 12-02 01:32 | The 4G series alone | Stopped at run 10 again |
| 3 | 12-02 01:40 → 05:51 | The 4G series alone, harness fixed (below) | 20 runs, 251.2 min, 0 retries |
| 4 | 12-02 06:35 → 07:10 | The Sprint 10 the pilot application probes (`pilot-bench.mjs --set v2 --runs 21`), then dev reload on the pilot | Dev reload measured. The probes ran on all 11 screens, then the bench crashed in its informative operations step before writing anything (below) |
| 5 | 12-02 07:12 → 07:45 | The probes again, `--skip-ops` | 21 samples per target on all 11 screens |

Harness changes after measuring started, none in the product: `5d84d27` (prepare-pilot reads the 0.1.0
`files` lists), `db11fb9` (phase0 retries a failed timed run at most twice and records every discarded
attempt), `8af4b2d` (phase0 puts a server's devices back to their seed state when the 10 it may restart
are used: the series stopped at run 10 because every run restarts one device and 20 runs need 20),
`b9a4539` (the two summaries no longer write the same file), `34d2bdc` (the Sprint 10 the pilot application regressions'
derivation and the window tools), `b6e75ef` (pilot-bench writes the screens as soon as they are measured, and
`--skip-ops`: in window 4 each of its Luxel operation runs signed in anew, and from the eleventh the static
login's per-address limit, a burst of 10 then one every 6 s, held the sign-in until the bench timed out; with
Sprint 11's 5 runs it had needed exactly 10). In window 3 the reset ran 10 times (at runs 9 and 19 on each of the five
device-panel targets) and no run was retried.

## 3. Tests run (real results)

The benchmark machine, `3658d7b`, clean `npm ci` and build (`run-sprint12.sh prepare`; logs in
`results/sprint12/logs/`). Not isolated: suites are not timing series.

| Suite | Result |
|---|---|
| unit | 74 passed, 0 failed |
| conformance | 83 passed, 0 failed |
| security | **347 passed, 0 failed** (318 at the end of Sprint 11) |
| sessions (PostgreSQL) | 24 passed, 0 failed |
| cluster | 13 passed, 0 failed (with SEC-S12's RT-6 on 3 nodes) |
| consistency | 4 passed, 0 failed (after `e4c8854`; see below) |
| e2e | 81 + 65 passed |
| e2e on 3 nodes | 81 + 65 passed (re-run; see below) |
| browsers | 4 passed |
| tamper | 43 passed |
| a11y | 65 passed (56 in Sprint 11; the documentation site's 9 are new) |
| react-mistakes (H-ERRORS corpus) | 2 / 2; the corpus: 26 cases, 26 useful (code, file:line:column, explanation, alternative) |
| bench unit (real-metrics) | 15 / 15 |

- **consistency** failed once (3/4): H-SNAPSHOT reads 10 000 pages from one session, and RT-6 now limits page
  loads (429 ≠ 200). `e4c8854` gives that test the lab's raised limits in its host environment; no assertion
  changed (§6). Then 4/4 on the benchmark machine and 3/3 on this Mac.
- **e2e on 3 nodes** failed once (80 + 65: a sign-in timed out) while a the pilot application smoke ran in parallel on the same
  machine; a re-run of mine then failed 7 tests because the cluster infrastructure fell back to Docker when
  `CADDY_BIN` was not set in the container; with it set, 81 + 65 passed. Reported as a failure under load,
  not hidden.
- **On this Mac:** unit 74/74, security 347/347, the documentation site's a11y tests 9/9 after the site was
  regenerated from this report's claims, conformance 83/83 except the iCloud duplicate the structure
  test sees (`.luxel/events 2.mjs`, not in the repository; the clean tree on the benchmark machine passes it).
- **Supply chain:** `npm audit`: 0 at every severity in both workspaces (re-run at the end, this Mac).

## 4. Measurements (the benchmark machine; `examples/bench/results/sprint12/`)

Conditions everywhere: Chromium 159 headless, 4G profile (150 ms, 1.6 Mbit/s down, 750 kbit/s up) and CPU
×4, cold loads, times from navigation start; 20 runs per target unless stated; p50 / p75 / p95 [95 % CI of
the median]. Full tables: `summary.md` (Block A), `regressions-summary.md` and `regressions.md` (Sprints 8–11
definitions), `pilot-regressions.md` (Sprint 10 the pilot application criteria).

### 4.1 Lab (Scenario A and /transactions)

- **FCP, Scenario A:** Luxel DOM 264 / 272 / 276 [260–268]; controls: 04-vanilla-css 260 [256–264],
  05-htmx-css 264 [260–272], 02-react-astro-css 272 [268–272]; originals: Astro 412, vanilla 420, HTMX 424,
  React SPA 1 068. Luxel Visual 600, Visual Pure 568 (informative).
- **Tasks:** transfer, Luxel 936.7 [930.8–959.5] vs 04-vanilla-css 909.7 [901.8–931.8] (×1.030, tie), HTMX
  CSS 977.0, Astro CSS 1 471.2, React SPA 1 779.9; search, Luxel 974.5 [973.1–980.7] vs 04-vanilla-css 867.3
  [854.7–879.4] (×1.124), HTMX CSS 931.1, Astro CSS 1 428.0, React SPA 1 772.6. Where the search's 107 ms go
  (medians of the runs): the first keystroke at 502.7 vs 431.6 ms (each implementation's own ready signal:
  Luxel's views mounted, vanilla's DOMContentLoaded), the answer 292.2 vs 276.2 ms after the button.
- **Event Timing:** the largest interaction of every task is 32–40 ms in every implementation.

### 4.2 the pilot application (Block A)

- **LCP, Luxel ÷ the pilot application's Next.js:** login 296 vs 420 ms (×0.705); data screens 472–516 vs 1 616–1 892 ms
  (×0.273–0.316). Next.js paints a frame at about 404 ms and its data at 1.6–1.9 s; Luxel paints once, with
  the data.
- **Against the RSC baseline:** JS 9 950 / 11 612 / 10 603 B vs 138 184 / 142 991 / 142 991 B; LCP login
  296 vs 304, agencies 516 vs 348, agency detail 436 vs 304 ms; log in → first screen 1 764.8 vs 2 329.7 ms;
  agencies → search → detail 1 648.0 vs 2 115.3 ms; total CPU per view 1.70 vs 10.68, 9.34 vs 20.19, 8.48 vs
  17.12 ms.
- **Why Luxel paints agencies and the detail later than RSC.** Both answer the document at the same time
  (TTFB 151 ms, the profile's latency). The pilot's data views have a page stylesheet of about 10 KB whose
  first-paint part is above the 4 096 B inline limit, so luxel-host links it whole in the head
  (render-blocking; `luxel build` warned, LUXEL-W003, on 21 of the pilot's 22 pages, all but the login:
  agencies' first-paint CSS is 9 337 B, the agency detail's 5 903 B); the browser fetches it, another 4G round trip, before
  the first paint, which lands right after DOMContentLoaded (agencies: 482 ms, FCP 492 ms in run 1). The
  login, a static view with critical CSS inlined, paints before its scripts run (FCP 284, DOMContentLoaded
  432 ms). The RSC baseline inlines its single stylesheet (`experimental.inlineCss`, ADR-055). This is a
  property of the pilot's CSS and of Luxel's 4 096 B rule, not of the protocol; it was not changed after
  measuring.
- **Total CPU per view (H-TOTAL-COST):** login 1.70 vs 2.17 ms; data screens 7.77–10.07 vs 44.68–169.07 ms.
  On the login, the frontend is 0.85 vs 1.37 ms; most of the rest is the backend.

### 4.3 Bytes, defaults, reload, create, reproducible build

- **Bytes (HTTP/1.1, bytes-only series, `e4c8854`):** H-WIRE-A v2 ×0.997, H-WIRE-D, H-DASH (1 280 vs 1 491 B)
  as in Sprint 11. HTTP/2 behind Caddy (informative; H-READ-H2 v2 was refuted in Sprint 11), second request:
  search 1 440 vs 1 546 B, sort 1 294 vs 1 256 B (the SPA), change page 1 452 vs 1 549 B, a valid transfer 362 vs
  337 B (vanilla CSS). All as in Sprint 11 except the change page, 23 B larger in the answer's body (1 429 B in
  Sprint 11; not traced).
- **Defaults:** Luxel sends 10/10 items of the security list; no baseline sends one Luxel lacks.
- **Dev reload, lab (20 reloads each):** view p50 187.9 / p95 201.2 ms, handler 263.4 / 282.3, CSS 164.3 /
  182.6; cold builds (5) p50 348.9, max 443.3 ms. Pilot (22 views, window 4): view p50 388.6 / p95 412.4 ms,
  handler 451.1 / 463.9, CSS 357.8 / 386.6; cold builds p50 602.1, max 715.9 ms (Sprint 11: p95 ≤ 380, cold ≤
  664 ms). Within the limits (500 ms, 30 s), slower than in Sprint 11.
- **H-CREATE** from the 0.1.0 tarballs: install, build, `luxel check` 0/0, its E2E, 10 headers, ASEF = 0, no
  file edited.
- **Reproducible build:** 401 files, digest `f1c2f462…`, identical on darwin-arm64 and linux-x64.

### 4.4 Regression (Sprints 5–11)

| Criterion | Verdict | Detail |
|---|---|---|
| Every suite | VERIFIED | §3, security with fuzz-regressions and the mutation-killing tests (`critical/*`) |
| H-INTERACTIVE v2, H-INTERACTIVE-B-C, H-CSS-CRITICAL, H-WIRE-D, H-DASH | VERIFIED | Sprint 8 definitions (`regressions.md`): B-C 294 vs 721 ms (×0.41) and 332 vs 725 ms (×0.46); CSS-critical guide 213, agencies 210, cobranza 212 ms, CLS 0 |
| H-BOOT-ARCH | VERIFIED (tie) | ×1.016 (Sprint 8 thresholds alone: PARTIALLY VERIFIED), as in Sprint 11 |
| H-DEFAULTS | VERIFIED | FVP ×0.17–0.58; interactive ×0.247 SPA, ×0.312 Astro, ×0.894 HTMX, **×0.990 vanilla**; headers 10/10 |
| H-WIRE-A v2 | VERIFIED | ×0.997 |
| H-PILOT v2 | VERIFIED | `pilot-regressions.md` (Sprint 10 limits; 21 probe samples per target, CPU from Block A): on the 10 comparable screens interactive ×0.29–0.36 (limit 0.8), FVP ×0.22–0.53 (1.0), JS ×0.06–0.07 (0.25), frontend CPU ×0.02–0.62 (1.0); no tie needed |
| H-PUBLIC-STATIC (CPU part) | VERIFIED | Static login, frontend CPU per view 0.85 vs 1.37 ms (×0.62) |
| H-CREATE | VERIFIED | From the 0.1.0 tarballs |
| H-DEV-RELOAD | VERIFIED | Lab p95 ≤ 282.3 ms, cold ≤ 443.3 ms; pilot p95 ≤ 463.9 ms, cold ≤ 715.9 ms (limits 500 ms and 30 s) |
| H-ERRORS | VERIFIED | 26 cases, each with a code, file:line:column, explanation and alternative |
| H-RENAME, H-SPEC, SEC-READ, SEC-STATIC-REVIEW, H-REDTEAM fixes, H-PROVENANCE | VERIFIED | Their suites (name, spec, capabilities, reads, static-review, redteam, provenance, incident) green; reproducible build above |
| SEC-FUZZ-DIFF | VERIFIED (differential part) | 12 000 000 protocol inputs, 0 discrepancies (this Mac, `34d2bdc`, 40 s on 14 workers); guided fuzzing not repeated (§5) |
| H-MUTATION | VERIFIED (its tests) | The mutation-killing tests pass; a full Stryker run was not repeated (§5) |
| H-SUPPLY | VERIFIED | `npm audit` 0 in both workspaces; 0 third-party run-time dependencies in the runtime and luxel-host |

### 4.5 Public export and scans (final tree)

`node scripts/export-public.mjs --force` writes `./` (a
local repository with one commit; **not pushed**). On `58a930f`, twice with the same export commit: 3 622 files
kept, 115 excluded, 5 renamed, 178 rewritten (1 488 replacements). Scans: internal references 0 (after one
allow entry for a lockfile integrity hash that matched the container-registry pattern, `docs/release/export-scan.md`), gitleaks 0 (history and
tree), trufflehog 0 (history and tree), and 0 for all three on the ten unpacked tarballs. A clone of the export
builds, lints with 0 errors, passes unit 74/74 and conformance 83/83, builds the documentation site (`luxel check`
0/0), packs the ten packages, and create-luxel from those tarballs passes H-CREATE. The export left in `luxel-public`
is the one of the "Sprint 12" commit, run after that commit with the same scans (a report cannot name the
export of the commit that contains it); the commits differ only in this report and the scan report.

## 5. Criterios cuestionados

1. **H-PAINT-REAL's the pilot application half** asks for LCP ≤ 0.5 × on *every* comparable screen, and the comparable list
   fixed in Sprint 10 (ADR-047) includes the login. A login is a small form in both versions; Next.js
   prerenders it. The threshold was written with the data screens in mind (where Luxel is at ×0.27–0.32).
   The verdict follows the text: REFUTED.
2. **The ready signal in the lab's tasks.** A task types its first input when each implementation says it is
   ready: Luxel when its views are mounted, the vanilla, HTMX and Astro builds at DOMContentLoaded, the SPA
   when it says so (phase0's definitions since Sprint 5, fixed in ADR-057 before measuring). A vanilla page
   whose script is deferred is "ready" at DOMContentLoaded even if its script has not run; most of the
   search's 107 ms is that difference (70 ms). The verdict follows the text: REFUTED.
3. **H-NEXT-RSC is an "or"** of eight comparisons; one of them (LCP on two screens) fails, for a reason that
   is identified and fixable in the pilot or in Luxel's inline limit. Nothing was changed after measuring;
   the verdict follows the text.
4. **"Interactive" was replaced by task time** in Block A (Step 2): an internal "interactive" mark is not a
   browser metric. H-PILOT v2 (Sprint 10) is defined on it; so the regression measured it again with the old
   probes in window 4 (20 samples, rule 4) and took the frontend CPU from Block A's cgroups (the frontend's
   container holds what Sprint 10 counted as the frontend's process tree).
5. **The 4G series needed two harness fixes after it started.** Every timed run restarts one device and a
   server had 10 to restart; 20 runs need 20. The first two windows stopped at run 10 on every attempt. The
   series was measured at `8af4b2d` (retry and reset recorded in its JSON); the product code is the same.
   The other window-1 series did not depend on it and were kept.
6. **Rule 4 and the old harnesses.** Rule 4 applies to every time series with a verdict. Sprint 11's the pilot application
   probes took 5 samples; here 21 (`--runs 21`; the bench discards one extra first load). The bytes series and h2-bytes are not time
   series (5 runs each, as before).
7. **Isolation, compared with Sprint 11.** Sprint 11 did not stop ComfyUI (10.7 % CPU on average), and
   workload B' processes were not moved; in Sprint 12 both were (rule 7). During windows 1–3 ten idle
   servers of mine were left in the measurement container (nine gateways of the 3-node E2E re-run and one
   static server of the first h2-bytes attempt): 32 s of CPU each over 11 hours, about 0.7 % of one of the
   48 vCPUs between them. Found after window 3 and stopped before window 4. The isolation record is
   rewritten at each window: those of windows 1 and 2 were overwritten (their restore was checked the same
   way, and the leftovers fixed by hand).
8. **The lab's load limit** (a burst of 120, then 40 per second) is looser than the framework's default
   (30, then 10), because the authorization matrix and the benches read hundreds of states per session in
   seconds (GAPS.md). The defaults apply to every app made by create-luxel.
9. **H-TOTAL-COST counts the server side** (frontend, backend and database containers). The browser's CPU
   is not in it.
10. **H-RELEASE-READY "comprobados en local (o lo no comprobable explicado)":** npm trusted publishing and
    keyless Sigstore cannot run without publishing; the e2e job was not run under act (it needs three
    browsers, PostgreSQL and fixed ports, which act on arm64 does not reproduce faithfully). Both explained
    in `docs/release/ci-local-check.md`; the first run on GitHub is the check.
11. **Regression of Sprint 11's SEC-FUZZ-DIFF and H-MUTATION.** The differential fuzzing was repeated (12 M
    inputs, 0 discrepancies); the guided fuzzing (8 CPU-hours) and the full mutation run were not: the
    product code they protect changed only where Block B changed it, and the structural check replaced the
    code the mutation run had found weak (S11-8). Their tests (fuzz regressions, `critical/*`) are in the
    security suite and pass.

## 6. Cambios en tests de seguridad

Each in its own commit. **Assertions changed: in one file**, `tests/security/critical/projector.test.mjs`
(written in Sprint 11), because the code those assertions named was removed by SEC-MARKUP.

- `f5885a5` — production hosts in tests get `LUXEL_HOSTS=localhost,127.0.0.1`, now required in production
  (incident, provenance, redteam, cluster/production). No assertion changed.
- `7db6119` — the forbidden-slots fixture declares its views' load policy (`load`), now required
  (LUXEL-E058). No assertion changed.
- `247bae9` — the structural markup check (ADR-054): **assertions changed** in
  `critical/projector.test.mjs`: the expected messages named the removed regular expressions (now
  "template v: forbidden markup: …"); three look-alikes that passed (`<scripts>`, `<links>`, `data-onclick`)
  are now refused by the allowlist; fixtures that used elements the compiler never writes (`<i>`, `<b>`,
  `<meter>`, an unquoted `x=<`) use the ones it writes (`<span>`, `<strong>`, SVG rects, a quoted attribute).
  `forbidden-slots/src/views/control.view.tsx`: its `tbody` collection wrapped in a table (S12-9); the
  assertion in `sprint7.test.mjs` unchanged. Every vector those tests refused is still refused.
- **New:** `s12-debt.test.mjs`, `s12-check.test.mjs`, `markup-structural.test.mjs`, `markup-diff.test.mjs`
  (security: 318 → 347 tests), the RT-6 test on 3 nodes in `tests/cluster/production.test.mjs`. No existing
  assertion changed for them.
- **Outside `tests/security`, for transparency:** `e4c8854` gives H-SNAPSHOT (`tests/consistency`) the
  lab's raised load limits (environment only); the lab's bindings got their own load limiter (`332abcd`);
  the contracts of the lab, the template and the compiler's test projects declare `load`; the a11y suite
  gained the documentation site's 9 tests; `scripts/history-exceptions.txt` lists the pilot application's backend route
  where Sprint 12 files quote it.

## 7. Risks

- **No external review, no external developer test.** H-EXTERNAL-REVIEW and H-DX-EXTERNAL are PENDING.
- **First paint depends on CSS size.** A view whose first-paint CSS is above 4 096 B links its stylesheet
  and pays a round trip before painting (the cause of H-NEXT-RSC's refutation). The warning exists
  (LUXEL-W003); nothing stops a build.
- **Interactivity costs a runtime.** On /transactions Luxel loads 12.6 KB of runtime before it accepts
  input; a page with a small deferred script is ready sooner (H-TASK, lab).
- **parse5 is now a build-time and host-start dependency** of `@luxel/check` (pinned, 0 audit findings);
  the runtime and luxel-host's request path do not use it. Differential fuzzing found one browser
  difference (S12-8); others may exist outside the generator's grammar.
- **The release workflows have never run on GitHub;** publishing and signing will be tested for the first
  time when the owner publishes.
- **The documentation site has no links** (@luxel/ui has none): crawlers cannot follow it and nothing
  navigates without JavaScript (GAPS.md).
- **The lab runs with looser load limits** than an app would (GAPS.md).
- **The red team's fixes and the Sprint 12 changes were not attacked again** by a separate agent.
- Nothing here protects data from whoever controls the browser; "production ready" is not claimed.

## 8. Left on the benchmark machine and on this machine

Nothing was deleted on the benchmark machine without permission; nothing was pushed or published. Isolation was
restored after every window (`results/sprint12/isolation-and-restore.txt`, program names only); ComfyUI
was started again each time.

- **The benchmark machine (Ubuntu distribution of WSL):**
  - Running containers: `a measurement container` (the measurement tree `/work/luxel` = `the working directory on the benchmark machine/measure/luxel`,
    logs in `/work/logs`, the pilot copy for dev reload in `/work/pilot-dev`), `a measurement container` (PostgreSQL
    for sessions and the cluster, on tmpfs).
  - Images `s12bench-backend` (the pilot application's backend), and the Playwright and PostgreSQL images.
  - `the working directory on the benchmark machine/`: the pilot application work directory `pilot12/` (git-archive copies, the built pilot, Next.js and
    RSC frontends, `env` with generated bench secrets), `pilot-smoke/`, `run-pilot-s12.sh`, `tools/`, the
    window logs.
  - second-distribution distribution: `the working directory on the benchmark machine*.txt` and `the working directory on the benchmark machine*.txt` (pids,
    nice, cpus, program names; no arguments). Ubuntu: `the working directory on the benchmark machine{txt,cmd}` (the ComfyUI
    command line, as launched).
  - In `the Windows home directory on the benchmark machine`: the bundles and files copied for this sprint (`luxel-s12*.bundle`, tarballs,
    window scripts, `s12-results-final.tgz`). One file was deleted there: `s12-results-pre.tgz`, a copy of the
    results I had made the same morning, replaced by the final one.
  - In the measurement tree: the suites' Playwright reports and the task screenshots (not in the repository;
    a copy is archived at `~/src/Luxel-archive/sprint12/` on this Mac).
  - Removing all of this is the owner's call.
- **This Mac:** the session scratchpad (scratch copies of results and the window tools); the export at
  `./` (a local repository, not pushed); untracked test
  outputs and the iCloud duplicates, left as they were and not committed.
- **The pilot application:** read only. `git archive` of `a commit in the private pilot repository` and `a commit in the private pilot repository`; no worktree was created.

## 9. ADRs, docs and claims

- **ADRs:** ADR-054 (the structural markup check), ADR-055 (the optimized Next.js RSC baseline, before
  measuring), ADR-056 (closing the security debt), ADR-057 (how Block A measures and reads the frozen texts,
  before measuring).
- **Security:** `docs/security/CHANGELOG.md` (S12-1 … S12-9), `dependency-audit.md` and `sbom.cdx.json`
  refreshed; the threat model's load and Host rows.
- **Guides:** `server.md` (load policies, LUXEL-E055 at run time), `sessions.md` (the load limiter,
  normalization), `production.md` (`LUXEL_HOSTS`, dependency hashing), `security.md` (the structural check);
  `docs/migration-aegis-to-luxel.md` (VSA 0.8 → 0.9).
- **Release:** `docs/release/export-scan.md` (final run), `docs/release/ci-local-check.md`,
  `docs/release-checklist.md`; `README.md` and `docs/launch/` with the Sprint 12 numbers.
- **GAPS.md:** "Open after Sprint 12" gains the measured gaps (first-paint CSS above the inline limit; a
  runtime before the first input).
- **claims.md:** new claims 40–48 (browser paint metrics, total cost, tasks on the pilot, the optimized
  Next.js baseline's JavaScript, tasks and CPU, the structural check, the closed debt, the cross-platform
  build, the documentation site, v0.1 ready and not published); claims 16, 20, 21, 27, 28, 30, 32, 34, 36 and 39
  carry the Sprint 12 numbers or conditions (claim 30 now says under 0.5 s: the pilot's reload p95 reached
  464 ms); limited: "paints first against a well-built Next.js app" and "every task at least as fast as the
  best alternative" are not claimed, and "half the paint time on every pilot screen" is limited to the data
  screens.
