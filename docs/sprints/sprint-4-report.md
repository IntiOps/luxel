# Sprint 4 (Phase 1) — Report: protocol revision and Gate 1 corrections

Date: 2026-11-29. Scope: the Sprint 4 brief.

- **Frozen criteria:** `docs/criteria-phase1a.md`, frozen at commit `a74d040`. It has not been
  touched since; `docs/criteria.md` was not touched either.
- **Code measured:** commit `9917266`. Every result records it.
- **Out of scope, not started:** the compiler, scenarios B and C, HTML-in-Canvas, capability
  profiles, federation, k6, Docker, Kubernetes, and any push to the GitHub remote.

Read at the start:
- `CLAUDE.md`;
- `docs/proposal-v0.2.1.md`;
- `docs/criteria.md` and `docs/criteria-phase1a.md`;
- `docs/phase0-report.md`, `docs/phase0-a11y.md`, `docs/phase0-tamper.md`;
- `docs/known-differences.md`;
- `docs/sprints/sprint-3-report.md`.

## 1. Verdicts against `docs/criteria-phase1a.md`

| Criterion | Verdict | Evidence (commit `9917266`) |
|---|---|---|
| **H-DELTA-REL v2** | **VERIFIED** | One valid transfer, HAR, 5 runs: Aegis **748 B** against HTMX **961 B** on the wire, **22.2 % smaller** (threshold: at least 10 %). The same in DOM, Visual and Pure. Same API header policy (ADR-006) and same compression rule (ADR-005) for everyone |
| **H-AMORTIZATION v2** | **PARTIALLY VERIFIED** | **A:** d̄ = 1,699 B against f̄ = 1,884 B (d̄ < f̄). Aegis is below HTMX for every n = 0…20 and never crosses (B(20): 36,783 against 44,026). **D-mini:** d̄ = 1,770 B against f̄ = 1,640 B (**d̄ ≥ f̄**). The criterion holds in A only, which makes it PARTIALLY VERIFIED |
| **H-BOOT** | **REFUTED** | Cold FVP p50, 4G + CPU ×4, Scenario A, universal runtime: Aegis DOM **497 ms** against Astro **366 ms**. The ratio is **1.36**; the limit is 1.2 × = 439 ms. The 5 samples: Aegis 506/496/497/497/501, Astro 366/365/349/368/366 |
| **H-PROTO 0.4** | **VERIFIED** | D-mini has **1 collection** and **2 events** (`device.select` with a key parameter, `device.restart`), and one manifest serves DOM, Visual and Pure. The conformance tests "no renderer branch in the gateway" and "the protocol core knows no renderer field" pass. D-mini works in all three variants (E2E) |
| **H-SEC-EQ (regression)** | **VERIFIED** | The full matrix passes, **60/60**, on protocol 0.4, viewToken v2 and the new header policy, with charges counted in PostgreSQL. The fuzzing also passes: **177 hostile or unknown parameters** against the gateway and **113 device ids** against the HTMX panel are all refused (400), with no change in selection, version or actions. Security suite: **63/63** |
| **F6 (regression)** | **VERIFIED** (fixed) | The test came first (red commit `c138ce8`), then the fix (`3c8e999`). In DOM, Visual and Pure, during a second transfer held for 1.5 s, the status zone shows no "autorizado". The canvas has **0 success-notice pixels**, against 21,000+ after the first transfer |
| **F1 (regression)** | **VERIFIED** (fixed) | Red `c138ce8`, green `057d4e2`. Under emulated forced colors, every bridge node computes to transparent (`forced-color-adjust: none`). The Accessible profile **stays paused** until the screen-reader session with people |
| **Pure-teclado** | **VERIFIED** (fixed) | Red `c138ce8`, green `9e382dd`. Roving focus on the painted actions: Tab reaches them, Home/arrows select **each of the 30 devices** (30/30), and Enter/Space activate. A restart done by keyboard is counted in PostgreSQL (+1) |

**Informative (no verdict):**
- **H-RUNTIME-SHARING:** still holds. The E2E test passes (same runtime file, same SRI and
  hash, no other executable, in both apps and three variants).
- **ASEF:** **0** for both Aegis apps. The six Aegis pages load one distinct executable, the
  universal runtime.
- **Runtime size, Brotli per module, against the experimental budget:**

  | Module | Size | Budget |
  |---|---|---|
  | core | 2.95 KiB | ≤ 3, within |
  | transport | 0.92 KiB | ≤ 0.5, **over** |
  | DOM renderer | 1.57 KiB | ≤ 1.5, **over** (it was within in Phase 0) |
  | Canvas renderer | 4.92 KiB | ≤ 3, **over** |
  | semantic bridge | 1.02 KiB | ≤ 1.5, within |
  | `render.dom@1` grammar | 0.58 KiB | measured apart |
  | `render.canvas@1` grammar | 0.88 KiB | measured apart |
  | universal file | **14.99 KiB** | was 13.07 in Phase 0 |

## 2. Phase 0 → Sprint 4, per metric

Same harness and conditions as Phase 0: local and 4G + CPU ×4, 5 runs plus a warm-up, p50.
Full tables, including p95, D-mini and the informative builds, are in
`examples/bench/results/sprint4/sprint4-summary.md`. Raw data: `phase0-{local,4g}.{json,csv}`,
`boot-path.json` and `har/`.

**Scenario A, series 4G** (Phase 0 → Sprint 4):

| Metric | 01 SPA | 02 Astro | 03 DOM | 03 Visual | 03 Pure | 04 Vanilla | 05 HTMX |
|---|---|---|---|---|---|---|---|
| Cold FVP (ms) | 1127 → 1115 | 372 → **366** | 657 → **497** | 814 → **663** | 815 → **665** | 559 → 548 | 357 → **365** |
| Cold interactive from TTFB (ms) | 1007 → 978 | 803 → 790 | 509 → **349** | 666 → 521 | 668 → 521 | 250 → **238** | 295 → 288 |
| Warm FVP (ms) | 538 → 532 | 187 → **183** | 335 → 320 | 337 → 315 | 341 → 318 | 507 → 483 | 323 → 318 |
| Valid action latency (ms) | 194 → 195 | 194 → 179 | 195 → 179 | 195 → 178 | 192 → 192 | 193 → 179 | 212 → 195 |
| Duplicate latency (ms) | 180 → 179 | 194 → 179 | ~~10~~ → **179** | ~~12~~ → **180** | ~~8~~ → **190** | 195 → 180 | 178 → 179 |
| Update latency, intensive (ms) | 180 → 180 | 180 → 180 | ~~13~~ → **180** | ~~13~~ → **179** | ~~9~~ → **177** | 180 → 180 | 180 → 180 |

**Scenario A, bytes** (identical in both series):

| Metric | 01 SPA | 02 Astro | 03 DOM | 03 Visual / Pure | 04 Vanilla | 05 HTMX |
|---|---|---|---|---|---|---|
| Cold load (KiB) | 73.3 → 72.6 | 80.7 → 80.8 | 25.0 → 26.4 | 26.8 → 28.2 | 12.3 → **11.6** | 24.3 → 24.4 |
| Warm load (KiB) | 4.4 → 3.6 | 4.6 → 4.6 | 3.4 → **2.7** | 3.4 → **2.7** | 7.1 → 6.3 | 6.2 → 6.2 |
| Bytes per update, warm (B) | 1587 → **1193** | 1419 → **1193** | 2724 → 1699 | 2724 → 1699 | 1587 → **1193** | 2235 → 1884 |
| Transfer response on the wire (B) | 757 → **363** | 589 → **363** | 1630 → 748 | 1630 → 748 | 757 → **363** | 1312 → 961 |

**D-mini, now with an HTMX baseline** (4G, cold FVP; local, bytes):

| | 03 DOM | 03 Visual | 03 Pure | 05 HTMX (new) |
|---|---|---|---|---|
| Cold FVP, 4G (ms) | 660 → 515 | 832 → 667 | 823 → 666 | **366** |
| Cold load (KiB) | 27.3 → 28.5 | 29.1 → 30.2 | 29.1 → 30.3 | 26.5 |
| Warm load (KiB) | 3.7 → **3.0** | 3.7 → **3.0** | 3.7 → **3.0** | 7.9 |
| Bytes per update, warm (B) | 2636 → 1770 | 2636 → 1770 | 2636 → 1770 | **1640** |

**Reading the tables, favorable and unfavorable to Aegis alike:**
- **Bytes per update: Aegis beats HTMX in Scenario A, but no other baseline.**
  - The header policy (ADR-006) cut every implementation's cost.
  - The SPA, Astro and Vanilla now send **1,193 B** per transfer against Aegis's **1,699 B**.
  - In D-mini, HTMX's out-of-band fragments (**1,640 B**) beat Aegis (**1,770 B**).
- **Cold boot under 4G:** Aegis DOM gained 160 ms with the preloads (ADR-008), but it is
  still **behind HTMX (365) and Astro (366)**.
  - Visual and Pure stay around 665 ms.
  - On the other hand, Aegis DOM's **cold interactive** (349 ms from TTFB) is now earlier
    than Astro's (790) and the SPA's (978), though later than Vanilla (238) and HTMX (288).
- **Warm loads:** Aegis's are the lightest measured, at 2.7 KiB.
- **The F6 latencies are valid again.** Phase 0's 8–14 ms values (struck through) were
  invalid. Re-measured, Aegis's duplicate and repeated updates take 177–190 ms under 4G, the
  same round trip as everyone else.
- **Informative builds** (4G cold FVP):
  - the DOM-only build gives Aegis DOM **481 ms**, against 497 for the universal build. It
    would not change H-BOOT: 481 > 439;
  - the Canvas-only build gives Visual 650 ms.

## 3. What was done

### Step 0 — decision and criteria

- `docs/gate-1-decision.md` (verbatim) and `docs/criteria-phase1a.md` (verbatim table),
  committed as `a74d040`.
- The freeze date and hash were written into `criteria-phase1a.md` and committed as `527832f`.
  The file has not been modified since.

### Step 1 — corrections, test first

All four regression tests were committed **failing** in `c138ce8` before any fix. Each failed
for the reason it targets:
- **F6:** the earlier "autorizado" was shown during the second transfer;
- **F1:** bridge text computed to `rgb(0, 0, 0)` under forced colors;
- **Pure-teclado:** Tab never reached the painted actions;
- **F4:** the primary button had a 0 px border in 01, 02, 03-dom, 04 and 05.

Then one green commit per fix:

| Fix | Change | Commit |
|---|---|---|
| F6 | While an event is in flight its status zone holds a local `processing` state, and the server's message comes back only with this event's answer | `3c8e999` |
| F1 | `forced-color-adjust: none` on every bridge node | `057d4e2` |
| F4 | `border: 1px solid transparent` on the shared `.button` (01, 02, 03-dom, 04, 05) and on `.device`, with 1 px less padding, so the size is unchanged | `20cd500` |
| Pure-teclado | Roving focus on the interaction canvas (Pure only); stacking made explicit so the canvas follows the inputs in Tab order | `9e382dd` |

### Step 2 — VSA 0.4 (ADR-006 to ADR-009)

| Decision | ADR | Measured |
|---|---|---|
| One API header policy for every implementation | ADR-006 | Transfer response headers: 01 666 → 272 B, 02 498 → 272, 04 666 → 272, 05 668 → 318, 03 844 → 272 |
| viewToken v2 | ADR-007 | No stateVersion inside; view, build and session in the MAC; 128-bit tag; re-issued near expiry only. Token: 188 → 45 characters. The response body lost the token; the request body went from 395 to 252 B |
| Boot path | ADR-008 | Preload of runtime, manifest and state: manifest and state requested at 198 ms instead of 468 ms; `mounted` 647 → 501 ms (DOM, 4G). Inlining the first state: **not done, pending a person's decision** |
| Collections, one key parameter, local transitions | ADR-009 | D-mini: 36 → 6 zones, 31 → 2 events, manifest 11,129 → 2,606 B. The transfer delta lost its input-clearing ops (delta ops 340 → 233 B) |

**Versioning:**
- the protocol is **0.4.0**, with the changelog in VSA-0001 and updated VSA-0002/0003;
- every manifest and fixture is migrated: core 31 valid / 78 invalid, `render.dom@1` 1/5,
  `render.canvas@1` 3/9.

**A 0.4 bug found by the E2E suite, fixed before measuring:**
- the old "one op per zone" rule rejected a selection that moves (two `item` ops on one
  collection), and the gateway answered 500 on its own output;
- the rule now allows one `item` op per key (fixtures 31, 86 and 87).

### Step 3 — the missing baseline

`examples/05-htmx/device-panel` was built by a delegated agent, and I checked its result:
- **Same look and texts:** shared CSS (`examples/shared/device-panel/devices.css`) and shared
  texts (`text.mjs`), against the same store and PostgreSQL.
- **Minimal answers:** out-of-band fragments that replace only the changed buttons and texts.
- **Same controls as `/htmx/transfer`:** CSRF, Origin, idempotency, rate limit.
- **Its own E2E spec:** 11 tests.
- **Differences from the Aegis version:**
  - the busy label shows only during a restart, not during a selection (both disable every
    button);
  - one idempotency key for the whole panel.

### Step 4 — measurement

- **The code was committed first** (`9917266`, a clean tree), then measured:
  - `boot-path.mjs`: 5 runs, 4G;
  - `phase0.mjs --series local` and `--series 4g`, with `--out bench/results/sprint4`;
  - 17 targets each: Scenario A in 7 implementations, D-mini in 03 ×3 and 05, and 6
    informative DOM-only/Canvas-only targets.
- **Durations:** local 22.3 min, 4G 38.4 min.
- **The "dirty" flag:** the bench marked the runs dirty only because of the ADR files and
  result files written meanwhile (`examples/bench/results/sprint4/tree-at-measurement.txt`).
  `git diff HEAD -- packages examples/shared examples/03-aegis examples/05-htmx` is empty.

## 4. Tests run (real results)

| Command | Result |
|---|---|
| `npm run db:up && npm run build && npm test`, on the content of `9917266` | **exit 0** |
| `test:unit` | **35/35** |
| `test:conformance` | **4/4** |
| `test:security` | **63/63**: matrix 60, D-mini direct requests, gateway fuzzing, HTMX panel fuzzing |
| `test:e2e` | **83/83**: Scenario A (including F4 ×5 and the timeout), Phase 0 apps 7, Sprint 4 regressions 5, HTMX device panel 11 |
| `npm run lint` | clean (Biome + `lint-rules: 5 rules`) |
| `examples`: `node --test tests/` | **24/24**: the API assertion now expects `no-store` + `nosniff` + CORP, and no CSP (ADR-006) |
| `npm run test:a11y`, `npm run test:tamper` | **not re-run in Sprint 4.** F1, F4 and Pure-teclado have dedicated regression tests; H-TAMPER is not a Sprint 4 criterion |

## 5. Risks

- **The bytes argument is narrow.**
  - Aegis now beats HTMX on the transfer response and in A's per-update cost.
  - It loses to the JSON baselines (01, 02, 04: 1,193 B per update against 1,699) and to
    HTMX in D-mini.
  - If B and C look like D-mini (lists, small changes), H-AMORTIZATION may fail there.
- **Cold boot is bounded by the runtime download.** Faster cold boots need either a smaller
  runtime or inlining (runtime or first state). Both trade-offs are written up in ADR-008, and
  the state option is reserved for a person.
- **The runtime grew from 13.07 to 14.99 KiB Brotli** (collections, transitions, keyboard,
  token handling). The DOM renderer is now over its budget. Optimizing it was out of scope.
- **The token no longer pins a version.** That is covered by the store's transactional check
  and by the matrix (ADR-007). It is a design change any audit should look at.
- **The semantic bridge creates collection items at mount.** That is enough for D-mini, whose
  keys are fixed, and is a known limit for dynamic lists (ADR-009).
- **Visual Accessible stays paused.** F1 is fixed, but no session with people and a screen
  reader has taken place.

## 6. Criterios cuestionados

Objections to `docs/criteria-phase1a.md`. They are written here, and no verdict above was
changed because of them.

1. **H-AMORTIZATION v2 joins two conditions with "por tanto".** In D-mini, d̄ ≥ f̄ (1,770 against
   1,640 B), so the criterion fails. Yet Aegis's curve stays **below** HTMX's for every
   n = 0…20, thanks to a much smaller initial cost (B(0) 3,095 against 8,063 B).
   - Computed from those measured values, the curves would cross at about n ≈ 38. That is a
     derived figure, not a measurement.
   - The criterion decides on the slope alone, so the verdict follows the slope.
2. **H-BOOT measures FVP only.** Astro paints first because it server-renders the content.
   Aegis DOM is interactive earlier (349 against 790 ms from TTFB, 4G). A boot criterion that
   also counted "interactive" could give a different answer; this one does not.
3. **H-DELTA-REL v2 counts the response only.** The request side is not in the criterion, and
   Aegis's request body (252 B) is larger than HTMX's (115 B). The per-update total that
   H-AMORTIZATION uses includes both legs.
4. **F1 is evaluated under emulated forced colors only.** Real Windows contrast themes are still
   NOT TESTED.
5. **H-SEC-EQ (regression): one status code changed by design.** The matrix case "stateVersion
   mismatch with a valid token" now expects 409 (from the store) instead of 403 (from the
   token), per ADR-007. The attack still has no effect, so the criterion is met, but a reader
   comparing logs will see a different code.

## 7. Decisions for a person

- **Inline the first state into the boot page** to shorten the cold path. Not done, as the
  brief required (ADR-008).
- **Early Hints:** NOT MEASURED, because the lab serves HTTP/1.1. It needs an HTTP/2 front
  end.
- **The screen-reader session** for Visual Accessible (scripts in `docs/phase0-a11y.md`).

## 8. Files

- **New:**
  - `docs/gate-1-decision.md`, `docs/criteria-phase1a.md`;
  - `docs/adr/ADR-006-api-header-policy.md`, `ADR-007-viewtoken-v2.md`,
    `ADR-008-boot-path.md`, `ADR-009-collections-parameters-transitions.md`;
  - `examples/shared/server/api-headers.mjs`;
  - `examples/shared/device-panel/{devices.css,text.mjs}`;
  - `examples/05-htmx/server/device-panel.mjs`;
  - `examples/bench/{boot-path.mjs,sprint4-summary.mjs,results/sprint4/**}`;
  - `tests/e2e/{sprint4-regressions,htmx-device-panel}.spec.mjs`;
  - 33 new fixtures: 7 valid and 23 invalid for the core, 3 for `render.canvas@1`.
- **Modified:**
  - protocol (`messages`, `grammar`, `validate`, `ext/*`);
  - runtime (`core/{context,view-state,types,capabilities}`, `transport/http`,
    `renderers/{dom,visual/index,visual/bridge,visual/geometry}`);
  - gateway (`gateway`, `view-token`, `support`, `host`);
  - `examples/shared/server/{api,devices}.mjs` and `vsa/{transfer,device-panel}-view.mjs`;
  - `examples/05-htmx/{server/routes.mjs,build.mjs,src/network-errors.js}`;
  - `examples/03-aegis/{aegis.config.json,manifests/*}`;
  - the shared `styles.css` (F4);
  - the security tests;
  - VSA-0001/0002/0003.

Stopping here, as `CLAUDE.md` requires.
