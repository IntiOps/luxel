# Sprint 6 (Phase 1) — Report: paint without contention, modular runtime, compact wire, defineEvent and policies

Date: 2026-11-29. Scope: the Sprint 6 brief.

- **Frozen criteria:** `docs/criteria-phase1c.md`, frozen at commit `ca90750`; the freeze hash was
  written in `199d088`. The file has not been touched since.
- **Code measured:** `b83792a`, on the benchmark machine, in one execution on 2026-11-29. The server
  cost was re-run at `0d39b0a`, which only changes that bench (a crash on the Sprint 5 target's
  breakdown, §4). Numbers from the Mac are never compared with these.
- **Out of scope, not started:**
  - dashboard and transactions;
  - A2UI adapters;
  - compiled Canvas layouts and Visual SVG first paint;
  - native forms without JS;
  - create-aegis, k6, Vue, Angular, npm publication.

## 1. Verdicts against `docs/criteria-phase1c.md`

Which number decides each criterion was fixed before measuring (ADR-022 §6). The timing series
ran with other load present on the machine, isolated on other cores (§4.1); this is recorded,
not hidden.

| Criterion | Verdict | Evidence |
|---|---|---|
| **H-BOOT v3** | **VERIFIED** | Cold FVP p50, 4G + CPU ×4, Scenario A, the benchmark machine: Aegis DOM **210 ms** (p95 214) against Astro **374 ms** (p95 379), ratio **0.56** (VERIFIED needs ≤ 1.0). In the same run the Sprint 5 model gave 398 ms (ratio 1.06) |
| **H-INTERACTIVE v2** | **VERIFIED** | Cold interactive from TTFB p50, 4G + CPU ×4: Aegis DOM **274 ms** against Astro **873 ms**. The deferred, low-priority runtime still makes the page interactive before Astro |
| **H-RUNTIME-MODULES** | **VERIFIED** | `/dom/secure-transfer` downloads one executable, the `core` module: **8 168 B** Brotli on the wire (limit 8 192 B; 24 B to spare), and no inline script (bench inventory and E2E). Each module has the same file and hash in both apps (E2E H-RUNTIME-SHARING per module), and none contains an app string (decision 7 test per module; `aegis check` E031) |
| **H-WIRE-A** | **VERIFIED** | Warm bytes per update (request + response, wire), bytes-only series, n = 100: Aegis **1 171 B** against 01, 02 and 04 **1 177 B** each, and HTMX 1 869 B. At or below every JSON baseline, read strictly (§5, item 3). The margin is 6 B; HTTP headers are about 80 % of an update. The Sprint 5 model in the same run: 1 684 B |
| **H-WIRE-D** | **VERIFIED** | D-mini, warm bytes per update: d̄ **1 237 B** against f̄ **1 625 B** |
| **H-DYN-MODULE** | **VERIFIED** | E2E: compiled views download 0 bytes of `dynamic`. The example surface `/dom/assistant` is projected (addressed by path) and sends a transfer. The Canvas → DOM fallback passes on `/visual/secure-transfer` and `/visual/device-panel`, loading `dynamic` (and `collection`) only through the import map |
| **H-DEFINE-TYPES** | **VERIFIED** | 15 erroneous handlers (≥ 8), each a TypeScript error on its own line; the correct controls compile (`tests/conformance/.results/define-types.json`) |
| **H-EXPOSURE** | **VERIFIED** | 27 seeded leaks (≥ 20) across build outputs and `aegis check`: 27 detected, 100 % (`exposure.json`). Detection covers the seeded kinds (§6) |
| **H-POLICY-GEN** | **VERIFIED** | 26 hostile surfaces, covering an event outside the contract, an unbounded collection, HTML in data, an excessive payload and a component not allowed: 26 refused before projection, nothing registered (`policy-gen.json`; E2E 422 on the running host) |
| **SEC-WIRE** | **VERIFIED** | Security suite 75/75 (the matrix on the compact wire, 0.6 wire fuzzing, projector marker injection). E2E: per-page CSP with exactly the module and import-map hashes; a tampered module refused by SRI; a tampered manifest refused by SRI. Tamper 43/43 |
| **Informative** | no verdict | Server cost and breakdown (§4.4); H-DX-HANDLER: **12 lines** for `transferSubmit` against **96** for the 01 route, store and outcome mapping (ADR-018); H-INFO-MIN (§4.3) |
| **Regression** | **VERIFIED** | H-RESUME, H-NO-DUP, ASEF = 0, IDLE and hover: E2E 98/98 (serial config for IDLE and F6). Warm FVP p50 of Aegis DOM against the Sprint 5 model in the same run: local 7.4 / 9.2 ms (×0.80), 4G 180 / 185 ms (×0.98), both ≤ ×1.05. Every suite passes (§3) |


## 2. What was built

### Step 0 — cleanup, load check, decision, criteria

- **Cleanup of the benchmark machine: NOT DONE.** The permission system refused the command, and I did not
  work around it. The command would have:
  - removed the `a measurement container` container;
  - removed `aegis-s4/`, `logs/`, `pull.log` and `run-sprint5.sh` under `the working directory on the benchmark machine`;
  - restored the clone's tracked files.

  Everything listed is still on the machine, and **you decide whether to delete it**.
  - PostgreSQL (`aegis-postgres-1`) and the working clone were to be kept anyway.
  - Sprint 6 works in a new directory, `the working directory on the benchmark machine`, with fresh clones from a git bundle,
    and touches nothing of Sprint 5's.
- **Load check before timing:** done, and load was found; see §4.1.
- **Decision recorded verbatim:** `docs/decisions/2026-11-29-runtime-modules.md`.
- **`CLAUDE.md` updated:**
  - decision 7 is evaluated per module;
  - decision 13 has an addendum;
  - new decision 15 (universal runtime modules).
- **Criteria:** `docs/criteria-phase1c.md`, the literal table, frozen in two commits.

### Step 1 — first paint without contention (ADR-015)

- **Per-view CSS.**
  - The compiler prunes the app's stylesheets to what each view can show: template, dynamic
    parts and page shell. The pruning is conservative, as PurgeCSS is.
  - The result is minified with esbuild.
  - `secure-transfer.page.css` is 3 515 B (the shared stylesheet was 14 306 B).
  - Pages of at most 4 096 B are inlined, with the `style-src` hash, which is Astro's default
    rule.
- **Runtime after the content.**
  - Module scripts load at `fetchpriority="low"`.
  - The manifest preload is low priority.
  - There is no runtime preload on filled pages.
  - Delegated listeners still install as soon as the core runs, and early actions are queued
    (ADR-013).
- **Critical path, before and after:** `examples/bench/critical-path.mjs` (HAR and trace of the
  first run). The cascades are in §4.

### Step 2 — runtime modules (ADR-017)

- **Five universal modules** (Brotli): `core` 7.98 KiB, `collection` 0.38, `canvas` 6.45,
  `bridge` 1.06, `dynamic` 0.65.
- **What a page loads:** `modulesFor` gives exactly the modules a page's manifest needs. The
  host serves with it and `aegis check` budgets with it.
- **On-demand loading:**
  - only through an import map with `integrity`, from four literal `import('aegis:…')`
    expressions;
  - the CSP lists the module hashes and the import map's hash, without `'strict-dynamic'`;
  - verified on Chromium 159: a tampered module and an unlisted module are both blocked.
- **Decision 7 per module:**
  - the test rebuilds each module elsewhere and compares hashes and app strings;
  - `aegis check` repeats it on the built app (`E031`).
- **Dynamic projection module:**
  - the example surface (`/dom/assistant`) is generated by a deterministic agent stand-in;
  - it is checked, projected (addressed by path) and can send a transfer;
  - the Canvas → DOM fallback test is restored on both Visual views (E2E).

### Step 3 — compact wire VSA 0.6 (ADR-016)

- **The encoding:**
  - requests are `[vsa, viewId, eventIndex, eventId, stateVersion, viewToken, inputs, param?]`;
  - answers are `[stateVersion, ops, extras?]`, addressed by slot index on compiled views and
    by path on dynamic views;
  - messages travel as templates `[index, ...args]`;
  - errors are `{e, m, r, v?, w?}`;
  - the token v2 is unchanged.
- **Manifest by integrity in the browser.** The runtime fetches the manifest with its SRI and no
  longer re-validates its grammar. State and answers go through the compact checks of `lean.ts`,
  which are proven equivalent to `validate.ts` on every fixture.
- **Negotiation** moved to host startup.
- **Legacy:** a 0.5 request gets a 0.5-shaped `INCOMPATIBLE`.
- **Validators and fixtures:**
  - wire fixtures: requests 4 valid / 28 invalid; answers 15 valid / 27 invalid;
  - core fixtures 16 valid / 53 invalid; the 0.5 event, delta, response and error fixtures are
    now wire fixtures;
  - fuzzing (`tests/security/wire-fuzz.test.mjs`);
  - VSA-0001 §5.3 and the 0.6.0 changelog; VSA-0004 0.6 changes;
  - manifests, views, fixtures and the resume block migrated.
- **Alternatives, measured on one recorded update (local):**

  | Encoding | Bodies per update |
  |---|---:|
  | 0.5 | 728 B |
  | 0.6 (chosen) | 216 B |
  | with names | 268 B |
  | without templates | 253 B |
  | zone ids in answers | 231 B |
  | without `viewId` | 198 B (not possible with token v2 unchanged) |

### Step 4 — defineEvent (ADR-018, ADR-019)

- **`@aegis/server`.**
  - Types are generated from the contract (`.aegis/server.ts`).
  - Handlers return changes by state path, and messages by key.
  - The framework translates changes to zone ops and the gateway to indices.
  - Authorization, idempotency, the version check and the one-transaction write go through an
    `EventStore` contract.
- **Migrated:** the secure-transfer and device-panel handlers are now
  `examples/03-aegis/server/events.ts`; the hand-written adapters are gone.
- **The lab's event store** uses the baselines' tables and the same business SQL
  (`accountOps`, `panelOps`).
- **D-mini texts** have one source shared with 05-htmx (`TEMPLATES`).

### Step 5 — aegis check (ADR-020)

- **`@aegis/check`** and `aegis check [--json] [--surface]`. The same codes as the compiler come
  from one registry: `E030`–`E042`, `W002`, documented in `DIAGNOSTICS.md`.
- **Policies:** each is classified static or needing measurement. `initialTransferKiB` and
  `scalability` report NOT VERIFIABLE STATICALLY.
- **Surfaces** are checked before projection on every request (422 on any error).
- **Corpora:**
  - H-EXPOSURE: 27 seeded leaks;
  - H-POLICY-GEN: 26 hostile surfaces;
  - H-DEFINE-TYPES: 15 erroneous handlers.

### Step 6 — server cost (ADR-021)

- **Spans:** session, query, token, projection, compress and send, with one collector shared by
  both kinds of process. The collector is off for the measurement of record; a second pass gives
  the breakdown.
- **The breakdown found the Aegis read at about twice Astro's PostgreSQL time** (a snapshot
  transaction of five round trips plus a connect). It is now a version-first read of three
  round trips, with the same guarantee for the version check.
- **Compression:** one rule for all (Brotli q4 / gzip 6, ≥ 1 KiB). Streaming and whole-body give
  the same size. The q5 evaluation is informative and left for a sprint that re-measures
  everyone.
- **A Sprint 5 measurement-label error was found and fixed.** `server-cost.json`'s
  `encodedBytesPerView` held **decoded** bytes, because `fetch` decodes. Sprint 5's reported
  page sizes in that file are decoded sizes.

### Step 7 — debt and infrastructure

- **`npm run verify:clean`:** a clone of HEAD, then install, build and all suites in clean-clone
  order. **Passed** on the Mac, from a clone of `b83792a`: install, build, then unit, conformance,
  security and E2E (33 parallel + 65 serial), 4.5 minutes in total.
- **Parallel E2E:**
  - per-worker ports (`tests/e2e/ports.mjs`);
  - `scenario-a` (IDLE) and `sprint4-regressions` (F6) stay in a serial config.
- **Bench `--bytes-only`:** the servers run in parallel, with the intensive curve to n = 100.
  It ran before the timing series.
- **Marker-injection corpus** for the projector (`tests/security/slots-projector.test.mjs`): it
  counts markers inside tags on fully assembled pages.

## 3. Tests run (real results)

| Command | Result |
|---|---|
| `test:unit` (Mac and the benchmark machine, `b83792a`) | **64/64**: the protocol on the 0.6 wire (11), the runtime units (18), `@aegis/server` (9), the compiler, `aegis check`, the CLI, DIAGNOSTICS.md in sync, the fixtures (lean ≡ validate, wire sets) |
| `test:conformance` | **68/68**: structure (decision 7 per module), compile (H-COMPILE-EQ with the documented 0.6 additions, H-COMPILE-DET), H-EXPOSURE (27 leaks, 27 detected), H-POLICY-GEN (26 surfaces, 26 refused), H-DEFINE-TYPES (15 handlers, 15 TypeScript errors on their line; the controls compile) |
| `test:security` | **75/75**: the matrix on the compact wire with the new attacks, D-mini, the slot projector with the marker-injection corpus, and 0.6 wire fuzzing (5) |
| `test:e2e` | **98/98**: 33 in the parallel configuration (per-worker ports) + 65 in the serial one (IDLE, F6). Includes `sprint6.spec.mjs` (9): H-RUNTIME-MODULES, H-DYN-MODULE (0 bytes of `dynamic` on compiled views, the example surface, Canvas → DOM on both Visual views), H-POLICY-GEN on the running host, SEC-WIRE (per-page CSP, tampered module, tampered manifest) |
| `test:tamper` | **43/43** (the benchmark machine) |
| `test:a11y` | **56/56** (the benchmark machine) |
| `npm run verify:clean` (Mac) | **ok** (see Step 7) |
| `npm run lint` | clean |
| `aegis check` on the lab app | ok: 0 errors, 2 warnings (`initialTransferKiB`, `scalability`: NOT VERIFIABLE STATICALLY) |


## 4. Measurements (the benchmark machine, one execution)

Full tables: `examples/bench/results/sprint6/summary.md` (derived by `sprint6-summary.mjs`).
Raw data: `phase0-{bytes,local,4g}.json`, `critical-path/` (HAR and trace per target),
`server-cost.json`, `logs/`.

### 4.1 Environment and load

- **Machine:** the benchmark machine, Intel Xeon Platinum 8260, 96 vCPUs, Windows host, WSL2 Ubuntu, Docker,
  `mcr.microsoft.com/playwright:v1.65.1-noble` (Chromium 159.0.8154.6, `--disable-gpu`),
  PostgreSQL 17. Five runs plus a warm-up, p50 and p95 by nearest rank.
- **Other load was present.** With your agreement it was handled like this
  (`isolation.txt`, `machine-state.txt`):
  - stopped: the `workload C` containers (at your request) and PresentMon;
  - still running, at `nice 19` and pinned to vCPUs 48–95 (the same WSL2 kernel for every
    distribution):
    - `workload A`, which is reading the another organisation repositories with its LLM on the GPU;
    - workload B, idle;
  - the measurement container ran on vCPUs 0–47 only;
  - the NVIDIA overlay relaunches itself, and was left running;
  - the Windows "CPU1 = 100 %" reading is a `Win32_Processor` artifact (the real counter showed
    2.1 %).
- By the letter, the brief's "no other load" was therefore not met. The load was isolated, and
  this is the condition of every timing number here.
- **Bytes-only series:** servers in parallel, 8.4 min, before the timing series. Its timings are
  dropped from its output.

### 4.2 Scenario A and D-mini, 4G + CPU ×4 (p50, p95 in parentheses)

| Metric | 01 SPA | 02 Astro | 04 vanilla | 05 HTMX | 03 DOM (S5 model) | **03 DOM (S6)** | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 1064 | 400 | 456 | 404 | 444 | **244** | 584 | 568 |
| cold FVP (ms) | 1229 | 374 | 582 | 365 | 398 | **210** | 718 | 706 |
| cold interactive from TTFB (ms) | 1100 | 873 | 269 | 300 | 367 | **274** | 574 | 565 |
| warm FVP (ms) | 591 | 180 | 507 | 316 | 185 | **180** | 330 | 328 |
| cold load (KiB) | 72.5 | 80.6 | 11.5 | 24.3 | 26.5 | **15.6** | 31.8 | 29.2 |
| valid action latency (ms) | 192 | 192 | 177 | 193 | 192 | 193 | 189 | 186 |
| INP (ms) | 24 | 32 | 16 | 32 | 24 | 24 | 24 | 24 |

D-mini, 4G + CPU ×4:

| Metric | 05 HTMX | 03 DOM (S5 model) | **03 DOM (S6)** | 03 Visual | 03 Pure |
|---|---:|---:|---:|---:|---:|
| cold FVP (ms) | 378 | 412 | **216** | 783 | 715 |
| cold interactive from TTFB (ms) | 313 | 373 | **284** | 638 | 569 |
| warm FVP (ms) | 326 | 180 | 185 | 338 | 333 |
| cold load (KiB) | 26.4 | 28.5 | **17.8** | 34.1 | 31.4 |

- The Visual variants were not part of Step 1: they keep the Sprint 4 preloads, and their first
  paint is drawn by the runtime.
- Visual SVG first paint is out of scope.

### 4.3 Bytes (bytes-only series)

| | 01 | 02 | 04 | 05 | 03 DOM S5 model | **03 DOM S6** |
|---|---:|---:|---:|---:|---:|---:|
| bytes per update, warm (B) | 1 177 | 1 177 | 1 177 | 1 869 | 1 684 | **1 171** |
| transfer response on the wire (B, HAR) | 363 | 363 | 363 | 960 | 751 | **365** |

H-INFO-MIN, bytes per session from a cold start (p50, B):

| | B(1) | B(5) | B(20) | B(100) |
|---|---:|---:|---:|---:|
| 03 DOM (S6) | 17 182 | 21 858 | 39 415 | 133 097 |
| 04 vanilla | 12 992 | 17 696 | 35 347 | 129 508 |
| 01 SPA | 75 406 | 80 110 | 97 761 | 191 922 |
| 02 Astro | 83 686 | 88 390 | 106 041 | 200 202 |
| 05 HTMX | 26 790 | 34 258 | 62 291 | 211 819 |

Every row is in `summary.md`, cold and warm.

### 4.4 Critical path of a cold first paint (4G + CPU ×4, `critical-path/`)

| Target | Document end | CSS requests | CSS blocking | FCP | FVP | Interactive from TTFB |
|---|---:|---:|---:|---:|---:|---:|
| 02 Astro | 172 | 1 (3 106 B) | 199 ms | 408 | 376 | 874 |
| 05 HTMX | 158 | 1 (3 733 B) | 214 ms | 404 | 367 | 306 |
| 03 DOM, Sprint 5 model (before) | 165 | 1 (3 923 B) | 247 ms | 440 | 403 | 371 |
| **03 DOM, Sprint 6 (after)** | 172 | **0** (inline) | **0** | **244** | **211** | **282** |

- **Before:** the document, then a render-blocking stylesheet one round trip later. The runtime
  and manifest preloads competed with it at high priority.
- **After:** the document carries its CSS, and paint follows it. The core module and the
  manifest load afterwards at low priority.
- The per-request cascades (priority, render-blocking, start and end) are in `summary.md`, and
  the HAR and trace of each target are in `critical-path/`.

### 4.5 Server cost per page view (informative; 1 000 requests after 100 warm-up)

| Target | p50 | p95 | CPU per view | Encoded | Decoded |
|---|---:|---:|---:|---:|---:|
| 02 Astro `/secure-transfer` | 3.385 ms | 4.395 ms | 2.56 ms | 2 838 B | 6 792 B |
| 03 DOM (S6) `/dom/secure-transfer` | **2.305 ms** | 2.999 ms | **1.13 ms** | 2 212 B | 5 469 B |
| 03 DOM (S5 model) | 1.710 ms | 2.164 ms | 0.83 ms | 926 B | 2 113 B |
| 03 DOM (S6) `/dom/device-panel` | 2.946 ms | 3.463 ms | 1.62 ms | 2 467 B | 8 965 B |

Breakdown p50 (ms), second pass:

| Target | session | query | token | projection | compress | send | remainder | total |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 02 Astro | 0.005 | 0.822 | — | (in remainder) | 0.631 | 0.038 | 1.076 | 2.566 |
| 03 DOM (S6) | 0.005 | 1.118 | 0.043 | 0.060 | 0.224 | 0.077 | 0.095 | 1.634 |
| 03 DOM (S6) device panel | 0.006 | 1.489 | 0.045 | 0.088 | 0.243 | 0.081 | 0.229 | 2.208 |

- Aegis costs 0.68 × Astro's time and 0.44 × its CPU per page view.
- PostgreSQL is Aegis's largest span: the version-first read is still one round trip more than
  Astro's read.
- The page is slower than the Sprint 5 model's (2.305 against 1.710 ms) for two reasons:
  - it carries its CSS inline (5 469 against 2 113 B to compress);
  - the read now also selects the version through the event store.
- The breakdown was not measured for the Sprint 5 model: its host has no timing collector.
- The first run of this step crashed on that target after the measurement of record, before
  writing the file. The bench was fixed (`0d39b0a`) and only this step was re-run.
- **Compression:** one rule for everyone (Brotli q4 / gzip 6, ≥ 1 KiB). The quality evaluation
  is in `server-cost.json` (ADR-021).


## 5. Criterios cuestionados

Objections to `docs/criteria-phase1c.md`. They are written here, and no verdict was changed
because of them.

1. **Tests adapted to the 0.6 wire and to modules.** The adaptations are in `fe23c42`, `91c8a82`
   and `690a78f`, after the feature commit `0624c2f`. None weakens what the test protects:
   - **H-RUNTIME-SHARING** counts per module, as decision 15 requires: each module must be the
     same file in both apps (`fe23c42`);
   - **the E2E event mapping** reads compact requests by event index;
   - **the multi-context test** reads tokens from 0.6 answers;
   - **the tamper harness's L2 attacker** reads 0.6 answers and the arriving document
     (`690a78f`). This is not a protection, and the report does not call it one.
2. **The lab's `jsBudgetKiB` is 9, not 8.**
   - The policy is one number per app, and the device panel needs core + collection
     (8.36 KiB).
   - H-RUNTIME-MODULES (8 KiB) is about `/dom/secure-transfer` and is measured there.
3. **H-WIRE-A, "≤ JSON".** The criterion does not say whether this means all the JSON baselines
   or any of them. I read it strictly: at or below **every** one of 01, 02 and 04, fixed in
   ADR-022 before measuring. §1 shows each comparison.
4. **H-RUNTIME-MODULES counts the module's bytes as served.** The module is served pre-compressed
   (Brotli q11, static). Those wire bytes are what the browser downloads. Dynamic compression
   does not apply to it.
5. **Regression "warm FVP no peor que en el Sprint 5 (+5 %)"** is measured against the Sprint 5
   model **in the same run**, in both series, not against Sprint 5's published numbers. A run on
   another day would not be comparable.

## 6. Risks

- **The core has 24 B of budget left** (8 168 of 8 192 B on the wire). The next feature in the
  core must remove something first.
- **The browser trusts the manifest by its SRI in the page**, not by re-validation. Anyone who
  can change the page can change both, which was already true of the runtime. The host and
  `aegis check` validate manifests.
- **Negotiation errors are host startup errors now.** A misconfigured host fails to start instead
  of failing in a browser. This is intended, but the behavior is new.
- **0.5 clients get `INCOMPATIBLE` / `full-sync`.** A page open across the deploy resyncs once.
- **Version-first reads** can show newer state with an older version. The next event then gets a
  conservative `STATE_CONFLICT` (refresh): a spurious conflict, never a wrong write.
- **The Aegis write moves the version in its own statement**, one more than the baselines' write
  (ADR-019).
- **Exposure detection finds the seeded kinds.** A secret in an unknown format, outside the
  declared environment variables, is not found.
- **The agent stand-in is deterministic.** A real agent's output gets the same check, which
  bounds it by the contract and the policies but does not make it trustworthy.
- **The benchmark machine is shared.** Other workloads run on it (other WSL distributions, a GPU model
  server), invisible from the Ubuntu distro. See §4 for the state at measurement.
- **Nothing here protects data from whoever controls the browser** (decision 4). SRI, CSP and
  the wire protect the page from injected or modified code, not from its user.

## 7. Left on the benchmark machine for the owner

- **Sprint 5 leftovers:** not deleted, because the permission system refused it (§2, Step 0):
  - the `a measurement container` container;
  - `the working directory on the benchmark machine/{aegis-s4,logs,pull.log,run-sprint5.sh}`.
- **Sprint 6:** `the working directory on the benchmark machine/`, holding the clones, the bundle, `logs/` and `results.tgz`. No
  container is left running.
- **To restore after the measurement:**
  - `docker start a container of another team, numbered 1 a container of another team, numbered 2 a container of another team, numbered 3` (as root in `second-distribution`);
  - for the workload A and workload B processes, `renice -n 0 -p <pid>` and
    `taskset -a -c -p 0-95 <pid>`. Or let workload A finish; its children inherit the setting
    until then.

## 8. ADRs and files

- **ADRs:**
  - ADR-015 (first paint without contention, per-view CSS);
  - ADR-016 (VSA 0.6 wire, manifest SRI, lean checks, host negotiation; measured alternatives);
  - ADR-017 (runtime modules, on-demand loading, dynamic surfaces);
  - ADR-018 (defineEvent/defineLoad; H-DX-HANDLER);
  - ADR-019 (shared store operations and text templates);
  - ADR-020 (aegis check and policies);
  - ADR-021 (server cost breakdown, version-first reads, compression);
  - ADR-022 (Sprint 6 bench; verdict rules fixed before measuring).
- **Specifications:** VSA-0001 0.6.0 (§5.3, changelog), VSA-0004 (0.6 changes).
- **New packages:** `packages/server` (`@aegis/server`), `packages/check` (`@aegis/check`).
- **Bench:**
  - `examples/bench/critical-path.mjs`, `wire-alternatives.mjs`, `sprint6-summary.mjs`;
  - `the benchmark machine/run-sprint6.sh`;
  - results in `examples/bench/results/sprint6/`.
