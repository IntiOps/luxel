# Luxel 0.2.2 release notes

Release date 2026-12-21. `0.2.2` is a patch release of the 0.2.0 line: the code of `0.2.0` with one change to
the runtime, superseding reads ([ADR-071](../adr/ADR-071-reads-supersede.md), issue #11). Version `0.2.1` was
never published; its number is skipped. The authoring API remains a draft. There is no external security review, and Luxel is not "production ready"; nothing here claims
WCAG or OWASP conformance. What the [0.2.0 release notes](notes-0.2.0.md) say about the release gates, what is
not done yet and the known limitations still applies, with the additions below.

| npm dist-tag | Before 0.2.2 | After publication (expected) |
|---|---|---|
| `latest` | `0.2.0` | `0.2.2` |
| `beta` | `0.2.0-beta.2` | `0.2.0-beta.2` |
| `alpha` | `0.2.0-alpha.1` | `0.2.0-alpha.1` |

The tags after publication are expected, not verified until the packages are published: read them with
`npm view <package> dist-tags`. Install this release with `npm create luxel@0.2.2`.

## What changed since 0.2.0

All published Luxel packages and the starter's generated framework dependency pins move to `0.2.2`. The full
list is in the [CHANGELOG](../../CHANGELOG.md).

- **A newer read supersedes the read in flight.** A read is an event with `effect: 'read'`. When a person sends
  a read while another read of the same view is pending, the older request is aborted and its answer is never
  shown. A read that asks the same thing again is dropped. A press of the poll module never replaces a read.
- **A read does not lock the view.** While a read is in flight, only the action that sent it is busy and
  nothing is disabled. A write pressed while a read is pending is sent at once and the read is aborted.
- **Writes are unchanged.** One write in flight, the view waits, and the event id and version are kept for a
  retry. An event whose view was unmounted settles nothing, for a read or a write, as in `0.2.0`.
- **No authoring, manifest, protocol or server change.** The protocol package and the security tests are as in
  `0.2.0`. The outcome `superseded` of `event:settled` is new: it is only a read replaced by a newer event.
- **Core runtime module.** `luxel-core.b970e99efe46.js`, 23 452 B raw and 8 263 B Brotli (`0.2.0`: 23 066 B and
  8 144 B). The other eight module files are byte-identical to `0.2.0`.

## The core budget (owner decision)

The `0.2.0` core was at its budget exactly (8 144 B Brotli), so superseding reads (+119 B) do not fit in it.
The owner raised the core budget to **8 264 B** Brotli on 2026-12-21 (ADR-071 decision 10) and accepted that
the core is now above 8 KiB (8 192 B), the limit the criterion H-RUNTIME-MODULES states. The frozen criteria
files keep their text; read with their figures, the `0.2.2` core exceeds the budget. See
[`docs/criteria-13.5-notes.md`](../criteria-13.5-notes.md) and claim 2 in [`docs/claims.md`](../claims.md).
The core is 1 B under the new budget: the next change to the core needs a decision.

## Measured for this release

- The sizes above, measured on the `0.2.2` build with Brotli quality 11 on Node.js 26.13.1.
- No timing figure of `docs/claims.md` was re-measured on `0.2.2`. Each timing figure says the code it was
  measured on.

## Upgrading

From `0.2.0`, pin every `@luxel-framework/*` package your app uses to `0.2.2`, re-run `npm install`, rebuild the
app, and run its tests. There is no authoring, manifest, protocol or server change, and no configuration change.
A test that expects a control to be disabled while a read is in flight must change: only the action that sent
the read is busy. From earlier releases, follow [Upgrading to 0.2.0](../guide/upgrading-0.2.0.md) first.

## Known gaps

These are tracked in issue #14 of the public repository. None is specific to one application.

- **A press during a write is dropped** (P15): while a write is in flight, a new read or write is ignored.
- **A collection that sent a read shows no busy mark.** Only an action zone that sends a read is marked.
- **A late resync can replace a newer read.** A read answered while the view asks for its state again is
  replaced by that state, as in `0.2.0`.
- **The poll mark is passed by the DOM renderer only.** On Luxel Visual (Canvas) a poll's press could supersede a
  person's read: NOT TESTED.
- **A row's change event waits behind a read in flight**, while a write supersedes a pending read.
- **The work that guides of `0.2.0` announced for 0.2.1 is not in this release**: marking replaced cells
  (U+FFFD), the decision on invalid option and item keys, per-intent pending records and automatic replacement
  of invalid text for hand-written adapters. The guides now say "a later 0.2.x release".

The known limitations of `0.2.0` still apply: see the
[0.2.0 release notes](notes-0.2.0.md#known-limitations).
