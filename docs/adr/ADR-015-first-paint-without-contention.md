# ADR-015 — First paint without contention: per-view CSS, deferred low-priority runtime

- Status: accepted (Sprint 6, 2026-11-29).
- Changes:
  - `packages/compiler`: `css.ts` (per-view CSS pruned by vocabulary, minified with esbuild);
    `build.ts` emits one `<view>.page.css` asset per page and its name in the host config;
  - `packages/gateway/src/host.ts` (`assemblePage`): CSS inline or linked, runtime after the
    content, low-priority modules and manifest preload, no runtime preload on filled pages;
  - `examples/bench/critical-path.mjs`: the cascade of a cold first paint, with HAR and trace.
- Measurements: `examples/bench/results/sprint6/critical-path/` (the benchmark machine, before = Sprint 5
  model from a checkout of `902dcc8`, after = this commit). The cascades are in the Sprint 6
  report.

## Context

Sprint 5 (H-BOOT v2) left Aegis DOM's cold first paint behind Astro on 4G + CPU ×4. The filled
page was already complete in the HTML (ADR-011), so the delay was not rendering. It was what the
page asked for before it could paint. The Sprint 5 page head carried:

1. `<link rel="preload" as="script">` for the whole universal runtime (high priority);
2. `<link rel="preload" as="fetch">` for the manifest (high priority);
3. `<link rel="stylesheet">` for the shared stylesheet (14 306 B decoded, render-blocking);
4. `<script defer>` for the runtime.

On slow 4G (150 ms RTT, 1.6 Mbps) the render-blocking stylesheet costs at least one more round
trip after the document, and the two high-priority preloads share that bandwidth with it. Nothing
in items 1, 2 and 4 is needed to paint a filled page.

## Decision

1. **Per-view CSS.** The compiler knows every class a view can show. It collects the classes and
   element names of:
   - the template;
   - the dynamic parts the runtime may create (collection items, status messages, the busy
     indicator, from `render.dom@1`);
   - the page shell.

   It keeps only the rules of the app's stylesheets that can match these. The pruning is
   conservative, like PurgeCSS: a selector is kept when every class, element and attribute it
   names can occur in the view, and pseudo-classes and pseudo-elements never remove it. It
   minifies the result with esbuild and emits `<view>.page.css`. `secure-transfer.page.css` is 3 515 B; `login` 3 617 B;
   `device-panel` 3 500 B; the multi-context page 4 234 B.
2. **Inline when small, as Astro does by default.** The rule is the one Astro applies with
   `build.inlineStylesheets: 'auto'`: a stylesheet of at most 4 096 B is inlined in a `<style>`;
   larger ones stay a `<link>`. The inline style's hash goes into the page's CSP `style-src`
   (there is no `'unsafe-inline'`). `css: { mode: 'auto' | 'inline' | 'link', inlineLimit }` in
   the host config and `AEGIS_CSS` override it, for diagnosis only.
3. **The runtime goes after the content and asks for little.** On a filled page:
   - the runtime modules are `<script type="module" integrity fetchpriority="low">` after the
     context (module scripts are deferred by definition), so the parser never waits for them and
     they never compete with the document or the CSS;
   - the manifest preload is `fetchpriority="low"` (without an `integrity` attribute: Chromium
     ignores it for `as="fetch"`, crbug.com/981419; the runtime's own fetch carries the
     manifest's integrity, ADR-016);
   - there is no runtime preload.

   A page the runtime renders (the Visual variants) keeps the Sprint 4 preloads (ADR-008),
   because there the runtime is on the critical path.
4. **Interactivity stays ahead.** Delegated listeners are installed as soon as the core runs, and
   an action taken before mount is queued (ADR-013). Deferring the runtime moves `mounted`, not
   the first paint. H-INTERACTIVE v2 measures that it stays ahead of Astro.

## What each implementation does (for the cascade comparison)

| Implementation | CSS on the critical path | Scripts on the critical path |
|---|---|---|
| 02-react-astro | Astro's default: inline when ≤ 4 096 B, otherwise one `<link>`. Its bundle for `/secure-transfer` (9 816 B decoded) is above the limit and travels as one render-blocking `<link>` (3 106 B on the wire). | Module scripts for the island (deferred); hydration after load. |
| 05-htmx | One shared `<link>` stylesheet. | `htmx.min.js` + app script, `defer`. |
| 03-aegis-dom (Sprint 5) | One shared `<link>` stylesheet (14 306 B decoded). | Runtime preload (high), manifest preload (high), runtime `defer`. |
| 03-aegis-dom (Sprint 6) | The view's own CSS, inline (3 515 B). | Core module, `type="module"`, low priority, after the content; manifest preload low. |

## Consequences

- One request fewer on the critical path (the stylesheet), and no high-priority fetch competing
  with the document.
- The per-view CSS is computed from the same vocabulary the compiler checks, so a class used only
  by a dynamic part is not lost. A class that the app's CSS uses only through a selector the
  pruning cannot resolve (for example an attribute selector on a class built at runtime) would
  be dropped; Aegis builds no class at runtime outside the closed list (decision 3, E028).
- An inline style is not cached between pages. With ~3.5 KB per view this costs less than a
  round trip on 4G; above 4 KiB the link is kept, as in Astro.
- Local diagnostic before the benchmark machine series (Mac, 4G + CPU ×4, 3 runs, NOT a measurement of
  record): Aegis DOM cold FVP ≈ 194 ms and interactive ≈ 447 ms; Astro ≈ 370 ms and ≈ 943 ms.
  The verdicts come from the benchmark machine (ADR-022).
