# ADR-012 — Canvas layouts stay hand-written; Aegis Visual keeps the Sprint 4 boot path

- Status: accepted (Sprint 5, 2026-11-29). **Pending work, documented, not simulated.**
- Affects `examples/03-aegis/src/canvas/` (layouts and SVG base layers) and `packages/compiler`
  (validation against the generated zones).

## Context

The brief asks for the Visual SVG template "from the same layout, if that is viable
deterministically; if not, document it and leave Canvas as it is, without simulating it." It
also asks, informatively, for a Visual first paint with the SVG template, handing over to the
canvas without a visible jump.

## What deriving the Canvas layout would need

A `render.canvas@1` slot is a box in layout units: label box, value box, font, alignment, grid.
Today a person derives those boxes from the CSS layout of the DOM page. They depend on:

- the stylesheet: padding, gaps, line heights, widths, all of `styles.css`;
- **text metrics**: label widths and wrapping depend on the font the browser actually resolves.
  The lab uses the system UI stack, so the metrics differ between macOS, Windows and Linux;
- the canvas renderer's own wrapping and ellipsis, computed with `measureText` in the browser.

Computing those boxes at build time needs a CSS layout engine and font metrics that match every
client. The proposal lists this as a risk ("the build layout does not match the client's fonts")
and suggests a font of our own, hashed, with its cost measured. Neither exists yet. An
approximation would give boxes that are close, not the same: a simulation, which the brief rules
out.

## Decision

1. **Canvas layouts stay hand-written,** moved verbatim from the Sprint 4 manifests to
   `src/canvas/<view>.canvas.json`, with the SVG base layers at `src/canvas/<view>.svg`. The
   generated `render.canvas@1` is byte-for-byte the hand-written one (H-COMPILE-EQ).
2. **The compiler validates them** against the generated zones:
   - a slot for an unknown zone, a box outside the canvas, or a grid that does not fit
     `maxItems` is an error (`AEGIS-E023`), located in the layout file;
   - a zone without a slot is a warning (`AEGIS-W001`).
3. **Aegis Visual (Accessible and Pure) keeps the Sprint 4 boot page:** public, no user data,
   runtime-painted. Its variants have no `projection: "slots"`.
   - The informative "first paint with the SVG template, canvas takes over without a jump" is
     **NOT DONE**.
   - A server-filled SVG would need the same text metrics to place and wrap the slot texts.
     Without them, the takeover would jump wherever the canvas wraps differently.

## Consequences

- **Sprint 6 (H-VISUAL-CONSISTENCY)** can check DOM zones, Canvas slots and the semantic tree
  against the same IR. The compiler already has both the zones and the hand-written slots.
- **Deriving the layout needs, first:** a hashed font of our own (proposal, risks), a
  deterministic text-measurement table built from it, and a layout subset (stack, row, gap,
  padding) that the compiler can compute.
