# Sprint 3 (Phase 0) — Report: shared runtime, measurement and the Gate 1 report

Date: 2026-11-29. Scope: the Sprint 3 brief, tasks 1–8, plus the answers to the pre-Sprint 3
report. The analysis for Gate 1 is in `docs/phase0-report.md`; this file covers what was done.

Read at the start:
- `CLAUDE.md`;
- `docs/proposal-v0.2.1.md`;
- `docs/criteria.md` (frozen; untouched);
- `docs/known-differences.md`;
- the Sprint 1, Sprint 2 and pre-Sprint 3 reports.

## Commits

| Commit | Message | What |
|---|---|---|
| `3244a70` | Ajustes pre-Sprint 3: extensiones, logo, spinner, builds | The pre-Sprint 3 changes, committed before any measurement, as asked |
| `163326a` | Timeout de transporte | Configurable transport timeout (default 15 s), plus E2E |
| `f623bfc` | Sprint 3: … (antes de medir) | **The code every Phase 0 measurement was taken on** |
| this commit | Sprint 3 | Results, documents and reports. No change to `packages/` or the apps since `f623bfc`; adds the a11y suite (run on `f623bfc` while untracked) and a note in the summary script |

`f623bfc` is an extra commit, not requested. It exists so that every measurement can record
the commit it ran on ("Todas las mediciones registran el hash del commit"). Measuring on an
uncommitted tree would have made the hash meaningless.

## Transport timeout

- **Behavior:**
  - `createHttpTransport(gateway, { timeoutMs })`, with a default of 15,000 ms;
  - per context via `ContextSpec.timeoutMs`, the boot attribute `data-aegis-timeout-ms` and the
    host config `transportTimeoutMs`;
  - a timeout is a `network` error: the view shows the network message, the busy state ends,
    the spinner stops, and the eventId is kept, so the retry is idempotent;
  - the context's own abort (unmount) is not turned into a network error.
- **Tests:**
  - unit: a hung fetch past 40 ms gives a network error with the message `timeout`, and an
    unmount still aborts;
  - E2E in DOM, Visual and Pure: an event that never gets an answer leads to the network error
    after 15,038, 15,263 and 15,199 ms. After it there are 0 frames in 1.5 s, `aria-busy`
    becomes `false`, the retry charges exactly once, and the hung request charged nothing.

## Summary by task

| Task | State |
|---|---|
| 1. `examples/03-aegis/device-panel` (D-mini) | Done: 30 devices, server-side selection, one authorized action in PostgreSQL. Exactly the same runtime file. DOM, Visual Accessible and Visual Pure. No client JS |
| 2. H-RUNTIME-SHARING | Done: E2E checks the served hash and executable inventory per app; the conformance rebuild test now includes D-mini → **VERIFIED** |
| 3. H-MULTICONTEXT smoke | Done: both views as two contexts on `/<variant>/multi`, in three variants → passes (no verdict) |
| 4. Bench | Done: `examples/bench/phase0.mjs` (all implementations, all Phase 0 metrics) and `phase0-summary.mjs`. `.bench-v1` untouched |
| 5. Measurement | Done: local and 4G series, 5 runs + warm-up, on commit `f623bfc`. Results in `examples/bench/results/phase0/` |
| 6. H-TAMPER | Done: L1 and L2 against the seven targets, 3 repetitions per cell (`docs/phase0-tamper.md`) |
| 7. `docs/phase0-a11y.md` | Done: an automated checklist per implementation and profile, plus step-by-step human scripts for what is NOT TESTED |
| 8. `docs/phase0-report.md` | Done: comparison, verdict per hypothesis, decision per asset, NO-GO, criticisms of the criteria, Phase 1 |

Verdicts: H-PROTO VERIFIED; H-RUNTIME-SHARING VERIFIED; H-AMORTIZATION NOT VERIFIED for Phase 0
(A; D-mini NOT MEASURED); H-DELTA-ABS REFUTED; H-DELTA-REL REFUTED; H-CANVAS-A11Y Accessible
REFUTED (Phase 0 state) / Pure PARTIALLY VERIFIED; H-TAMPER L1 Accessible REFUTED / Pure VERIFIED;
H-SEC-EQ VERIFIED (not repeated). Details and limits: `docs/phase0-report.md`.

## What was built

### D-mini (`examples/03-aegis`, ADR-005)

- **App files:**
  - `manifests/device-panel.json`;
  - `templates/device-panel.svg`;
  - `styles/devices.css`;
  - `pages/device-panel.html` and `pages/multi.html`;
  - config entries.

  It is still data only; a conformance test now also allows `.css` and checks it.
- **Backend:**
  - `examples/shared/server/devices.mjs`: the rules and PostgreSQL. One transaction per
    command: idempotency, row lock, stateVersion, effect and log;
  - `shared/server/vsa/device-panel-view.mjs`: the VSA mapping;
  - `bindings.mjs`: the third view.

  01, 02, 04 and 05 are untouched.
- **The rule:** restart only the selected device, and only if it is offline or degraded.
- **The VSA gap:** without collection zones or event parameters, each device is an `action`
  zone with its own event (31 events, 36 zones). It is reported as a Phase 1 issue.
- **The manifest** was generated once by a script outside the repository: 30 repetitive zones
  and slots. The committed JSON is the artifact.

### Host, gateway, runtime

- **`aegis-host`:**
  - pages with `contexts` (several views as separate contexts);
  - per-view `styles`;
  - `transportTimeoutMs`.
- **Gateway:** dynamic JSON is compressed with exactly the shared server's rule (200, ≥ 1 KiB,
  Brotli 4 / gzip 6), for fairness (ADR-005). This was done before the first measurement.
- **Runtime:**
  - **Bridge fix:** the semantic bridge's nodes are now invisible from creation. Before, their
    text could be painted visibly for a frame while the SVG template decoded. Found while
    building the FVP detector.
  - **Button labels:** Canvas button labels get 8 units of inner padding.

### Bench (`examples/bench/phase0.mjs`)

- **Driver:** Playwright Chromium, with a CDP session per page for exact wire bytes per request.
  Response headers come from `headersText`; request headers are serialized from what Chrome
  reports; bodies are encoded and decoded.
- **Servers:** one server process and PostgreSQL schema per target, artificial latencies 0, and
  login over HTTP, so "cold" starts with an empty cache.
- **Scenarios:**
  - cold and warm load;
  - the typical session: load, 5 hovers, 2 fields, valid, invalid, duplicate;
  - the intensive session: 20 updates, giving the B(n) curve cold and warm;
  - HAR of a valid transfer, with negotiated and identity encoding;
  - the executable inventory for ASEF.
- **Metrics:**
  - TTFB, FCP and **FVP** (start of the first frame showing the content, from DOM mutations and
    canvas `fillText`; DOM text counts only if visible);
  - LCP;
  - **interactive**, as each architecture defines it (React's own metric, DOMContentLoaded for
    04 and 05, the runtime's `mounted` mark for Aegis);
  - paint, FVP and interactive measured from TTFB;
  - requests;
  - application payload against HTTP overhead;
  - INP (Event Timing);
  - latency from the input's own timestamp to the result's frame.
- **Harness problems found and fixed before the official run** (smoke runs only, discarded):
  - **FVP:** in Visual Accessible it counted the bridge's transparent text. It now checks that
    the element holding the text is visible.
  - **Latency:** measured from before Playwright's double click, it gave about 250 ms on every
    DOM form, a Playwright artifact. It is now measured from the input event's timestamp.
  - **The `__Host-` session cookie** cannot be set with Playwright's `addCookies` over http;
    it is set through CDP, like the old bench.

### H-TAMPER and accessibility suites

Both were built by delegated agents. I re-checked their results against the recorded JSON.

- **H-TAMPER:**
  - built in `tests/tamper/` and run with `npm run test:tamper`;
  - **re-run on `f623bfc`**: 43/43 passed, with every cell identical to the development run.
- **Accessibility:**
  - built in `tests/a11y/` and run with `npm run test:a11y`;
  - its recorded run (`mx1vokvr`, 56/56) was on `f623bfc`;
  - **the agent's first summary contradicted its own data** (it reported every item as PASS).
    The doc and this report follow `a11y.json`. **I re-ran the suite** on `f623bfc` after the benchmark (run `mx1xuomb`, 56/56), and every status was identical.

## Tests run (real results)

| Command | Result |
|---|---|
| `npm run build && npm test` (root), on the content of `f623bfc` | **exit 0** |
| `test:unit` | **35/35** (runtime 18, including the timeout and extension tests; fixtures: core 24 valid / 55 invalid; `render.dom@1` 1/5; `render.canvas@1` 2/7) |
| `test:conformance` | **4/4**: no client JS in 03 (now also CSS and SVG well-formedness); no renderer branch in the gateway; the protocol core knows no renderer field; the runtime hash (+2 builds) is independent of the apps, with D-mini present |
| `test:security` | **61/61**: the matrix, 60/60 (regression only, no new verdict), plus the D-mini direct-request test |
| `test:e2e` | **62/62**: Scenario A 55 (including the 15 s transport timeout in 3 variants and the spinner) and Phase 0 apps 7 (H-RUNTIME-SHARING, D-mini ×3, H-MULTICONTEXT ×3) |
| `npm run test:tamper` (on `f623bfc`) | **43/43** |
| `npm run test:a11y` (on `f623bfc`, after the bench) | **56/56**. The checklist findings are in `a11y.json`; a failing item is a finding, not a test failure |
| `npm run lint` | clean (Biome + `lint-rules: 5 rules`; Biome prints a deprecation notice about its own config) |
| `examples`: `node --test tests/` (after the bench) | **24/24** |

## Measurements

- **Series:** local 20.5 min and 4G (150 ms RTT, 1.6 Mbps, CPU ×4) 37.1 min, both on commit `f623bfc`. 16 targets each: 10 official and 6 informative (DOM-only and Canvas-only builds).
- **Tree state:** at measurement it differed from `f623bfc` only in documents and result files
  (`examples/bench/results/phase0/tree-at-measurement.txt`).
- **Results:** every number is in `examples/bench/results/phase0/`. The tables are in
  `phase0-summary.md` and the analysis in `docs/phase0-report.md`.

## Pending

- **F1 (semantic bridge under forced colors):** it causes the Accessible a11y refutation. The
  candidate fix is one line, and it was deliberately **not** applied after measuring. Applying it
  is a decision for the next phase.
- **F6 (found by analysing the measurements):** in Scenario A, Aegis repaints the previous
  confirmation while a new event is in flight.
  - It invalidates the Aegis Scenario A duplicate and repeated-update latencies, which the report
    and the summary mark as invalid.
  - It is not fixed: the measurements describe the measured code.
- **Measurement problems found after the official run, and their effect on verdicts:**
  - F6 only affects latencies that no verdict uses.
  - Every byte metric and every load metric is unaffected.
- **NOT TESTED, with human scripts in `docs/phase0-a11y.md`:**
  - screen readers;
  - physical touch;
  - real Windows contrast themes;
  - password-manager autofill.
- **D-mini baselines:** needed for the D-mini half of H-AMORTIZATION.
- **Runtime budget:** transport (0.93 KiB) and Canvas (4.36 KiB) are over it. Optimizing it was
  out of scope.

## Risks

- **Bytes:** the dimension is weak (see the NO-GO section of the report). B and C will not fix
  it unless the wire envelope changes.
- **Single-machine series:** timings are frame-quantized, and local differences below one frame
  (16.7 ms) are noise.
- **The D-mini model does not scale to real inventories** without a VSA revision.
- **The working tree had untracked files during several runs.** Every run recorded `dirty`
  honestly. None of those files were code used by the run.

## Files

- **New:**
  - `examples/03-aegis/{manifests/device-panel.json,templates/device-panel.svg,styles/devices.css,pages/device-panel.html,pages/multi.html}`;
  - `examples/shared/server/devices.mjs`;
  - `examples/shared/server/vsa/device-panel-view.mjs`;
  - `examples/bench/{phase0.mjs,phase0-summary.mjs,results/phase0/**}`;
  - `tests/e2e/phase0-apps.spec.mjs`;
  - `tests/security/device-panel.test.mjs`;
  - `tests/tamper/**`, `tests/a11y/**`;
  - `docs/adr/ADR-005-device-panel-and-dynamic-compression.md`;
  - `docs/{phase0-report,phase0-tamper,phase0-a11y}.md`;
  - this report.
- **Modified:**
  - `packages/gateway/src/{host,support,cli}.ts`;
  - `packages/runtime/src/{transport/http.ts,core/types.ts,core/runtime.ts,boot-start.ts,renderers/visual/{index,bridge}.ts}`;
  - `packages/runtime/test/runtime-units.test.ts`;
  - `examples/03-aegis/aegis.config.json`;
  - `examples/shared/server/vsa/bindings.mjs`;
  - `examples/package.json`, `package.json`;
  - `tests/conformance/structure.test.mjs`;
  - `tests/e2e/scenario-a.spec.mjs`;
  - `docs/known-differences.md` (D5).
- **Untouched:**
  - `docs/criteria.md`;
  - `docs/proposal-v0.2.1.md`;
  - `examples/.bench-v1/`.

Stopping here, as `CLAUDE.md` requires. Gate 1 is decided by a person with
`docs/phase0-report.md`.
