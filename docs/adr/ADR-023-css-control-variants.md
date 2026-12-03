# ADR-023 — CSS control variants of the baselines (first-paint fairness control)

- Status: accepted (Sprint 7, Step 1, 2026-11-30). Built and wired into the bench; the
  measurement of record (H-BOOT-ARCH) runs later on the benchmark machine.
- Changes:
  - `examples/shared/css-control/prune.mjs` (build time: PurgeCSS + esbuild, the 4 096 B rule)
    and `examples/shared/css-control/csp.mjs` (run time, no dependencies: the style hash in a
    CSP, the per-page record);
  - `examples/02-react-astro/astro.css-control.config.mjs` and `css-control.mjs` (Vite plugins);
    `build:css-control` → `dist-css/`;
  - `examples/04-vanilla/build.mjs --css-control` → `dist-css/`; `04-vanilla/routes-css.mjs`;
  - `examples/05-htmx/build.mjs --css-control` → `dist-css/`; `05-htmx/server/routes-css.mjs`;
    `05-htmx/server/routes.mjs`: `handle(req, res, styles = LINKED_STYLES)`, `CSP` and `HEAD`
    exported;
  - `examples/shared/scenario-a/render.mjs`: `renderDocument` takes an optional `stylesheet`
    (default: the shared `<link>`, as before);
  - `examples/package.json`: `build` also runs every `build:css-control`; devDependencies
    `purgecss` and `esbuild`;
  - `examples/bench/phase0.mjs` and `critical-path.mjs`: the control targets;
    `examples/bench/css-control-look.mjs`: the same-look check;
  - `.gitignore`: `dist-css`, `dist-css.json`.
- Results: `examples/bench/results/sprint7/css-control/` (screenshots, `look.json`,
  `css-report.json`, the local smoke).

## Context

Sprint 6 verified H-BOOT v3: Aegis DOM's cold first paint at 210 ms against Astro's 374 ms
(4G + CPU ×4, the benchmark machine). Most of that gain comes from ADR-015: Aegis inlines a per-view CSS
pruned to what the view can show (at most 4 096 B, its hash in the page's CSP `style-src`),
instead of a render-blocking `<link>`. Nothing in that technique is specific to Aegis; every
baseline could do it. Sprint 7's H-BOOT-ARCH asks whether Aegis still paints at least as fast
when the baselines get the same CSS treatment. That needs control variants of the baselines
whose only difference from the originals is the CSS.

The originals stay as they are: they are the regression references and their numbers are
already published.

## Decision

### 1. One rule for every control variant

The same rule as ADR-015, with standard tools and no framework code (no import from
`packages/`):

1. **Prune** the app's stylesheets, in the order the original page loads them, with PurgeCSS. The
   content is what the page can show (its HTML, or its source files when it renders per request)
   plus the scripts that add classes at runtime. Classes added by code that is not in the content
   go in an explicit safelist. Unused `@keyframes`, `@font-face` and custom properties are
   removed too; pseudo-classes and pseudo-elements never remove a selector (PurgeCSS's default).
2. **Minify** with esbuild, with the options Aegis's compiler uses (`minify`, `legalComments:
   'none'`, `charset: 'utf8'`).
3. **Inline when at most 4 096 B**, otherwise keep one `<link>`. The inline style's sha256 goes
   into that page's CSP `style-src`; there is no `'unsafe-inline'`.

### 2. Per variant

| Variant | Pruning content | Safelist | Inline / CSP |
|---|---|---|---|
| `02-react-astro-css` | Per page in `src/pages`, the page's UI sources, found by following its imports: the page, its layout and Astro components, and the React views and helpers it renders, islands included. Only files under `02-react-astro/src` and the app template's `src` (never server modules). Source files are the content because the pages render per request. A React component's source names every class it can add at runtime (spinner, notices), and so does the login page's inline script | `heatmap__cell--*` (`charts.tsx`) and `badge--*` (`TransactionsTable.tsx`): the app template builds these from template strings, which no extractor can read. Each pattern applies only to pages whose sources include that file (neither `/login` nor `/secure-transfer` does) | Astro's own: `build.inlineStylesheets: 'auto'`, CSP from `security.csp` (Astro hashes every style it inlines). `assetsInlineLimit` is 4097 because Astro inlines when a stylesheet is `< limit` bytes: this makes the rule "≤ 4 096 B" exactly |
| `04-vanilla-css` | The page's built HTML and `src/app.js` (which adds the notices and the spinner) | none | `build.mjs` writes `<style>` into the static page. `routes-css.mjs` adds the page's hash to the shared server's static CSP (`style-src 'self'`) for `/login` and `/secure-transfer`; the pages are still served as static files |
| `05-htmx-css` | The page's HTML in every state it can show, rendered at build time by the same functions the routes use: the login form with its error; the transfer card idle, with an error, with a success notice, and its busy label; the device panel and every fragment it can receive. Plus `server/routes.mjs` (which composes the pages, for example `<main class="scenario-a">`) and `src/network-errors.js` (the error notice when a request gets no answer) | `htmx-request`, on the two pages that load htmx (`/secure-transfer`, `/device-panel`). htmx adds this class to the form, or to the `hx-indicator`, while a request is in flight, and `styles.css` uses it for the busy state. It is not in any of the content | `routes-css.mjs` passes the routes each page's `<style>` and the routes' CSP with its hash. The device panel's CSS is `styles.css` + `devices.css` (in that order, as the original links them), pruned together |

Astro processes the pruned CSS with its own pipeline (Vite and Lightning CSS, which also add the
`color-scheme` fallback variables), exactly as it processes the shared stylesheet in the
original build. So the bytes it inlines differ slightly from PurgeCSS's output.

### 3. What each page carries (from the served pages, `css-report.json`)

| Variant | Page | CSS | Inline / linked | Hash in `style-src` |
|---|---|---:|---|---|
| `02-react-astro-css` | `/login` | 3 372 B | inline | yes |
| `02-react-astro-css` | `/secure-transfer` | 3 593 B (plus Astro's own 59 B island style, also in the original) | inline | yes |
| `02-react-astro-css` | `/` | 6 895 B | linked | n/a |
| `02-react-astro-css` | `/transactions` | 5 743 B | linked | n/a |
| `02-react-astro-css` | `/transactions-static` | 5 801 B | linked | n/a |
| `02-react-astro-css` | `/transfer` | 5 146 B | linked | n/a |
| `04-vanilla-css` | `/login` | 3 552 B | inline | yes |
| `04-vanilla-css` | `/secure-transfer` | 3 153 B | inline | yes |
| `05-htmx-css` | `/login` | 3 141 B | inline | yes |
| `05-htmx-css` | `/secure-transfer` | 3 641 B | inline | yes |
| `05-htmx-css` | `/device-panel` | 3 982 B | inline | yes |

Bytes are decoded bytes. No page has `'unsafe-inline'`. The pages the bench measures
(`/secure-transfer`, `/device-panel`) are all inline. For comparison, Aegis's per-view CSS is
3 515 B (`secure-transfer`), 3 617 B (`login`) and 3 500 B (`device-panel`), as ADR-015 records.

The original pages link the whole shared stylesheet: 14 306 B (04, 05; plus `devices.css`,
1 066 B, on the device panel) and 9 816 B after Astro's processing (02).

### 4. The originals do not change

- The control builds write to `dist-css/` (and `dist-css.json`, the server-only per-page record).
  They never touch `dist/`.
- 02's control configuration imports `astro.config.ts` unchanged and only adds to it.
- In 04, the default branch of `build.mjs` writes the same files as before.
- In 05, `handle(req, res)` without a third argument uses `LINKED_STYLES`. That is the original
  head and the original CSP, and `renderDocument`'s default `stylesheet` is the original `<link>`.
- Verified on the Mac:
  - 02, 04 and 05 were built before any change and rebuilt after all of them, and the trees were
    compared byte by byte;
  - 04 and 05: identical;
  - 02: identical except one field: the `key` that Astro generates at random on every build (the
    server-island encryption key in the serialized manifest). Two builds of the unchanged
    original differ in that same field;
  - the HTML that the 02, 04 and 05 servers send (every page, and 05's fragments), with tokens,
    keys and references normalized: identical before and after.

### 5. Same look

`examples/bench/css-control-look.mjs` screenshots every page of each control variant and of its
original in the same state, and compares them pixel by pixel. The states:

- idle;
- the login error and the busy login button;
- the transfer error, the transfer success and the busy transfer form;
- the device panel's selection, restart, refused restart and busy state.

Every state is captured in the light and the dark color scheme at 1280×800, and the idle pages
also at 390×844. A visible difference counts as a bug in the control variant.

How the screenshots are kept deterministic:

- before each screenshot the tool waits for htmx's settle classes to go away and for two frames.
  Without that wait, 05's success state sometimes differed by 14 px at a rounded corner of the
  card, and it did so between two servers of the original build too (`--self`);
- the only text replaced is the random "Referencia …";
- `--self` compares the original with a second server of itself, as a control of the tool.

Result on the Mac (Chromium 159): 71 of 71 comparisons are pixel-identical
(`look.json`).

## Consequences

- The bench (`phase0.mjs`) measures `02-react-astro-css`, `04-vanilla-css`, `05-htmx-css` and
  `05-htmx-css device-panel` in the same execution as Aegis DOM. They use the same kinds as their
  originals: `role` actions, and interactive at the app's mark (02) or at DOMContentLoaded (04,
  05). `--targets` selects them like any other target. `critical-path.mjs` lists the three
  control variants and 04-vanilla, so the cascades can be compared.
- PurgeCSS on source files and scripts is conservative. Tokens that only look like class names
  keep a few unused rules: `app.js` keeps `.session` and `.accounts` on 04's pages, and
  `routes.mjs` keeps `.scenario-a` on 05's login. This only adds bytes to the baselines, never
  removes a style they need.
- An inline style is not cached between pages. That is the trade-off ADR-015 accepted for Aegis,
  and it applies equally here.
- `05-htmx/server/routes.mjs` now takes the page styles as a parameter. `examples/shared` gained a
  directory that only the control builds and servers use.
- Found while capturing the busy states: 02's login page never shows its busy label, in the
  original and in the control. Its inline submit script sets `button.innerHTML`, and the page's
  own CSP blocks that (`require-trusted-types-for 'script'`, `trusted-types 'none'`). The console
  shows "This document requires 'TrustedHTML' assignment". The button gets `aria-busy="true"`
  and nothing else, because the exception also skips the read-only inputs and the disabled
  button. This is a functional bug in the baseline, not a security weakness: the CSP does what
  it should. It is reported apart and not fixed here, since the original must not change in
  this step. The bench does not measure `/login`.
- Local note (not a property of the variants): on the Mac, the worktree lives under an
  iCloud-synced `~/Documents`. Rebuilding Astro's `dist/` left placeholder duplicates (`* 2.js`)
  whose reads block, which hung the server's startup walk. They were deleted before every local
  run. This does not happen on the benchmark machine (Linux).
