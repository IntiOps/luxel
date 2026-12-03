# ADR-038 — The baselines' control variants in Sprint 8: early flush, streaming and the CSS of B and C

- Status: accepted (Sprint 8, 2026-11-30). Changes in `examples/shared/` and `examples/bench/`
  (CLAUDE.md lab rules); written after the measurement, describing what was measured.
- Changes:
  - `examples/02-react-astro/streaming.mjs` (new): a Vite plugin loaded ONLY by
    `astro.css-control.config.mjs`; for `secure-transfer`, `dashboard` and `transactions` it hands
    Astro `src/streaming/<page>.astro` instead of `src/pages/<page>.astro`, where the data is awaited
    in a child component (`src/components/*Stream.astro`), so Astro streams the head first;
  - `examples/05-htmx/server/routes-css.mjs`: for `/secure-transfer`, `/dashboard` and
    `/transactions`, the document head is written before the data is awaited (`routes.mjs`, the
    original, keeps Scenario A unchanged);
  - `examples/shared/scenario-a/render.mjs`: `renderDocument` = `renderDocumentHead` +
    `renderDocumentRest` (byte-identical output);
  - `examples/shared/css-control/prune.mjs`: `structuredHtml`, an extractor that reads element names,
    classes, ids and attribute names and values apart (the vocabulary Aegis's compiler uses), used
    only for the pages of scenarios B and C, whose content is rendered HTML; Scenario A keeps
    PurgeCSS's default extractor (ADR-023);
  - `examples/shared/ledger/css-content.mjs` (new): every state the B and C pages can show (loading,
    data, income and spending rows, posted and pending, every pager state, an empty search), rendered
    with the shared renderer, as the controls' pruning content; a build check fails when a script or an
    island can set a class no state shows;
  - `examples/bench/bench.mjs`, `css-control-look.mjs`: the v1 page is `/transactions-v1`; the look
    check covers the B and C pages of the three pairs.

## Decision

1. **Best equivalent of early send per baseline** (brief, Step 2): Astro streams; the HTMX control
   flushes its head early; vanilla's documents are static and its data comes from a fetch after the
   script, so there is nothing to flush (documented, no workaround). The originals are unchanged: the
   Astro streaming exists only in the control build; the HTMX original's Scenario A route is untouched.
2. **The same CSS discipline as Aegis for the new pages.** First pruned against whole source files, the
   control variants kept rules of both pages and came out at 5.4–6.1 KB (linked, render-blocking) while
   Aegis's pages were inline; pruned against what each page can render, they came out at 3 525 B
   (dashboard) and 3 970 B (transactions), inline. No rule a page uses was dropped: the look check stays
   18/18 identical between original and control; the existing pages' pruned CSS is unchanged byte for
   byte.
3. Astro re-processes the pruned CSS; its served `<style>` is 3 599 and 4 010 B, both under 4 096 B.

## Consequences

- Verdicts on B and C compare the same CSS treatment (inline, pruned per page) for every control
  variant and for Aegis, as Sprint 7's lesson requires.
- The Astro control's streaming pages are separate source files; a change to the original page must be
  mirrored there (the control build would otherwise measure a different page).
