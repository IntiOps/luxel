# Sprint 2 (Phase 0) — Report: runtime, DOM renderer and Canvas renderer

Date: 2026-11-29. Scope: the Sprint 2 brief.

Out of scope, and not started:
- App D-mini;
- formal measurement;
- the compiler;
- HTML-in-Canvas;
- dashboard and transactions in Aegis.

Read at the start of the session:
- `CLAUDE.md`;
- `docs/criteria.md`, which now holds the table you wrote; its freeze date and commit are still
  the placeholders "YYYY-MM-DD" and "(hash del commit)";
- `docs/sprints/sprint-1-inventory.md` and `docs/sprints/sprint-1-report.md`;
- `docs/proposal-v0.2.1.md`, which appeared during this session.

## 0. Open security findings, fixed first

The Sprint 1 report left one: **the baselines had no CSP.** Now every implementation sends one
(ADR-003):

| Implementation | CSP | Trusted Types | Violations (browser) |
|---|---|---|---|
| 01-react-spa | header, `script-src 'self'`, `style-src 'self'` | yes | 0 |
| 02-react-astro | Astro's `<meta>` with hashes, plus a header with `frame-ancestors` | yes | 0 |
| 04-vanilla | header, like 01 | yes | 0 |
| 05-htmx | header, like 01 | **no**: htmx swaps HTML strings, an architectural limit | 0 |
| 03-aegis | single runtime hash, Trusted Types `'none'` (decision 13) | yes | 0 |

Checked on 15 pages of the baselines (one manual script) and in the E2E suite (all 7 targets).

Supporting changes:
- the category bars are drawn as SVG instead of `style=""`;
- htmx no longer injects its indicator `<style>`;
- 05 gains `network-errors.js`, so it reports a network error like everyone else.

## Summary by task

| Task | State |
|---|---|
| 1. Runtime core | Done: `createRuntime / mount / unmount / dispose`, no globals; contexts; validation; deltas; separate transport; negotiation with fallback |
| 2. DOM renderer | Done: only `createElement` / `textContent`; native labels, focus and keyboard |
| 3. Canvas renderer | Done: two layers, DPR, coordinates, hit testing, dirty rectangles, resize, release; `fillText` stamping; native inputs; Accessible (bridge) and Pure |
| 4. Runtime build | Done: one hashed file, Brotli size per module |
| 5. `examples/03-aegis` | Done: login and Transferencia Segura in `/dom`, `/visual` and `/visual-pure` |
| 6. Tests | Done: unit tests plus Playwright E2E for 01–05 |

## What was built

### Protocol 0.2.0

These changes are needed to project without app code. Every one of them is part of the closed
grammar (VSA-0001 §11):
- `input.inputType: secret`, `autocomplete`, `placeholder`;
- `action.statusZone` and `busyLabel`;
- `fallbacks`;
- `messages`, so the runtime has no copy text of its own;
- `presentation.dom` (a closed layout tree) and `presentation.visual` (an SVG template plus
  slots);
- `EventResponse.navigate` (a viewId).

The runtime core passes `presentation` to the renderer without reading it (decision 6). The
fixtures went from 20 valid / 42 invalid to **23 valid / 56 invalid**, all passing.

### `packages/runtime`

- **Core:**
  - `createRuntime()` keeps its contexts in a closure. A test checks that `globalThis` doesn't
    grow.
  - `Context` holds, per view:
    - its lifecycle (`created → loading → mounted | failed → unmounted`);
    - its presentation state: typed values, the in-flight event, local messages;
    - its event namespace (`aegis:<contextId>:<name>`);
    - its gateway binding, its own tokens (viewToken and CSRF, dropped on `unmount`) and its
      granted capabilities.
- **Deltas** (`ViewState`):
  - a delta is applied only on top of its own `fromVersion`;
  - a duplicate or older replay is ignored;
  - a gap, an unknown zone or another view triggers a full sync.
- **Events:**
  - one `eventId` per intent, reused after a network error if the payload is unchanged, and new
    if the user edits it;
  - `RATE_LIMITED` keeps the id;
  - `refresh` / `full-sync` are handled as VSA-0001 §7 describes.
- **Transport** (`transport/http.ts`, a separate module): every response is validated with
  `@aegis/protocol`, and the CSRF token is read from `X-Aegis-CSRF`.
- **Negotiation:** zones and renderers are declared as capabilities. A missing required one
  doesn't mount, and the manifest's `fallbacks` are applied (`render.canvas → render.dom`).
- **DOM renderer:**
  - it takes structure and classes from `presentation.dom`;
  - it writes `input.value` only when the server changes it.
- **Canvas renderer** (Aegis Visual):
  - two canvases: the base one (template plus stamped text) and the interaction one (button,
    hover, focus ring);
  - DPR and layout → CSS → device coordinates;
  - hit testing for Pure;
  - merged dirty rectangles snapped to the device pixel;
  - `ResizeObserver`, DPR re-armed through `matchMedia`, light/dark theme from `--aegis-*`,
    system colors under `forced-colors`;
  - `unmount` releases the observers, the template and both backing stores;
  - native `<input>` elements over the slots: IME (`isComposing` respected), paste, delete,
    `inputmode=decimal`, never rewritten per keystroke;
  - `requestAnimationFrame` only when there is something to paint (a single, marked call site;
    lint enforces it).
- **Semantic bridge** (Accessible profile, separate module): native elements over the slots
  (heading, `output`, `aria-live` regions, real focusable buttons) with transparent text.
  **Pure** mounts without it, and its DOM holds no business text.

### Runtime build (`packages/runtime/build.mjs`)

Output: `aegis-runtime.062330308cc9.js`, integrity `sha256-BiMwMIzJKCJSITPMlGOH/v+DVVeNUrU8S/3E2C8i55M=`.

| | raw | Brotli | Budget (criteria.md, experimental) |
|---|---|---|---|
| **Single file** | 38.54 KiB | **12.24 KiB** (gzip 13.65) | — |
| core | 8.38 | 2.70 | ≤ 3 → **within** |
| transport | 1.80 | 0.76 | ≤ 0.5 → **over** |
| renderer DOM | 3.09 | 1.18 | ≤ 1.5 → **within** |
| renderer Canvas | 12.19 | 4.15 | ≤ 3 → **over** |
| semantic bridge | 2.04 | 0.83 | ≤ 1.5 → **within** |
| protocol (validators) | 11.33 | 4.13 | no line in the budget |

Each module is measured bundled on its own, with the others marked external. Going over the
budget doesn't block a gate (proposal: "if the cause is security, accessibility or
correctness").
- **Canvas:** most of its size comes from DPR/theme/forced-colors handling, dirty rectangles and
  native inputs.
- **Transport:** it validates every response.

These are explanations, not measurements of each cause.

### `examples/03-aegis`

- **Contents (all data):**
  - `manifests/{login,secure-transfer}.json`, by hand: each one feeds both DOM and Visual;
  - `templates/*.svg`;
  - `pages/*.html`, three placeholders each;
  - `aegis.config.json`;
  - `package.json`.
- **Served by `aegis-host`** (`@aegis/gateway`):
  - it validates the manifests at startup;
  - it serves runtime, manifests, SVG and CSS under their hash with `Cache-Control: immutable`;
  - it fills the boot pages with `<script integrity>` and the CSP;
  - it delegates sessions and views to `examples/shared/server/vsa/bindings.mjs`, the same
    session store and business service as 01–05.
- **Variants:** `/dom`, `/visual` (Accessible) and `/visual-pure`, each with `login` and
  `secure-transfer`.
- **In the workspace:** `examples/` (`file:` dependencies on `packages/`). 01 and 02 still pass
  their 24 tests, and the bench measures them.

## Acceptance criteria

| Criterion | Result | Evidence |
|---|---|---|
| Scenario A works the same in 01, 02, 03 (×3), 04 and 05 | **Met** | E2E: the same 6 cases in all 7 targets, 0 failures (valid, invalid ×2, duplicate, network error + retry, lost response + retry without a double charge). Charges counted in PostgreSQL |
| 0 network requests on hover in 03 | **Met** | E2E: 0 requests in dom, visual and visual-pure |
| IDLE conformance | **Met** | E2E, 10 s with no changes: **0 rAF calls** in all 7; CPU (CDP `TaskDuration`): 03-dom 0.9 ms, visual 0.8 ms, visual-pure 0.6 ms (≤ 0.01 %). Asserted threshold: < 100 ms |
| CSP with Trusted Types, no violations | **Met** | E2E: the header on 03 has `require-trusted-types-for 'script'`, `trusted-types 'none'` and `script-src 'sha256-…'`; 0 `securitypolicyviolation` events in the 7 targets |
| The gateway has no per-renderer branch | **Met** | `tests/conformance`: no renderer term in `gateway.ts`, `support.ts` or `view-token.ts`, and no renderer literal in `host.ts`. E2E: the request and response of `/_aegis/event` have **identical shapes** in DOM, Visual and Pure |
| A test checks that 03 has no client JS | **Met** | `tests/conformance`: only `.json/.svg/.html`; no `<script>`, `on*` or `javascript:` in HTML/SVG; no `foreignObject` or external references in SVG |

## Tests run (real results)

| Command | Result |
|---|---|
| `npm run db:up && npm run build && npm test` (root) | **exit 0** |
| `test:unit` | **31/31**: protocol 7, gateway 6, runtime 16, fixtures 2 (23 valid accepted, 56 invalid rejected) |
| `test:conformance` | **3/3**: no client JS in 03; no renderer branches; runtime hash independent of the app |
| `test:security` (matrix, now on protocol 0.2.0) | **60/60** |
| `test:e2e` (Playwright 1.65.1, Chromium 159, headless) | **50/50** |
| `npm run lint` | Biome clean + `lint-rules: 5 rules, no problems` |
| `examples`: `node --test tests/` | **24/24** |

What the runtime unit tests cover:
- validation and the transport (fake `fetch`, invalid responses, network);
- deltas (in order, duplicate, older replay, gap, unknown zone);
- negotiation (fallback, missing required, `supports`);
- context transitions (busy, double submit, network error keeps the `eventId`, edited payload
  gets a new one, `STATE_CONFLICT` → refresh, delta from another version → resync, `unmount`
  drops the tokens);
- `createRuntime` (no globals, duplicate ids, `dispose`);
- geometry (scale and DPR, layout coordinates, hit testing, dirty rectangles, snap);
- `fillText` stamping (alignment, centering, wrapping, cut-off).

The runtime-independence test rebuilds the runtime from another working directory, with another
app present and app-looking variables set, and checks two things: the hash is identical to the
shipped one, and the bundle contains no app text. The first run failed because the bundle
contained `transfer.submit`, from an example in a protocol error message. I replaced it with
`form.submit`.

**Evidence of the same look** (manual script, not part of `npm test`): the normalized DOM tree
(tags, classes, texts) of `/dom/secure-transfer` in 03 is **identical** to 01's.

## H-PROTO evidence (no verdict yet: a verdict needs the full measurement)

- One manifest per view feeds DOM and Visual, with the same events, inputs and states.
  Everything renderer-specific lives in `presentation.*`, which the core doesn't read.
- The fixtures don't depend on the renderer.
- The gateway has no renderer branch, both statically (test) and dynamically (identical traffic).
- No renderer required business data or an event contract of its own.

## Visual differences that remain (documented, not hidden)

- **Aegis DOM:** messages are plain text. 01 bolds the amounts (`<strong>`), and the protocol
  has no emphasis.
- **Aegis DOM login:** no brand mark (the colored square) next to "Banca Demo".
- **Aegis Visual:**
  - input labels are stamped at 14 px/500, while the balance label in the DOM uses 13 px muted;
  - the in-flight spinner is static: animating it would need a frame loop;
  - the inputs keep the browser's native rendering (caret, text).
- **05-htmx:** its button has two spans (idle/busy) that CSS toggles. As in Sprint 1, htmx writes
  the path to `sessionStorage` unconditionally.

## Measurements

The only measurements are the conformance figures above (IDLE, hover, sizes) and a sanity bench
of 01 and 02 (5 runs; `/`, `/transfer` and `/secure-transfer` all measured).

**Formal measurement: NOT MEASURED** (out of scope). That covers H-AMORTIZATION, H-DELTA-*,
TTFB/TTI per variant and the bench for 03, 04 and 05.

## Pending

- **`criteria.md`:** fill in the freeze date and commit. Today it says "YYYY-MM-DD", and `Aegis/`
  isn't a git repository yet, so there is no commit to point to.
- **App D-mini and H-RUNTIME-SHARING:** the runtime is already independent of the app (test), but
  the second app doesn't exist.
- **The bench:** add 03 (×3), 04 and 05, plus the Phase 0 metrics (First Visual Projection,
  bytes per session).
- **H-CANVAS-A11Y:** the checklist per profile (`docs/phase0-a11y.md`). The bridge exists, but
  there are **NOT TESTED** items:
  - screen reader (NVDA/VoiceOver);
  - 200 % zoom;
  - forced-colors on real hardware;
  - touch.
- **The runtime budget:** transport and Canvas are over it.

## Risks

- **Canvas with real assistive technology: NOT TESTED.** The accessible text is in the bridge,
  but how a screen reader announces it is still unverified.
- **External script hashes:** they rely on Chrome accepting a `script-src` hash for an external
  script with `integrity`. That holds in Chromium 159. In other engines it is NOT TESTED; the
  sprint is Chromium-only.
- **Public views:** login creates anonymous sessions (30 min, in memory). With heavy traffic the
  store hits its 50,000-session cap and evicts the oldest.
- **Mixed CSS ownership:** `styles.css` is shared, and it now carries the `--aegis-*` aliases.
  Changing the baselines' tokens can change Visual's palette.
- **Session reuse after login:** login rotates the session, and the `viewToken` of the previous
  login view dies with it. A double submit on login (blocked by the busy state) would get 401.

## Files

- **New, framework:**
  - `packages/runtime/{package.json,tsconfig.json,build.mjs}`;
  - `packages/runtime/src/{index.ts,boot.ts}`;
  - `packages/runtime/src/core/{types.ts,runtime.ts,context.ts,view-state.ts,capabilities.ts}`;
  - `packages/runtime/src/transport/http.ts`;
  - `packages/runtime/src/renderers/dom.ts`;
  - `packages/runtime/src/renderers/visual/{index.ts,geometry.ts,stamp.ts,bridge.ts}`;
  - `packages/runtime/test/runtime-units.test.ts`;
  - `packages/gateway/src/{host.ts,cli.ts}`;
  - `tests/conformance/structure.test.mjs`;
  - `tests/e2e/{playwright.config.mjs,scenario-a.spec.mjs}`;
  - `docs/adr/ADR-003-csp-and-aegis-host.md`, `docs/sprints/sprint-2-report.md`;
  - `specs/fixtures/valid/2[1-3]-*.json`, `specs/fixtures/invalid/4[3-9]-*.json` and `5[0-6]-*.json`.
- **Modified, framework:**
  - `packages/protocol/src/{messages,validate}.ts` (0.2.0);
  - `packages/gateway/src/{gateway,support,index}.ts`;
  - `packages/{protocol,gateway}/package.json`;
  - `package.json`, `tsconfig.json`, `scripts/lint-rules.mjs`;
  - `tests/security/{matrix.test.mjs,hosts/gateway-host.mjs}`;
  - `specs/VSA-0001-core.md`;
  - every fixture (0.2.0).
- **New, lab:**
  - `examples/03-aegis/**` (data only);
  - `examples/shared/server/vsa/{login-view,bindings}.mjs`;
  - `examples/05-htmx/src/network-errors.js`.
- **Modified, lab:**
  - `examples/shared/server/{server,session}.mjs`, `session.d.mts`;
  - `examples/shared/server/vsa/transfer-view.mjs`;
  - `examples/shared/app-template/src/{styles.css,components/charts.tsx}`;
  - `examples/02-react-astro/astro.config.ts`;
  - `examples/05-htmx/{server/routes.mjs,build.mjs}`;
  - `examples/package.json` (workspace 03).
- **Untouched:**
  - `docs/criteria.md` (written by you);
  - `docs/proposal-v0.2.1.md`;
  - `examples/.bench-v1/`.

Stopping here as `CLAUDE.md` requires. Sprint 3 waits for human approval.
