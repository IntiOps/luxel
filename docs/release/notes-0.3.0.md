# Luxel 0.3.0 release notes

Release date 2026-12-22. `0.3.0` is a minor release: the code of `0.2.3` with one addition, a read's answer may
arrive in parts ("settled-first painting", [ADR-072](../adr/ADR-072-answer-in-parts.md)). An app that does not
use it gets the answers of `0.2.3`, byte for byte. The authoring API remains a draft. There is no external
security review, and Luxel is not "production ready"; nothing here claims WCAG or OWASP conformance. What the
[0.2.0 release notes](notes-0.2.0.md), the [0.2.2 release notes](notes-0.2.2.md) and the
[0.2.3 release notes](notes-0.2.3.md) say about the release gates, what is not done yet and the known
limitations still applies, with the changes below.

| npm dist-tag | Before 0.3.0 | After publication (expected) |
|---|---|---|
| `latest` | `0.2.3` | `0.3.0` |
| `beta` | `0.2.0-beta.2` | `0.2.0-beta.2` |
| `alpha` | `0.2.0-alpha.1` | `0.2.0-alpha.1` |

The tags after publication are expected, not verified until the packages are published: read them with
`npm view <package> dist-tags`. Install this release with `npm create luxel@0.3.0`.

## What changed since 0.2.3

All published Luxel packages and the starter's generated framework dependency pins move to `0.3.0`. The full
list is in the [CHANGELOG](../../CHANGELOG.md).

- **A read may answer in parts.** In a read handler, give `ctx.set(path, promise)` (or, in a screen file,
  `ctx.update({ total: promise })`) a value that is still pending. The answer is sent without it: the page paints
  the settled values, and each pending value when it arrives, in the same response. While it is pending the
  zone is empty and `aria-busy="true"`. Text, amount and collection zones only; reads only (not loads, not
  writes). No new component, property or declaration in the view or in the contract. See
  ["A read may answer in parts"](../guide/server.md#a-read-may-answer-in-parts).
- **`ctx.signal`** in read handlers: an `AbortSignal` that aborts when nobody waits for the answer any more.
- **Every part is guarded.** Each part passes the answer checks, the collection bounds and the credential guard,
  and the session is checked again before it is sent. Under `identity.mode: "gateway-jwt"` the response gate
  runs its check before every part, and a response that delivers a session is never sent in parts.
- **On the wire** (VSA 0.9.1, transport only; bodies keep `vsa: "0.9.0"`): one `200` response of type
  `application/x-ndjson` with the header `X-Luxel-Parts`, one line per part, not compressed, with
  `X-Accel-Buffering: no`. A read with no pending value answers as before, one JSON body.
- **A write sent while a read's answer is still arriving** asks that read again after the write settles. A zone
  still pending when its read ends is emptied and is not busy.
- **Runtime modules.** Core `luxel-core.6552548662cb.js`, 23 963 B raw and 8 445 B Brotli (`0.2.3`: 23 421 B
  and 8 259 B). Collection `luxel-collection.ba868f1abc19.js`, 1 696 B and 756 B (1 665 B and 747 B). A new lazy
  module, `luxel-late.334e9c286ec6.js`, 553 B and 320 B, fetched only by a page that receives an answer in
  parts. The other seven module files are byte-identical to `0.2.3`. **The core budget is 8 530 B Brotli** (it
  was 8 264 B; owner decision, 2026-12-21); the budget of a lazy module stays 2 048 B Brotli.

## Measured for this release

- The sizes above, measured on the `0.3.0` build with Brotli quality 11 on Node.js 26.13.1.
- In a browser test on one machine (loopback, a read whose two pending values take 700 ms and 1 400 ms): the
  settled value is painted about 0.1 s after the press, the pending values at about 0.9 s and 1.7 s. With
  `LUXEL_PARTS=0` nothing is painted before 1.35 s. These are test timings, not a benchmark: no percentile is
  claimed.
- Behind a front, over TLS, in Chromium, Firefox and WebKit (`npm run test:e2e:fronts`; nginx 1.31, Caddy
  2.11): Caddy's `reverse_proxy` and nginx with its default buffering pass each part on as it is written; nginx
  told to ignore `X-Accel-Buffering` delivers every part together, complete and correct; three hosts behind
  Caddy without affinity, with sessions in PostgreSQL, answer the same.
- NOT measured: a real network, any other proxy, load balancer or CDN, HTTP/3, the CPU or memory of the host, a
  page of many rows sent uncompressed. No timing figure of `docs/claims.md` was re-measured on `0.3.0`.

## Upgrading

From `0.2.3`, pin every `@luxel-framework/*` package your app uses to `0.3.0`, re-run `npm install`, rebuild the
app, and run its tests. **An app has nothing else to do unless it wants answers in parts**: there is no
authoring, manifest or contract change, and a read that passes no promise answers as in `0.2.3`. From `0.2.2`
or `0.2.0`, read the [0.2.3 release notes](notes-0.2.3.md#upgrading) too. From earlier releases, follow
[Upgrading to 0.2.0](../guide/upgrading-0.2.0.md) first.

### Behaviour to review in an existing app

This is the section of the same name in the [CHANGELOG](../../CHANGELOG.md).

- An app that does not pass a promise to `ctx.set` gets byte-identical answers to `0.2.3`.
- **Page JavaScript budget.** The core grew by 186 B Brotli, so a page that was close to its `jsBudgetKiB` may
  now report `LUXEL-E030`. The starter's heaviest page (core and collection, 9 201 B) is 15 B under its budget
  of 9 KiB. Raise the budget of an app that is over it, or remove a module from the page.

### If the app uses answers in parts

- **Reads must be idempotent, more than before** (since `0.2.2`): a read whose answer is still arriving is
  replaced by a newer read, and a write sent meanwhile asks the read again. The handler, and the work behind
  each pending value, may run more than once and may be discarded.
- **A pending value is computed outside the handler's transaction**: use the app's own connection, not
  `ctx.tx`, and pass `ctx.signal` to the source.
- **Reverse proxy.** A proxy that holds whole response bodies delivers every part together: correct, and no
  faster than `0.2.3`. nginx honours the `X-Accel-Buffering: no` header the host sends; elsewhere turn response
  buffering off for `/_luxel/event`, do not compress that response in the proxy, and keep the proxy's read
  timeout above `LUXEL_PARTS_TOTAL_MS`. To tell whether a front buffers, see
  ["Answers in parts"](../guide/production.md#answers-in-parts) in the production guide.
- **New host settings**, all optional: `LUXEL_PARTS_MAX` (most pending values in one answer, default 8, at most
  64), `LUXEL_PART_MS` (most time for one pending value, default 10 000), `LUXEL_PARTS_TOTAL_MS` (most time from
  the first part to the last, default 12 000; keep it below the page's transport timeout, 15 s by default) and
  `LUXEL_PARTS` (`0` turns the feature off: every read answers whole). New log event: `luxel.parts`.

## Known gaps

The full list is under "Open with answers in parts" in [GAPS.md](../../GAPS.md).

- **Nothing limits how many answers in parts are open at once.** One rate-limit token can hold a connection for
  up to `LUXEL_PARTS_TOTAL_MS` and start up to `LUXEL_PARTS_MAX` computations that go on after the handler
  returned. Size the connection limits of the proxy, the host and the data source for that, lower the two
  settings, or set `LUXEL_PARTS=0`.
- **A response in parts is not compressed.**
- **A `load` cannot have pending values**: the first paint of a page waits for its whole load.
- **Only text, amount and collection zones may be pending.**
- **"Loading" is a state (`aria-busy`), not a spoken text**; the completion of a pending collection is not
  announced.
- **Luxel Visual (Canvas) paints a pending zone empty and marks nothing.** NOT TESTED in a browser.
- **Under `identity.mode: "gateway-jwt"` a role removed between two parts of one response** does not stop the
  remaining parts (at most `LUXEL_PARTS_TOTAL_MS`); the next request sees the new roles.
- **WebKit** is covered by Playwright's WebKit on Linux, over TLS; Safari on a device was NOT TESTED.
- The known gaps of `0.2.3` still apply: see the [0.2.3 release notes](notes-0.2.3.md#known-gaps).

The known limitations of `0.2.0` still apply: see the
[0.2.0 release notes](notes-0.2.0.md#known-limitations).
