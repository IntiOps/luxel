# ADR-034 — Critical CSS for views above 4 096 B; unused custom properties pruned

- Status: accepted (Sprint 8, 2026-11-30).
- Changes:
  - `packages/compiler/src/build.ts`, `css.ts`: a first-paint vocabulary per view; `<page>.critical.css`
    when the page CSS is above 4 096 B; custom properties no kept rule uses are dropped; warning
    `AEGIS-W003`;
  - `packages/runtime`: module `styles` (≈ 70 B Brotli);
  - `packages/gateway/src/host.ts`: inline critical CSS + a low-priority preload of the page CSS
    that the `styles` module turns into a stylesheet.

## Decision

1. **Critical part.** The rules that can match what the filled template shows at first paint (the
   template, every item state, options, chart columns), without interactive pseudo-classes (hover,
   focus, active) and without what only the runtime adds (busy indicator, status messages). When it
   is at most 4 096 B it is inlined with its hash in style-src.
2. **The rest is the whole page CSS**, hashed, public and cacheable, applied after the paint. Using
   the whole sheet (not the difference) keeps the cascade after it loads exactly the original one.
3. **Without inline JavaScript and without delaying the runtime.** A `<link rel=stylesheet>` the
   parser inserts would make the deferred runtime wait for it (HTML: "a style sheet that is blocking
   scripts"). The page carries `<link rel="preload" as="style" integrity … data-aegis-css>` after the
   runtime, and the `styles` module sets its `rel` to `stylesheet`. Without JavaScript the rest never
   applies; it only holds states the runtime creates.
4. **Custom properties.** A token no kept rule uses (directly or through another used token) is
   dropped, as PurgeCSS's `variables` option does for the control variants since Sprint 7. `--aegis-*`
   stay (the Canvas renderer reads them).

## Results (local)

| Page | page CSS | critical part |
|---|---:|---:|
| guide | 4 150 B | 3 068 B |
| transactions | 4 192 B | 3 733 B |
| agencies | 4 035 B (inline whole) | — |
| dashboard | 3 679 B (inline whole) | — |
| secure-transfer | 3 055 B (Sprint 7: 3 515 B, before the custom-property pruning) | — |

The first paint with only the critical part is pixel-identical to the page with its whole CSS
linked (guide and transactions, light and dark, 1280 and 390 px; native `<select>` and date controls
masked: they draw a few pixels differently from load to load, also between two loads of the same
page); after the rest arrives the difference is at most a few anti-aliased pixels (≤ 100 of ~1.3 M
allowed and recorded) and CLS 0 (`tests/e2e/sprint8.spec.mjs`).

## Consequences

- The custom-property pruning also shrinks Scenario A's inline CSS (3 515 → 3 055 B): a change to
  Aegis since Sprint 7 that the regression numbers include.
