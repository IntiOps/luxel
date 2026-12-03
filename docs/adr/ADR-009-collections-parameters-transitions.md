# ADR-009 — Collections, parameterized events and local transitions (VSA 0.4)

- Status: accepted (Sprint 4, 2026-11-29). Protocol 0.4.0.
- Changes `packages/protocol` (grammar, fixtures), the runtime (core, DOM, Canvas, bridge), both
  extension grammars, the D-mini and transfer adapters, and the manifests.

## Context

Phase 0 found two gaps:

1. **No lists, no parameters.** D-mini needed 30 `action` zones and 31 events
   (`device.select.d01`…) because VSA 0.3 had neither collection zones nor event parameters.
   - The D-mini manifest weighed 11,129 B uncompressed.
   - It would not scale to the inventories of scenarios B and C.
2. **The server sent presentation.** After a payment, the transfer delta cleared the two inputs
   (two `set` ops on `value`). That is presentation, not state, and it travelled on every
   update.

## Decision

### Collections and one typed parameter

- **Collection zone:** a new zone kind `collection {itemKind: action | text, maxItems ≤ 512,
  action?}`.
  - **Items** are state, `items: [{key, text?, disabled?}]`, with unique keys matching
    `[a-z0-9][a-z0-9_-]{0,31}`.
  - **Updates** use the new `item` op, `{op: "item", zoneId, key, state}`, which replaces one
    item, so a change never resends the list.
  - **One op per zone still holds, with one exception:** several `item` ops may name one
    collection, once per key. Mixing them with a `set` or `clear` of that collection is
    forbidden.
- **The parameter:** an event may declare **one** parameter, `param {type: "key",
  collection}`. It is sent in `EventRequest.param` and grammar-checked.
  - **Who may send it:** only that collection's items, never a plain action. The runtime only
    sends keys it received.
  - **The server is authoritative:** the adapter checks that the key names one of the user's
    items, and the store scopes everything by user.
- **Layout per renderer:**
  - `render.dom@1` gets `itemClass`: buttons for action items, `<p>` for text items, both with
    `data-zone` and `data-key`;
  - `render.canvas@1` gets `grid`, which must fit `maxItems`. Action items are hit-tested and
    are part of Pure's roving focus;
  - the semantic bridge gives one native element per item.
  - **The core knows no layout:** the conformance test "the protocol core knows no renderer
    field" still passes.

### Local transitions

- **Declaration:** `action.onSuccess {clear?: inputZoneIds[], focus?: inputOrActionZoneId}`.
  The runtime applies it after a successful answer, and the server stops sending it.
- **Presentation only:** `clear` may name only input zones, whose typed value is local state.
  `focus` may name only input or action zones. A transition that targets the balance or a status
  zone is a grammar error (fixtures 79 and 80).
- **Collection items** have no `onSuccess`.

## Alternatives considered

| Option | Result | Kept? |
|---|---|---|
| Keep one zone and one event per item (0.3) | 36 zones and 31 events for D-mini; no scaling | no |
| Free-form parameters (a payload field per event) | unbounded; would reopen the closed grammar | no |
| A whole-collection `set` on every change | resends 30 items per selection (about 2 KB in D-mini) | no; `item` ops instead |
| Several parameters per event | not needed by any scenario so far; more grammar to fuzz | no (one bounded key) |
| A server-driven "clear" op kept in the delta | presentation would keep travelling on every update | no; `onSuccess` |

## Measurement

- **D-mini manifest:**
  - 36 → **6 zones** and 31 → **2 events** (H-PROTO 0.4 allows ≤ 1 collection and ≤ 3 events);
  - 11,129 → **2,606 B** uncompressed (−77 %), and 1,153 → **830 B** Brotli.
- **Transfer manifest:** 2,886 → 2,931 B (+45 B for `onSuccess`).
- **Delta of a transfer:** it loses its two input-clearing ops; the measured response size is in
  the Sprint 4 report.
- **Fuzzing** (security suite):
  - 177 hostile or unknown parameters against the gateway, all refused (400), with no change of
    selection, version or actions;
  - 113 against the HTMX panel, all refused;
  - 21 new invalid fixtures for the grammar.
- **A bug found by the E2E suite and fixed before measuring:** the old one-op-per-zone rule
  rejected a selection that moves (two `item` ops on one zone). The gateway answered 500 on its
  own output. The rule above replaced it, with fixtures 31, 86 and 87.

## Consequences

- **Runtime size:** the universal runtime grew; Brotli per module is in the Sprint 4 report.
- **Text items** are painted by Visual and the bridge, but no scenario uses them yet, so they
  have no E2E test.
- **A collection's item set** comes from the server's state. If it changes shape (items added
  or removed), the DOM renderer reconciles by key, but Visual's semantic bridge creates its item
  elements at mount. That is enough for D-mini (fixed keys) and is a known limit for scenarios
  with dynamic lists.
