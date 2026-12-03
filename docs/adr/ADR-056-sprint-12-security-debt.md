# ADR-056 — Closing the known security debt (Sprint 12, SEC-S12)

- Status: accepted (Sprint 12, Step 6).
- Changes: `packages/gateway` (gateway, host, support, provenance), `packages/server`, `packages/compiler`
  (config, build), `packages/check`, `packages/cli` (sign, verify), `packages/runtime/build.mjs`.
- Tests: `tests/security/s12-debt.test.mjs`, `tests/security/s12-check.test.mjs`, the 3-node load limit in
  `tests/cluster/production.test.mjs`.

## Decisions

1. **Loads take a rate-limit token (RT-6).** Every page load (luxel-host) and state load (gateway) takes
   one token of a load bucket: the session's (`l:s:<binding>`, never the id) or, without a session, the
   address group's (`l:a:<group>`). The gateway has its own `loadRateLimiter` option (default: an
   in-memory limiter from `rateLimit`), kept apart from the event limiter so their buckets never mix;
   luxel-host passes its configured limiter, so loads are global across nodes whenever that limiter is
   shared (PostgreSQL). A refused load answers 429 with `Retry-After`.
2. **Text inputs are normalized (RT-13).** `views.<id>.normalize` maps inputs to `NFKC`, `NFC` or `none`.
   Zero-width characters (U+200B–U+200D, U+2060, U+FEFF) and control characters other than tab and line
   breaks are removed, then the Unicode normal form is applied, in the gateway: before the sign-in limits
   (so `vic​tim` and the full-width `ｖｉｃｔｉｍ` are one account bucket) and before any adapter. A
   view's `identity` input is NFKC by default. Not in the protocol grammar: refusing these characters for
   every input would change VSA; normalizing where it matters is the app's choice per input.
3. **luxel-host answers only its names.** `LUXEL_HOSTS` (host names, comma-separated, no port or
   wildcard) is required in production; any other `Host` gets 421 before anything runs. `/healthz` is the
   one exception, so a balancer can probe a node by IP.
4. **Loads have a role policy.** Each view of the contract declares `load: allow([...])` or
   `load: publicLoad()`; missing, malformed, or contradicting the route (`publicLoad()` on a private view,
   roles on a public one) is `LUXEL-E058`. The roles are checked before the load runs: the state endpoint
   answers 403, a page 403, `viewState` throws. A contract built by hand without `load` keeps the Sprint 11
   rule (private views need a user): the compiler guarantees every compiled app has one.
5. **A read's event id fails loudly at run time (LUXEL-E055).** The build still refuses a read handler
   that reads `ctx.eventId`; code outside the handler (a helper, hand-written bindings) now gets an error
   when it reads `eventId` in a read's context or a hand-written adapter's event, instead of `undefined`.
   A Proxy keeps `'eventId' in x` false, so code can test for it, and spreads never see it.
6. **The provenance hashes the installed dependencies.** `luxel sign` records every file of the closure of
   the production dependencies of the app (luxel-host included), keyed `<name>@<version>/<path>`;
   luxel-host re-hashes at start in production and refuses a changed, added or missing file (`luxel verify`
   too). Sign after `npm ci`, on the image that will run. Older provenances (no `dependencies`) are
   refused in production: sign again.
7. **The build is the same on every platform.** The runtime manifest no longer records gzip sizes: zlib's
   output differs between platforms (the only byte that differed between a Mac and a container in Sprint
   11). Brotli, the size the budgets use, is the same everywhere; gzip is printed at build time.

## Two `luxel check` refinements (found by the documentation site)

- **ASEF:** in a runtime module that is byte for byte the shipped file, a text or label without a space
  (`createElement`, `same-origin`) is a code token that happens to be named, not app input. The app's ids,
  event names and titles, and every sentence, are still looked for; every string is when the module is not
  the shipped file.
- **Exposure:** a secret assignment whose value is read from the environment (`process.env.…`) is not a
  secret.

## Consequences

- Apps must add `load` to every view and `LUXEL_HOSTS` to production; the template, the lab and the
  guides do. The internal pilot copy needed both (and the `'eventId' in event` test), recorded in its patch.
- Pages and state loads of one session are limited like events: a burst of the configured capacity, then
  its refill rate. A page that loads many views at once takes one token (the page), not one per view.
- Host start in production hashes every dependency file (184 ms for 728 files on the lab's linked
  workspace; informative).
