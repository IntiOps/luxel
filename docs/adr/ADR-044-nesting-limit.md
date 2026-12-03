# ADR-044 — The nesting limit of layouts

- Status: accepted (Sprint 9, 2026-11-30; Gate 2: "subir y revisar el límite de anidamiento (12)").
- Changes: `packages/protocol/src/grammar.ts` (`maxExtensionDepth` 12 → 40),
  `packages/protocol/src/ext/render-dom.ts` (16 nested elements, was 8),
  `packages/compiler/src/build.ts` (AEGIS-E050), `packages/check/src/diagnostics.ts`.

## Decision

The binding limit was the generic depth of an extension payload (12 JSON levels): a DOM layout costs
two per element (the node and its children list), so about five nested elements — six lab views sat
exactly at 12, and the pilot application's views were flattened to fit. The generic bound rises to 40 and the
layout's own limit to 16 elements, which now binds, with its own diagnostic (AEGIS-E050 at the view,
with a suggestion) instead of a grammar path.

## Cost (measured, `tests/conformance/nesting.test.mjs`)

- The runtime does not validate manifests (SRI, ADR-016): the core is byte-identical (same hash);
  the canvas module carries the constant (same length).
- Validating every lab manifest as a host does at start-up: under 1 ms in total on the Mac; a
  16-element layout validates in about 0.1 ms. Untrusted dynamic surfaces stay bounded by the entry
  and size limits; a recursion of 16–40 levels is not a risk.
