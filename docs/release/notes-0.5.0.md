# Luxel 0.5.0 release notes

Release date 2026-12-26. `0.5.0` is a minor release: the code of `0.4.1` with a link for the pending zones of a
load in parts, a wider `LUXEL-W006`, a named public type for the values of a load that may hold pending parts,
reads of different zones that wait for each other instead of superseding, `scope` on table header cells, and a
release gate that checks the public types against the previous release. **It has source-breaking changes**,
listed by name under "Upgrading". Luxel 0.5.0 is the current stable line for components listed as
production-ready. The authoring API remains stabilizing, and external security review plus
people-led accessibility study remain open assurance tasks. Nothing here claims WCAG or OWASP conformance. What the
[0.2.0 release notes](notes-0.2.0.md), the [0.3.0 release notes](notes-0.3.0.md), the
[0.3.1 release notes](notes-0.3.1.md), the [0.4.0 release notes](notes-0.4.0.md) and the
[0.4.1 release notes](notes-0.4.1.md) say about the release gates, what is not done yet and the known
limitations still applies, with the changes below.

> **Historical assurance record:** at the time this release line was published, there was no external
> security review. There is no external security review for the overall project under the same historical
> record, and Luxel used the blanket historical label "not "production ready"". That blanket
> label is obsolete for current publication. The current 0.5.0 status is component-specific:
> core runtime, VSA protocol, build/check/test tools, luxel-host and gateway-jwt are production-ready;
> authoring API and Luxel Visual remain separately classified.

| npm dist-tag | Before 0.5.0 | After publication (expected) |
|---|---|---|
| `latest` | `0.4.1` | `0.5.0` |
| `beta` | `0.2.0-beta.2` | `0.2.0-beta.2` |
| `alpha` | `0.2.0-alpha.1` | `0.2.0-alpha.1` |

The tags after publication are expected, not verified until the packages are published: read them with
`npm view <package> dist-tags`. Install this release with `npm create luxel@0.5.0`.

## What changed since 0.4.1

All published Luxel packages and the starter's generated framework dependency pins move to `0.5.0`. The full
list is in the [CHANGELOG](../../CHANGELOG.md).

### Load in parts: a pending zone no longer stays empty without a word

A document whose load leaves values pending ([ADR-073](../adr/ADR-073-load-in-parts.md), amendments 4 and 5)
now carries, in each view that has them, a link to the same page with `?whole` (the address the no-JavaScript
refresh already used), inside a polite live region.

- **Its text** is the framework's: `Reload the page`, or `Volver a cargar la página` on a page whose language is
  Spanish. An app declares nothing for it and cannot change it. No new component, property or message key.
- **When it is seen**: at once under the alert when the automatic read failed or was refused (it is the retry;
  `0.4.x` had none); 8 seconds after the document when that read was never sent (the module `late` did not load,
  the runtime did not start, a press was dropped). Never while the read is in flight or after it ended without a
  failure, however slow a value is. The 8 seconds are a constant, not a setting, and hold under
  `prefers-reduced-motion`, also in an app whose stylesheet shortens every animation for it.

### Content-Security-Policy: what changes, exactly

A document that holds pending values is sent with **one more source expression in `style-src`**:
`'sha256-YK0XaWSg8CbdDXBRfPu5U9y9ZJy6KNBU/YTY8Qigp54='`, the hash of one constant `<style>` the host writes into
that document (it decides when the link is seen). The value is the same for every app, page, session and
request of this version. No directive is added or removed, `script-src` is the same, and there is no
`'unsafe-inline'` or `'unsafe-hashes'`.

A document without pending values (the load gives none, the address has `?whole`, `LUXEL_PARTS=0`, or the page
has no room for the module `late`) has neither the style nor the hash: its policy is that of `0.4.1`.

If you pin or compare the policy of your pages (a proxy rule, a monitor, a snapshot test), expect this value on
the documents that hold pending values.

### `LUXEL-W006` reads the shape of what the load gives

`luxel check` names the views whose load declares a pending value from the syntax tree of the built bundle, not
from the load's text: a function written in place, a name bound to a function (in the load, at the top of the
bundle, or exported by a JavaScript file of the app the bundle imports), a call of a bundled function that
returns a function, a member of an object written in the bundle, either side of a condition, a nested object,
an object given by name, a spread; the load itself may be given by name. `0.4.x` saw only a function written in
the load's own text. Whether a value is pending is decided when the load runs, so a value from any other
expression is still not seen; the host log line `luxel.parts` / `part-budget` is then the only notice.

### A named public type: `CompleteOrPending`

The whole state of a load where each part is its value or a function that gives it later: what `ctx.snapshot`
takes and, in the lower-level API, what a load may return. `CompleteOrPending<S, M>` of
`@luxel-framework/server/screen` and `CompleteOrPending<V>` of `@luxel-framework/server`. Every
`types.complete` and every `LoadValues` is one; it is not accepted by a write's `update`. Types only.

`LoadValues<V>` (`@luxel-framework/server`) is the settled values of a load again, as in `0.3.1`: none a
function. A runtime module's `brotli` is optional again in `BuiltApp.modules` (`@luxel-framework/gateway`), as
in `0.3.1`; `buildApp` still always sets it. When a page has a JavaScript budget and the size of a module it
would load is not known, the host answers the page whole.

### Reads of different zones wait instead of superseding

`@luxel-framework/runtime`, the core ([ADR-071](../adr/ADR-071-reads-supersede.md), "Amendment (0.5.0): reads
of different zones"). Since `0.2.2` any newer read aborted the read in flight, so a person who pressed "next
page" and then a control that opens a panel lost the page change without a sign. Now:

- a read sent by **the same zone** as the read in flight (another page or tab of the same collection, the same
  action with other field values) supersedes it, as before;
- a read sent by **another zone** waits and is sent when the read in flight has ended, however it ends, with the
  field values and the version of that moment. Both answers are applied, in the order the controls were
  pressed. One read waits per zone: the latest press;
- a person's read sent during the automatic read of a load in parts waits for it, so the load's pending zones
  are filled (the second case of the `0.4.0` limitation "Pending zones can stay empty with no message").

No protocol, manifest, server, gateway or authoring change. Writes, row changes, a poll's own presses and the
outcomes of `event:settled` are unchanged. A read sent while a write is in flight is still dropped.

### Tables: a header cell says what it heads

`as="th"` gets `scope="col"` inside `as="thead"` and `scope="row"` in a row of an `as="tbody"` or of a
collection's item. The compiler writes it; there is no prop. The markup allowlist accepts `scope` on `th` only,
with those two values. A compiled template grows by 12 B raw per header cell. Tabs stay a group of buttons,
without `role="tab"` ([Collections](../guide/collections.md)).

### The release gate checks the public types and the packed packages

- **Suite `types-compat`** ([tests/types-compat/README.md](../../tests/types-compat/README.md)): for every export
  of the ten packages, the type checker is asked whether the previous release's declaration (from its npm
  tarball) and the tree's are assignable to each other, with the same type arguments. An added, changed or
  removed export fails the suite unless `tests/types-compat/allowlist.json` lists it with its reason and whether
  a program written for the previous release can stop compiling; an entry cannot say "no" where the checker
  computed a break. Consumer programs frozen per released version (`0.3.1`, `0.4.0`) are type-checked against
  their own version and against the tree; a known break is recorded in `expected-errors.json`, never hidden by
  editing a program.
- **Consumer check** (suite `create-luxel`): the starter is type-checked, and a second app
  (`tests/fixtures/consumer-app`) is type-checked and built from the ten packed tarballs.

### Runtime modules and sizes

- The core is `luxel-core.915e99a189c8.js`, 23 977 B raw and 8 445 B Brotli (`0.4.1`: 23 964 B and 8 433 B;
  ceiling 8 530 B). `late` is `luxel-late.8fdbde6ae0c2.js`, 654 B raw and 372 B Brotli (`0.4.1`: 650 B and
  368 B): it gives its generated button a `name`, which is how the document's style tells a page where the
  module ran. The other eight module files are byte-identical to `0.4.1`.
- The starter's heaviest page with `late` is 9 573 B of its 9 574 B budget (`jsBudgetKiB` 9.35): 1 B to spare.
  The lab's heaviest page is 9 391 B of 9 472 B. No budget changed.
- A document with pending values is larger: on the fixture page of the tests, 2 661 B raw and 1 027 B Brotli
  (was 2 262 B and 885 B).

## Measured and tested for this release

- The suites of the release gate ran on the release tree on Linux, as for `0.4.1`.
- The runtime module files were rebuilt and compared by SHA-256 with the integration build they come from;
  the sizes above are those of that build.
- NOT TESTED: an application outside this repository compiled against `0.5.0`; the opt-in specs of reverse
  proxies in front of a load in parts (`npm run test:e2e:fronts`); everything the
  [0.4.0 release notes](notes-0.4.0.md) list as not tested.

## Upgrading

From `0.4.1`, pin every `@luxel-framework/*` package your app uses to `0.5.0`, re-run `npm install`, rebuild the
app, and run its tests. From `0.4.0` or earlier, read the [0.4.1 release notes](notes-0.4.1.md#upgrading) first.

### Source-breaking changes

This repeats "Behaviour to review in an existing app" of the [CHANGELOG](../../CHANGELOG.md). A program written
for `0.4.x` can stop compiling at these two points; nothing else in the public types breaks one.

- **`LoadValues<V>`** (`@luxel-framework/server`): a program that annotated values holding a pending function
  with `LoadValues<V>` no longer compiles (TS2322 where the function is given; TS2349 where a value read back is
  called). **Change:** annotate them with `CompleteOrPending<V>`. Values given directly to `ctx.snapshot`, or
  returned from a load without an annotation, need no change.
- **`buildApp`** (`@luxel-framework/gateway`): a program that reads `brotli` of a module of its result as a
  number now gets `number | undefined`. **Change:** handle `undefined` (for an app built by `buildApp` it is
  always a number).

### Behaviour to review in an existing app

- **Separate actions that mean one choice no longer supersede each other.** Tabs or filters written as separate
  `<Action>`s, each a zone, are each sent and applied in turn, in the order pressed, instead of the newer
  aborting the older.
- **A person's read waits for a poll's read** in flight instead of aborting it.
- A read that waits shows no busy mark until it is sent, and reads are sent one at a time per view, so a slow
  read delays the reads pressed after it.
- **Content-Security-Policy**: the documents that hold pending values have one more source expression in
  `style-src` (above).
- **`LUXEL-W006`** may name views that `0.4.x` did not name: the check sees more ways of writing a pending value.
- A table's header cells carry `scope`; a test that compares an app's markup byte for byte sees it.

## Known gaps

- **A write sent before the first line of the automatic read of a load in parts** replaces that read, and the
  pending zones stay empty with no message and no link (`GAPS.md`).
- **A read sent while a write is in flight is still dropped** (ADR-071, decision 7).
- The starter's heaviest page has 1 B left in its JavaScript budget: the next change to the core, `collection`
  or `late` needs room (`GAPS.md`).
- The known limitations of `0.4.0` still apply, except where this release changes them: a person's read no
  longer replaces the read of the pending values (it waits), and a failed read or one never sent now shows the
  link above. See the [0.4.0 release notes](notes-0.4.0.md#known-limitations).
- **One intermittent test failure is not explained.** The test `tests/e2e/phase0-apps.spec.mjs:128` failed once
  in cluster mode during development. It did not fail again in more than 144 isolated and whole-suite runs, and
  the original failure kept no trace. CI now prints runner pressure at the end of each test job, to capture it
  if it returns.

The known limitations of `0.2.0` still apply: see the
[0.2.0 release notes](notes-0.2.0.md#known-limitations).
