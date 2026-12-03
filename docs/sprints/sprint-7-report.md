# Sprint 7 (Phase 1) — Report: business capabilities, first-paint fairness control and security

Date: 2026-11-30. Scope: the Sprint 7 brief.

- **Frozen criteria:** `docs/criteria-phase1d.md`, the literal table, committed in `bb9ddb0`; its date
  and hash were written in `c44707f`. The file has not been touched since.
- **Code measured:** `e69ebe5` ("before measuring"), on the benchmark machine, in one execution on
  2026-11-30, from a git bundle (hash checked) cloned into a fresh `the working directory on the benchmark machine`; the measured tree
  had no change to code (`tree-at-measurement.txt` empty). Commits after it are documentation and
  results only. Numbers from the Mac are never compared with these.
- **Out of scope, not started:** dashboard and transactions of the lab, multi-instance, A2UI
  adapters, compiled Canvas layouts, full multi-language, create-aegis, k6, Vue, Angular, npm
  publication.

## 1. Verdicts against `docs/criteria-phase1d.md`

Which number decides each criterion was fixed before measuring (ADR-029 §4). The timing series ran
with the machine isolated as the owner approved (§4.1).

| Criterion | Verdict | Evidence |
|---|---|---|
| **H-BOOT-ARCH** | **REFUTED** | Cold FVP p50, 4G + CPU ×4, Scenario A, the benchmark machine: Aegis DOM **219 ms** against the control variants HTMX **181 ms**, Astro **208 ms** and vanilla 561 ms. Ratio against the best (HTMX control) **1.21** (> 1.1 → REFUTED). Against Astro's control alone: 1.05 |
| **H-SNAPSHOT** | **VERIFIED** | 10 000 filled pages of `/dom/device-panel` read while a writer moved the version 5 179 times: **0 mixed**. Round trips per page view, on the wire: Aegis `/dom/secure-transfer` **2**, Astro `/secure-transfer` **2**. The test has teeth: the Sprint 6 read mixed 6 114 of 10 000 under the same writer (§4.5) |
| **H-NO-CLIENT-COMPUTE** | **VERIFIED** | E2E: with `/_aegis/event` blocked, changing a quantity, a product, adding a line, paging and switching the chart's period changed no total, no row, no page and no chart attribute (guide, agencies, cobranza). Static: the shipped code of core, collection, forms, numeric and dynamic has **0** arithmetic sites |
| **H-FORMS** | **VERIFIED** | E2E on the benchmark machine: guide — 0 events while typing, one on leaving the field; 1 to 50 lines (the 51st refused by the server); select with server search; date; total from PostgreSQL ($156.00 for two lines); a double click on submit registers **one** guide with its 2 lines; agencies — 4 pages of 10, server search, three actions per row; cobranza — **3 bars in 2026, 4 in 2025**, viewBox from the server |
| **H-MODULE-BUDGETS** | **VERIFIED** | Brotli: core **8 144 B** (Sprint 6: 8 168 B, did not grow), collection 726 B, forms 124 B, numeric 190 B (each ≤ 2 048 B). Scenario A downloads the core only (bench inventory: one executable, 8 144 B; no inline script; E2E) |
| **SEC-S7** | **VERIFIED** | 14 forbidden slots refused (13 × E043, 1 × E028; ≥ 10 required); 15 context-binding cases; an event without a policy is E044 (and E045 for an id without scope) and is denied by the framework; ids of another scope refused with the same answer as unknown ones; limits (413 over 16 KiB, 400 over maxLength or 50 rows, 404 for a page that does not exist), cost per event 2.70 → 2.95 ms from 1 to 50 rows; **20 parallel submits → 1 guide** (19 replays), another request with the id → 409, keys expire; Fetch Metadata (5 cases refused, a cross-site state read refused); prototype-free parsers; escaped diagnostics; **mXSS: 0 differences in 104 comparisons in each of Chromium 159, Firefox 159 and WebKit 27.2**; the full matrix (the 75 existing security tests) |
| **H-AUTHZ-MATRIX** | **VERIFIED** | 84 combinations generated from the compiled contract and sent by a raw HTTP client: 24 allowed and done, 3 allowed and refused by a business rule, **57 denied with no change in the database and no data of another zone in the answer**; 0 failures. Page loads of each principal show no agency of another zone |
| **H-I18N-BASE** | **VERIFIED** | `cobranza` and `cobranza-en` built from catalogs; a missing fixed text, a missing message or a lost placeholder fails with E049; the period answer carries `[1, "4", "2025"]` (keys and arguments, no phrase); `lang` es-PE / en-US; the same runtime file (`aegis-core.553eb59b53b7.js`) in both |
| **Informative** | no verdict | Bytes and round trip per operation, loads of the new views, server cost with its breakdown (§4.3, §4.4) |
| **Regression** | **VERIFIED** | H-BOOT v3: 219 / 363 ms = **0.60** (≤ 1.0). H-INTERACTIVE v2: **279** ms against Astro 877 ms. H-WIRE-A: **1 171 B** per update against 1 177 B for each of 01, 02, 04 (HTMX 1 871 B). H-WIRE-D: d̄ **1 237 B** against f̄ 1 625 B. H-RESUME, H-NO-DUP, ASEF = 0, IDLE and hover: E2E 104/104. Every suite passes (§3) |

### What the CSS control says, plainly

Most of Sprint 6's first-paint advantage was CSS, not architecture.

- Giving the baselines the same CSS treatment (pruned per page, inlined) cut their cold FVP from
  363 to 208 ms (Astro), 364 to 181 ms (HTMX) and 596 to 561 ms (vanilla, which paints its data
  after a fetch, so CSS was never its bottleneck).
- With it, **HTMX paints the transfer page 38 ms before Aegis DOM, and Astro 11 ms before.** In
  Sprint 6, Aegis was 164 ms ahead of Astro; about 155 ms of those were the stylesheet round trip.
- What remains is small and not in Aegis's favour on first paint. Aegis's page is a little larger
  at the first paint (FCP 252 ms against 224 ms for the HTMX control).
- **Interactivity is a different matter.** Aegis is interactive at 279 ms from TTFB, against 716 ms
  for the Astro control and 282 ms for the HTMX control. Against Astro, the advantage there is the
  architecture (no hydration), and it survives the CSS control.
- H-BOOT v3 (Aegis against Astro as Astro ships by default) still holds at 0.60; the brief said not
  to change it, and the control does not change it. It is now known to measure a default, not an
  architecture.


## 2. What was built

### Step 0 — checks, criteria, environment

- **Sprint 6 measured tree.** `git diff b83792a` over `packages/`, `examples/shared` and
  `examples/03-aegis`: **empty**, against both HEAD (`44e961d`) and the working tree, and Sprint 6's
  `tree-at-measurement.txt` is empty. The Sprint 6 series were measured on committed code.
- **Sprint 5 leftovers on the benchmark machine: deleted**, with the owner's permission: the `a measurement container`
  container and `the working directory on the benchmark machine/{aegis-s4,logs,pull.log,run-sprint5.sh}` (the working clone
  `the working directory on the benchmark machine/aegis` and PostgreSQL were kept).
- **Criteria** frozen in two commits (above).
- **Protected security tests:** no assertion of `tests/security` or `docs/criteria*` was weakened.
  The two harness adaptations are in their own commit and listed in §6.
- **Isolation** for the timing series: §4.1, and the restore instructions in §8.

### Step 1 — fairness control of the first paint (ADR-023)

Built by a separate agent in its own worktree and merged (`fe2ed26`, `d90303c`, merge `69c2123`).

- Control variants **02-react-astro-css**, **04-vanilla-css** and **05-htmx-css** (and the 05 device
  panel): CSS pruned per page with PurgeCSS (explicit safelists for classes the pages add at run
  time), minified with esbuild, inlined when ≤ 4 096 B with its sha256 in the page's `style-src`
  (no `'unsafe-inline'`), otherwise one `<link>`. No framework code in a baseline.
- Inline CSS per page: Astro /login 3 372 B, /secure-transfer 3 593 B; vanilla 3 552 / 3 153 B; HTMX
  3 141 / 3 641 B, device panel 3 982 B. The originals link 14 306 B (04, 05) or 9 816 B (02).
- **Same look: 71/71 screenshots pixel-identical** (idle, error, success and busy states, light and
  dark, 1280 and 390 px), `examples/bench/results/sprint7/css-control/`.
- The originals are unchanged: 04 and 05 `dist/` byte-identical; 02 differs only in a random key
  Astro writes on every build.
- Baseline bug found, not fixed (02 must not change in this step): Astro's login never shows its
  busy label (its inline script assigns `innerHTML`, blocked by its own Trusted Types CSP).

### Step 2 — consistent reads in one snapshot (ADR-024)

- A load reads its state and the version of what it shows in **one SQL statement**
  (`ctx.snapshot`); writes lock what they change (`lock`, `compare`), and the business UPDATE
  moves the row's own version, as the baselines' does.
- **Versions per resource**, not per view and user: a version column per row, and a shared sequence
  for shared resources (agencies), so two people editing the same agency see the conflict.
- VSA **0.7.0**: the client adopts the server's version; no "from + 1", no arithmetic.
- Concurrency test and alternatives measured: §4.5.

### Step 3 — typed slots (ADR-026)

- Slot types: text; enumerated attribute (`state` + `stateClasses`, or `disabled`); number (finite,
  bounded, into an SVG geometry attribute from a closed list); number-list (fixed length); input
  value; select options; money, date and quantity are text formatted by the host.
- **Forbidden in any slot:** `id`, `name`, `style`, `srcdoc`, handlers, `href`, `src` and any free
  attribute: `AEGIS-E043` (a class given data directly keeps `AEGIS-E028`). Compiler, slot-map
  grammar (static markup checked too) and projector all enforce it.

### Step 4 — business capabilities, all computed on the server (ADR-026, ADR-027)

- **Modules:** `collection` extended (row templates cloned from an inert `<template>`,
  insert/remove/move by key, several actions per row), new `forms` (select options) and `numeric`
  (number and number-list slots). **The core did not grow** (8 144 B, Sprint 6: 8 168 B); to make
  room for the 0.7 decoding, the browser stopped re-checking what the host already pins (see
  ADR-026 §4).
- **Collections** paginated and searched on the server (events with bounded parameters; page size
  ≤ maxItems); **tables** with several columns and actions per row; **inputs** select (server
  options, server search), date, integer; **form rows** sent as a typed, bounded rows input with
  every recalculation, recalculated on change (field left, select changed), never per keystroke;
  **charts** as scale + values (PostgreSQL computes the maximum; the SVG engine scales).
- **Lab views** in `examples/03-aegis`, on shared the pilot application-like data (`examples/shared/server/pilot.mjs`):
  "Guía de remisión" (agency select with server search, date, 1–50 lines with product and quantity,
  server total, idempotent submit), "Agencias" (paginated table, search, three actions per row) and
  "Cobranza" (a 12-column chart and a variable number of bars).
- **defineEvent/defineLoad:** generated types for rows (`ReadonlyArray<{ key; …columns }>`) and
  options; `insert`/`remove`/`move`/`version` changes; `ctx.plural`.
- **aegis check:** policies `maxRows`, `maxOptions`, `pageSize` (E046–E048); rows in the payload
  bound; Select and Chart components.

### Step 5 — security of these capabilities (ADR-025)

- Mandatory policy per event, deny by default (E044); object authorization of every id by its
  resource kind (E045, scope functions in the bindings); context binding (view id, and the build —
  manifest version and template hash — inside the token's MAC; indices and row keys resolved
  against the gateway's own state); limits in the schema; idempotent multi-row submits with
  expiring keys; Fetch Metadata; prototype-free parsers; untrusted content in diagnostics only as
  escaped data; a second role (operator, reader) and the authorization matrix generated from the
  contract; mXSS in three engines; generic error messages; `docs/security/CHANGELOG.md`.

### Step 6 — formatting and the bases of several languages (ADR-028)

- Services return raw values; aegis-host formats money, dates and quantities with the page's
  language and the app's currency (`locale`).
- Messages are keys and arguments; plurals are chosen by the server (`Intl.PluralRules`); the
  framework's own refusals are keys when the contract declares them.
- The compiler extracts the fixed texts to `i18n/es.json` and fails with `AEGIS-E049` on a missing
  translation; each page carries its `lang`; **cobranza is built in es and en**, with the same
  runtime file.

### Step 7 — measurement

`examples/bench/results/sprint7/` (§4).

## 3. Tests run (real results)

| Command | Mac | the benchmark machine (`e69ebe5`) |
|---|---|---|
| `test:unit` | 68/68 | 68/68 |
| `test:conformance` | 71/71 (incl. H-NO-CLIENT-COMPUTE static, the E049 test) | 71/71 |
| `test:security` | 86/86: the 75 existing (assertions unchanged) + SEC-S7 9 + H-AUTHZ-MATRIX 1 + mXSS 1 | 86/86 |
| `test:consistency` (H-SNAPSHOT, 10 000 reads) | 3/3 | 3/3 |
| `test:e2e` | 104/104 (39 parallel incl. `sprint7.spec.mjs` 6, + 65 serial) | 104/104 |
| `test:tamper` | NOT RUN on the Mac this sprint | 43/43 |
| `test:a11y` | NOT RUN on the Mac this sprint | 56/56 |
| `npm run lint` | clean | — |
| `aegis check` on the lab | ok: 0 errors, 2 warnings (NOT VERIFIABLE STATICALLY) | — |

## 4. Measurements (the benchmark machine, one execution)

Full tables: `examples/bench/results/sprint7/summary.md` (derived by `sprint7-summary.mjs`). Raw
data: `phase0-{bytes,local,4g}.json`, `critical-path/` (HAR and trace per target), `server-cost.json`,
`logs/` (including every suite's results, `logs/suite-results/`).

### 4.1 Environment and isolation

- **Machine:** the benchmark machine (Intel Xeon Platinum 8260, 96 vCPUs, 94 GiB, Windows host, WSL2 Ubuntu,
  Docker), `mcr.microsoft.com/playwright:v1.65.1-noble`, Chromium 159.0.8154.6 with
  `--disable-gpu`, PostgreSQL 17.12. Five runs plus a warm-up, p50 and p95 by nearest rank.
- **Isolation** (`isolation.txt`, approved by the owner, as Sprint 6):
  - the measurement containers on vCPUs 0–47 (`--cpuset-cpus`);
  - `a container of another team, numbered 1`, `a container of another team, numbered 2`, `a container of another team, numbered 3`: still stopped since the Sprint 6 run;
  - every other process using CPU in a second WSL distribution moved to nice 19 and vCPUs
    48–95: a `contexto.py indexar` job (about 100 % of a core, nice 0, all vCPUs before),
    `contexto.py servir` and the idle playground servers (nice 0, all vCPUs before); workload A and
    the workload B processes were already at nice 19 on 48–95 (since Sprint 6);
  - PresentMon was not running; `llama-server` (the GPU model workload A uses, Windows) was left
    running, as in Sprint 6;
  - load average in the Ubuntu distribution during the series: 1.7–3.1 (`machine-state.txt`).
- **Order:** prepare (build and every suite, from a clean clone), bytes-only series (9.2 min, servers
  in parallel, timings discarded), then the timing series alone: local (20.2 min), 4G (37.5 min),
  critical path, server cost.
- The runs mark the tree "dirty" only because of their own untracked result files; the code was
  `e69ebe5` with no change (`tree-at-measurement.txt` empty).

### 4.2 Scenario A, 4G + CPU ×4 (p50, p95 in parentheses)

| Metric | 02 Astro | 02 Astro CSS control | 05 HTMX | 05 HTMX CSS control | 04 vanilla | 04 vanilla CSS control | **03 DOM** |
|---|---:|---:|---:|---:|---:|---:|---:|
| cold FCP (ms) | 400 (416) | 240 (248) | 408 (416) | 224 (228) | 400 (456) | 224 | **252** |
| cold FVP (ms) | 363 (375) | 208 (215) | 364 (368) | **181** (202) | 596 (611) | 561 (563) | **219** |
| cold interactive from TTFB (ms) | 877 (888) | 716 (736) | 303 (308) | 282 (289) | 296 (304) | 252 (253) | **279** (287) |
| warm FVP (ms) | 176 (190) | 178 (186) | 331 (336) | 186 (197) | 504 (514) | 499 (508) | **181** (208) |
| cold load (KiB) | 80.6 | 78.3 | 24.3 | 21.4 | 11.5 | 8.3 | **15.6** |

01 SPA, the Visual variants and D-mini (where the HTMX control also paints before Aegis DOM: 183
against 212 ms) are in `summary.md`.

Critical path of a cold first paint (first run, `critical-path/`): the three control variants make
no stylesheet request before the first paint, like Aegis DOM; the originals each block on one
(200–220 ms).

### 4.3 Sprint 7 views (Aegis DOM only, informative)

| | guide | agencies | cobranza |
|---|---:|---:|---:|
| cold FVP 4G (ms) | 371 | 364 (372) | 214 (223) |
| cold interactive from TTFB 4G (ms) | 366 (369) | 319 (356) | 304 (305) |
| warm FVP 4G (ms) | 186 (196) | 181 (194) | 183 (196) |
| cold / warm load (KiB) | 22.0 / 3.5 | 19.9 / 3.2 | 20.2 / 4.5 |

- **Guide and agencies paint about 150 ms later than cobranza.** Their per-view CSS is 4 568 and
  4 453 B, above the 4 096 B inline limit, so it travels as a render-blocking `<link>`: the same
  rule, and the same round trip, as Astro's default in Sprint 6. Not fixed in this sprint (it
  decides nothing here); GAPS.md is about model gaps, so it is listed under risks.

Bytes per operation (request + response, on the wire; bytes-only series) and the event round trip
on 4G + CPU ×4:

| View | Operation | Bytes | Round trip 4G (ms) |
|---|---|---:|---:|
| guide | add a line | 1 152 B | 164 |
| guide | recalculate a line | 1 135 B | 173 |
| guide | remove a line | 1 139 B | 169 |
| guide | search agencies | 1 074 B | 161 |
| agencies | paginate | 1 473 B | 166 |
| agencies | search | 1 686 B | 165 |
| agencies | row action (toggle) | 1 220 B | 163 |
| cobranza | update the chart (2025) | 1 642 B | 159 |
| cobranza | update the chart (2026) | 1 572 B | 168 |

A recalculation costs one round trip (about 165 ms on this 4G profile, of which 150 ms is the
link's latency) and about 1.1 KB, most of it HTTP headers. That is the price of "the browser
computes nothing".

### 4.4 Server cost per page view (informative; 1 000 requests after 100 warm-up)

| Target | p50 | p95 | CPU per view | Encoded | Decoded |
|---|---:|---:|---:|---:|---:|
| 02 Astro `/secure-transfer` | 3.276 ms | 4.574 ms | 2.53 ms | 2 834 B | 6 792 B |
| 03 DOM `/dom/secure-transfer` | **2.003 ms** | 2.391 ms | **1.00 ms** | 2 218 B | 5 469 B |
| 03 DOM device panel | 2.552 ms | 2.937 ms | 1.27 ms | 2 489 B | 9 436 B |
| 03 DOM guide | 1.980 ms | 2.352 ms | 1.26 ms | 1 826 B | 6 513 B |
| 03 DOM agencies | 2.139 ms | 2.515 ms | 1.08 ms | 1 588 B | 8 594 B |
| 03 DOM cobranza | 3.780 ms | 4.344 ms | 1.24 ms | 2 840 B | 8 858 B |

Breakdown p50 (ms), second pass:

| Target | session | query | token | projection | compress | send | remainder | total |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 02 Astro | 0.005 | 0.848 | — | (in remainder) | 0.669 | 0.039 | 1.106 | 2.660 |
| 03 DOM | 0.006 | 0.836 | 0.042 | 0.064 | 0.224 | 0.081 | 0.099 | 1.352 |
| 03 DOM device panel | 0.006 | 1.167 | 0.044 | 0.089 | 0.252 | 0.083 | 0.211 | 1.872 |
| 03 DOM guide | 0.006 | 0.641 | 0.043 | 0.094 | 0.214 | 0.082 | 0.167 | 1.260 |
| 03 DOM agencies | 0.006 | 0.922 | 0.043 | 0.083 | 0.200 | 0.082 | 0.174 | 1.523 |
| 03 DOM cobranza | 0.006 | 2.346 | 0.044 | 0.100 | 0.269 | 0.088 | 0.190 | 3.066 |

- The Aegis read now costs the same PostgreSQL time as Astro's (0.836 against 0.848 ms; Sprint 6:
  1.118 against 0.822), because it is the same statements (ADR-024).
- Cobranza's query is the largest: one statement aggregates two years of collections for a zone
  (months, leading agencies, both maxima).

### 4.5 H-SNAPSHOT (the benchmark machine, `tests/consistency`, 10 000 reads each)

| Strategy | Round trips per read | Mixed versions | ms per read |
|---|---:|---:|---:|
| Sprint 6 version-first | 3 | **6 114** | 0.313 |
| REPEATABLE READ transaction | 5 | 0 | 0.438 |
| **One statement (chosen)** | **1** | **0** | **0.180** |
| Filled pages through aegis-host | — | **0** of 10 000 | — |

Round trips per page view, on the wire: secure-transfer 2 (Astro 2), device panel 2, guide 2,
agencies 1, cobranza 1.


## 5. Criterios cuestionados

Objections to `docs/criteria-phase1d.md`. Written here; no verdict was changed because of them.

1. **SEC-S7 / Step 5.2, "todo evento lleva viewId, hash de plantilla y versión de manifiesto".**
   The view id travels in clear; the template hash and the manifest version travel inside the
   view token's MAC (the build id is the manifest's hash, which covers both), not in clear. In clear
   they would add about 30 B per event against a 6 B margin in H-WIRE-A, and add nothing: the
   gateway compares with its own state either way, and a token of another build already fails.
   The context-binding cases are tested (§1, SEC-S7).
2. **H-NO-CLIENT-COMPUTE, "aritmética sobre datos".** Measured more strictly than written: the
   shipped DOM modules contain no arithmetic operator at all (four bookkeeping sites — a constant,
   event-id bytes, two loop counters — were rewritten). The Canvas module (Visual), which computes
   layout, is not part of the views of this sprint and is not counted.
3. **H-MODULE-BUDGETS, "core ≤ 8 192 B (sin crecer respecto al Sprint 6)".** Read as ≤ 8 168 B
   (Sprint 6's size). Sizes are those of the files the host serves (Brotli q11), as in Sprint 6.
4. **H-SNAPSHOT, "Aegis hace más viajes que Astro".** Compared on Scenario A (`/secure-transfer`),
   the only view both implement; counted on the wire for both.
5. **H-FORMS, "barras con número variable".** The number of bars follows the data (the agencies
   within 8 % of the top one); the E2E checks that it differs between two periods (3 and 4).
6. **Scope refusals are VALIDATION (400), not FORBIDDEN.** The existing security tests require 400
   for an unknown device id; an id of another scope gets the same answer by design, so a probe
   learns nothing. A missing role is FORBIDDEN (403).
7. **The new views have no baseline**, so their numbers (loads, bytes per operation, server cost)
   decide nothing, as the table says ("Informativas").

## 6. Cambios en tests de seguridad

For human review. Commit `d176ab8` ("Security tests: harness client on VSA 0.7.0; count the
collections' inert templates"), only these changes to existing files:

1. `tests/security/matrix.test.mjs`, `device-panel.test.mjs`, `wire-fuzz.test.mjs`: the harness's
   client builds its valid requests with `PROTOCOL_VERSION` instead of the literal `'0.6.0'`. The
   gateway answers a 0.6 request with INCOMPATIBLE by design (VSA 0.7.0), so the old literal made
   every attack case fail for the wrong reason. The hostile atoms and the 0.5 legacy cases are
   unchanged. No expected status was changed.
2. `tests/security/wire-fuzz.test.mjs`, marker injection: the count of elements a filled page may
   add now includes, per collection, its compiled inert `<template>` and the empty item inside it
   (static, the same for every user). The assertions that no slot marker, placeholder or other
   element is added are unchanged.

Everything else under `tests/security` is new (`sprint7.test.mjs`, `authz-matrix.test.mjs`,
`mxss.test.mjs`, `forbidden-slots/`). Two existing assertions caught real defects of this sprint and
were kept as they were: the matrix's "stateVersion mismatch with a valid token" (S7-1) and the
device panel's "unknown device → 400" (which fixed the shape of scope refusals).

Other test adaptations (not under `tests/security`), for the same protocol change: the runtime and
protocol unit tests that encoded "from + 1" versions and the browser's error-code list; five wire
fixtures whose rule changed in 0.7 (33, 35, 39, n06, n14: purpose unchanged); the `@aegis/server`
unit tests (rewritten for snapshot loads, locks, policies and scopes); conformance expectations
(VSA 0.7.0, the added views, the catalogs).

## 7. Risks

- **The first-paint lead over the baselines is gone** once they inline their CSS (H-BOOT-ARCH
  REFUTED). Any claim about Aegis painting first must name the baselines' CSS setup.
- **Pages whose CSS crosses 4 096 B lose the first-paint win too** (guide, agencies). The rule is
  the same as Astro's; a view's CSS size is now a first-paint budget to watch.
- **The core has 24 B of budget again** (8 144 of 8 168 B). Its room came from dropping browser-side
  re-checks the host already pins (ADR-026); there is not much left to drop.
- **The browser checks error codes by form only** (byte budget); the gateway and the reference
  grammar enforce the list and the recovery pairing.
- **A recalculation is a round trip** (≈ 165 ms on the 4G profile). By design; a slow link makes long
  forms feel slower than client-side math would. Recalculations wait for the previous answer and
  are sent with the values of the moment.
- **Row select options are fixed for the page; rows are DOM only** (GAPS.md).
- **Gateway errors before the view is known are phrases in the host's language** (GAPS.md).
- **Scope functions are the app's code.** The framework calls them for every id and denies by
  default, but a wrong scope function grants what it returns.
- **05-htmx's D-mini read can mix versions** (two statements); reported, not changed (ADR-024).
- **The benchmark machine is shared.** The isolation is recorded; the indexing job and the GPU model ran on
  other cores during the series.
- **Nothing here protects data from whoever controls the browser** (decision 4).

## 8. Left on the benchmark machine, and how to restore

- **Sprint 5 leftovers:** deleted with permission (§2, Step 0).
- **Sprint 7:** `the working directory on the benchmark machine/` holds the bundle, the clone at `e69ebe5` (with the results) and
  `logs/`. No container is left running. `the working directory on the benchmark machine/` (Sprint 6) is untouched.
- **Already restored by me:** the processes this sprint moved (`contexto.py indexar`,
  `contexto.py servir`, the playground uvicorn and gunicorn servers) are back to nice 0 on vCPUs
  0–95.
- **To restore what was stopped or reniced before this sprint** (since Sprint 6; I did not change
  them):
  - the workload C containers (rootless Docker of `another user` in a second WSL distribution):
    `DOCKER_HOST=unix:///run/user/2000/docker.sock docker start a container of another team, numbered 1 a container of another team, numbered 2 a container of another team, numbered 3`;
  - workload A and the workload B processes (nice 19, vCPUs 48–95): `renice -n 0 -p <pid>` and
    `taskset -a -cp 0-95 <pid>`, or let workload A finish (its children inherit the setting).

## 9. ADRs and files

- **ADRs:** ADR-023 (CSS control variants; by the Step 1 agent), ADR-024 (reads in one snapshot,
  resource versions), ADR-025 (policies, scopes, context binding, hardening), ADR-026 (typed slots,
  rows, modules, VSA 0.7), ADR-027 (the pilot application-inspired views and their shared data), ADR-028 (bases
  of several languages), ADR-029 (Sprint 7 bench; verdict rules fixed before measuring).
- **Specifications:** VSA-0001 0.7.0 (§9 ordering, changelog), VSA-0004 (§6, 0.7 slot kinds).
- **New:** `GAPS.md`, `docs/security/CHANGELOG.md`, `docs/criteria-phase1d.md`,
  `examples/shared/server/{pilot,roles}.mjs`, `examples/shared/pilot/pilot.css`,
  `examples/shared/css-control/`, `examples/03-aegis/i18n/`, `tests/consistency/`,
  `tests/security/{sprint7,authz-matrix,mxss}.test.mjs`, `tests/security/forbidden-slots/`,
  `tests/conformance/{no-client-compute,i18n}.test.mjs`, `tests/e2e/sprint7.spec.mjs`,
  `examples/bench/{pg-proxy,sprint7-summary}.mjs`, the benchmark scripts (not published),
  results in `examples/bench/results/sprint7/`.
