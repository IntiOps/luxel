# Sprint 5 (Phase 1) — Report: compiled slot projection and a compiler from TSX

Date: 2026-11-29. Scope: the Sprint 5 brief (slot projection).

- **Frozen criteria:** `docs/criteria-phase1b.md`.
  - Frozen at commit `d74dbc5`; the freeze hash was written in `7960abe`.
  - Earlier commits `aa7454b` and `c50370a` froze the table of a Sprint 5 brief the project owner
    withdrew before any code existed. The file records this, and no verdict was ever issued
    against that table.
  - The file has not been touched since `7960abe`.
- **Code measured:** commit `24fa1aa` ("before measuring"), on the benchmark machine.
  - Its numbers are not compared with earlier sprints, which were measured on the Mac.
- **Read at the start:**
  - `CLAUDE.md`;
  - `docs/proposal-v0.2.1.md`;
  - `docs/gate-1-decision.md`;
  - `docs/criteria-phase1a.md`;
  - `docs/sprints/sprint-4-report.md`;
  - ADR-006 to ADR-009.
- **Out of scope, not started:**
  - the compact wire by slot index, messages as templates and `defineEvent` (Sprint 6);
  - full H-EXPOSURE;
  - dashboard, transactions and pagination (Sprint 7);
  - create-aegis, Vue, Angular, npm publication and k6.

## 1. Verdicts against `docs/criteria-phase1b.md`

| Criterion | Verdict | Evidence |
|---|---|---|
| **H-BOOT v2** | **PARTIALLY VERIFIED** | Cold FVP p50, 4G + CPU ×4, Scenario A, universal runtime, the benchmark machine: Aegis DOM (slots) **396 ms** against Astro **363 ms**, ratio **1.09** (VERIFIED needs ≤ 1.0; REFUTED > 1.2). Samples: Aegis 396.1/392.2/399.9/395.8/394.1, Astro 375.1/362.6/362.4/375.7/363.1. In the same run the Sprint 4 model gave 513 ms (ratio 1.41) |
| **H-INTERACTIVE** | **VERIFIED** | Cold interactive from TTFB p50, 4G + CPU ×4: Aegis DOM (slots) **357 ms** against Astro **870 ms** |
| **H-RESUME** | **VERIFIED** | `tests/e2e/sprint5-slots.spec.mjs`, on the Mac and on the benchmark machine. A MutationObserver installed before parsing records nothing from the runtime until `mounted`: 0 nodes created, 0 removed, 0 texts rewritten. The only write is `data-aegis-phase` on the context element. CLS 0 on `/dom/{login,secure-transfer,device-panel,multi}` |
| **H-SLOT-COST** | **REFUTED** | 1,000 warm sequential requests per target, the benchmark machine (`server-cost.json`). The filled page takes **1.68 ms** p50 (CPU 0.80 ms per view) against Astro's SSR page **3.31 ms** p50 (CPU 2.46 ms): a ratio of **0.507**, against the limit of 0.25. On CPU the ratio is 0.33, also above 0.25 |
| **H-NO-DUP** | **VERIFIED** | The E2E test, on four pages and five contexts, finds no slot text in any resume block. The projector fuzz checks the same with 17 hostile values |
| **SEC-SLOTS** | **VERIFIED** | Projector fuzz 7/7: 17 hostile values in every slot kind, hostile keys refused, the item limit, template refusal, one-pass placeholders. E2E: filled pages are `no-store` + `Vary: Cookie` with no ETag; two users get different tokens; without a session, a 302 with an empty body; public files are identical for both and contain none of their data; hostile names in PostgreSQL are shown as text, or refused by the grammar and fail closed (500, nothing of the value, no dialog); no CSP violation. Full matrix (security suite 70/70). One real bug was found by the fuzz and fixed before measuring (§2, Step 3) |
| **H-COMPILE-EQ** | **REFUTED (by the letter; see §6.1)** | The semantic comparison passes. Generated against hand-written manifests for login, secure-transfer and device-panel: the only differences are the three documented additions (`vsa` 0.4.0 → 0.5.0, the `projection.slots` capability, the `projection.slots@1` extension). Zones, collections, events, parameters, transitions, states and every extension (`render.dom@1`, `render.canvas@1`) are equal. The boot pages are byte-identical. **But the E2E suite was not left unchanged:** two assertions were adapted (`416027c`) because of the resume block that Step 3 prescribes. With the assertions as they were, H-RUNTIME-SHARING fails ("exactly one script element") |
| **H-COMPILE-DET** | **VERIFIED** | `tests/conformance/compile.test.mjs`: two clean builds, from two directories at different depths, run from different working directories. Every output is byte-identical, templates and slot maps included, and equal to the repository's build. The `build.json` hashes match the bytes |
| **H-COMPILE-ERR** | **VERIFIED** | 31 erroneous views (≥ 15), each failing with the expected code at the expected line and column. Each diagnostic has file:line:column, a stable code, a rule, a message and a suggestion, in text and in JSON (`aegis build --json`). They include every minimum case of the brief |
| **H-DX-LOC** (informative) | no verdict | `secure-transfer.view.tsx`: **33 lines** (32 non-blank), plus a 6-line shared `Notice` helper. 01-react-spa's equivalent: `SecureTransferView.tsx` **73 lines** (66 non-blank), plus `TransferNotice.tsx` (22) and `transferClient.ts` (156, client logic Aegis keeps on the server) |
| **Regression** | **VERIFIED** | H-RUNTIME-SHARING and ASEF = 0 (E2E, both apps, three variants, same runtime file; the count of executable scripts is adapted, §6.1). Security matrix in the security suite (70/70, of which Sprint 4's 63). IDLE and hover in E2E (89/89). "No client JS" in conformance (rule adapted, §6.2). **Runtime +777 B Brotli** (16,122 against 15,345 B; limit +1,024) |

**Runtime, Brotli per module** (universal file 15.74 KiB):

| Module | Sprint 4 | Sprint 5 |
|---|---|---|
| core | 2.95 KiB | 3.46 KiB (resume, early intents) |
| transport | 0.92 | 0.92 |
| DOM renderer | 1.57 | **1.50** (build path removed) |
| Canvas renderer | 4.92 | 4.92 |
| semantic bridge | 1.02 | 1.02 |
| `render.dom@1` grammar | 0.58 | 0.58 |
| `render.canvas@1` grammar | 0.88 | 0.88 |
| `projection.slots@1` grammar | — | 1.24 measured alone; **not in the runtime bundle** (the browser never reads the slot map) |
| universal file | 14.99 KiB | **15.74 KiB** |

## 2. What was built

### Step 0 — decision and criteria

- `docs/decisions/2026-11-29-slot-projection.md` holds the owner's text verbatim.
- `CLAUDE.md` gets decision 14 and "Mistakes Aegis does not repeat" (in English, per the user's
  standing rule for new text).
- ADR-008 now points to the decision.
- `docs/criteria-phase1b.md` holds the table verbatim. It was committed (`d74dbc5`), then frozen
  (`7960abe`).

### Step 1 — `@aegis/ui`

- **Components:** `View`, `Stack`, `Row`, `Text` (static or `bind`), `Field` (text, decimal,
  password), `Action` (`event`, `status`, `busyLabel`, `onSuccess {clear, focus}`, `fields`),
  `Collection` (`bind`, `itemKey`, `maxItems`, and an item template as a function of the item)
  and `Status`.
  - `Message` was not added: one name for one thing.
- **Collections are dynamic.** Items arrive in the state, up to `maxItems`. The item template
  runs once with placeholders.
- **What 0.4/0.5 can and cannot express for dynamic lists:**
  - adding or removing items needs a whole-list `set`; the `item` op only replaces an item;
  - there are no insert, remove or move ops;
  - there is no pagination beyond 512 items.
  - The runtime handles a whole-list `set` by key (it creates and removes items).
- **Types and JSDoc for every prop.** There are no intrinsic elements, so `<div>`, `onClick`,
  `style`, a missing `dataClass` or an `import { useState }` are type errors in the editor.
  `packages/ui/test/types/editor.tsx` proves it: 11 expected errors, each a real type error, plus
  a negative control.
- **`packages/ui/README.md`** explains how to write a view, what differs from React and why, and
  how slot projection works.

### Step 2 — `@aegis/compiler` (ADR-010)

- **How it compiles.** The JSX runs at build time with `@aegis/ui`'s own runtime: esbuild
  bundles each view with `jsxDev`, and the result is imported from a `data:` URL. Imports,
  constants, helper components, `.map()`, fragments and conditionals work. A valid view in the
  test project uses all of them.
- **One walk, every output:**
  - the zones and events;
  - `render.dom@1` (the layout, compared by H-COMPILE-EQ);
  - **the HTML template** (the exact markup the Sprint 4 DOM renderer built, slots marked
    `data-s`);
  - **the slot map** (index, zone, kind, state path, escaping rule, item templates);
  - the manifest (VSA 0.5, with `projection.slots@1`);
  - the server-only event contract (bind paths, fields with input type, `maxLength`, `required`,
    item key parameter);
  - the boot pages and host config;
  - content-hashed assets, plus `.aegis/build.json` with the sha256 of every output.
- **Determinism.** No timestamps, no absolute paths, sorted outputs, and each view evaluated
  twice (`AEGIS-E026`).
- **Diagnostics.** There are 30 error codes and 1 warning, in text and in `aegis build --json`,
  documented in `packages/compiler/DIAGNOSTICS.md` (a test keeps the two in sync). Examples are
  in §5.
- **The server contract never reaches a public output.** Bind paths are server names, and the
  build fails if one appears in a public file. This is a minimal check; full H-EXPOSURE is
  Sprint 6.
- **Canvas (ADR-012).** Deriving the Canvas layout or a Visual SVG template is not deterministic
  without font metrics. The layouts stay hand-written (`src/canvas/*.canvas.json`, byte-for-byte
  the Sprint 4 ones) and are validated against the generated zones. Not simulated.

### Step 3 — the projector (ADR-011)

- **`packages/gateway/src/projector.ts`:**
  - **at start-up** it splits each template at its markers and refuses any script, handler,
    `javascript:`, or unknown or repeated marker;
  - **per request** it puts values in by index: escaped text, `disabled` (`=== true`), item keys
    checked again, and status classes from the slot map;
  - it refuses more items than `maxItems`;
  - it has no component engine, no virtual tree and no layout.
- **The resume block** is `<script type="application/json" id="aegis-resume[-n]">` holding
  `{v, t, c, z?}`:
  - `z` holds only state properties no slot shows (e.g. `amountCents`, an action's `status`);
  - `<`, `>`, `&`, U+2028 and U+2029 are `\u`-escaped.
- **The host fills pages** for variants with `projection: "slots"` (the `dom` variant).
  - It gets the session (an anonymous one for public pages) and reads the state through the
    gateway, with the same checks as `GET /_aegis/view`.
  - The page is `no-store`, `Vary: Cookie`, with no ETag, compressed with the common dynamic rule.
  - Visual and Pure keep the Sprint 4 boot page.
- **A real bug found by the fuzz, fixed before measuring.** The boot page's placeholders were
  replaced with chained `String.replace` calls, so filled user data was scanned again: a device
  named `{{aegis:runtime}}` had its text replaced by the runtime `<script>` tag, and `$'`/`` $` ``
  in user text were read as replacement patterns. It is now one pass with a function replacer,
  plus a regression test.

### Step 4 — the runtime resumes (ADR-013)

- **Mount = resume.** The runtime reads the resume block (closed grammar) and fetches the
  manifest (preloaded). The DOM renderer then finds the slots by `data-s` index (dense, in
  document order, on zones of the manifest) and reads back what they show. Slots plus `z` give a
  DynamicState, validated before use.
- **The DOM renderer is resume-only.**
  - Removed: the build path, the random id prefix and the per-element listeners.
  - It creates nodes only for dynamic parts: new items, status messages, the busy indicator.
  - It never fetches the slot map: a slot's meaning follows from `data-zone` and the manifest.
- **Early intents.** Delegated listeners are installed as soon as the runtime runs, before the
  manifest arrives. An action taken before mount is queued (a submit is `preventDefault`ed) and
  replayed. The unchanged E2E suite found this gap: it types and presses Enter right after `load`.
- **Size: +777 B Brotli** (16,122 B against Sprint 4's 15,345 B; budget +1,024). The budget table
  is in ADR-013, and §1 has the module figures.
- **A resumed page that gets `INCOMPATIBLE` reloads.**

### Step 5 — framework layout and CLI

- **`examples/03-aegis`:**
  - `aegis.config.ts`;
  - `src/views/{login,secure-transfer,device-panel}.view.tsx`;
  - `src/components/Notice.tsx`;
  - `src/canvas/` (layouts and SVGs);
  - `server/contract.ts`;
  - `tsconfig.json`.
  - The generated files (`aegis.config.json`, `manifests/`, `pages/`, `assets/`, `.aegis/`) are
    git-ignored and keep the paths the lab's tests and bench read.
  - `src/styles/` was not created: the stylesheets stay in `examples/shared` because every
    baseline shares them (same look, lab rule). `aegis.config.ts` references them.
  - The hand-written manifests, pages and host config are in `tests/fixtures/handwritten/`.
- **`aegis build [--json]` and `aegis dev`.** `aegis dev` builds, serves with `aegis-host`
  behind a small proxy, rebuilds on save and sends `reload` over server-sent events. It injects
  one dev-only script, allowed by its hash in the page's CSP; the production path is untouched. A
  failed rebuild keeps the last good build. All of this is tested in
  `packages/cli/test/cli.test.ts`.

### Step 6 — migration and equivalence

The three views are TSX and their manifests are generated. Results are in §1 and §3.

### Step 7 — security of the new model

The results are in §1 (SEC-SLOTS) and §3.

## 3. Tests run (real results)

| Command | Result |
|---|---|
| `npm run db:up && npm run build && npm test` on the Mac, tree of `24fa1aa` | **exit 0** |
| `test:unit` | **46/46**: Sprint 4's 35, plus the compiler corpus (31 views in one test), the valid view, the brief's minimum cases, DIAGNOSTICS.md in sync, the CLI (3), the editor type test, the fixtures (+2 sets) |
| `test:conformance` | **8/8**: Sprint 4's 4 (one rule adapted, see §6), plus H-COMPILE-EQ (3) and H-COMPILE-DET |
| `test:security` | **70/70**: Sprint 4's 63 (matrix 60, D-mini, both fuzzers), plus the slot projector fuzz (7) |
| `test:e2e` | **89/89**: Sprint 4's 83 (two adapted, see §6), plus `sprint5-slots.spec.mjs` (6) |
| `npm run lint` | clean |
| Type check of the three views (`tsc -p examples/03-aegis/tsconfig.json`) | clean |
| Protocol fixtures | core 31 valid / 78 invalid (migrated to 0.5.0); `projection.slots@1` 2/5; slot maps 3/11, each invalid one refused for its stated reason |
| Functional tests on the benchmark machine (Playwright container, `24fa1aa`) | unit 46/46, conformance 8/8, security 70/70, E2E **89/89**. Run sequentially as configured: **not parallelized**, against the brief's guidance (§7) |
| `test:a11y`, `test:tamper` | **not re-run**: neither is a Sprint 5 criterion |

## 4. Measurements (the benchmark machine, one execution)

**Environment** (`examples/bench/results/sprint5/`):

| | |
|---|---|
| Machine | the benchmark machine: Intel Xeon Platinum 8260 @ 2.40 GHz, 96 logical cores, 94 GiB; Windows host, WSL2 Ubuntu 22.04.5 (kernel 5.15.167.4-microsoft-standard-WSL2), Docker 29.9.0 |
| Container | `mcr.microsoft.com/playwright:v1.65.1-noble`, `--network host --ipc host` |
| Software | Node v26.13.1; Chromium 159.0.8154.6 with `--disable-gpu` for every implementation; PostgreSQL 17.12 (`postgres:17-alpine`, tmpfs) |
| Commits | measured `24fa1aa`; Sprint 4 model from a checkout of `7f655ad` |
| Other load | Host before setup (12:59 local): load average 0.78; GPU NVIDIA RTX A6000 at 10 %, 18,100 of 46,068 MiB used by a Windows-side process not visible from WSL (another workload, not stopped). In the container before each series: load average 1.6–1.9 on 96 cores, no busy process (`logs/machine-state.txt`). **GPU during the series: NOT MEASURED** (`nvidia-smi` is not visible in the container; the host was unreachable over the VPN right after the run) |
| "Dirty" flag | The bench flags the run dirty only because of test-result files written by the functional tests just before (`tests/security/.results/matrix.json`, two new E2E result files; `logs/tree-at-measurement.txt`). No code file differs from `24fa1aa` |
| Durations | local 17.2 min, 4G 30.9 min, server cost about 1 min; 13 targets (informative DOM-only and Canvas-only builds skipped, `--no-informative`) |

**Sprint 4 model → slot model, against every baseline** (Scenario A, 4G + CPU ×4, p50; p95 in parentheses):

| Metric | 01 SPA | 02 Astro | 03 DOM S4 model | **03 DOM slots** | 03 Visual | 03 Pure | 04 Vanilla | 05 HTMX |
|---|---|---|---|---|---|---|---|---|
| Cold FCP (ms) | 1064 | **400** | 596 | 432 | 592 | 580 | 404 | 404 |
| Cold FVP (ms) | 1221 (1247) | **363** (376) | 513 (543) | 396 (400) | 684 (692) | 692 (701) | 599 (599) | 367 (368) |
| Cold interactive from TTFB (ms) | 1095 | 870 | 371 | 357 | 545 | 545 | **284** | 301 |
| Warm FVP (ms) | 588 | **180** | 334 | 187 | 333 | 333 | 498 | 324 |
| Cold load (KiB) | 72.5 | 80.6 | 26.3 | 26.5 | 28.9 | 28.9 | **11.5** | 24.3 |
| Warm load (KiB) | 3.6 | 4.6 | 2.7 | **2.5** | 2.7 | 2.7 | 6.2 | 6.1 |
| Bytes per update, warm (B) | **1177** | **1177** | 1683 | 1683 | 1683 | 1683 | **1177** | 1868 |
| Transfer response on the wire (B, HAR, local) | **363** | **363** | 748 | 748 | 748 | 748 | **363** | 963 |
| Valid action latency (ms) | 193 | 193 | 191 | 192 | 190 | 185 | 193 | 210 |
| INP (ms) | 24 | 32 | 24 | 24 | 24 | 24 | **16** | 32 |

**D-mini** (4G + CPU ×4, p50):

| Metric | 03 DOM S4 model | **03 DOM slots** | 03 Visual | 03 Pure | 05 HTMX |
|---|---|---|---|---|---|
| Cold FVP (ms) | 515 | 403 | 698 | 698 | **378** |
| Cold interactive from TTFB (ms) | 378 | 365 | 557 | 558 | **315** |
| Warm FVP (ms) | 333 | **185** | 334 | 341 | 337 |
| Bytes per update, warm (B) | 1754 | 1754 | 1754 | 1754 | **1624** |

**Server cost per page view** (1,000 warm requests, sequential, one keep-alive connection;
time from request sent to last body byte on localhost):

| Target | p50 (ms) | p95 (ms) | CPU per view (ms) | Bytes per view |
|---|---|---|---|---|
| 02-react-astro (SSR) | 3.31 | 4.35 | 2.46 | 6,792 |
| **03-aegis-dom (slots)** | **1.68** | 2.25 | **0.80** | 2,113 |
| 03-aegis, Sprint 4 model: boot page + state (informative) | 4.30 | 5.07 | 3.05 | 1,310 |
| 03-aegis-dom device panel, 30 items (informative) | 2.65 | 3.34 | 1.29 | 5,266 |

**Reading the tables, favorable and unfavorable to Aegis alike:**

- **Cold paint:** slot projection takes Aegis DOM from 513 to **396 ms** (−23 %) in the same run.
  That is still **9 % behind Astro (363)** and behind HTMX (367).
  - Aegis's FCP is 432 ms against Astro's 400, even though its page is smaller (2.1 KB
    compressed per view against Astro's 6.8 KB). The cause of the gap (stylesheet requests, the
    preloads competing with the page on a 1.6 Mbps link, server time) is **NOT MEASURED** in this
    sprint.
  - Visual and Pure did not change model and stay at about 690 ms.
- **Interactive:** Aegis DOM (357 ms from TTFB) is interactive **2.4× earlier than Astro**
  (870 ms, which hydrates a React island). It is behind Vanilla (284) and HTMX (301).
  - The Sprint 4 model was already at 371 ms. Slots barely change interactivity, because mount
    still waits for the runtime download.
- **Warm loads:** the filled page wins clearly. Warm FVP 187 ms (S4 model 334), close to Astro
  (180) and well ahead of HTMX (324) and Vanilla (498). The warm load is the lightest measured
  (2.5 KiB).
- **Server cost:** filling slots costs **half** of Astro's SSR (1.68 against 3.31 ms; CPU 0.80
  against 2.46 ms). It also costs less than the Sprint 4 model's two requests per view (4.30 ms).
  - "Much less than an SSR" by the criterion's definition (≤ 0.25 ×) is not met.
  - What remains is mostly fixed per-request work every implementation shares (session lookup,
    the PostgreSQL query, HMAC for the view token, Brotli). How it splits is NOT MEASURED in this
    sprint.
- **Bytes per update did not change** (1,683 B in A, 1,754 B in D-mini). The wire is the same
  0.4 wire; compacting it by slot index is Sprint 6. The JSON baselines are still smaller per
  update (1,177 B), and HTMX is smaller in D-mini (1,624 B).


## 5. Diagnostics, as produced

Text (`aegis build`, corpus view `e006-unknown-bind`):

```text
src/views/e006-unknown-bind.view.tsx:6:5 - error AEGIS-E006 (unknown-bind): bind="account.balanse" does not exist in the server contract of view "e006-unknown-bind".

  6 |     <Text bind="account.balanse" label="Saldo" />
    |     ^
  suggestion: Did you mean "account.balance"? Paths available: account.balance, panel.summary, panel.devices.
```

```text
src/views/e003-use-state.view.tsx:3:26 - error AEGIS-E003 (no-hooks): "useState" is a React hook. Aegis views run once, at build time, and nothing of them runs in the browser: there is no client state or effect to hook into.

  3 | import { useState } from 'react';
    |                          ^
  suggestion: Show server state with <Text bind="..."> and change it with <Action event="..."> handled by defineEvent on the server; for local presentation use onSuccess (clear, focus).
```

JSON (`aegis build --json`, same view). On the whole corpus project it reports
`errors: 31, warnings: 0`.

```json
{
  "code": "AEGIS-E006",
  "severity": "error",
  "file": "src/views/e006-unknown-bind.view.tsx",
  "line": 6,
  "column": 5,
  "rule": "unknown-bind",
  "message": "bind=\"account.balanse\" does not exist in the server contract of view \"e006-unknown-bind\".",
  "suggestion": "Did you mean \"account.balance\"? Paths available: account.balance, panel.summary, panel.devices."
}
```

## 6. Criterios cuestionados

Objections to `docs/criteria-phase1b.md`. They are written here, and no verdict was changed
because of them.

1. **H-COMPILE-EQ asks for "E2E sin cambios", and the same brief makes that impossible as
   written.**
   - Step 3 prescribes the resume block as `<script type="application/json">`. The
     H-RUNTIME-SHARING test asserted "exactly one script element" per page, so it now counts
     executable scripts only.
   - The multi-context smoke test collected each view's token from `GET /_aegis/view` responses.
     With slot projection the first token arrives in the page, so the test now also reads the
     resume blocks.
   - Both changes are in commit `416027c`, separate from the implementation. Neither changes what
     the test protects (one executable; each context sends only its own token).
   - By the letter the clause is not met, and §1 says so. Using a `<template>` element instead of
     a `<script>` would have kept the first assertion unchanged, and I did not choose it because
     the brief names the element.
2. **The "no client JavaScript" conformance rule had to change.** The brief asks for
   `aegis.config.ts`, `src/views/*.view.tsx` and `server/` inside `examples/03-aegis`, while the
   Sprint 2 rule allowed only `.json/.svg/.html/.md/.css` there.
   - The rule now allows build-time sources at those fixed places only.
   - It also checks something stronger than before: everything the host publishes, as served,
     contains no JavaScript except the runtime.
3. **H-SLOT-COST measures "server time" from a client on the same machine.** It includes a
   loopback round trip for both targets. CPU per page view, which has no network in it, is
   reported alongside.
4. **H-RESUME counts attribute writes as allowed only on the context element.** The boot's
   `data-aegis-phase` marker is not a view node. Every other mutation counts, so the criterion is
   measured more strictly than "0 nodes created, 0 re-renders".

## 7. Risks

- **A filled page is personal.** It cannot sit in a shared cache (by design); only the templates
  behind it can. A CDN in front of Aegis DOM caches the runtime, manifests and templates, never
  the page.
- **The CSRF token now travels in the HTML body.** Until Sprint 4 it travelled in a header of an
  API response. The page is `no-store` and same-origin, and the matrix still passes; it is still
  a change an audit should look at.
- **Before the runtime script runs, a submit is a native POST** to the page URL (405). After it
  runs, everything is captured and queued.
- **The DOM renderer now needs a filled page.** A declared Canvas → DOM fallback, on a browser
  without canvas, fails with the "unexpected" message. No test covered that path, and none does
  now.
- **The runtime has 247 B of budget left.** The next features must pay for themselves.
- **A fresh clone needs the packages built before `examples/` is installed.** Otherwise npm does
  not link the `aegis`/`aegis-host` binaries. This was already true in Sprint 4. The benchmark machine
  runner does the build first (the benchmark scripts (not published)).
- **Functional tests ran sequentially on the benchmark machine** (`workers: 1`,
  `--test-concurrency=1`), not in parallel as the brief asks.
  - Parallel E2E needs per-worker ports, and the timing-sensitive tests (IDLE, F6) kept serial.
  - A bytes-only bench mode, run in parallel before the timing series, would shorten the local
    series. Both are pending.
- **View code runs with the build's privileges**, like any build script. Building untrusted views
  is out of scope.
- **Canvas layouts are still written by hand**, so DOM and Visual can drift.
  H-VISUAL-CONSISTENCY (Sprint 6) has the inputs it needs.

## 8. ADRs and files

- **ADRs:**
  - ADR-010 (compiler: own JSX runtime at build time);
  - ADR-011 (slot projection, VSA 0.5, projector, page, resume block);
  - ADR-012 (Canvas layouts pending, Visual unchanged);
  - ADR-013 (the runtime resumes; budget);
  - ADR-014 (Sprint 5 bench: Sprint 4 model in the same run, GPU setting, server cost);
  - ADR-008 updated.
- **Specifications:** VSA-0004 (new), VSA-0001 (0.5.0 changelog).
- **New packages:** `packages/ui`, `packages/compiler`, `packages/cli`.
- **New files:**
  - `packages/gateway/src/projector.ts`;
  - `packages/protocol/src/ext/projection-slots.ts`;
  - the fixtures (`specs/fixtures/extensions/projection.slots@1`, `specs/fixtures/slot-maps`);
  - `tests/conformance/compile.test.mjs`;
  - `tests/security/slots-projector.test.mjs`;
  - `tests/e2e/sprint5-slots.spec.mjs`;
  - `tests/fixtures/handwritten/`;
  - `examples/bench/{server-cost,sprint5-summary}.mjs`, the benchmark scripts (not published).

Stopping here, as `CLAUDE.md` requires.
