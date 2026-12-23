# Luxel 0.3.1 release notes

Release date 2026-12-23. `0.3.1` is a patch release: the code of `0.3.0` with one change in the host, the
admission of reads answered in parts ([ADR-072](../adr/ADR-072-answer-in-parts.md), "Amendment (2026-12-22,
0.3.1): admission"), and one fix in the runtime, a request that is given up is cancelled in WebKit. No new
feature. An app that does not use answers in parts gets the answers of `0.3.0`. The
authoring API remains a draft. There is no external security review, and Luxel is not "production ready";
nothing here claims WCAG or OWASP conformance. What the [0.2.0 release notes](notes-0.2.0.md), the
[0.2.3 release notes](notes-0.2.3.md) and the [0.3.0 release notes](notes-0.3.0.md) say about the release gates,
what is not done yet and the known limitations still applies, with the changes below.

| npm dist-tag | Before 0.3.1 | After publication (expected) |
|---|---|---|
| `latest` | `0.3.0` | `0.3.1` |
| `beta` | `0.2.0-beta.2` | `0.2.0-beta.2` |
| `alpha` | `0.2.0-alpha.1` | `0.2.0-alpha.1` |

The tags after publication are expected, not verified until the packages are published: read them with
`npm view <package> dist-tags`. Install this release with `npm create luxel@0.3.1`.

## What changed since 0.3.0

All published Luxel packages and the starter's generated framework dependency pins move to `0.3.1`. The full
list is in the [CHANGELOG](../../CHANGELOG.md).

- **Admission of reads answered in parts.** Each pending value of a read that answers in parts takes one
  rate-limit token from a bucket of its own: the key `p:<session>` of `rateLimiter`, beside the `s:<session>`
  key that admits every event. The bucket has the limiter's burst and refill (by default 30 pending values,
  then 10 per second, per session). When the tokens are there the answer leaves in parts, as in `0.3.0`. When
  one is missing the read is **answered whole**: the host waits for its values (at most `LUXEL_PARTS_TOTAL_MS`)
  and sends one ordinary answer, as with `LUXEL_PARTS=0`.
- **No request is refused because of this.** The parts bucket is not the bucket that admits requests, so no
  read or write gets a `429` it did not get in `0.3.0`.
- **Admission is in the host only.** It changes nothing in the runtime modules, the protocol (VSA 0.9.1), the
  authoring API or the settings. New log reason: the event `luxel.parts`, level `warn`, with reason
  `part-whole` and the number of pending values.
- **Fixed: a request that is given up is cancelled in WebKit (Safari).** Since `0.2.2` a superseded read
  ([ADR-071](../adr/ADR-071-reads-supersede.md)) could stay open on the network in WebKit until the server
  answered, and a request that passed its 15 s timeout was not ended, so the page reported no network error for
  it. Nothing wrong was painted. The runtime now holds the request's abort signal until the request ends.
  Chromium and Firefox were not affected.
- **Runtime modules.** Core `luxel-core.273520893cdd.js`, 23 964 B raw and 8 433 B Brotli (`0.3.0`: 23 963 B
  and 8 445 B). The other nine module files are byte-identical to `0.3.0`. No budget changed.
- **Documentation.** The uncompressed first line of an answer in parts, measured against the compressed whole
  answer: [ADR-072-first-line-measurement.md](../adr/ADR-072-first-line-measurement.md). Compression of parts is
  not implemented.

## Measured for this release

- The sizes above, measured on the `0.3.1` build with Brotli quality 11 on Node.js 26.13.1. The starter's
  heaviest page (core and collection) is 9 189 B, 27 B under its budget of 9 KiB.
- In Playwright's WebKit, with a proxy that holds a read and records when the browser closes it: before the fix
  24 of 60 superseded reads were not cancelled and none of 4 unanswered requests was ended by the timeout; after
  it, 0 of 100 and 0 of 4. Safari on a device was NOT TESTED.
- No timing figure of `docs/claims.md` was re-measured on `0.3.1`.
- NOT TESTED: admission with the shared PostgreSQL limiter across nodes (the limiter contract is the same
  `take`); admission in a browser (the runtime already paints a whole answer, and nothing in it changed).

## Upgrading

From `0.3.0`, pin every `@luxel-framework/*` package your app uses to `0.3.1`, re-run `npm install`, rebuild the
app, and run its tests. There is no authoring, manifest, contract or settings change. From `0.2.3` or earlier,
read the [0.3.0 release notes](notes-0.3.0.md#upgrading) first.

### Behaviour to review in an existing app

This repeats "Behaviour to review in an existing app" of the [CHANGELOG](../../CHANGELOG.md).

- An app that does not pass a promise to `ctx.set` is not affected by admission.
- **In WebKit, a request that is given up now ends on the network.** A server that counted on a superseded read
  running to its end in Safari no longer can; reads must be idempotent and may be discarded since `0.2.2`.
- **Painting, in an app that uses answers in parts.** Once a session has spent its parts budget (for example
  more than 30 pending values in a burst with the default limiter), its reads answer whole until the bucket
  refills: all their values paint at once instead of settled first.
- **A read answered whole fails as a whole.** If one of its pending values fails or passes
  `LUXEL_PARTS_TOTAL_MS`, the event fails and the settled values are not sent either, as with `LUXEL_PARTS=0`.
- **Keep `LUXEL_PARTS_MAX` well below the burst of `rateLimiter`.** A read with more pending values than the
  burst (30 by default) can never be answered in parts. To give a session a larger or a smaller parts budget,
  size `rateLimiter` in your bindings; no setting is added.
- **A custom `rateLimiter`** now also receives keys that start with `p:`, one more key per session that has
  used parts.
- A page that logs `part-whole` in normal use asks for more pending values than its budget allows: see
  ["Answers in parts"](../guide/production.md#answers-in-parts) in the production guide.

## Known gaps

The full list is under "Open with answers in parts" in [GAPS.md](../../GAPS.md).

- **This is a budget per session, not a limit on concurrency.** Nothing counts the answers open at once, across
  sessions or within one. A read answered whole still holds its connection until its values settle and still
  runs their computations: a burst degrades to the behaviour of `0.2.3`, it does not become cheaper. Size the
  connection limits of the proxy, the host and the data source for it, or set `LUXEL_PARTS=0`.
- **Concurrent reads of one session** may both be answered whole where one would have fitted; nothing is
  refused.
- **Parts tokens taken before one was missing are not returned.**
- The known gaps of `0.3.0` still apply: see the [0.3.0 release notes](notes-0.3.0.md#known-gaps).

The known limitations of `0.2.0` still apply: see the
[0.2.0 release notes](notes-0.2.0.md#known-limitations).
