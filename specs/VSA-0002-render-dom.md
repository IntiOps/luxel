# VSA-0002 — Extension `render.dom@1` (DRAFT)

- Status: **draft**. Extension key `render.dom@1`, for the capability `render.dom` (major 1).
- Core rules: VSA-0001 §5.1. This document defines only the payload's closed grammar.
- Reference implementation: `packages/protocol/src/ext/render-dom.ts` (grammar) and
  `packages/runtime/src/renderers/dom.ts` (the only reader).
- Fixtures: `specs/fixtures/extensions/render.dom@1/` (1 valid, 5 invalid).
- 0.4: `itemClass` for collection zones (VSA-0001 §5.2).

## Payload

`{ root: DomNode }`: a closed layout tree that Luxel DOM projects with `createElement` and
`textContent` only.

- **Container node:** `{ el, class?, children[] }`.
  - `el` is one of `main | section | header | footer | div | p | form | span`.
  - `children` holds 0–64 entries.
  - The tree is at most 8 levels deep.
- **Zone reference:** `{ zone, el?, class?, labelClass?, busyClass?, errorClass?,
  successClass?, itemClass? }`.
  - `zone` MUST name a zone of the manifest. Each zone appears at most once.
  - `el` is one of `h1 | h2 | p | span | strong`.
  - `busyClass` is the class of the in-flight indicator of an action.
  - `errorClass` and `successClass` are the classes of a status message.
  - `itemClass` (0.4): for a collection zone, the class of each item element. Action items are
    `<button type="button">`, text items `<p>`; both carry `data-zone` and `data-key`.
- **Classes:** at most 8 tokens matching `[a-z][a-z0-9_-]{0,47}`, separated by single spaces.
- **No other field.** That rules out free attributes, styles, event handlers and HTML.

Without this extension, Luxel DOM lays the zones out in declaration order. If the extension is
present but invalid, `render.dom` does not serve the manifest.
