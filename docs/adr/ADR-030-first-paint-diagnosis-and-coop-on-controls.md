# ADR-030 — First-paint diagnosis (Sprint 8, Step 1) and COOP on the CSS control variants

- Status: accepted (Sprint 8, 2026-11-30). Decision 2 below is the project owner's (asked during
  the sprint, recorded verbatim in the report).
- Changes:
  - `examples/bench/first-paint-diagnosis.mjs` (new): a replay ablation of Scenario A's first paint;
  - `examples/shared/server/server.mjs`: a build may declare extra document headers in
    `<dist>/document-headers.json` (closed list: `Cross-Origin-Opener-Policy`); API responses drop
    them like every document-only header (`api-headers.mjs`, ADR-006);
  - `examples/shared/css-control/csp.mjs` `writeDocumentHeaders`, called by the three control builds
    (04 and 05 `build.mjs --css-control`, `02-react-astro/astro.css-control.config.mjs`).

## Context

Sprint 7 refuted H-BOOT-ARCH: the HTMX control painted Scenario A 38 ms before Aegis DOM (181 vs
219 ms). The brief asks for the cause before any change: if it is the document's order, fix it in
Step 2 and measure again; if it is inherent, document it and stop.

## Method

The real documents of 05-htmx-css and Aegis DOM are captured once (exact bytes and headers, with
their subresources) and served by a replay server, with variants that change ONE thing each, the
same compression (Brotli q4) and a Content-Length, so neither server's own time counts. Each
variant is loaded cold (new context) under 4G + CPU ×4, FVP taken as phase0.mjs takes it. Two
navigation kinds: from the initial blank page of a new tab (the bench's cold load) and from a page
of another site (what a link does).

## Findings (Mac, 9 runs, informative; the benchmark machine numbers in the Sprint 8 report)

| Variant (fresh tab) | FVP p50 |
|---|---:|
| HTMX control | 165.5 ms |
| HTMX control + Aegis's `Cross-Origin-Opener-Policy: same-origin` | 200.6–215.6 ms |
| Aegis DOM as served | 198.1–201.6 ms |
| Aegis DOM without COOP | 180.9–182.1 ms |
| … and without the resume block (119 B encoded) | 165.9–166.4 ms |
| … with the resume block replaced by incompressible padding of the same size | 181.7 ms |
| … with the resume block moved after the runtime | 181.3 ms |
| … minified, or with all of HTMX's headers but its CSP | ≈ 182 ms |

From another site's page: HTMX 167.5, HTMX + COOP 167.2, Aegis 170.5, Aegis without COOP 171.8 ms.

1. **About 35 ms is `Cross-Origin-Opener-Policy: same-origin`.** On the first navigation of a new
   tab, a COOP page needs a new browsing context group, which Chromium cannot take from the
   initial blank document; the commit arrives later. From another site's page (a process swap
   happens anyway) it costs nothing.
2. **About 15 ms is bytes, not elements or order.** The last ~120 incompressible bytes (the resume
   block's tokens) land one delivery step of the throttled link later, and in the fresh-tab case the
   first frame waits for the document's end. Incompressible padding of the same size gives the same
   result; moving the block changes nothing.
3. **The document's order is not the cause** (content first, resume block and runtime last, as
   since Sprint 6). Nothing in Step 2 corrects it; it is documented.

## Decision

1. Keep COOP on Aegis pages (defence in depth against cross-window attacks); do not remove a
   security header to win a benchmark.
2. **Owner's decision:** the CSS control variants send the same COOP header, so every verdict
   against them compares the same security headers (CLAUDE.md: the same security controls for
   all). The original baselines and the regression H-BOOT v3 (Aegis against Astro as Astro ships)
   stay unchanged. Reported as a baseline security-header fix, apart; it is not an Aegis advantage.

## Consequences

- The control variants are now "same CSS treatment and same document security headers".
- The bench's fresh-tab cold load penalizes COOP; a link from another site would not. The report
  says which one each number is.
