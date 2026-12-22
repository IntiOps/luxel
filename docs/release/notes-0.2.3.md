# Luxel 0.2.3 release notes

Release date 2026-12-21. `0.2.3` is a patch release of the 0.2.0 line: the code of `0.2.2` with a busy mark for
the collection that sent a read ([ADR-071](../adr/ADR-071-reads-supersede.md) decision 11), `<Collection label>`
written as the accessible name of its list, and tests and a guide for container size queries. The authoring API
remains a draft. There is no external security review, and Luxel is not "production ready"; nothing here claims
WCAG or OWASP conformance. What the [0.2.0 release notes](notes-0.2.0.md) and the
[0.2.2 release notes](notes-0.2.2.md) say about the release gates, what is not done yet and the known
limitations still applies, with the changes below.

| npm dist-tag | Before 0.2.3 | After publication (expected) |
|---|---|---|
| `latest` | `0.2.2` | `0.2.3` |
| `beta` | `0.2.0-beta.2` | `0.2.0-beta.2` |
| `alpha` | `0.2.0-alpha.1` | `0.2.0-alpha.1` |

The tags after publication are expected, not verified until the packages are published: read them with
`npm view <package> dist-tags`. Install this release with `npm create luxel@0.2.3`.

## What changed since 0.2.2

All published Luxel packages and the starter's generated framework dependency pins move to `0.2.3`. The full
list is in the [CHANGELOG](../../CHANGELOG.md).

- **The collection that sent a read is busy, and is not disabled.** While a read sent by an item of a
  collection (a page, a tab) is pending, the collection's list carries `aria-busy="true"`; it is `"false"` once
  the read ends. Nothing is disabled, so another page or tab can be pressed, and that press supersedes. The
  framework adds no indicator: a rule such as `.pager[aria-busy="true"]` is the app's CSS. In the page, a
  collection's items are now disabled only when the server says so.
- **`<Collection label>` is the accessible name of the list.** The compiler writes the label as the list
  element's `aria-label`; a list that is a `<div>` (the default) also gets `role="group"`. A collection without
  a label is compiled as before. No new prop. Templates of views with a labelled collection change, and their
  hashes with them.
- **Container size queries are covered by tests and by the guide.** `container-type`, `container-name`, the
  `container` shorthand and `@container (…)` already worked; nothing in the compiler changed for them. See
  ["Container queries"](../guide/views.md#container-queries). Container style queries are not supported, as
  before.
- **Writes are unchanged.** One write in flight, the view waits, and a write marks no collection.
- **No authoring property, manifest, protocol, wire or server change.** The structural markup check of
  `@luxel-framework/check` allows the new `aria-label` and `role="group"` on a collection's list, and nothing
  more.
- **Runtime modules.** Core `luxel-core.55f2bf77b32b.js`, 23 421 B raw and 8 259 B Brotli (`0.2.2`: 23 452 B
  and 8 263 B). Collection `luxel-collection.5484af0bb18e.js`, 1 665 B and 747 B (1 617 B and 726 B). The
  experimental Canvas module `luxel-canvas.e611511c77be.js`, 19 144 B and 6 639 B (19 140 B and 6 641 B). The
  semantic bridge `luxel-bridge.2e39880015d7.js`, 3 499 B and 1 428 B (3 356 B and 1 391 B). The other five
  module files are byte-identical to `0.2.2`. No budget and no size limit changed: the core budget is 8 264 B
  Brotli and the budget of a lazy module is 2 048 B Brotli.

## Measured for this release

- The sizes above, measured on the `0.2.3` build with Brotli quality 11 on Node.js 26.13.1.
- No timing figure of `docs/claims.md` was re-measured on `0.2.3`. Each timing figure says the code it was
  measured on.

## Upgrading

From `0.2.2` or `0.2.0`, pin every `@luxel-framework/*` package your app uses to `0.2.3`, re-run `npm install`,
rebuild the app, and run its tests. There is no authoring, manifest, protocol or server change, and no
configuration change. From earlier releases, follow [Upgrading to 0.2.0](../guide/upgrading-0.2.0.md) first.

### Reads must be idempotent (since 0.2.2)

Since `0.2.2` a newer read supersedes the read in flight. The page aborts the older request and never shows its
answer, but the server may already be running it: **a superseded read may still commit on the server.** A read
handler that steps or toggles relative to stored state ("next page", "flip the sort order") then drifts from
what the page shows. Make every read handler idempotent: send the absolute target (the page number, the sort
order) in the event's parameter or fields. An app that upgrades from `0.2.0` should review its read handlers
for this. See ["Reads must be idempotent"](../guide/server.md#reads-must-be-idempotent) in the server guide.

### Behaviour to review in an existing app

This is the section of the same name in the [CHANGELOG](../../CHANGELOG.md).

- **Every `<Collection label>` is now spoken text.** Assistive technology reads it as the name of the list
  (`aria-label`; a list that is a `div` is announced as a group). Review labels that were written as internal
  names, and translate them like any other text of the view.
- **Every collection's list now carries `aria-busy`** once it has been painted by the runtime. A CSS rule on
  `[aria-busy="true"]` with no element or class in front now also applies to a list while its read is pending:
  scope such rules (`button[aria-busy="true"]`, `.pager[aria-busy="true"]`).
- **A press on a collection item while a write is pending is dropped, as before, and the item is not shown
  disabled.** Nothing new is sent; only the look of that case changed.
- A test that expects a control to be disabled while a read is in flight must change, as in `0.2.2`: nothing is
  disabled by a read. A test that expects no element with `aria-busy="true"` during a collection's read must
  change too: the collection's list is busy.

## Known gaps

These are tracked in issue #14 of the public repository. None is specific to one application.

- **A press during a write is dropped** (P15): while a write is in flight, a new read or write is ignored.
- **Luxel Visual (Canvas) draws no busy mark for a collection.** The semantic bridge sets `aria-busy` on its
  layer; neither the bridge nor the canvas was tested in a browser for this: NOT TESTED.
- **A page built in the browser by the dynamic projection module writes no accessible name** for a labelled
  collection.
- **A late resync can replace a newer read.** A read answered while the view asks for its state again is
  replaced by that state, as in `0.2.0`.
- **The poll mark is passed by the DOM renderer only.** On Luxel Visual (Canvas) a poll's press could supersede a
  person's read: NOT TESTED.
- **A row's change event waits behind a read in flight**, while a write supersedes a pending read.
- **The work that guides of `0.2.0` announced for 0.2.1 is not in this release either**: marking replaced cells
  (U+FFFD), the decision on invalid option and item keys, per-intent pending records and automatic replacement
  of invalid text for hand-written adapters. The guides say "a later 0.2.x release".

The known limitations of `0.2.0` still apply: see the
[0.2.0 release notes](notes-0.2.0.md#known-limitations).
