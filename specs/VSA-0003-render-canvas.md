# VSA-0003 — Extension `render.canvas@1` (DRAFT)

- Status: **draft**. Extension key `render.canvas@1`, for the capability `render.canvas` (major
  1).
- Core rules: VSA-0001 §5.1. This document defines only the payload's closed grammar.
- Reference implementation: `packages/protocol/src/ext/render-canvas.ts` (grammar) and
  `packages/runtime/src/renderers/visual/` (the only reader).
- Fixtures: `specs/fixtures/extensions/render.canvas@1/` (3 valid, 9 invalid).

## Payload

`{ template, width, height, slots }`:

- **`template`:** a same-origin path to an `.svg` file. It is loaded as an image and never
  parsed, so its scripts and external references do nothing. A host serves it under its hash.
- **`width`, `height`:** the layout size in layout units, integers from 1 to 4096.
- **`slots`:** a map from `zoneId` (which MUST exist in the manifest) to a slot.

### Slot

| Field | Type | Meaning |
|---|---|---|
| `box` | Rect | Where the zone is painted. Inputs and actions are also hit-tested here |
| `label` | Rect? | Where the zone's label is stamped |
| `font` | Font? | Text style of the zone |
| `align` | `left \| center \| right`? | Text alignment |
| `color` | Color? | Text color token |
| `labelFont` | Font? | Label style (default 14 px, weight 500) |
| `labelColor` | Color? | Label color token (default `text`) |
| `heading` | `1 \| 2`? | Text zones only: heading level for the semantic bridge |
| `grid` | Grid? | Collection zones only, and required for them (0.4): the items' grid |

- **Grid** (0.4): `{columns (1–12), itemW, itemH, gapX, gapY}`.
  - Items are laid out row by row from `box.x`, `box.y`.
  - The grid for the collection's `maxItems` MUST fit inside `box`.
  - Action items are hit-tested and keyboard-focusable (Pure roving focus) like action zones.
- **Rect:** `{x, y, w, h}`, integers with `x, y` in 0–4096 and `w, h` in 1–4096. Every rect
  MUST fit inside `width × height`.
- **Font:** `{size, weight}`. `size` is 8–96. `weight` is 100–900 in steps of 50.
- **Color:** one of `text | muted | accent | on-accent | success | error`. These are theme
  tokens; the page resolves them through `--luxel-*` custom properties, and `forced-colors`
  overrides them.
- **No other field.**

`render.canvas` requires this extension. If it is missing or invalid, the capability does not
serve the manifest and the declared `fallbacks` apply (for example `render.canvas →
render.dom`).
