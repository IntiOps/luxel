# Luxel 0.4.0 release notes

Release date 2026-12-23. `0.4.0` is a minor release: the code of `0.3.1` with one addition, the initial load of
a page may arrive in parts ([ADR-073](../adr/ADR-073-load-in-parts.md)). A page whose load gives no pending
value gets the document, the manifest bytes and the requests of `0.3.1`. The authoring API remains a draft.
There is no external security review, and Luxel is not "production ready"; nothing here claims WCAG or OWASP
conformance. What the [0.2.0 release notes](notes-0.2.0.md), the [0.3.0 release notes](notes-0.3.0.md) and the
[0.3.1 release notes](notes-0.3.1.md) say about the release gates, what is not done yet and the known
limitations still applies, with the changes below.

| npm dist-tag | Before 0.4.0 | After publication (expected) |
|---|---|---|
| `latest` | `0.3.1` | `0.4.0` |
| `beta` | `0.2.0-beta.2` | `0.2.0-beta.2` |
| `alpha` | `0.2.0-alpha.1` | `0.2.0-alpha.1` |

The tags after publication are expected, not verified until the packages are published: read them with
`npm view <package> dist-tags`. Install this release with `npm create luxel@0.4.0`.

## What changed since 0.3.1

All published Luxel packages and the starter's generated framework dependency pins move to `0.4.0`. The full
list is in the [CHANGELOG](../../CHANGELOG.md).

- **A load may leave values pending.** Give a value of `ctx.snapshot` as a function that returns the value or a
  promise of it. The function is not called for the document: the page arrives with its settled values and asks
  for the pending ones itself, at once, in one read answered in parts (the read of `0.3.0`), and paints each
  when it arrives. While it is pending the zone is empty; from the first line of that read it is
  `aria-busy="true"`. Text, amount and collection zones only, at most `LUXEL_PARTS_MAX` per load. No new
  component, property or declaration in the view or in the contract. See
  ["A load may leave values pending"](../guide/server.md#a-load-may-leave-values-pending).
- **A read accepts a function too**: `ctx.set(path, () => …)` and, in a screen file, `ctx.update({ total: () => … })`.
  A load's context has `ctx.signal`, which aborts when the request of a whole page or of a state read is
  closed, and when the time limit passes.
- **Without JavaScript** the browser is sent once to the same address with the mark `?whole` and receives the
  complete page. `LUXEL_PARTS=0` turns the feature off: every page is answered whole, as in `0.3.1`.
- **Specification number and wire value.** The specification is VSA 0.10.0: it reserves the event `luxel.load`
  and the zones `luxel-load` and `luxel-load-status`. **Every message keeps `vsa: "0.9.0"` on the wire.** That
  value now covers the specifications 0.9.0, 0.9.1 and 0.10.0, and peers cannot negotiate them by version: a
  client learns that a view has the load again from its manifest and its document.
- **Runtime modules.** The core is byte-identical to `0.3.1`: `luxel-core.273520893cdd.js`, 23 964 B raw and
  8 433 B Brotli (ceiling 8 530 B). The lazy module `late` is `luxel-late.731935a81d45.js`, 650 B raw and
  368 B Brotli (`0.3.1`: 553 B and 320 B; budget 2 048 B). The other eight module files are byte-identical to
  `0.3.1`. The runtime's manifest (`runtime-manifest.json`) changes in three places: its version, the entry of
  `late`, and a mark on the DOM renderer, which is the one that paints the pending values of a load.
- **Compiled manifest.** The manifest of a view that is not static and has a bound text, amount or collection
  declares two zones and one event more. The host serves a second file without them to a page that holds no
  pending value.
- **Diagnostics.** `LUXEL-E078`: a zone or an event with a reserved name. `LUXEL-W006` (a warning): a page whose
  load declares a pending value has no room in `jsBudgetKiB` for `late`. A host does not start
  when the load of a static public view gives a pending value (the existing start code `LUXEL-S043`). New log
  reason `luxel.parts` / `part-budget`.
- **Starter.** Its `jsBudgetKiB` is 9.35 KiB (it was 9), so that its heaviest page can load `late`.

## Measured and tested for this release

- The sizes above, measured on the `0.4.0` build with Brotli quality 11 on Node.js 26.13.1. The starter's
  heaviest page (core and collection) is 9 189 B, and 9 557 B with `late`: 17 B under its budget of 9.35 KiB
  (9 574 B). The lab's heaviest page is 9 379 B of 9 472 B (9.25 KiB, unchanged); its loads give no pending
  value.
- Tested in Chromium, Firefox and WebKit (Playwright builds, `tests/e2e/load-parts.spec.mjs`): the document and
  the read that follows it, a page of two views, a pending value that fails, a write sent after the first line
  of that read, a person's read that replaces it (the limitation below), the page without JavaScript, and the
  whole answers (`?whole`, `LUXEL_PARTS=0`, a budget with no room).
- Tested without a browser. On a host (`tests/security/load-parts-host.test.mjs`,
  `load-parts-whole.test.mjs`): the read needs the page's session, CSRF token and view token and is refused
  without them; a pending value that rejects answers a generic 500 with no message; a client that leaves a
  whole answer aborts the load's signal. At the gateway, with the identity hooks
  (`tests/security/parts-guard.test.mjs`): the read is authorized by the load's policy, and a session revoked
  or a token expired between lines sends nothing more.
- No timing figure of `docs/claims.md` was re-measured on `0.4.0`, and no figure is claimed for how much sooner
  a page paints.
- NOT TESTED: pending values of a load on a real host under `identity.mode: "gateway-jwt"`, in a cluster of
  hosts, or behind the two fronts of `npm run test:e2e:fronts`; Safari on a device; a screen reader.

## Upgrading

From `0.3.1`, pin every `@luxel-framework/*` package your app uses to `0.4.0`, re-run `npm install`, rebuild the
app, and run its tests. Nothing has to change in an app that does not use the feature, unless it uses one of
the reserved names below. From `0.3.0` or earlier, read the [0.3.1 release notes](notes-0.3.1.md#upgrading)
first.

### Behaviour to review in an existing app

This repeats "Behaviour to review in an existing app" of the [CHANGELOG](../../CHANGELOG.md).

- A page whose load gives no function is unchanged: the same document, the same manifest bytes, the same
  requests. A page that already fetched `late` (it receives a read in parts) fetches 48 B more.
- **An app that already has a zone `luxel-load` or `luxel-load-status`, or an event `luxel.load`, no longer
  builds** (`LUXEL-E078`): rename it. A manifest registered at run time with those names is refused too.
- **`?whole` is reserved** on a page address: it asks for the page with every value. A page ignored its query
  string before; a dynamic surface that reads a parameter named `whole` should rename it.
- `luxel check` prints `LUXEL-W006` only for a page with a view whose load declares a pending value (a function
  written as a value in the load's own text) and that fits its `jsBudgetKiB` by less than 368 B. It is a
  warning. A function given by name is not seen by the check; the host then logs `luxel.parts` /
  `part-budget`.
- `ctx.signal` of a load aborts when the client of a whole page or of a state read leaves.
- The compiled manifest of a view that is not static and has a bound text, amount or collection declares two
  zones and one event more; a tool that reads `manifests/*.json` sees them.
- A hand-written `ViewAdapter.load` is called with a second argument (the pass); ignoring it is correct.
- A page with pending values runs its load twice (the document, then the read), and loads `late` at start: it
  counts in `jsBudgetKiB`, and a page without room for it is answered whole.
- The function of a pending value runs outside the load's transaction, may run more than once and may be
  abandoned: keep it a read, use a pool, and pass it `ctx.signal`.

## Known limitations

These are accepted for `0.4.0` and documented, not fixed. The full list is under "Open with answers in parts"
in [GAPS.md](../../GAPS.md).

- **Pending zones can stay empty with no message.** The read that follows the document can be replaced, and a
  replaced read is not a failed read, so no alert is shown. In each case below the zones stay empty, not busy,
  until an answer sets them or the page is reloaded:
  - **A write sent before the first line of that read arrives.** (After the first line the read is asked
    again when the write has settled.) If a person can press a control in the first moments of the page, have
    its handler set those values too.
  - **A read of the page sent by the person while that read is in flight** (a search, a page of rows).
  - **The module `late` fails to load** while JavaScript is on (the network fails for that one file, or its
    integrity check fails). Nothing asks for the pending values, and the no-JavaScript refresh does not apply.
- **There is no retry control.** When the read fails (a value fails or takes longer than `LUXEL_PART_MS`, the
  session ended, the network is down) the page shows the event failure message in an alert, the settled values
  stay and the zones still pending are empty. Only a reload asks again.
- **Do not give as pending a collection that an event inserts into.** To bound the list after an insert the
  framework runs the load inside the write and calls that collection's function, which runs on its own
  connection and does not see the row just written: the write is refused. Give such a collection settled.
- **The specification is VSA 0.10.0 and the messages say `vsa: "0.9.0"`** (above). A runtime older than `0.4.0`
  given a manifest with the reserved names sees one more action zone with no element.
- **`LUXEL-W006` reads the load's own text.** A pending value given by name, or built by a helper outside the
  load, is not seen by `luxel check`; a project that was not built is not checked for it.
- Only text, amount and collection zones may be pending. A number, a status, a chart and the options of an
  input may not. Luxel Visual (the experimental Canvas renderer) answers such a page whole.
- The first line of the read repeats the settled state, and answers in parts are not compressed.
- The known gaps of `0.3.1` still apply, among them: there is no limit on how many answers in parts are open
  at once. See the [0.3.1 release notes](notes-0.3.1.md#known-gaps).

The known limitations of `0.2.0` still apply: see the
[0.2.0 release notes](notes-0.2.0.md#known-limitations).
