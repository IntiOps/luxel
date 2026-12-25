# Luxel 0.4.1 release notes

Release date 2026-12-25. `0.4.1` is a patch release: the code of `0.4.0` with one fix, in the types of
`@luxel-framework/server`. **`0.4.0` shipped a typing regression**: a program that compiled on `0.3.1` could stop
compiling on `0.4.0` though it used nothing new. The `0.4.0` notes did not state it, and the release gate did
not catch it, because no type test passed a value of a screen's `types.complete` to a write. The type test
added with the fix now does. No new feature, and nothing changes at run time. The authoring API remains a
draft. There is no external security review, and Luxel is not "production ready"; nothing here claims WCAG or
OWASP conformance. What the [0.2.0 release notes](notes-0.2.0.md), the [0.3.0 release notes](notes-0.3.0.md),
the [0.3.1 release notes](notes-0.3.1.md) and the [0.4.0 release notes](notes-0.4.0.md) say about the release
gates, what is not done yet and the known limitations still applies, with the changes below.

| npm dist-tag | Before 0.4.1 | After publication (expected) |
|---|---|---|
| `latest` | `0.4.0` | `0.4.1` |
| `beta` | `0.2.0-beta.2` | `0.2.0-beta.2` |
| `alpha` | `0.2.0-alpha.1` | `0.2.0-alpha.1` |

The tags after publication are expected, not verified until the packages are published: read them with
`npm view <package> dist-tags`. Install this release with `npm create luxel@0.4.1`.

## What changed since 0.4.0

All published Luxel packages and the starter's generated framework dependency pins move to `0.4.1`. The full
list is in the [CHANGELOG](../../CHANGELOG.md).

- **Fixed: `types.complete` is the settled state again** (`@luxel-framework/server/screen`). In `0.4.0` the type
  `Complete<S, M>`, which a screen's `types.complete` names, also admitted a function for each part. A program
  that passed a value of that type to a write's `ctx.update` stopped compiling (TS2345, "Type 'Pending<…>' is
  not assignable to …"), though it gave no pending value. The type is as in `0.3.1`: every part required, none
  a function.
- **`ctx.snapshot` still takes a function for a part** ([ADR-073](../adr/ADR-073-load-in-parts.md)). Its
  parameter has a type of its own, which is not exported. A load in parts is written as in `0.4.0`.
- **Types only.** The fix changes a type declaration (`dist/src/screen.d.ts` of `@luxel-framework/server`) and
  no JavaScript. The protocol (VSA 0.10.0, `vsa: "0.9.0"` on the wire), the settings and the documents a host
  sends are those of `0.4.0`.
- **Runtime modules.** The ten module files are byte-identical to `0.4.0`: the core is still
  `luxel-core.273520893cdd.js`, 23 964 B raw and 8 433 B Brotli, and `late` is 650 B raw and 368 B Brotli. No
  budget changed.

## Measured and tested for this release

- A type test (`tests/types/screen/screens.tsx`) passes a value of `types.complete`, with text, money and
  collection parts, to a write's `update`, to a read's `update` and to `snapshot`, and expects an error for a
  pending function where `types.complete` is asked for. It fails on the `0.4.0` declaration.
- The JavaScript of the ten packed packages was compared, file by file, with the packages of `0.4.0` on npm:
  the only file that differs is `dist/src/build.js` of `@luxel-framework/compiler`, in the line that holds
  `COMPILER_VERSION`. The runtime module files are byte-identical.
- The suites of the release gate ran on the release tree on Linux, as for `0.4.0`.
- No size and no timing figure was re-measured: no shipped JavaScript changed.
- NOT TESTED: an application outside this repository compiled against `0.4.1`; the three source-compatibility
  notes of `0.4.0` listed under "Behaviour to review" below (they are read from the type declarations, and no
  type test covers them); everything the [0.4.0 release notes](notes-0.4.0.md) list as not tested.

## Upgrading

From `0.4.0`, pin every `@luxel-framework/*` package your app uses to `0.4.1`, re-run `npm install`, rebuild the
app, and run its tests. From `0.3.1`, read the [0.4.0 release notes](notes-0.4.0.md#upgrading) first; the three
notes at the end of the list below complete them.

### Behaviour to review in an existing app

This repeats "Behaviour to review in an existing app" of the [CHANGELOG](../../CHANGELOG.md).

- **A program written for `0.4.0` that typed a pending function against `types.complete` no longer compiles.**
  An object that holds a function for a part does not pass `satisfies typeof s.types.complete`, nor an
  annotation with that type. Give the object to `ctx.snapshot` directly. No document, example or template of
  Luxel does this.
- A program that compiled on `0.3.1` and stopped on `0.4.0` at a write's or a read's `ctx.update` with a value
  of `types.complete` compiles again, unchanged.
- Not changed by `0.4.1`, and missing from the `0.4.0` notes. Each is a point where a program that compiled on
  `0.3.1` may not compile on `0.4.0` or `0.4.1`:
  - **`LoadValues<V>`** (`@luxel-framework/server`, the lower-level API) admits a function for each path since
    `0.4.0`. A `0.3.1` program that reads a value back from an object of that type may need a narrowing
    (`typeof value === 'function'`). It stays as in `0.4.0`, and no type is added in `0.4.1`.
  - **`LoadContext.signal` is required** since `0.4.0`, in both APIs. It affects only a load context built by
    hand, for example in an app's own tests: add `signal: new AbortController().signal`.
  - **The `brotli` field of a runtime module's record is required** since `0.4.0` (the values of `modules` in
    what `buildApp` of `@luxel-framework/gateway` returns). It affects only such an object built by hand;
    `buildApp` fills it.

## Known gaps

- **There is no exported type for "the whole state, where a part may be a pending function".**
  `types.complete` and `Complete<S, M>` are the settled state, and what `ctx.snapshot` takes is not exported.
  See [GAPS.md](../../GAPS.md).
- The known limitations of `0.4.0` still apply: see the
  [0.4.0 release notes](notes-0.4.0.md#known-limitations).

The known limitations of `0.2.0` still apply: see the
[0.2.0 release notes](notes-0.2.0.md#known-limitations).
