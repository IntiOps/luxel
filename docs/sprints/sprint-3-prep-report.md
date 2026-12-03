# Before Sprint 3 — Report: repository, Sprint 2 fixes, H-SEC-EQ

Date: 2026-11-29. Scope: the four steps of the pre-Sprint 3 instruction. **Sprint 3 itself has
not started:** its prompt was not included in the instruction.

Read at the start: `CLAUDE.md`, `docs/criteria.md` and `docs/sprints/sprint-2-report.md`.

## 1. Git repository and criteria freeze

Nothing was measured before this step was finished.

- `git init -b main` in `Aegis/`.
- **`.gitignore`:** it already excluded `.env` and `node_modules`. I added `test-results` and
  `playwright-report` (Playwright output). No `.env` exists. The only credential in the tree is
  the local-dev PostgreSQL default (`aegis_local_dev`), the same one `.env.example` and
  `docker-compose.yml` already carry.
- **Commit `7986fdf81f9416bfec4b8c58f7b8bda235f92c33` "Sprint 1 y 2":** the state at the end of
  Sprint 2, 233 files.
- **Commit `431e6aa` "Congelar criterios Fase 0":** `docs/criteria.md` gets the freeze date
  `2026-11-29` and the commit `7986fdf8…`. This is the file's only change; it has not been
  touched since.

Note: `.gitignore` excludes `examples/.bench-v1/` (historical results that are not modified).
So those results are **not versioned**. That was already the case before this step; I did not
change it.

## 2. Sprint 2 fixes, before any measurement

### 2.1 Renderer layouts out of the core (decision 6)

**It was not the case before.** In protocol 0.2.0:
- `StaticManifest` declared `presentation: { dom?: DomLayout; visual?: VisualLayout }`;
- the core validator (`validate.ts`) defined both grammars.

The runtime core did not read them, but the protocol core knew every field of both renderers.
I moved them; ADR-004 records the decision.

| | 0.2.0 | 0.3.0 |
|---|---|---|
| DOM layout | `presentation.dom` (core) | `extensions["render.dom@1"]`, grammar in `ext/render-dom.ts`, spec **VSA-0002** |
| Canvas layout | `presentation.visual` (core) | `extensions["render.canvas@1"]`, grammar in `ext/render-canvas.ts`, spec **VSA-0003** |
| What the core validates | both grammars, field by field | only that each extension belongs to a declared capability (same major), plus a generic check: plain text, no forbidden URL scheme, integers, no `null`, depth ≤ 12 |
| Who reads the layout | the renderer, after the core validated it | only the renderer, after validating it with **its own** grammar. If it fails: `supports() === false`, and the fallback applies |
| Semantic bridge | read `presentation.dom` to find headings | reads only `render.canvas@1` (`slot.heading`) |
| `aegis-host` | `validateStaticManifest` | core + `validateExtensions(KNOWN_EXTENSIONS)`: an unknown extension stops startup |

Evidence that the core no longer knows any renderer field (all automated):
- **New conformance test**, "the protocol core knows no renderer field (decision 6)". The
  protocol core files (`messages.ts`, `validate.ts`, `schema.ts`, `extension.ts`, `grammar.ts`,
  `version.ts`, `index.ts`) contain no `presentation`, `dom`, `canvas`, `visual`, `render.*`,
  `slot`, `template`, `DomNode` or `VisualLayout` outside comments, and none imports `ext/`.
  It passes.
- **The existing gateway test** ("no branch per renderer") still passes with the host
  validating extensions.
- **Unit test** "renderer extensions…":
  - a canvas payload that is valid for the core but has a remote template is rejected by
    Visual alone, and the context falls back to DOM;
  - an invalid DOM payload (`el: "iframe"`) is never projected;
  - each renderer ignores the other's extension.
- **Fixtures:**
  - the core has 24 valid and 55 invalid. Among them: an opaque extension the core accepts,
    and 9 extension cases it rejects (undeclared capability, key without a major, major
    mismatch, markup, float, `javascript:`, `null`, too deep, `__proto__`);
  - `render.dom@1` has 1 valid and 5 invalid;
  - `render.canvas@1` has 2 valid and 7 invalid;
  - every invalid extension fixture is rejected **by the extension grammar alone**.

**Protocol version:** **0.3.0**. Removing `presentation` breaks 0.2.x, and in 0.x a new minor
is a new protocol (VSA-0001 §6). Fixtures, manifests and tests all move to `0.3.0`.
`specs/VSA-0001-core.md` gains:
- §5.1, capability extensions;
- the 0.3.0 changelog;
- the 0.2.0 `presentation` text, kept as history.

### 2.2 Logo and label sizes (affect bytes and the visual comparison)

All are listed in `docs/known-differences.md` ("Resolved").

- **Logo, Aegis DOM:**
  - the same markup as 01: `span.brand > span.brand__mark + span` (zone `brand`);
  - an inline container, as 01's `<a>`. The old `<p>` added margins.
- **Logo, Aegis Visual:** a 24×24 mark in `templates/login.svg`, with radius 6 and the 135°
  accent→income gradient, in light and dark. The brand text moves to x = 66.
- **Label and text sizes, Aegis Visual:**
  - `render.canvas@1` gains `labelFont` and `labelColor` per slot;
  - the balance label is 13 px / 400 / muted, as `.balance__label`;
  - inputs and the login subtitle are 16 px (they were 15);
  - brand and balance are weight 650 (they were 600);
  - the grammar accepts weights 100–900 in steps of 50.
- **Found while comparing:** Visual ignored `input.placeholder` ("0.00" in Monto), a core field
  that Aegis DOM does apply. Fixed.
- **A bug I introduced and fixed in this work:**
  - the first version of the logo had a comment with `--` inside the SVG. That is malformed
    XML, so the image did not decode, and Visual silently painted **without a template** (no
    card, no fields). E2E did not catch it; the screenshots did;
  - fixed, and `tests/conformance` now rejects `--` inside SVG comments and requires a single
    `<svg>` root. I checked that the test fails against the broken version.

Byte impact (served form: the host's compact JSON, and Brotli 11 as the host compresses):

| Resource | raw before → after | Brotli before → after |
|---|---|---|
| manifest `login` | 2,925 → 3,182 B | 929 → 969 B |
| manifest `secure-transfer` | 2,651 → 2,886 B | 846 → 887 B |
| `login.svg` | 625 → 1,123 B | 242 → 414 B |
| `secure-transfer.svg` | 625 → 625 B | 248 → 248 B |

The manifests grow because of the extension keys, the two capabilities declared in `optional`,
and the new style fields.

Visual check: screenshots of 01, 03-dom and 03-visual, login and transfer, light and dark,
Chromium 159 at 900×760. They were taken with a one-off script that is not part of the suite.
- Aegis DOM's login now matches 01's, except for the hint (D1).
- Visual shows the logo and the label sizes of 01.
- What remains is in `docs/known-differences.md`: D1–D4.

### 2.3 Canvas spinner

- `requestAnimationFrame` only while an action is busy. Each frame repaints only the button
  (a dirty rectangle) and asks for the next one only if the action is still busy.
- 700 ms per turn, or 1.6 s with `prefers-reduced-motion`, as `.spinner`.
- The ring is drawn like the DOM's: one quarter open, with a 0.5 em gap, the pair centered.
- There is still a **single** `requestAnimationFrame` call site, marked; the lint rule allows
  only that one.
- **Measured (E2E):**
  - IDLE: **0 rAF calls** in 10 s in all 7 targets;
  - new test "spinner": **49 frames** in 800 ms with the event in flight, and **0 frames** in
    the 2 s after it settles (visual and visual-pure).

### 2.4 Text without bold

Documented as a known difference (D1 in `docs/known-differences.md`). It also covers the login
hint's `<code>` and `<br>`.

## 3. H-SEC-EQ: matrix re-run and verdict

Task 0 of Sprint 3 (CSP) was done in Sprint 2. The only step here was to run the matrix again,
**after** the fixes in step 2, with protocol 0.3.0.

| | |
|---|---|
| Command | `npm run test:security` (`tests/security/matrix.test.mjs`) |
| Result | **60/60 tests**; **175 attack checks** recorded in `tests/security/.results/matrix.json`, **0 failed** |
| Per implementation | 01-react-spa 33/33 · 02-react-astro 33/33 · 04-vanilla 32/32 · 05-htmx 33/33 · aegis-gateway 44/44 |
| Charges | Counted in PostgreSQL (`aegis_movements`) before and after each attack: 0 for every attack. Exactly 1 for each legitimate case: the replay original, and 20 concurrent requests with the same key |
| Leaks | No user data in any rejected response (pattern `Valeria`, `Mateo`, amounts, `balanceCents`, `"accounts"`) |

**H-SEC-EQ verdict: VERIFIED.**

The frozen criterion: "Se refuta si un ataque de la matriz tiene éxito contra cualquier
implementación". No attack succeeded against any implementation. All were rejected with the
expected status, with no leaked data and no charge counted in PostgreSQL.

Limits of the verdict (they do not change it):
- **What the matrix attacks for Aegis:** `tests/security/hosts/gateway-host.mjs`, which runs
  `@aegis/gateway` with the same bindings as `examples/03-aegis`, without a runtime. It does
  not attack the `aegis-host` process that also serves the boot pages and static assets. The
  criterion talks about "el gateway", so the scope matches.
- **The matrix itself:** it is the one from Sprint 1 (60 tests). VERIFIED means "rejects this
  matrix", not "secure" in general. There is no claim of OWASP conformance.
- **Baseline fixes:** the security fixes to the baselines (Sprint 2 CSP) are reported apart and
  do not count as an advantage for Aegis.

## 4. Measurement of DOM-only and Canvas-only builds (informative)

The **formal** measurement belongs to Sprint 3 and has not started: there is no prompt for it.
Here I only prepared what it needs, and recorded the sizes the build produces.

- `packages/runtime/build.mjs` produces three builds from the same sources:
  - `universal`: the **official build for verdicts**, the one that is served by default;
  - `dom`: DOM-only (`src/boot-dom.ts`);
  - `canvas`: Canvas-only, both profiles, with no DOM fallback (`src/boot-canvas.ts`).
- `aegis-host` serves another build only with `AEGIS_RUNTIME_BUILD=dom|canvas`, for informative
  measurements. Without it, it serves the universal build.
- The decision 7 test now also covers the two variants: each has the same hash when rebuilt
  from another app, and neither contains app strings.

| Build | File | raw | Brotli | gzip |
|---|---|---|---|---|
| **universal (official)** | `aegis-runtime.b9fb539e0887.js` | 40.46 KiB | **12.87 KiB** | 14.30 KiB |
| dom (informative) | `aegis-runtime-dom.2bfe3f51e953.js` | 24.95 KiB | 8.20 KiB | 9.14 KiB |
| canvas (informative) | `aegis-runtime-canvas.9090b9870c3c.js` | 36.39 KiB | 11.74 KiB | 13.07 KiB |

In Sprint 2 the universal build was 12.24 KiB Brotli. ADR-004 lists what it now carries; each
cause was not measured on its own.

Per module (each bundled on its own, neighbors external; Brotli; the budget is experimental):

| Module | raw | Brotli | Budget |
|---|---|---|---|
| core | 8.38 KiB | 2.70 KiB | ≤ 3 → within |
| transport | 1.80 KiB | 0.76 KiB | ≤ 0.5 → over |
| renderer DOM (without its grammar) | 3.31 KiB | 1.29 KiB | ≤ 1.5 → within |
| renderer Canvas (without its grammar) | 12.75 KiB | 4.36 KiB | ≤ 3 → over |
| semantic bridge | 1.86 KiB | 0.75 KiB | ≤ 1.5 → within |
| protocol core (validators) | 11.54 KiB | 4.13 KiB | no budget line |
| grammar `render.dom@1` | 1.06 KiB | 0.61 KiB | no budget line |
| grammar `render.canvas@1` | 1.24 KiB | 0.66 KiB | no budget line |

Load times, TTFB, First Visual Projection and bytes per session for the variants are **NOT
MEASURED**. They need the Sprint 3 bench.

## Tests run (real results)

Environment:
- macOS 27.3 (26C5047e), Apple M5 Max, 36 GiB;
- Node.js 26.13.1, Chromium 159.0.8154.6 (Playwright 1.65.1), PostgreSQL 17.12 (docker);
- working tree on commit `431e6aa` **plus the uncommitted changes of steps 2–4**. They have not
  been committed because the instruction only asked for the two commits of step 1.

| Command | Result |
|---|---|
| `npm run db:up && npm run build && npm test` (root) | **exit 0** |
| `test:unit` | **34/34**: protocol, gateway, runtime (including the new "renderer extensions" test), and fixtures: core 24 valid / 55 invalid, `render.dom@1` 1/5, `render.canvas@1` 2/7 |
| `test:conformance` | **4/4**: no client JS in 03, now with the malformed-SVG check; no renderer branch in the gateway; **the protocol core knows no renderer field (new)**; the runtime hash and both variants are independent of the app |
| `test:security` (matrix, protocol 0.3.0) | **60/60** (175 checks, 0 failed) |
| `test:e2e` (Playwright 1.65.1, Chromium 159, headless) | **52/52**: the 50 from Sprint 2 plus 2 spinner tests (visual and visual-pure) |
| `npm run lint` | exit 0: Biome (49 files, no fixes) + `lint-rules: 5 rules, no problems`. Biome prints a suggestion to run `biome migrate` on its config; it is informational and I did not change the config |
| `examples`: `node --test tests/` | **24/24** |

E2E observations (`tests/e2e/.results/observations.json`):
- IDLE over 10 s: 0 rAF calls in all 7 targets. CPU: 03-dom 1.0 ms, visual 0.7 ms, visual-pure
  0.7 ms.
- Hover: 0 requests in the 3 Aegis variants.
- Spinner: 49 frames in flight, 0 after it settles.

## Pending

- **The Sprint 3 prompt:** the instruction ended with "continúa con el prompt del Sprint 3:"
  without the prompt. Sprint 3 has not started.
- **Commit steps 2–4** before measuring, so the formal measurement can record a clean commit
  (the criteria require the repository commit).
- **The runtime budget:** transport and Canvas are still over it.

## Risks

- **Protocol 0.3.0 breaks 0.2.0.** There are no 0.2.0 clients outside this repository, so
  nothing breaks outside it.
- **`render.canvas@1` grew three fields** (`labelFont`, `labelColor`, `heading`) and a wider
  weight range. It is the first version of the extension, so it has no compatibility debt yet.
- **The spinner is the only frame loop.** If an action stayed busy forever (an event that
  never resolves), it would draw frames for as long as that lasts. That matches the CSS
  spinner of 01. The transport sets **no request timeout** of its own (it relies on the
  browser's), so a hung request keeps the spinner running. Pre-existing; not changed here.

Stopping here, as `CLAUDE.md` requires. Sprint 3 waits for its prompt and human approval.
