# ADR-004 — Renderer layouts as capability extensions (VSA 0.3.0)

- Status: accepted (before Sprint 3, 2026-11-29)
- Changes the protocol (`packages/protocol`, `specs/`) and the runtime. Nothing in
  `examples/shared` or `examples/bench` changes.

## Context

Protocol 0.2.0 put both renderer layouts in the core manifest as `presentation.dom` and
`presentation.visual`. The core validator (`validate.ts`) defined their grammar, and the
`StaticManifest` type declared their fields.

The runtime core did not read them, but the protocol core knew every field of both renderers.
Decision 6 says "the core knows no renderer's fields". So 0.2.0 broke it, and H-PROTO ("the
differences live only in optional capabilities") would have been measured on a contract that
did not meet its own premise.

## Decision

1. **The manifest carries `extensions`**, a map keyed `<capability>@<major>`. The capability
   must be declared in `requires` or `optional`, with the same major (VSA-0001 §5.1).
2. **The core checks payloads only generically:** bounded plain text, no forbidden URL scheme,
   safe integers, no `null`, bounded depth and size. So decision 8 holds without the core
   knowing any extension's grammar.
3. **Each extension owns its grammar,** in its own module under `packages/protocol/src/ext/`
   and its own spec:
   - `render.dom@1`, in VSA-0002;
   - `render.canvas@1`, in VSA-0003.

   The core index (`@aegis/protocol`) does not export them. The renderer that implements the
   capability imports its grammar (`@aegis/protocol/ext/render-dom`, `…/render-canvas`) and
   validates before reading. An invalid payload makes the renderer report `supports() ===
   false`, and the manifest's `fallbacks` apply.
4. **The host is closed at authoring time:** `aegis-host` validates every extension against
   `KNOWN_EXTENSIONS` and refuses to start on an unknown or invalid one. It does this without
   naming any renderer (the conformance test still finds no renderer literal in `host.ts`).
5. **The semantic bridge stops reading the DOM layout.** It used `presentation.dom` to find
   heading levels, which coupled Visual to the DOM renderer's data. That hint is now
   `slot.heading` inside `render.canvas@1`.
6. **The protocol becomes 0.3.0.** Removing a field breaks 0.2.x, and in 0.x a new minor is a
   new protocol.

## Consequences

- `grep presentation packages/protocol/src` finds nothing. `messages.ts` and `validate.ts`
  name no renderer; the only renderer names in the protocol package are in `ext/`.
- The runtime build measures each extension grammar on its own line. Each renderer's line
  excludes its grammar, as in Sprint 2, where the grammar was counted under "protocol
  (validators)".
- The universal runtime grew from 12.24 to 12.88 KiB Brotli. That growth comes from:
  - the generic extension check;
  - the boot split;
  - the spinner animation;
  - the label style and placeholder handling.

  Each cause was not measured separately.
- A runtime that drops a renderer also drops that renderer's grammar. The DOM-only build does
  not contain the canvas grammar, and the Canvas-only build does not contain the DOM grammar.
