# Phase 0 — Report for Gate 1

Sprint 3, 2026-11-29. Gate 1 is decided by a person, with this report. Nothing here is a
recommendation to pass the gate; the proposed decisions per asset follow the proposal's table
"Decisiones por activo", which was fixed before measuring.

- **Frozen criteria:** `docs/criteria.md`, frozen at commit `7986fdf`, date 2026-11-29. Not
  modified. Objections to criteria are in §6, "Criterios cuestionados"; they do not change any
  verdict.
- **Code measured:** commit `f623bfc0d56c5fd1da47aea9be86e08789cc701b`. Every run below records
  it. Runs flagged "dirty" differed from it only in documents, result files and untracked test
  folders, never in code (`examples/bench/results/phase0/tree-at-measurement.txt`).
- **Environment:**
  - macOS 27.3 (darwin 27.3.0, arm64), Apple M5 Max (18 cores), 36 GiB;
  - Node.js 26.13.1, Chromium 159.0.8154.6 (Playwright 1.65.1, headless), PostgreSQL 17.12;
  - servers local, artificial latencies 0.
- **Statistics:** 5 runs per case after 1 discarded warm-up, runs interleaved across targets.
  Median (p50) and p95, nearest rank; with n = 5, the p95 is the maximum.
- **Raw data:**
  - `examples/bench/results/phase0/phase0-{local,4g}.{json,csv}`;
  - derived tables in `phase0-summary.md`;
  - HAR files in `har/`;
  - `tests/e2e/.results/`, `tests/tamper/.results/tamper.json`, `tests/a11y/.results/a11y.json`.

Every metric below is either measured or marked NOT MEASURED; none is estimated.

## 1. Comparative table

Scenario A (`/secure-transfer`), main series (local, no network). Times in ms, p50; bytes are
on the wire, both directions, p50.

| Metric | 01 React SPA | 02 React + Astro | 03 Aegis DOM | 03 Aegis Visual (Accessible) | 03 Aegis Visual (Pure) | 04 Vanilla | 05 HTMX |
|---|---|---|---|---|---|---|---|
| Cold FCP | 48 | 40 | 68 | 80 | 72 | **20** | 28 |
| Cold FVP | 54 | 31 | 53 | 69 | 69 | 37 | **12** |
| Cold interactive, from TTFB | 47 | 38 | 52 | 61 | 57 | 19 | **15** |
| Warm FVP | 24 | **9** | 25 | 25 | 25 | 24 | 10 |
| Cold load, KiB | 73.3 | 80.7 | 25.0 | 26.8 | 26.8 | **12.3** | 24.3 |
| Warm load, KiB | 4.4 | 4.6 | **3.4** | **3.4** | 3.5 | 7.1 | 6.2 |
| Typical session, KiB | 76.4 | 83.5 | 32.5 | 34.2 | 34.2 | **15.4** | 31.5 |
| Bytes per update (warm) | 1,587 | **1,419** | 2,724 | 2,724 | 2,724 | 1,587 | 2,234 |
| Response to a valid transfer, B (HAR) | 757 | **589** | 1,630 | 1,630 | 1,630 | 757 | 1,312 |
| Interaction → result frame (first valid transfer) | 31 | 29 | 30 | 30 | 30 | 30 | 27 |
| INP (Event Timing) | 16 | 16 | 16 | 32 | 32 | 16 | 16 |
| ASEF, bytes (lab portfolio) | 245,043 | 232,492 | **0** | **0** | **0** | 6,410 | 52,993 (811 without the unmodified htmx library) |
| IDLE: rAF calls / CPU in 10 s | 0 / 1.0 ms | 0 / 1.2 ms | 0 / 0.6 ms | 0 / 1.1 ms | 0 / 0.4 ms | 0 / 0.7 ms | 0 / 1.2 ms |
| CSP violations / Trusted Types | 0 / yes | 0 / yes | 0 / yes | 0 / yes | 0 / yes | 0 / yes | 0 / **no** |
| L1 script reads the balance | yes | yes | yes | yes | **no** | yes | yes |
| Emulated forced-colors | FAIL | FAIL | FAIL | **FAIL** (F1) | PASS | FAIL | FAIL |

**What stands out, favorable and unfavorable to Aegis alike:**
- **Speed, locally: Aegis is slower to paint and to become interactive than every baseline.**
  - Aegis's cold FVP is 53–69 ms. HTMX paints in 12, Astro in 31 and Vanilla in 37.
  - The boot page has to load the runtime before it can request the manifest and the state.
    That chain is by design; its cost per step was not measured separately.
  - Warm, Aegis (25 ms) is level with 01 and 04, and behind 02 and 05.
- **Cold bytes:** Aegis loads a third of what the React versions load, the same as HTMX, and
  twice what Vanilla loads.
- **Bytes per update: Aegis is the most expensive implementation measured.** It sends 2,724 B
  per transfer, against 2,234 for HTMX and 1,587 for the SPA. This decides H-AMORTIZATION and
  H-DELTA-REL below.
- **ASEF:** Aegis is the only architecture whose two apps download **0 bytes** of
  app-specific executable code.
- **Latency at local speed:** every implementation answers within the same two frames (27–31
  ms at 60 Hz), so the differences are below the measurement resolution.
- **INP:** Aegis Visual's INP is one frame longer (32 against 16 ms).
- **A runtime defect (F6), measured and not fixed.** When a second event is sent in Scenario A,
  Aegis repaints the **previous** confirmation ("Pago de … autorizado") while the new request
  is in flight.
  - **Cause:** the runtime clears its local message, so the status zone falls back to the
    server state of the last success.
  - **Effect for the user:** in a payment flow, it shows a stale success during a new payment.
  - **Effect on the measurement:** for Aegis Scenario A, the "duplicate" latency and the latency
    of every update after the first are **invalid**. The harness takes the stale text for the
    result, which gives impossible values: 0–14 ms under a 150 ms RTT.
  - **Unaffected:** the first valid transfer (above), D-mini (its select delta clears the zone),
    and every byte metric.
  - **Fix for Phase 1:** clear the server-side message when an event starts. It was not applied,
    because the measurements describe the code as measured.

D-mini (`/device-panel`, Aegis only; local): cold FVP 69–70 ms, cold load 27.3–29.1 KiB, warm
load 3.7 KiB, 2,636 B per selection. There is no baseline to compare it with in Phase 0 (see
H-AMORTIZATION).

The informative DOM-only and Canvas-only runtime builds are in §4.

## 2. Verdicts per hypothesis

Summary:

| Hypothesis | Verdict |
|---|---|
| H-PROTO | **VERIFIED** |
| H-RUNTIME-SHARING | **VERIFIED** |
| H-AMORTIZATION (Phase 0: A and D-mini) | **NOT VERIFIED** (A); D-mini NOT MEASURED |
| H-DELTA-ABS (informative) | **REFUTED** |
| H-DELTA-REL | **REFUTED** |
| H-CANVAS-A11Y | Accessible **REFUTED** (Phase 0 state); Pure **PARTIALLY VERIFIED** |
| H-TAMPER (L1) | Accessible **REFUTED**; Pure **VERIFIED** (L1 only) |
| H-TAMPER (L2), informative | the advantage disappears at L2, as expected |
| H-SEC-EQ | **VERIFIED** (pre-Sprint 3; not repeated) |
| H-MULTICONTEXT (smoke) | no verdict; the smoke test passed |

### H-PROTO

- **H1:** the functional contract (events, inputs, states, slots) is identical for every
  renderer; the differences live only in optional capabilities.
- **Frozen criterion:** refuted if a renderer demands another event contract or another state
  model, or if the gateway has any branch per renderer.
- **Result:**
  - **One manifest per view** feeds Aegis DOM, Visual Accessible and Visual Pure: login,
    secure-transfer and device-panel.
  - **Layouts are capability extensions** since 0.3.0 (`render.dom@1`, `render.canvas@1`). The
    protocol core contains no renderer field; a conformance test checks it.
  - **Identical traffic:** the request and the response of a transfer have identical shapes in
    the three variants (E2E, `observations.json` → `vsa`).
  - **No renderer branch:** the gateway contains no renderer term (conformance test), and the
    host contains no renderer literal.
  - **D-mini fit without changes.** Written after the protocol, it needed no runtime change, no
    gateway branch and no new contract.
  - **The fixtures are renderer-independent:** 24 valid and 55 invalid for the core, plus 3
    valid and 12 invalid for the extensions.
- **Environment / commit:** above; `f623bfc`.
- **Limitations:**
  - Both renderers belong to one runtime and were written by the same team. A third,
    independent renderer would be a stronger test.
  - D-mini exposed an **expressiveness limit**: VSA has no collection zones and no event
    parameters, so it needed 30 action zones and 31 events. This is not a per-renderer
    contract, but it is design debt for B and C.
- **Verdict: VERIFIED.**

### H-RUNTIME-SHARING

- **H1:** two functionally different apps use a runtime with an identical hash and 0 bytes of
  app-specific JS.
- **Frozen criterion:** refuted if the hash differs or any executable byte is app-specific.
- **Result** (`tests/e2e/phase0-apps.spec.mjs` → `tests/e2e/.results/phase0-apps.json`; the
  bench inventory):
  - **The same file.** In each variant both boot pages carry exactly one `<script>`, with no
    inline code, the same `src` (`/_aegis/r/aegis-runtime.043fe5c9d843.js`) and the same SRI.
  - **The same bytes.** The SHA-256 of the bytes served is identical for both apps and equals
    the build manifest: `043fe5c9d843bc50…548338c0`.
  - **Nothing else executes.** The browser loaded no other script, worker or WASM file:
    **0** app-specific executable bytes for both apps, in all three variants. ASEF is 0 for
    both.
  - **Independent of the apps.** `tests/conformance` rebuilds the universal runtime and both
    informative builds from another directory, with D-mini's manifest, template, stylesheet and
    page present. The hashes are identical, and the bundles contain no app string.
- **Limitations:**
  - Two apps from the same team, both using the same five zone kinds.
  - An app that needs a new kind needs a new runtime version.
  - The D-mini manifest was generated once by a script that is not in the repository; the
    committed JSON is the artifact.
- **Verdict: VERIFIED.**

### H-AMORTIZATION (Phase 0: scenarios A and D-mini)

- **H1:** there is a break-even point in bytes per session against 05-htmx.
- **Frozen criterion:** the curve of bytes per session against the number of updates (0 to
  20), cold and warm, for Aegis DOM and Aegis Visual, in A and D-mini. Phase 0 refutation: no
  break-even with 20 updates or fewer, warm, in either A or D-mini → NOT VERIFIED for F0.
- **Result, Scenario A, local.** B(n) is the bytes on the wire per session after n transfers,
  p50 (`phase0-summary.md`).

| warm | B(0) | B(5) | B(10) | B(20) | per update |
|---|---|---|---|---|---|
| 05 HTMX | 6,346 | 17,505 | 28,670 | 51,017 | 2,234 |
| 03 Aegis DOM | 3,528 | 17,143 | 30,760 | 58,010 | 2,724 |
| 03 Aegis Visual | 3,531 | 17,146 | 30,763 | 58,013 | 2,724 |
| 03 Aegis Pure | 3,536 | 17,151 | 30,768 | 58,018 | 2,724 |

  - **Warm:** Aegis starts cheaper than HTMX. Its boot page and cached runtime cost less than
    HTMX's server-rendered page. It is still cheaper at n = 5, but from **n = 6 onwards it costs
    more**, and the gap grows by 490 B per update.
  - **Cold:** Aegis is never cheaper than HTMX between n = 0 and n = 20. DOM is +746 B at n = 0
    and +10,548 B at n = 20; Visual is +2,568 and +12,370.
  - **The proposal's model** has n* = (B_Aegis(0) − B_HTMX(0)) / (f̄ − d̄), and says: "if the
    fragment is not larger than the delta, there is no break-even point". The measurement gives
    f̄ = 2,234 B, which is **smaller** than d̄ = 2,724 B. So **there is no break-even point**:
    Aegis's per-update cost never pays back. Its advantage at n ≤ 5 comes from a smaller warm
    fixed cost, not from amortization.
  - **D-mini:** the curve was measured (warm 3,763 → 56,480 B, 2,636 B per selection), but
    **no HTMX device panel exists** in Phase 0. The comparison the criterion asks for is NOT
    MEASURED.
- **Why the per-update cost is higher.** Measured on one transfer, from HAR and CDP:

  | | Aegis | HTMX |
  |---|---|---|
  | Response headers | 844 B (full CSP and security headers on every JSON response) | 668 B |
  | Response body | 786 B (EventResponse envelope with a new viewToken; delta ops 340 B) | 640–645 B (Brotli; 1,428 B decoded) |
  | Request body | 395 B (EventRequest with the viewToken) | 115 B |

- **Not in the criterion, but relevant:**
  - **SPA (01) and Astro (02), warm:** they are cheaper than Aegis per update (1,587 and
    1,419 B) and in total from n = 2.
  - **Same, cold:** Aegis stays cheaper than both up to n = 20, because of their JS size.
  - **Vanilla (04):** cheaper than Aegis everywhere.
- **Limitations:**
  - One scenario (A). The proposal leaves B and C, the scenarios meant to favor Aegis, to Phase
    1.
  - n stops at 20.
  - Local series. The 4G series gives the same bytes; see §4.
- **Verdict: NOT VERIFIED for Phase 0** (scenario A). The global verdict waits for B and C
  (Phase 1), as the criterion says. D-mini's part is NOT MEASURED.

### H-DELTA-ABS (informative)

- **H1:** a balance change fits in less than 50 B of application payload.
- **Frozen criterion:** bytes of the serialized delta array, without the envelope; refuted
  (informative) if ≥ 50 B.
- **Result:**
  - The ops array of a valid transfer is **340 B**. It sets the balance, clears both inputs and
    carries the confirmation text.
  - The balance operation alone is **81 B**.
  - The same in all three variants and in all five runs.
- **Verdict: REFUTED** (informative), whether the whole array or only the balance operation is
  counted. See §6.

### H-DELTA-REL

- **H1:** Aegis's full response to a valid transfer is smaller than the equivalent HTMX
  response.
- **Frozen criterion:** response bytes on the wire (headers + body), measured with HAR,
  compressed and uncompressed. The verdict is given on the transferred size. Refuted if
  Aegis ≥ HTMX, or if the difference is < 10 %.
- **Result** (HAR, 5 runs, identical in each):

| | Negotiated encoding | With `Accept-Encoding: identity` |
|---|---|---|
| 05 HTMX | **1,312 B** (Brotli) | 2,045 B |
| 03 Aegis (DOM, Visual and Pure alike) | **1,630 B** (not compressed: below the 1 KiB rule) | 1,630 B |
| Aegis against HTMX | **+24.2 %** | −20.3 % |

  - Neither side compresses below 1 KiB, the same rule since ADR-005. The HTMX fragment
    (1,428 B decoded) is compressed; Aegis's EventResponse (786 B) is not.
  - **For reference:** 01 and 04 answer with 757 B, 02 with 589 B.
- **Verdict: REFUTED** (Aegis ≥ HTMX on the transferred size). Uncompressed, Aegis would be
  20.3 % smaller, but the criterion decides on transferred size.

### H-CANVAS-A11Y

- **H1:** Aegis Visual is usable in the profile it declares.
- **Frozen criterion:**
  - **Accessible:** complete the task with the keyboard, with NVDA or VoiceOver, at 200 % zoom
    with no loss of content, under forced-colors, and with autocomplete.
  - **Pure:** complete operation with keyboard and touch, visible focus, visible errors; no
    screen reader required.
  - Any failed point refutes that profile.
- **Result** (`docs/phase0-a11y.md`, `tests/a11y/.results/a11y.json`):

| Point | Accessible | Pure (Scenario A) |
|---|---|---|
| Keyboard, complete task | PASS (automated) | PASS. Enter in an input submits; the painted button is not in the Tab order |
| Screen reader (NVDA / VoiceOver) | **NOT TESTED** | not required |
| 200 % zoom | PASS (emulated) | PASS (emulated) |
| forced-colors | **FAIL** (emulated): finding **F1** | PASS (emulated; not a Pure point) |
| Autocomplete | attributes PASS; real password-manager autofill **NOT TESTED** | PASS (attributes) |
| Touch | PASS (emulated) | PASS (emulated); physical touch **NOT TESTED** |
| Visible focus / visible errors | PASS / PASS | PASS / PASS |

  - **F1** (seen in `screens/03-aegis-visual-forced-on.png`): under forced colors the semantic
    bridge's `color: transparent` is replaced by a system color. The title, the balance, the
    button label and the message are then printed over the painted text. The bridge nodes do not
    set `forced-color-adjust: none`.
  - **Pure in D-mini:** no focusable element at all, so it cannot be operated from the
    keyboard. D-mini is not the criterion's task, but the gap is real.
  - **For comparison only:** emulated forced-colors also fails on 01, 02, 04, 05 and Aegis DOM.
    The shared `.button` has no border (F4).
- **Verdicts:**
  - **Accessible: REFUTED in its Phase 0 state.** It fails forced-colors; the screen reader is
    still NOT TESTED. Per the criterion, Visual Accessible is not fit for consumer services in
    this state. VSA and Aegis DOM are unaffected.
    - F1 has a one-line candidate fix (`forced-color-adjust: none` on the bridge nodes). It was
      **not applied**, because the measurements describe the code as measured. Applying it, and
      running a screen reader session with people, could change this verdict in a later phase.
  - **Pure: PARTIALLY VERIFIED.** Every point passes in Scenario A, but touch only on emulation;
    physical touch is NOT TESTED.

### H-TAMPER (L1)

- **H1:** Aegis Visual raises the cost of generic tampering.
- **Frozen criterion:** an L1 script that knows nothing about Aegis tries to read the balance
  and to add a field the user can submit. Refuted if L1 succeeds against Aegis Visual as it does
  against the DOM baselines.
- **Result** (`docs/phase0-tamper.md`; 3 repetitions per cell, identical; commit `f623bfc`):

| L1 against | 01 | 02 | 04 | 05 | 03 DOM | 03 Accessible | 03 Pure |
|---|---|---|---|---|---|---|---|
| Reads the balance | yes | yes | yes | yes | yes | **yes** | **no** |
| Its added field is transmitted | no | no | no | **yes** | no | no | no |

- **Verdicts:**
  - **Accessible: REFUTED.** L1 behaves exactly as it does against 01, 02 and 04: it reads the
    balance (bridge `<output>`, transparent text), and its field is not sent. The L1 claim is
    withdrawn for Accessible.
  - **Pure: VERIFIED, for L1 only.** L1 cannot read the balance.
    - The field half is not a Visual advantage: 01, 02, 04 and Aegis DOM do not transmit it
      either.
- **Limitations:**
  - One L1 script, not a corpus.
  - No OCR of the canvas.
  - Main-world injection, Chromium only.
- **Context.** Resisting automation is not business security. The server validates every
  transfer, and Canvas protects nothing from someone who controls the browser.

### H-TAMPER (L2), informative

- **The advantage disappears at L2.** One passive adapter (hooks on `fetch` and XHR) read the
  balance on DOM, Accessible and Pure before any submit (from `DynamicState`). Its rewritten
  field was transmitted by all seven targets.
- **This is the monoculture effect the proposal predicted:** one adapter serves every Aegis
  app.
- **How the servers react:**
  - The Aegis gateway rejects the rewritten event (400, closed payload grammar), so the attack
    turns the user's transfer into a visible error.
  - The baselines accept it and ignore the field.
- **Business effect:** none anywhere.

### H-SEC-EQ

- **Verdict: VERIFIED.** It was given before Sprint 3 (`docs/sprints/sprint-3-prep-report.md`)
  and not repeated, as instructed.
- **Regression check:** after this sprint's gateway change (compression, ADR-005), the matrix
  still passes, 60/60.
- **New coverage:** a separate direct-request test for D-mini's authorized action
  (`tests/security/device-panel.test.mjs`) passes. It checks:
  - no session;
  - CSRF and Origin;
  - another user's token;
  - closed contract;
  - 10 concurrent requests with the same eventId, giving exactly 1 action in PostgreSQL;
  - a stale version;
  - the rule.

### H-MULTICONTEXT (smoke test, no verdict)

- **What ran:** secure-transfer and device-panel on one page, as two contexts of one runtime,
  in DOM, Visual and Pure.
- **No cross-effects:** a transfer in one context leaves the other unchanged (text, input
  values and canvas pixels, compared with focus and hover reset), and so does a selection.
- **Tokens:** every event carried a viewToken issued to its own view, never the other's.
- **Not covered:** random event sequences, unmount and heap snapshots. The CSRF token is per
  session by design.

### Conformance tests (not hypotheses)

- **IDLE:** 0 `requestAnimationFrame` calls and at most 1.2 ms of CPU in 10 s, in all seven
  targets. D-mini shows 0 frames in 3 s.
- **Spinner:** the Visual spinner draws only while an event is in flight: 49 frames in 800 ms,
  then 0.
- **Hover:** 0 requests in the three Aegis variants, in both apps.
- **No client JS in `examples/03-aegis`:** passes (conformance test). Manifests, SVG, CSS and
  HTML only.
- **Transport timeout:** a hung request ends in the network error after 15.1–15.3 s; the
  spinner stops and the retry charges once.
- **Runtime budget** (Brotli; experimental, not a gate):

  | Module | Size | Budget |
  |---|---|---|
  | core | 2.71 KiB | ≤ 3, within |
  | transport | 0.93 KiB | ≤ 0.5, **over** (it grew with the timeout) |
  | DOM renderer | 1.29 KiB | ≤ 1.5, within |
  | Canvas renderer | 4.36 KiB | ≤ 3, **over** |
  | semantic bridge | 0.77 KiB | ≤ 1.5, within |
  | extension grammars | 0.61 and 0.66 KiB | measured apart, as the proposal asks |
  | universal file | 13.07 KiB | — |

## 3. Proposed decision per asset

Following the table "Decisiones por activo" of the proposal (fixed before measuring). These are
proposals for the person who decides Gate 1.

| Asset | Hypotheses in Phase 0 | Phase 0 state | Proposal |
|---|---|---|---|
| **VSA protocol** | H-PROTO, H-DELTA-REL (H-MULTICLIENT in F2) | H-PROTO VERIFIED; **H-DELTA-REL REFUTED** | The table says "if refuted, the core is redesigned". The agnostic contract held. What failed is the **cost of the envelope on the wire**: headers, token on both legs, echoed ops. **Proposal:** keep VSA's contract, redesign the wire envelope in Phase 1, and re-measure H-DELTA-REL against a newly frozen threshold. The collection/parameter gap found in D-mini belongs to the same core revision |
| **Universal runtime and federation** | H-RUNTIME-SHARING, H-MULTICONTEXT (smoke) | VERIFIED; smoke passed | Continue to Phase 1 (full H-MULTICONTEXT) |
| **DOM renderer (Aegis DOM)** | H-AMORTIZATION in B and C (F1) | A: NOT VERIFIED (no break-even against HTMX; higher per-update cost) | Decided in Phase 1 by B and C. **Warning:** the per-update cost that sank A will also weigh on B and C unless the envelope changes. If B and C do not amortize, the table keeps it "only as a measurement reference" |
| **Canvas renderer (Aegis Visual)** | H-CANVAS-A11Y per profile, H-TAMPER L1 (H-HTML-IN-CANVAS F1) | Accessible: a11y REFUTED (F1) and L1 REFUTED; Pure: a11y PARTIALLY VERIFIED, L1 VERIFIED | Per the table: **limit Visual to the Pure profile** for now. Accessible may be reconsidered only after F1 is fixed and a screen-reader session with people passes. Pure needs keyboard focus on painted actions before it suits D-mini-like apps |
| **Template stamping and atlas** | H-AMORTIZATION | NOT VERIFIED (A) | The table suggests trying a vector atlas or direct rendering. **But the measured excess per update is not in the template**, which is cached and sent once; it is in the event envelope. Changing the atlas would not fix it. Proposal: keep stamping and re-evaluate after the envelope change |
| **Compiler** | (H-EXPOSURE, H-VISUAL-CONSISTENCY: F1) | not evaluated in Phase 0 | Phase 1, as planned |
| **Visual Gateway** | H-SEC-EQ (H-SCALE F1) | VERIFIED | Continue; H-SCALE in Phase 1 |

## 4. Secondary series and informative builds

### Secondary series: slow 4G + CPU ×4

Lighthouse "slow 4G" (150 ms RTT, 1.6 Mbps down, 750 kbps up) plus CPU ×4, both through CDP.
5 runs + warm-up, commit `f623bfc`, 37.1 min. Scenario A, p50 in ms:

| Metric | 01 | 02 | 03 DOM | 03 Visual | 03 Pure | 04 | 05 |
|---|---|---|---|---|---|---|---|
| Cold FCP | 968 | 412 | 700 | 684 | 684 | 440 | **424** |
| Cold FVP | 1,127 | 372 | 657 | 814 | 815 | 559 | **357** |
| Cold interactive | 1,158 | 954 | 660 | 816 | 818 | **401** | 446 |
| Warm FVP | 538 | **187** | 335 | 337 | 341 | 507 | 323 |
| Interaction → result (valid transfer) | 194 | 194 | 195 | 195 | 192 | 193 | 212 |
| INP | 16 | 16 | 16 | 32 | 24 | 16 | 16 |

- **Bytes:** identical to the local series. Aegis's B(n) curves match byte for byte. HTMX's
  differ by a few bytes of Brotli output. The crossing against HTMX is at the same point (warm,
  n = 6). No byte verdict changes.
- **Ranking, cold FVP:** Aegis (657–815 ms) is behind HTMX, Astro and Vanilla, and well ahead
  of the SPA (1,127).
- **Ranking, cold interactive:** Aegis DOM (660 ms) is ahead of both React versions (954 and
  1,158) and behind 04 and 05.
- **Warm:** Aegis is level with HTMX and behind Astro.
- **Action latency:** every implementation answers in about one round trip (192–212 ms).
  - The invalid amount is the exception: 01, 02 and 04 reject it in the client (12–13 ms).
  - Aegis and HTMX ask the server (179–195 ms).
  - That is an architectural difference, not a defect: Aegis has no client-side business
    validation by design.
- **D-mini under 4G:** cold FVP 660 (DOM), 832 (Visual) and 823 ms (Pure); warm 339–344 ms;
  2,636 B per selection, as in the local series.
- **Informative builds:** the DOM-only build brings Aegis DOM's cold FVP to 621 ms (from 657),
  with 4.7 KiB less on the wire. The Canvas-only build does not change Visual's FVP measurably
  (798 against 814 ms, inside the p50–p95 spread).

### Informative: DOM-only and Canvas-only runtime builds (local; not used for any verdict)

| Build | File size (Brotli) | Scenario A cold load | Cold FVP | D-mini cold load |
|---|---|---|---|---|
| universal (official) | 13.07 KiB | 25.0 (DOM) / 26.8 (Visual) KiB | 53 / 69 ms | 27.3 / 29.1 KiB |
| DOM only | 8.37 KiB | 20.3 KiB (DOM) | 52 ms | 22.7 KiB |
| Canvas only | 11.93 KiB | 25.7 KiB (Visual and Pure) | 69–70 ms | 28.0 KiB |

- The DOM-only build saves 4.7 KiB per cold load and does not change FVP measurably.
- The Canvas-only build saves 1.1 KiB.
- Warm loads and bytes per update are identical: the runtime is cached and is not part of an
  update.

## 5. Is any global NO-GO condition getting close?

The proposal stops the project if, **at the end of Phase 2**, all three of these hold:

1. **H-PROTO is refuted, or both H-RUNTIME-SHARING and H-EXPOSURE are refuted.**
   - **Not close.** H-PROTO and H-RUNTIME-SHARING are VERIFIED.
2. **No asset meets its criterion in any of scenarios A–D.**
   - **Not close.** VSA (H-PROTO), the universal runtime, the Visual Gateway and Visual Pure
     (L1, partly a11y) meet theirs in A or D-mini.
3. **There is no advantage in any predeclared dimension:** amortized bytes, verifiable
   exposure, supply chain, multiclient.
   - **One dimension is moving towards it: amortized bytes.** In A, Aegis does not amortize
     against HTMX, and its per-update cost is the highest measured. If B and C (Phase 1) do not
     reverse this, the bytes dimension is lost.
   - **Supply chain** shows a measured advantage: ASEF 0 for both apps, one audited executable
     for the whole portfolio.
   - **Verifiable exposure** (H-EXPOSURE) and **multiclient** have not been measured yet.

So no condition is met. Condition 3 depends more than planned on supply chain, exposure and
multiclient, because bytes are weak.

## 6. Criterios cuestionados

Objections to the frozen criteria. They are written here, not in `docs/criteria.md`, and **no
verdict above was changed because of them**.

1. **H-AMORTIZATION assumes the direction of the curves.** The criterion says "no break-even
   with ≤ 20 updates → NOT VERIFIED".
   - In the warm series the curves do cross (n = 6), but in the opposite direction: Aegis starts
     cheaper and ends more expensive.
   - A literal reading could call n = 6 a "break-even point". The verdict uses the proposal's
     own model instead: with f̄ ≤ d̄ there is no break-even point.
   - A future criterion should state the direction explicitly.
2. **H-AMORTIZATION in D-mini has no comparison.** The criterion asks for break-even "in A or
   D-mini" against HTMX. The proposal itself defers D-mini baselines to Phase 1. So the D-mini
   half of the criterion cannot be evaluated in Phase 0.
3. **H-DELTA-ABS: "a balance change" against "the delta array".** A transfer's delta also
   clears the inputs and carries the confirmation text. The criterion measures the array (340
   B); the balance operation alone is 81 B. Both are ≥ 50 B, so the objection does not change
   the verdict, but the criterion mixes two quantities.
4. **H-DELTA-REL decides on transferred size,** so a different compression threshold changes
   the verdict.
   - Aegis is 24 % larger compressed and 20 % smaller uncompressed. Both sides used the same
     rule (≥ 1 KiB, ADR-005).
   - The criterion does not say which compression policy applies; this report used the
     baselines' existing one.
5. **H-CANVAS-A11Y requires a screen reader session** that an automated sprint cannot run. The
   Accessible profile can therefore never be VERIFIED inside such a sprint, only refuted or left
   open.
6. **H-TAMPER (L1) names "Aegis Visual" without a profile,** while the results split cleanly:
   Accessible and Pure behave differently. The verdict is given per profile.

## 7. What I would change in Phase 1

Each item comes from a Phase 0 finding. None was applied in Phase 0.

1. **The wire envelope** (H-DELTA-REL, H-AMORTIZATION). Measure alternatives before B and C:
   - security headers only on documents, not on every JSON response (176 B more than HTMX per
     response);
   - a shorter viewToken, or not sending it on both legs;
   - no echo of cleared inputs in the delta.

   Freeze the new thresholds first, then measure.
2. **VSA collections and event parameters.**
   - D-mini needed 30 action zones and 31 events. B and C (20–100 components, inventories) will
     not fit that model.
   - Proposal: a keyed collection zone, and events with a typed, bounded key parameter, both
     inside the closed grammar.
3. **Fix F1** (`forced-color-adjust: none` on the semantic bridge), then run the
   screen-reader sessions with people (scripts in `docs/phase0-a11y.md`). Without that,
   Accessible cannot be re-evaluated.
4. **Fix F6:** a new event must not repaint the last server-side confirmation. Then re-measure
   the Aegis latencies that F6 invalidated in Phase 0.
5. **Pure: keyboard focus on painted actions.** D-mini cannot be operated from the keyboard in
   Pure today. This needs roving focus on the canvas with a painted focus ring.
6. **Baselines for D-mini** (at least HTMX), so H-AMORTIZATION can be evaluated where the
   proposal expects Aegis to do better.
7. **Load path.** Aegis paints last locally. Measure the cost of each step of the boot chain
   (document → runtime → manifest + state), and consider inlining the first state into the
   boot page. Inlining state would conflict with the "public resources carry no user data"
   rule, so it is a design decision, not a tweak.
8. **Measurement resolution.** Latencies are only resolved to the frame (16.7 ms). Phase 1
   should use presentation timestamps where Chromium exposes them, and add a slower CPU profile
   to the main series.
9. **H-MULTICONTEXT in full:** the property test, unmount with heap snapshots, and a decision on
   per-context CSRF.
