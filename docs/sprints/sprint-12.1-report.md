# Sprint 12.1 report — links, the inline-CSS budget and H-NEXT-RSC's paint

- **Criteria:** `docs/criteria-phase2e.md`, frozen at `cc9a754` (2026-12-02). Not modified.
- **Machines:** the work started on the owner's Mac and moved to the benchmark machine on 2026-12-02 (handoff
  the hand-off note of that date (not published)). All time series: the benchmark machine, container `a measurement container`.
- **Commits:** `cc9a754`, `4fe4aa8` (criteria); `d36f07b` (H-LINK); `9b27813` (protected-test adaptation);
  `1fc81cc` (budget mechanism); `365119c`, `3af24b4`, `264602a`, `5d5860d` (bench and fuzz); `b68538a` (ADR-059,
  default 8 KiB Brotli, window 6 results; the commit the regression series measured); `d4571c5` (E2E follow the
  budget); `f670a4a`, `af4f87a` (two test-harness fixes found while closing, §3); this report's commit.
- **This report was closed by the 12.3 orchestrator session** on the benchmark machine, from the result files and logs of
  windows 6, 7 and 7b. Nothing in it was measured on the Mac.

## 1. Verdicts against `docs/criteria-phase2e.md`

| ID | Verdict | Evidence |
|---|---|---|
| H-LINK | **VERIFIED** | On the server: "with JavaScript disabled, a link moves to its page" and "a crawler that runs no JavaScript reaches all 22 pages and all 37 views from the home page" (`tests/a11y/site.spec.mjs`, a11y suite 67/67); `<Link>` builds to `<a href="<view id>">` and an href aimed at data is still refused (security suite 354/354: "compile: a `<Link>` to a route of the app…", "SEC-S7 forbidden slots") |
| H-INLINE-BUDGET | **VERIFIED (tie, ±3 %)** | Window 6, n = 20 per target: with 8 KiB Brotli, the LCP of the 11 pilot screens and of Scenario A against the 4 KiB Brotli budget is ×0.95–1.01 (11 ties, 1 better); no LCP is worse beyond the tie. Against the Sprint 8–12 rule (4 096 B raw): 11 better (×0.63–0.97), 1 tie (§4.1) |
| H-NEXT-RSC-LCP | **VERIFIED (tie, ±3 %)** | Same window: agencies 336 vs 340 ms (×0.988), agency detail 292 vs 300 ms (×0.973), with the default this sprint adopted. With the Sprint 8–12 rule it is REFUTED (508 and 428 ms); both are reported (§5) |
| Regression | **REFUTED by one criterion** | Every suite passes on the server after two harness fixes (§3). Every criterion verified in Sprints 5–12 holds in the regression series **except H-BOOT-ARCH: ×1.033** (Luxel DOM 209.9 ms against 05-htmx-css 203.1 ms), over the tie limit of 1.03 by 0.3 of a point; Sprints 11 and 12 measured ×1.006 and ×1.016 (§4.4, §5) |

### In plain words

Links work without JavaScript and a crawler reaches the whole documentation site. Raising the inline-CSS budget
to 8 KiB Brotli makes the pilot's data screens paint their largest element about a third sooner than with the
old rule, and no screen later than with the 4 KiB Brotli budget; with it, Luxel's paint on the two screens
compared with the hand-optimized Next.js app is a tie, where Sprint 12 had measured a loss. The regression
criterion is not met: in this series Luxel's first paint in Scenario A is 3.3 % behind the fastest control with
the same CSS treatment, a hair over the 3 % that counts as a tie. Nothing else regressed. The series also had
another job running on the machine for twelve minutes, during runs 2 and 3 of 20 (§6); the four targets
H-BOOT-ARCH compares show no effect of it. The owner accepted this verdict on 2026-12-03 without a re-run.

## 2. What was built

- **H-LINK (ADR-058, `d36f07b`).** `<Link to="view">` compiles to `<a href="<view id>">`: an address fixed at
  build time, relative (it keeps the variant), checked against the views and pages of the configuration
  (LUXEL-E059). No address comes from data: an href from a slot is still a compiler error.
- **The inline-CSS budget (ADR-059, `1fc81cc`, `b68538a`).** One budget for the compiler and luxel-host, counted
  in raw or Brotli bytes; default 8 KiB Brotli, chosen with window 6's five-budget comparison.
- **Bench (`365119c`, `3af24b4`, `5d5860d`).** Window 6 (five budgets; pilot screens and lab scenarios; RSC
  baseline once), the Sprint 12.1 regression script (`run-sprint12-1.sh`), sign-in retry counted in
  `meta.signInRetries` (never measured as a load).
- **Fuzz (`264602a`).** The markup differential generates links.
- **E2E (`d4571c5`).** Two specs follow the budget.

## 3. Tests run (real results)

The benchmark machine, container `a measurement container`, `run-sprint12-1.sh prepare` on `fab2d5e` (the measured commit
`b68538a` plus documents and the two E2E specs of `d4571c5`), clean build. Not isolated: suites are not time
series. Logs: `examples/bench/results/sprint12.1/regression/logs/`.

| Suite | Result |
|---|---|
| unit | 77 passed, 0 failed |
| conformance | **82 passed, 1 failed**; after `f670a4a` and a rebuild: 83 passed, 0 failed |
| security | 354 passed, 0 failed |
| sessions (PostgreSQL) | 24 passed, 0 failed |
| consistency | 4 passed, 0 failed |
| cluster | 13 passed, 0 failed |
| e2e | 81 + 65 passed |
| e2e on 3 nodes | **77 passed, 1 failed** (the serial half did not run); after `af4f87a`: **81 + 65 passed, 0 failed** (run alone, with the script's environment; 0 host processes left afterwards; `logs/rerun2-fixed-e2e-cluster.log`). An earlier re-run of mine is not a result: started without `CADDY_BIN` and next to another E2E run in the same container (7 failed, 29 did not run; kept as `logs/rerun1-fixed-e2e-cluster.NOT-A-RESULT.log`) |
| browsers | 4 passed, 2 skipped (the Fetch Metadata case does not apply to Firefox and WebKit) |
| tamper | 43 passed |
| a11y | 67 passed |
| bench unit (real-metrics) | 15 / 15 |

- **conformance, 1 failed:** the name check (`tests/conformance/name.test.mjs`) found the pilot's backend route,
  which contains the framework's old name, in window 6's result files. It had been failing on `main` since
  `b68538a`. `f670a4a` gives the Sprint 12.1 results the exception the Sprint 12 results already have. A first
  re-run without rebuilding failed on a signature file left by a later suite; that run is not a result.
- **e2e on 3 nodes, 1 failed:** H-CSS-CRITICAL, and again in 3 of 3 re-runs of that test. Since `d4571c5` the
  test serves its own build of the lab (with the Sprint 8–12 budget), and the cluster helper always served the
  lab's default build, so the page had nothing split. A gap in the test harness, not in the product; fixed in
  the helper (`af4f87a`). Those re-runs left three host processes running (the helper stops its nodes after the
  test process ends); they were stopped by hand. The leak is in §8.
- **Not run here:** the suites on the Mac after the move. The Mac's runs before the move (unit 77/77,
  conformance 83/83, E2E 81 + 65, security 353/354 with a different timing test failing per run under a load
  average of about 165) are context, not results of this report.

## 4. Measurements (the benchmark machine)

### 4.1 Window 6 — the inline-CSS budget (`examples/bench/results/sprint12.1/css/summary.md`)

Cold loads, 4G + CPU ×4, Chromium, n = 20 per target, LCP p50 in ms. The generated file has p75, p95 and the
95 % interval of each median.

| Where | 4 096 B raw (Sprints 8–12) | 4 KiB Brotli | 8 KiB Brotli (default) | 12 KiB | 14 KiB |
|---|---:|---:|---:|---:|---:|
| pilot login | 292 | 292 | 292 | 288 | 284 |
| pilot home | 476 | 316 | 316 | 312 | 312 |
| pilot agencies | 508 | 332 | 336 | 336 | 332 |
| pilot collections | 504 | 332 | 336 | 332 | 332 |
| pilot products | 476 | 304 | 300 | 308 | 300 |
| pilot guides | 504 | 324 | 328 | 328 | 324 |
| pilot guide-form | 504 | 344 | 328 | 332 | 340 |
| pilot liquidations | 496 | 324 | 324 | 324 | 324 |
| pilot inventory | 468 | 300 | 300 | 304 | 304 |
| pilot users | 460 | 292 | 292 | 292 | 292 |
| pilot agency-detail | 428 | 292 | 292 | 292 | 292 |
| lab A | 264 | 260 | 256 | 256 | 256 |

Next.js RSC baseline, measured once in the same window: agencies 340 ms, agency detail 300 ms. Every Brotli
budget ties with it (×0.973–0.988); the choice of 8 KiB among them is ADR-059's. Cold bytes and requests per
page are in the generated file (pilot data screens: one request and 400–600 B fewer than with the old rule).

### 4.2 Window 7 — the pilot rebuilt with the default (`regression/pilot-regressions.md`)

- **H-PILOT v2: VERIFIED.** 21 probe samples per target, CPU from 20 runs; on the 10 screens: interactive
  ×0.264–0.335 (limit 0.8), FVP ×0.114–0.521 (1.0), JavaScript ×0.058–0.068 (0.25), frontend CPU per view
  ×0.024–0.492 (1.0). Over a limit: none. Ties: none.
- **H-PUBLIC-STATIC (CPU part): VERIFIED.** Static login, frontend CPU per view 0.88 vs 1.79 ms (×0.492).
- **Dev reload on the pilot (22 views):** cold build p50 779.8 ms (max 874.4); reload p50 / p95: view
  318.9 / 344, handler 396.1 / 420.8, CSS 293 / 312.1 ms (limits 500 ms and 30 s).

### 4.3 Window 7b — the lab's regression series, defaults, dev reload

The series used is window 7b's (started 16:15:08, ended 20:27:42 server time; 20 runs per target, 86 targets).
The series of the same name in window 7 was perturbed (§6) and is not used; two earlier 7b attempts are
invalid and not used.

- **H-DEFAULTS: VERIFIED.** Scenario A, originals as they ship: Luxel's FVP ×0.172 (React SPA), ×0.574 (Astro),
  ×0.357 (vanilla), ×0.574 (HTMX); interactive ×0.245, ×0.311, **×0.987**, ×0.894.
- **H-DEV-RELOAD (lab, 10 views): VERIFIED.** Cold build p50 403.2 ms (max 407.4); reload p50 / p95: view
  183.1 / 197.6, handler 267.1 / 286.3, CSS 161 / 176.5 ms.
- **Bytes (bytes-only series, run after the window):** H-WIRE-A v2 ×0.997 (1 173.84 vs 1 176.92 B); H-WIRE-D
  d̄ 1 240 B, f̄ 1 625 B; H-DASH with a change 1 280 vs 1 489 B (×0.86). Core module 8 106 B (limit 8 144).
- **HTTP/2 bytes behind Caddy (informative):** second request, Luxel vs the best alternative (02-react-astro-css): search 1 417 vs 1 546 B (×0.917), change page 1 429 vs 1 549 B (×0.923), sort 1 271 vs 1 256 B (×1.012). H-READ-H2 v2 stays REFUTED by the sort, as since Sprint 11; a read's body carries no event id (59 B). 5 runs per target and protocol
- **H-CREATE:** VERIFIED. `create-luxel` from the packed packages (1.1 s), `npm install` (4.7 s), build (0.5 s), the new app's own E2E passes (3.4 s); `luxel check` ok with 0 errors and 0 warnings; ASEF pass; 10/10 headers and cookie flags; no file edited by hand (`create-luxel-check.json`)
- **Markup differential fuzz:** 1 000 000 inputs (seed 20261202, links included): 362 291 accepted, 637 709 refused; each accepted input compared in Chromium 159.0.8154.6, Firefox 159.0 and WebKit 27.2: 0 discrepancies in the three; the control discrepancy was seen (`markup/markup-diff.json`)

### 4.4 Regression (Sprints 5–12 criteria, their definitions)

| Criterion | Verdict | Detail |
|---|---|---|
| Every suite | VERIFIED after two harness fixes | §3 |
| **H-BOOT-ARCH** | **NOT VERIFIED: ×1.033** | Cold FVP, 4G: Luxel DOM 209.9 ms; controls 05-htmx-css 203.1, 02-react-astro-css 208.7, 04-vanilla-css 575.2 ms. The tie rule covers up to ×1.03. Sprint 8's own thresholds: PARTIALLY VERIFIED, as in every sprint since |
| H-INTERACTIVE v2 | VERIFIED | Luxel 269 ms vs Astro 865 ms from TTFB |
| H-INTERACTIVE-B-C | VERIFIED | dashboard 295 vs 720 ms (×0.41); transactions 296 vs 727 ms (×0.41) |
| H-CSS-CRITICAL | VERIFIED | guide 213, agencies 214, cobranza 213 ms; CLS 0 |
| H-WIRE-A v2, H-WIRE-D, H-DASH | VERIFIED | §4.3 |
| H-DEFAULTS | VERIFIED | §4.3 |
| H-PILOT v2, H-PUBLIC-STATIC (CPU part) | VERIFIED | §4.2 |
| H-DEV-RELOAD | VERIFIED | lab and pilot, §4.2 and §4.3 |
| H-ERRORS | VERIFIED | 26 cases, 26 useful |
| H-CREATE | VERIFIED | §4.3 |
| H-PROVENANCE (reproducible build) | The build half measured again: two clean builds in two environments on the benchmark machine (container and host) are identical byte for byte. A second platform: NOT RUN. The other halves (signed manifest, tampered files, revocation) are tests of the security and cluster suites, which pass (§3) | §4.5 |
| H-STREAM, H-TRANSACTIONS | REFUTED, as since Sprint 8 (informative) | H-STREAM ×1.16 and ×1.21; H-TRANSACTIONS search ×1.05, sort ×1.04, cold FVP at 30 ms ×1.37 |
| SEC-FUZZ-DIFF (guided), H-MUTATION (full run) | NOT MEASURED in this sprint | Their tests are in the security suite; the long runs were not repeated |

### 4.5 Reproducible build

Two clean builds of `f670a4a` (the commit of every series), each from `git archive` in an empty directory with
`npm ci`: one in the measurement container and one on the host outside it (both Node v26.13.1, npm 11.20.0,
linux-x64; different file systems and paths). **403 files, the same SHA-256 for every file**, digest
`9f1fae505f1c66a376a6f3d4e6bbb90c7a6df632ef05873d48236da4c0643212` (`reproducible-build-container.json`,
`reproducible-build-host.json`).

- **The chain's own `repro` step is not a result.** Its work directory (`/work/repro`) still held the source
  tree Sprint 12 extracted there; the script found a tree, built it and reported "401 files from f670a4a"
  (digest `f1c2f462…`). Against the fresh build: 37 files differ, 4 are only in the fresh build and 2 only in
  the stale one. The script now records which commit a work directory holds and refuses another (`f2d5f84`,
  with a test). The stale output is kept as `logs/reproducible-build-container.stale-tree.NOT-A-RESULT.json`.
- **Second platform (macOS, arm64): NOT RUN** in this sprint: the Mac is no longer the work machine. Sprint 12
  compared the container with the Mac; this sprint compares two environments of the same platform, which is a
  weaker check and is reported as such.

## 5. Criterios cuestionados

The verdicts above do not change with anything in this section.

1. **H-BOOT-ARCH and the median of a two-level series.** The control that decides it, 05-htmx-css, measured two
   groups of ten values in this series: 197–203 ms and 213–221 ms, nothing in between. The bench's median is
   the nearest-rank one (the tenth value, 203.1 ms: the top of the lower group); the midpoint of the tenth and
   eleventh is 208 ms, which would give ×1.01. Luxel's twenty values are one group (203–224 ms, median 210).
   The rule and the median definition were fixed before measuring and are applied as written: ×1.033, not
   verified. What the numbers do not show is a change in Luxel: its own median is 210 ms here and was 209 ms
   in Sprint 11. A repeat of this one series in a clean window would say whether the control's two levels are
   the machine's. **Owner's decision (2026-12-03): the REFUTED verdict is accepted, no re-run.**
2. **H-NEXT-RSC-LCP depends on which budget rule is in force.** With the Sprint 8–12 rule (4 096 B raw) it is
   refuted; with every Brotli budget measured it ties. The verdict uses the default this sprint adopted
   (ADR-059), which is what the companion criterion H-INLINE-BUDGET is about. A tie is not a win: the RSC app
   still paints these two screens 4 and 8 ms earlier at the median.
3. **H-INLINE-BUDGET's reference.** The criterion says "frente al de 4 KB". It was evaluated against 4 KiB
   Brotli (the same unit as the candidates) and, beside it, against the 4 096 B raw rule that Sprints 8–12
   actually shipped. Both are in §1.

## 6. Isolation: what ran during the time series (rule 7)

Rule 7 asks that nothing else run during a time series. Three things did. Each is reported with its interval
and what was done about it.

1. **Window 7, 16:00–16:09 server time (2026-12-02).** The previous session installed Claude Code, node and gh
   in WSL Ubuntu (16:00–16:06), then signed gh in, cloned the repository and copied an 83 MB directory
   (16:07–16:09), while the lab's 4G regression series was running. Block A (ended 14:34) and the pilot series
   were not affected. Action: that 4G series is **not used**; it was run again in window 7b.
2. **Window 7b, 16:43:04–16:55:25 server time, runs 2 and 3 of 20.** A video pipeline that does not belong to
   this work ran in another tmux session (`taskset -c 48-95 nice -n 19 ionice -c3`): text-to-speech on CPU
   until 16:49:29, then six renders in a container; times from its own log. The measurement container is
   pinned to CPUs 0–47; the machine has 48 cores with two threads each, so 48–95 may be the sibling threads of
   the measured cores. It was not started by the orchestrator and was not stopped.
   **Runs 2 and 3 against the other 18, per target** (`overlap-runs-2-3.py`, table of all 86 targets in
   `regression/logs/window7b-evidence/overlap-runs-2-3.md`; the bench's nearest-rank median). The series log
   has no timestamps, so the measurements inside the interval are read from the values and their order in a
   run, not from a clock:
   - **Run 2:** the first 10 targets of the run are level with the other 18 (cold FVP: median +0.4 %); from
     the 11th target to the last (76 targets) the run is slower: median +12.9 %, from −0.8 % to +117.8 %, 70
     of 76 more than 3 % above the median of the other 18. Cold interactive: +16.7 %, 71 of 76.
   - **Run 3:** its first three targets are slower (cold FVP +21.8 %, +2.4 % and +17.7 %; for example
     01-react-spa 1 435 ms against 1 219 ms); the other 83 are level (median +0.8 %).
   - **Medians:** leaving both runs out changes the cold FVP median of 53 of the 86 targets, by 1.23 % at most
     (03-luxel-dom transactions, 222.1 → 219.4 ms), and the cold interactive median of 66, by 2.40 % at most
     (02-react-astro-css transactions at 30 ms, 960.0 → 937.5 ms). The other metrics and the verdicts of §4
     were **not recomputed** without the two runs: the criteria take the median of the 20 runs.
   - **H-BOOT-ARCH's four targets** are the 6th, 7th, 8th and 10th of a run, before the slow part of run 2
     and after the slow part of run 3; their runs 2 and 3 are inside the range of their other 18 values
     (03-luxel-dom 208.1 and 204.4 ms in 203.4–224.2; 05-htmx-css 214.0 and 215.5 ms in 196.9–220.9).
     Without the two runs the ratio would be ×1.043 (210.3 ÷ 201.6 ms), further from a tie, not nearer: the
     overlap does not explain the refuted verdict.
   **Correction (2026-12-03).** This item first said that 54 targets had one run inside the interval and that
   one median of 108 changed. That came from dating the log's lines by a constant pace before the sampler
   started (16:55:59), which placed the interval wrongly; the values show the larger effect above. The
   earlier output is kept (`pipeline-overlap.out`, `overlap-medians.out`) and is not used.
   **Owner's decision (2026-12-03):** the REFUTED verdict is accepted; the series is not run again.
3. **Window 7b, text-only agent work.** The orchestrator and Codex (read-only sandbox) worked on documents
   during the window: file reads and edits, three Codex runs, git commits of documents. No build, test,
   install, download, container or GPU use. Their CPU use was not measured.

Also recorded: two earlier 7b attempts are invalid (servers left by window 7 held the ports; the second ran
the restore early). Their logs are kept (`window7b-attempt1.log`, `window7b-attempt2.log`,
`phase0-4g.perturbed.log`, `phase0-4g.failed-eaddrinuse.log`, `defaults.invalid.log`) and not used.

## 7. Cambios en tests de seguridad

- `9b27813`: `tests/security/markup-structural.test.mjs`, "the allowlists: exactly what the compiler writes".
  The element list gains `a`; `href` leaves the list of attributes no element may take, and the test asserts
  instead that href is allowed on exactly one element, `<a>`, with value rule `view`. Two assertions changed;
  every other URL-valued, style, handler and document attribute is still asserted absent everywhere.
- `af4f87a` touches `tests/cluster/infra.mjs` and `tests/e2e/luxel-host.mjs` (test helpers, not
  `tests/security`): no assertion changed.

## 8. Risks

- **The regression criterion is refuted on H-BOOT-ARCH** by 0.3 of a point over the tie limit. Claim 40's lab
  half is the first contentful paint from the browser (FCP), measured again in this sprint's Block A series:
  260 vs 256 ms, ×1.016, a tie. The older first-paint measure (FVP, H-BOOT-ARCH) gave ×1.033 in the 4G
  series; `docs/claims.md` states both.
- The 4G regression series ran with another job on possibly sibling threads for twelve minutes (§6, item 2).
- The cluster E2E helper leaves its three nodes running when the test process ends first (found twice this
  sprint: window 7's leftover servers, and §3). It is in GAPS.md; until it is fixed, check for leftover
  processes before a window.
- The container's PID 1 does not reap children (defunct processes accumulate; harmless for CPU and ports).
  Recreate it with `--init` at the next opportunity.
- The security suite has timing-sensitive tests that failed under heavy load on the Mac (inventory D16). On
  the server it passed 354/354.
- The documentation site's generated views differ from the committed ones after a build (the tree at
  measurement lists them as modified). They are not part of any measured target.

## 9. Left on the benchmark machine

Isolation restored after window 7b (nothing left at nice 19), ComfyUI running, `WINDOW.lock` removed at
20:28:46. Backups kept in `the working directory on the benchmark machine/pre-w7-backup/`; nothing deleted. The measurement clone
(`the working directory on the benchmark machine/measure/luxel`) was at `f670a4a` for every series and was moved to `8678c3d` at 21:54, after
the last one, for the E2E re-run; the results are untracked there. Two more clones (`measure/wip`,
`measure/wipaa`) hold 12.3 work in progress and are not measurement trees. `/work/repro` in the container still
holds Sprint 12's source tree (§4.5); the fresh build is in `/work/repro-121`. A `node:22.12-slim` image was
pulled for 12.3 work.

## 10. ADRs, docs and claims

ADR-058 (links), ADR-059 (inline-CSS budget). `docs/claims.md`: claim 16 (the split now applies above the
budget in force), claim 40 (lab half measured again: FCP 260 vs 256 ms, a tie; the same sprint's FVP regression
series measured ×1.033), claim 43 (the paint on two screens is now a tie with the default budget; the claim's
other numbers are Sprint 12's), claim 47 (the site navigates by links). README: the claim-43 row (inventory
K1), and four cells whose numbers were not the ones in the claim they cite (0.705 ×, 1.124 ×, 5–19 % and 78 %;
found by `tests/conformance/readme-claims.test.mjs`, inventory K5, which now runs with the conformance suite).
GAPS.md: the cluster helper's leftover nodes.

## Pending / not done

- **Public export and scans** of the final tree: they need the owner's private-terms list
  (`LUXEL_EXPORT_PRIVATE_TERMS`). NOT RUN. Nothing was pushed to the public repository.
- **No repeat of the 4G regression series:** the owner accepted H-BOOT-ARCH's REFUTED verdict on 2026-12-03
  (§5 item 1, §6 item 2).
- SEC-FUZZ-DIFF's guided run and a full mutation run were not repeated (§4.4).
