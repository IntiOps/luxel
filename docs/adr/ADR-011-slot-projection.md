# ADR-011 — Compiled slot projection: templates, slot maps, a projector and VSA 0.5

- Status: accepted (Sprint 5, 2026-11-29). Protocol 0.5.0.
- Implements `docs/decisions/2026-11-29-slot-projection.md` (CLAUDE.md decision 14).
- Changes:
  - `packages/protocol`: `projection.slots@1`, the slot map grammar, version 0.5.0;
  - `packages/compiler`: templates, slot maps and their manifest references;
  - `packages/gateway`: `projector.ts`, the host's filled pages, `gateway.pageSession` and
    `gateway.viewState`, `sendDynamic`;
  - the runtime (ADR-013);
  - `examples/03-aegis` (the `dom` variant projects slots).

## Context

Sprint 4 measured Aegis DOM's cold paint at 497 ms against Astro's 366 ms (H-BOOT, REFUTED). The
cause is a chain of requests: document → runtime → manifest and state → render. ADR-008's
preloads shortened it, and left "inline the first state" to a person. The project owner then
decided the model: the server fills compiled slots; it never runs components.

## Decision

1. **Build** (ADR-010). For each view the compiler writes four outputs, all public, hashed and
   cacheable, with no user data:
   - an HTML template: the exact markup the DOM renderer used to build, structure and fixed texts
     included, each hole with data marked `data-s="<index>"`;
   - a slot map (VSA-0004): per index, the zone, kind, state path and escaping rule, plus the
     item template of each collection;
   - the manifest, which references both through `projection.slots@1`;
   - the server-only contract.
2. **Protocol 0.5: the minimum, as a capability extension.**
   - New: the `projection.slots@1` payload `{template, map}`, the slot map grammar, and the
     resume block format.
   - Unchanged: the core messages and the wire. The conformance test "the protocol core knows no
     renderer field" still passes.
   - The version moves to 0.5.0, so 0.4 peers are refused with `INCOMPATIBLE`.
3. **The projector** (`packages/gateway/src/projector.ts`).
   - At start-up it splits each template at its markers into static chunks and holes, and refuses
     a template with any script, handler, `javascript:`, unknown or repeated marker.
   - Per request it only puts values into holes by index: escaped text, `disabled` when
     `=== true`, grammar-checked item keys and the slot map's status classes.
   - It refuses more items than the declared `maxItems`.
   - It has no component engine, no virtual tree and no layout.
4. **The page.**
   - For a variant with `projection: "slots"`, the host gets the session (starting an anonymous
     one for a public page), reads each mounted view's DynamicState through the gateway, with the
     same checks as `GET /_aegis/view`, fills the templates, and writes them inside the context
     elements, each followed by its resume block.
   - The page is `Cache-Control: no-store`, `Vary: Cookie`, with no ETag, and it is compressed by
     the same dynamic rule as every API response (ADR-005, `sendDynamic`).
   - Preloads: the runtime and the manifest. The state needs no request, and the runtime does
     not fetch the slot map (ADR-013).
   - The other variants (Visual, Pure) keep the Sprint 4 boot page (ADR-012).
5. **The resume block.**
   - It is `<script type="application/json" id="aegis-resume[-n]">`, the element the brief
     prescribes, holding `{v, t, c, z?}`: version, view token, CSRF token, and only the state
     properties no slot shows.
   - `<`, `>`, `&`, U+2028 and U+2029 are `\u`-escaped.
   - No slot text is repeated (H-NO-DUP).
6. **Placeholders are substituted in one pass.** The boot page's `{{aegis:…}}` placeholders are
   replaced by one regular expression with a function replacer.
   - **Why:** the earlier chained `String.replace` calls let filled user data be scanned again.
     A device named `{{aegis:runtime}}` had its text replaced by the runtime `<script>` tag, and
     a replacement string interprets `$&`, `` $` `` and `$'`.
   - **How it was found:** the SEC-SLOTS fuzz, before any measurement. A regression test covers
     it.

## Security

- **What is new and private:** the filled page carries user data, the view token and the CSRF
  token, which until Sprint 4 travelled only in a `no-store` API response (header). It is
  `no-store` with `Vary: Cookie` and is never served without a valid session (302 to login,
  empty body). The E2E suite checks that two users get different tokens, and that public files
  (templates, maps, manifests) are byte-identical for both and contain none of their data.
- **Escaping:**
  - text is HTML-escaped;
  - attributes come from a closed list;
  - the resume block is script-safe JSON;
  - a template is checked once, at start-up.
- **Defence in depth:** markup in state is already refused by the VSA grammar, before the
  projector. The projector is still fuzzed with values the grammar would refuse.
- **CSP is unchanged.** One runtime hash; the JSON data block is never executed.
- **Measured:**
  - security suite (matrix, fuzzing) and SEC-SLOTS: results in the Sprint 5 report;
  - projector fuzz (`tests/security/slots-projector.test.mjs`): 17 hostile values in every slot
    kind, hostile keys, the item limit, and template refusal;
  - E2E (`tests/e2e/sprint5-slots.spec.mjs`): hostile names stored in PostgreSQL shown as text,
    or refused, failing closed.

## Alternatives

| Option | Result | Kept? |
|---|---|---|
| Sprint 4 boot path (preloads) | 497 ms cold paint against Astro's 366 (4G) | no: superseded by the decision |
| Inline the state as JSON and let the runtime render | Still waits for the runtime to paint: a blank screen until JavaScript runs | no: it is a mistake the decision lists |
| SSR running components per request | The cost of a classic SSR | no: Zero Per-Session Rendering |
| Slots in a separate request (an HTML fragment fetched by the runtime) | A waterfall before painting | no |
| **Compiled template + slot map, filled by index** | First paint with the HTML; the server only substitutes | **yes** |
| Resume data as `<template>` instead of a JSON `<script>` | Keeps the E2E "exactly one script element" assertion unchanged | no: the brief prescribes the JSON script block. The one E2E assertion was adapted to count executable scripts (Sprint 5 report, "Criterios cuestionados") |

## Consequences

- **The DOM variant's page is personal.** It cannot be served from a shared cache; the templates
  behind it can.
- **Before the runtime runs**, the page reads complete. A form submitted before the runtime
  script executes falls back to a native POST, which the host answers with 405. Once the runtime
  has run (it is `defer`), every action is captured and, if the view is not mounted yet, queued
  (ADR-013).
- **Visual and Pure** still use the Sprint 4 boot page (ADR-012).
- **Sprint 6** can compact the wire by slot index: the indices exist now and are stable for a
  build.
