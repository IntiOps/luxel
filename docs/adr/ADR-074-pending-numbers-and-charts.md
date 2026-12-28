# ADR-074: pending numbers and charts, in the module only their page loads

- Status: **PROPOSED** (2026-12-25). Design proposal only: no code, nothing measured. The number was reserved by
  ADR-073 decision 19. Asked for by the owner in ADR-073 amendment 5, decision 5: numbers and charts do not
  enter 0.5.0 unless as a module that only the page that declares them loads.
- Depends on: ADR-073 (load in parts).

## Context

- A load may leave a text, an amount or a collection pending (ADR-073 decision 1, `mayBePending`). A number, a
  number list (a chart), a status and the options of an input may not.
- A number zone has no empty state in the grammar, and the projector has no empty form for one: no attribute
  for a missing number, `0` for a missing value of a list (ADR-073 decision 19). A pending chart drawn with
  zeros would be a false chart.
- The runtime already has the module `numeric` (289 B raw on this branch), "loaded only by a view with a number
  zone" (`packages/runtime/src/modules/numeric.ts`); the host decides it per page (`modulesFor`). A page with no
  number zone never downloads it.
- The starter's heaviest page has 13 B left under its JavaScript budget in the 0.5.0 development tree; the core has
  97 B under its ceiling. Neither is raised.

## Proposal

1. **Every byte of script this needs goes in `numeric`.** Not the core, not `late`. The pages that pay are the
   pages that declare a number or a chart; every other page keeps its bytes, to be proved by hash against the
   release before it, as amendment 4 was.
2. **The empty form is the server's, not the browser's.** For a pending number zone the document carries the
   template's element without the attribute the number writes (or, for a list, without its children's values),
   plus `aria-busy="true"`. The projector gets an explicit "pending" case; it never writes `0` for a value it
   does not have.
3. **The follow-up brings it like any value**: one part per pending number zone, applied by `numeric` as a
   settled number is today.
4. **One grammar value**, with its own review: the pending state of a number zone (ADR-073 decision 19 already
   says a pending number needs one). Specification number shared with ADR-076 if both ship in the same release.
5. **Still excluded:** a status zone (owner decision 11 of ADR-073: never), input options (an ADR of their own),
   the Canvas renderer (answered whole, ADR-073 decision 6).

## What must be measured before this can be accepted

- `numeric` after the change, raw and Brotli, and the heaviest page that loads it in the starter and in the lab,
  against their budgets. A page with a chart and pending values loads core, `numeric` and `late`: that sum is
  the one that matters and it is not known.
- That a page without a number zone is byte for byte unchanged (document, manifest, policy, modules).
- What a chart with no values looks like in each renderer, and what assistive technology is told while it is
  busy and when the values arrive.

## Questions for the owner

1. Is a chart shown empty and busy acceptable, or must a pending chart keep its place with a fixed size (which
   the author would have to declare)?
2. If the heaviest chart page does not fit with `late`, such a page is answered whole (as any page without
   room for the module is today). Is that acceptable as the first version?
