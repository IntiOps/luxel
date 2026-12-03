# ADR-059 — The default inline-CSS budget: 8 KiB, counted compressed (Brotli)

- Status: accepted (Sprint 12.1, H-INLINE-BUDGET).
- Replaces the default of ADR-015 / ADR-034 (4 096 raw bytes, Astro's rule), kept from Sprint 8 to Sprint 12.
- Criteria: `docs/criteria-phase2e.md` (H-INLINE-BUDGET, H-NEXT-RSC-LCP), frozen before measuring.

## Context

A page's CSS is inlined in a `<style>` (allowed by its hash) when it fits the budget; above it, the critical part is
inlined and the rest linked; if even the critical part does not fit, the whole CSS is linked and blocks the first
paint (LUXEL-W003). Until Sprint 12 the budget was 4 096 bytes of *uncompressed* CSS.

Sprint 12 found the cost of that rule (H-NEXT-RSC, refuted on LCP): 21 of the pilot's 22 pages linked their CSS
(LUXEL-W003). On the data screens that meant one more round trip before the first paint, and the optimized Next.js
version (which inlines its CSS) painted two of three screens first. The website built with Luxel hit the same
rule on 51 of its 97 pages, although every page's CSS was at most 2.6 KB compressed.

The bytes a page pays for its inlined CSS are compressed bytes: the HTML travels with Brotli. Counting raw bytes
penalises exactly the repetitive CSS that compresses best.

Sprint 12.1 adds `css.inlineMeasure` (`'brotli' | 'raw'`) next to `css.inlineLimit`, shared by the compiler and
luxel-host through `@luxel-framework/check` (`inlineBudget`, `fitsInline`), and measured five budgets.

## What was measured (window 6, the benchmark machine, isolated)

Cold loads, 4G profile with the CPU slowed 4 ×, Chromium, 20 runs per target; LCP p50 in ms [95 % CI of the
median]. Pilot = the internal pilot application rebuilt with Luxel (11 screens); lab = Scenario A (B and C
informative). Full tables: `examples/bench/results/sprint12.1/css/summary.md`.

| Where | 4 096 B raw (Sprints 8–12) | 4 KiB Brotli | **8 KiB Brotli** | 12 KiB Brotli | 14 KiB Brotli |
|---|---|---|---|---|---|
| pilot login | 292 [288–300] | 292 [284–296] | 292 [288–300] | 288 [284–288] | 284 [280–292] |
| pilot data screens (10) | 428–508 | 292–344 | 292–336 | 292–336 | 292–340 |
| pilot agencies | 508 [504–508] | 332 [328–336] | 336 [328–340] | 336 [328–340] | 332 [328–336] |
| pilot agency-detail | 428 [428–428] | 292 [292–292] | 292 [288–292] | 292 [292–292] | 292 [288–292] |
| lab A | 264 [260–268] | 260 [256–268] | 256 [252–256] | 256 [252–256] | 256 [256–260] |

- The four Brotli budgets tie on every LCP (±3 %). No measured page's CSS is above 2.3 KB compressed, so every
  Brotli budget inlines all of it: from 4 KiB up, the budget makes no difference on these apps.
- Against the old rule, every Brotli budget removes one request per data screen (5 → 4 on most screens; 6 → 5 on
  agencies) and 422–615 bytes of the cold load (the login: two requests and 3 186 bytes), and the LCP of the data
  screens drops from 428–508 ms to 292–344 ms.
- H-NEXT-RSC-LCP (agencies and agency detail, Luxel ÷ Next.js RSC, refuted if > 1.0): REFUTED with the old rule;
  VERIFIED with every Brotli budget (RSC baseline: agencies 340 ms, agency detail 300 ms). Window 7 repeats it with
  the chosen default.

## Decision

**The default budget is 8 192 bytes, counted as the CSS's Brotli-compressed size** (`{ limit: 8192, measure:
'brotli' }`, `DEFAULT_INLINE_BUDGET` in `@luxel-framework/check`). `css.inlineLimit` / `css.inlineMeasure` in luxel.config, and
`LUXEL_CSS_INLINE_LIMIT` / `LUXEL_CSS_INLINE_MEASURE` for measurements, still override it.

Why 8 KiB among budgets that tie:

- **Not 4 KiB.** It ties on the apps measured, but a page whose compressed CSS lies between 4 and 8 KiB would link
  it, and linking is exactly what this sprint measured as the cost (one more round trip before the first paint:
  +136 to +176 ms on the pilot's data screens). 8 KiB keeps that cost away from twice as much CSS.
- **Not 12 or 14 KiB.** They also tie, but they leave less room in the first round trip. With the usual initial
  congestion window (10 segments, about 14.6 KB), an 8 KiB inline CSS still leaves about 6 KB for the headers and
  the page's own HTML in the first flight; at 12–14 KiB the CSS alone fills it, and the HTML that follows waits for
  the next round trip. This argument is not measured here (no measured page comes close); it is the reason to stop
  at 8.

## Cost

- **Inlined CSS is not cached between pages.** A page whose CSS is close to the limit sends up to 8 KiB (compressed)
  with every navigation, where a linked file would be downloaded once. On the apps measured the CSS inlined per page
  is at most 2.3 KB compressed.
- **Counting Brotli costs build time**: the compiler compresses each page's CSS at quality 11 to size it (memoised
  per CSS text). Not measured as a separate figure; `luxel build` of the pilot and of the website completed as before.
- **Behaviour changes for existing apps**: pages whose raw CSS was above 4 096 B and that used the critical-CSS split
  (ADR-034) now inline their whole CSS when it fits 8 KiB compressed. Their first paint no longer needs the "styles"
  module. An app that wants the old rule writes `css: { inlineLimit: 4096, inlineMeasure: 'raw' }`.
- The critical-CSS split and LUXEL-W003 stay for pages above the budget; the E2E test of the split (Sprint 8,
  H-CSS-CRITICAL) now builds its own copy of the example app with a small budget, so that path stays covered.

## Alternatives not taken

- **Keep 4 096 raw bytes.** Refutes H-NEXT-RSC-LCP and costs 136–176 ms of LCP on the pilot's data screens.
- **Always inline everything.** Unbounded: a large stylesheet would delay the whole HTML and be sent again with
  every page.
- **Always link.** Every first visit pays the round trip; the measured cost of this sprint.
