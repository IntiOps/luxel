# ADR-026 — Typed slots, row templates, server-computed capabilities in optional modules (VSA 0.7)

- Status: accepted (Sprint 7, 2026-11-30).
- Changes:
  - `packages/protocol`: VSA 0.7.0 — number zones, row collections (`RowDecl`), select inputs,
    integer and date inputs, rows fields, item ops insert/remove/move, message refs in error
    answers; `projection.slots@1` slot kinds `number`, `numbers`, `select`, and collection items as
    compiled parts with typed holes; closed attribute lists `NUMBER_ATTRS`, `ENUM_ATTRS`;
  - `@aegis/ui` and `@aegis/compiler`: `Select`, `Chart`, `Bar`, `Field type="integer" | "date"`,
    `Text state + stateClasses`, row item templates, `changeEvent`, `AEGIS-E043`;
  - `packages/runtime`: modules `forms` (select options) and `numeric` (number and number-list
    slots); `collection` rewritten around a compiled `<template>`; the core keeps its size;
  - `packages/gateway/src/projector.ts`: the new slot kinds;
  - `@aegis/check`: `maxRows`, `maxOptions`, `pageSize` (E046–E048).

## Decision

1. **Slot types.** A slot writes one of: text (escaped as text); an enumerated attribute (one of the
   class lists the template declares for each state of a `status()` field, written whole); a number
   (finite, bounded by the contract, written into an attribute from a closed list of SVG geometry
   attributes, with fixed text around it); a number-list (one value per child of a fixed template,
   exactly the declared length); an input's value (escaped as an attribute); a select's options.
   Money, dates and quantities are text the host formats. There is no other slot: data aimed at
   `id`, `name`, `style`, `srcdoc`, an event handler, `href`, `src`, or any free attribute is
   `AEGIS-E043` (a class attribute given data directly keeps `AEGIS-E028`).
2. **Rows.** A collection's item may be a row: cells with item texts, inputs (`Field`, `Select`),
   bars, an enumerated badge and several actions, each its own event with the row key. The compiler
   writes the item as static parts and typed holes; the projector fills each item from them and
   writes the same template, empty, as an inert `<template>` first; the runtime clones it (no HTML
   is parsed by the runtime). Slot elements are marked `data-f="<kind><index>"`; row buttons
   `data-a="<action index>"`.
3. **Everything is computed by the server.** Pagination and search are events whose answers carry
   the rows, the pager and the summary; a form's lines travel as a typed, bounded rows input
   (`[[key, ...values]]`) with every recalculation, and the server answers with the amounts and the
   total computed by PostgreSQL; charts take raw numbers and their maximum (one query) and the SVG
   engine scales. A row is recalculated on `change` (the field left, a select changed), never per
   keystroke; a change made while an answer is pending waits and is sent with the values of that
   moment. A double click on any other action still sends one event.
4. **Optional modules; the core does not grow.** Rows, ops and the template live in `collection`;
   select options in `forms`; number slots in `numeric`. A page loads a module only when its
   manifest needs it (`modulesFor`, by zone kind and input type). To keep the core at its Sprint 6
   size while it learned to decode 0.7, these moved out of it or were dropped: the protocol-version
   re-check of the SRI-pinned manifest; the browser's check of an error code against the list and
   of the code/recovery pairing (the gateway enforces both and the strict `checkEventAnswer`
   stays for the server and the fixtures); the LIMITS object (named constants are inlined); a
   message composer that counted placeholders; long runtime-only error strings.
5. **No arithmetic in the browser.** The shipped code of core, collection, forms, numeric and
   dynamic contains no arithmetic operator (`tests/conformance/no-client-compute.test.mjs`): the
   version is adopted, items are placed by key, numbers are only copied into attributes.

## Results (local; sizes are the files the host serves)

| Module | Brotli | Budget |
|---|---:|---:|
| core | 8 144 B | ≤ 8 168 B (Sprint 6) |
| collection | 726 B | ≤ 2 048 B |
| forms | 124 B | ≤ 2 048 B |
| numeric | 190 B | ≤ 2 048 B |

`/dom/secure-transfer` loads the core only; the guide core + collection + forms; agencies core +
collection; cobranza core + collection + numeric (E2E `H-MODULE-BUDGETS`).

## Consequences

- The margin of the core is 24 B again; the next core feature must still remove something first.
- The browser's error check is weaker than the reference grammar on purpose; an attacker who can
  forge same-origin HTTPS answers already controls the page.
- Row select options are fixed for the life of the page (written into the template at fill time);
  options that change with server events exist only for zone-level selects. Rows are DOM only: the
  `dynamic` module builds plain items, not rows (GAPS.md).
- Charts are a fixed component (`Chart`, `Bar`); authors do not write SVG.
