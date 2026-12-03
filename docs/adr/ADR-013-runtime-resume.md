# ADR-013 — The runtime resumes the filled page; it does not hydrate

- Status: accepted (Sprint 5, 2026-11-29).
- Changes:
  - `packages/runtime`: `renderers/dom.ts` becomes resume-only; `core/context.ts` gets the resume
    path, the early intent queue and the reload on `full-sync`; `core/types.ts` gets
    `Renderer.resume` and `Renderer.listen`;
  - `build.mjs`: the new grammar on its own line;
  - the renderer-selection unit test.

## Context

With slot projection (ADR-011) the DOM page arrives complete. The brief asks the runtime to
attach to the slots by index and wire events by delegation, without creating nodes for static
parts and without re-rendering, all within a growth budget of 1 KiB Brotli. Code that creates
nodes and is not needed to resume must go.

## Decision

1. **Mount = resume.**
   - **What the context looks for:** a resume block (`script[type="application/json"]
     [id^="aegis-resume"]`, a child of the context element). Its grammar is closed: only
     `v`, `t`, `c`, `z`, and a CSRF token pattern.
   - **What it fetches:** only the manifest, which is preloaded.
   - **What the renderer does:**
     - it finds every `[data-s]` element by index. Indices must be dense and in document order,
       and each must sit on a zone of the manifest, or the view does not resume;
     - it takes each slot's meaning from its zone: `data-zone` plus the zone's kind in the
       manifest;
     - it reads back the state the slots show: texts, `disabled`, status messages (`role="alert"`
       for errors), and collection items (key, text, disabled).
   - **Why not fetch the slot map?** The browser does not need it. The marker, the zone and the
     manifest carry the same information, so the runtime saves a request and the slot-map
     grammar (1.24 KiB Brotli). The map stays the server's (the projector) and Sprint 6's (the
     index-addressed wire).
   - **What the context builds:** the slots plus the block's `z` give the DynamicState, which is
     validated with the protocol's own validator before use. Empty zones are dropped: an idle
     status shows nothing, and VSA has no empty state.
2. **Nothing is written at mount.** No node, no text, no attribute of the view. The boot writes
   only `data-aegis-phase` on the context element. H-RESUME measures this with a
   MutationObserver installed before parsing.
3. **Delegation, installed early.**
   - `Renderer.listen` adds `input`, `submit` and `click` listeners on the context element as
     soon as the runtime runs (it is `defer`), before the manifest arrives.
   - An action taken before the view is mounted is queued and replayed after mount; a submit is
     `preventDefault`ed, so it never becomes a native POST.
   - What was typed before mount is read from the inputs at resume, not reset.
   - The unchanged E2E suite found the gap: it types and presses Enter right after `load`.
4. **Updates change only the affected slots.** `paint` is the Sprint 4 code per zone kind. The
   only nodes it creates are dynamic parts: a new collection item (from the slot map's item
   template's shape: a `button` or `p` with the `render.dom@1` item class), a status message, and
   the busy indicator.
5. **What was removed:**
   - the DOM build path (`build`/`child` from the `render.dom@1` layout, the random id prefix,
     per-element listeners);
   - the slot-map fetch and grammar from the runtime (see above). The runtime reads the classes it
     needs on updates (busy indicator, status messages, items) from `render.dom@1`, which stays in
     the manifest: it is the declarative layout, compared by H-COMPILE-EQ, and the template is
     generated from the same IR.
6. **`full-sync` on a resumed page reloads it.** A new manifest means a new template.

## Budget

| Runtime (universal), Brotli | Bytes | Against Sprint 4 (15,345 B) |
|---|---|---|
| First resume version (fetches the slot map; render.dom@1 and slot grammars) | 16,501 | +1,156: **over** the 1 KiB budget |
| render.dom@1 grammar dropped (busy class moved into the slot map) | 16,270 | +925 |
| Early listeners and the intent queue | 16,323 | +978 |
| Empty-zone fix, shorter slot-grammar messages, lint fixes | 16,352 | +1,007 |
| **Slot map no longer fetched**: meaning from `data-zone` + manifest, `render.dom@1` read again, `busy` removed from the slot map | **16,122** | **+777** (within +1,024) |

Final per-module figures are in the Sprint 5 report.

## Consequences

- **The DOM renderer needs a filled page.** `supports(manifest)` now requires
  `projection.slots@1`. Mounting DOM on a page that was not filled fails with the manifest's
  "unexpected" message. That includes the declared Canvas → DOM fallback when no canvas is
  available.
  - No variant of the lab hits it, and no test covered that fallback.
  - It is a known limit until a DOM fallback page is served filled.
- **The renderer-selection unit test** now expects DOM to require `projection.slots@1`.
  - It used to assert that an invalid `render.dom@1` stops DOM. The runtime no longer reads that
    extension (the host still validates it at start-up), so the test now asserts the same for an
    invalid `projection.slots@1`.
