# Changelog

All notable changes to the published packages (`@luxel-framework/*` and `create-luxel`). The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the packages follow semantic versioning
(in 0.x, a minor version may break). The protocol (VSA), the runtime and the manifest have separate
versions. Security fixes are also recorded in `docs/security/CHANGELOG.md`.

## [Unreleased]

## [0.4.1] - 2026-12-25

A patch release: one fix, in the types of `@luxel-framework/server`. `0.4.0` shipped a typing regression that
its notes did not state and its release gate did not catch, because no type test passed a value of
`types.complete` to a write. The JavaScript of every package is byte-identical to `0.4.0`, apart from the
version the compiler stamps. See the [release notes](docs/release/notes-0.4.1.md): they repeat "Behaviour to
review in an existing app". Install it with `npm create luxel@0.4.1`.

### Fixed

- **`types.complete` is the settled state again** (`@luxel-framework/server/screen`; a regression of `0.4.0`,
  not in its notes). In `0.4.0` the type `Complete<S, M>`, which a screen's `types.complete` names, also admitted
  a function for each part, so a program that passed a value of that type to a write's `ctx.update` stopped
  compiling (TS2345, "Type 'Pending<…>' is not assignable to …"), though it used no pending value. The type is
  as in `0.3.1`: every part required, none a function. `ctx.snapshot` still takes a function for a part
  (ADR-073): its parameter has its own type, which is not exported. Types only. A type test now passes a value
  of `types.complete` to a write's `update`, to a read's `update` and to `snapshot`
  (`tests/types/screen/screens.tsx`).

  **Behaviour to review in an existing app:**
  - **A program written for `0.4.0` that typed a pending function against `types.complete` no longer
    compiles**: an object that holds a function for a part does not pass `satisfies typeof s.types.complete`,
    nor an annotation with that type. Give the object to `ctx.snapshot` directly. No document, example or
    template of Luxel does this.
  - A program that compiled on `0.3.1` and stopped on `0.4.0` at a write's or a read's `ctx.update` with a value
    of `types.complete` compiles again, unchanged.
  - **Not changed by `0.4.1`, and missing from the `0.4.0` notes** (source compatibility of `0.4.0` with
    `0.3.1`, read from the type declarations; no type test covers these three):
    - `LoadValues<V>` (`@luxel-framework/server`, the lower-level API) admits a function for each path since
      `0.4.0`, so a `0.3.1` program that reads a value back from an object of that type may need a narrowing
      (`typeof value === 'function'`). It stays as in `0.4.0`, and no type is added.
    - `LoadContext.signal` is required since `0.4.0`, in both APIs. It affects only a load context built by
      hand, for example in an app's own tests: add `signal: new AbortController().signal`.
    - The `brotli` field of a runtime module's record (the values of `modules` in what `buildApp` of
      `@luxel-framework/gateway` returns) is required since `0.4.0`. It affects only such an object built by
      hand; `buildApp` fills it.

## [0.4.0] - 2026-12-23

A minor release: the initial load of a page may arrive in parts. A value of a load given as a function is left
out of the document and asked for by the page itself, in one read answered in parts. The core of the runtime is
byte-identical to `0.3.1`; the lazy module `late` and the compiled manifest change. See the
[release notes](docs/release/notes-0.4.0.md): they repeat "Behaviour to review in an existing app" and list the
known limitations. Install it with `npm create luxel@0.4.0`.

### Added

- **A load may leave values pending** ([ADR-073](docs/adr/ADR-073-load-in-parts.md), accepted by the owner
  2026-12-23; [guide](docs/guide/server.md#a-load-may-leave-values-pending)). A value of `ctx.snapshot` given
  as a function is not computed for the document: the page arrives with its settled values and asks for the
  pending ones itself, in one read answered in parts. A read's `ctx.set` / `ctx.update` accepts a function too,
  and a load's context has `ctx.signal`. No component, property or declaration is added. Specification:
  VSA 0.10.0 (reserved names `luxel.load`, `luxel-load`, `luxel-load-status`); messages keep `vsa: "0.9.0"`.
- Sizes: the core is byte-identical to `0.3.1` (`luxel-core.273520893cdd.js`, 8 433 B Brotli). The lazy module
  `late` is 650 B raw and 368 B Brotli (it was 553 B and 320 B). The other module files are unchanged.
- New diagnostics: `LUXEL-E078` (a zone or an event with a reserved name) and the warning `LUXEL-W006` (a page
  whose load declares a pending value has no room in `jsBudgetKiB` for `late`). New log reason `luxel.parts` /
  `part-budget`.

  **Behaviour to review in an existing app:**
  - A page whose load gives no function is unchanged: the same document, the same manifest bytes, the same
    requests. A page that already fetched `late` (it receives a read in parts) fetches 48 B more.
  - **An app that already has a zone `luxel-load` or `luxel-load-status`, or an event `luxel.load`, no longer
    builds** (`LUXEL-E078`): rename it. A manifest registered at run time with those names is refused too.
  - **`?whole` is reserved** on a page address: it asks for the page with every value. A page ignored its query
    string before; a dynamic surface that reads a parameter named `whole` should rename it.
  - `luxel check` prints `LUXEL-W006` only for a page with a view whose load declares a pending value (a
    function written as a value in the load's own text) and that fits its `jsBudgetKiB` by less than 368 B. It
    is a warning. A page whose loads declare none is not warned about; a function given by name is not seen by
    the check, and the host then logs `luxel.parts` / `part-budget`.
  - `ctx.signal` of a load aborts when the client of a whole page or of a state read leaves.
  - The compiled manifest of a view that is not static and has a bound text, amount or collection declares two
    zones and one event more; a tool that reads `manifests/*.json` sees them. The browser is sent them only on a
    page with pending values.
  - A hand-written `ViewAdapter.load` is called with a second argument (the pass); ignoring it is correct.
  - A page with pending values runs its load twice, loads `late` at start (it counts in `jsBudgetKiB`; a page
    without room for it is answered whole) and, when the automatic read is replaced by a write sent before its
    first line or by a read of the page, keeps those zones empty with no message (`GAPS.md`).
  - The starter's `jsBudgetKiB` is 9.35 (it was 9): its heaviest page with `late` is 9 557 B.

  **Known limitations** (accepted for this release; [release notes](docs/release/notes-0.4.0.md#known-limitations),
  `GAPS.md`):
  - The pending zones of a load stay empty with no message when the automatic read is replaced by a write sent
    before its first line or by a read of the page sent meanwhile, and when the module `late` fails to load with
    JavaScript on. There is no retry control: after a failed read the alert is shown and a reload asks again.
  - A collection that an event inserts into should not be given pending: the write would be refused.
  - `LUXEL-W006` reads the load's own text in the built bundle; a pending value given by name is not seen.

## [0.3.1] - 2026-12-23

A patch release: the code of `0.3.0` with one change in the host, the admission of reads answered in parts, and
one fix in the runtime, a request that is given up is cancelled in WebKit. No new feature; the protocol, the
authoring API and the settings are those of `0.3.0`. See the [release notes](docs/release/notes-0.3.1.md): they
repeat "Behaviour to review in an existing app". Install it with `npm create luxel@0.3.1`.

### Changed

- **Admission of reads answered in parts** ([ADR-072](docs/adr/ADR-072-answer-in-parts.md), "Amendment
  (2026-12-22, 0.3.1): admission"; owner decision 2026-12-22). Each pending value of a read that answers in
  parts takes one rate-limit token from a bucket of its own (`p:<session>` of `rateLimiter`, with the limiter's
  burst and refill: by default 30 pending values, then 10 per second). When the tokens are missing the read is
  answered whole, waiting for its values as with `LUXEL_PARTS=0`. Host only: no change in the runtime, the
  protocol, the authoring API or the settings. New log reason: `luxel.parts` with `part-whole`.

  **Behaviour to review in an existing app:** no request is refused because of this: the bucket that admits
  requests is untouched, so nothing gets a `429` it did not get in 0.3.0. What can change is painting: once a
  session has spent its parts budget (for example more than 30 pending values in a burst with the default
  limiter), its reads answer whole, so all their values paint at once instead of settled first, and such a
  read fails entirely if one of its pending values fails. Keep `LUXEL_PARTS_MAX` well below the burst of
  `rateLimiter`; size `rateLimiter` in your bindings if you need a larger parts budget.

### Fixed

- **A request that is given up is cancelled in WebKit (Safari).** Since `0.2.2` the runtime gives each request
  one abort signal made of two: the caller's (a newer read, a write, the view unmounting) and the request's
  timeout of 15 s. WebKit could discard that signal while the request was pending, and the abort was then lost:
  a superseded read ([ADR-071](docs/adr/ADR-071-reads-supersede.md)) stayed open on the network until the server
  answered, and a request that passed its timeout was not ended, so the page reported no network error for it.
  Nothing wrong was painted: the answer of a superseded read was discarded as before. The runtime now holds the
  signal until the request ends. Chromium and Firefox were not affected. Measured in Playwright's WebKit before
  the fix: 24 of 60 superseded reads were not cancelled, and 4 of 4 requests left unanswered were not ended by
  the timeout; after it, 0 of 100 and 0 of 4 (`tests/e2e/reads-cancel.spec.mjs`, in the three engines).
- Core runtime module: `luxel-core.273520893cdd.js`, 23 964 B raw and 8 433 B Brotli (`0.3.0`: 23 963 B and
  8 445 B). The other nine runtime module files are byte-identical to `0.3.0`. The starter's heaviest page
  (core and collection) is 9 189 B, 27 B under its budget of 9 KiB. No budget changed.

### Documentation

- The uncompressed first line of an answer in parts, measured against the compressed whole answer:
  [ADR-072-first-line-measurement.md](docs/adr/ADR-072-first-line-measurement.md). Compression of parts is not
  implemented.

## [0.3.0] - 2026-12-22

A minor release: the code of `0.2.3` with one addition, a read's answer may arrive in parts
([ADR-072](docs/adr/ADR-072-answer-in-parts.md)). See the [release notes](docs/release/notes-0.3.0.md): they
repeat "Behaviour to review in an existing app" and say what an app that uses answers in parts must review (its
reverse proxy, the new host settings). Install it with `npm create luxel@0.3.0`.

### Added

- **A read may answer in parts ("settled-first painting").** In a read handler, `ctx.set(path, promise)` gives a
  value that is still pending: the answer is sent without it, the page paints the settled values, and each
  pending value is painted when it arrives, in the same response (VSA 0.9.1: `application/x-ndjson`, header
  `X-Luxel-Parts`; bodies keep `vsa: "0.9.0"`). No new component, property or declaration. Text, amount and
  collection zones only; reads only (not loads, not writes). See
  [Server](docs/guide/server.md#a-read-may-answer-in-parts).
- **`ctx.signal`** in read handlers: an `AbortSignal` that aborts when nobody waits for the answer any more.
- **Every part is guarded.** Each part passes the answer checks, the collection bounds and the credential guard,
  and the session is resolved again before it is sent. Under `identity.mode: "gateway-jwt"` the response gate
  runs its check before every part; a response that delivers a session is never sent in parts.
- Runtime module `late` (lazy, fetched on the first answer in parts). Host settings `LUXEL_PARTS_MAX`,
  `LUXEL_PART_MS`, `LUXEL_PARTS_TOTAL_MS`, `LUXEL_PARTS`; log event `luxel.parts`.
- Known limit: nothing limits how many answers in parts are open at once (see `GAPS.md` and the production
  guide, "Answers in parts"); `LUXEL_PARTS=0` turns the feature off.

### Changed

- **Core runtime budget: 8 530 B Brotli** (was 8 264 B; owner decision 2026-12-21). Measured sizes are in
  ADR-072 "Measurements".
- A write sent while a read's answer is still arriving asks that read again after the write settles. A zone
  still pending when its read ends is emptied and is not busy.

### Behaviour to review in an existing app

- An app that does not pass a promise to `ctx.set` gets byte-identical answers to `0.2.3`.
- **Page JavaScript budget.** The core grew, so a page that was close to its `jsBudgetKiB` may now report
  `LUXEL-E030`. The lab's budget is now 9.25 KiB (ADR-072 decision 16); the starter keeps 9, and its heaviest
  page (core and collection, 9 201 B) is 15 B under it.
- **An app that uses answers in parts**: a reverse proxy that holds whole response bodies delivers every part
  together (correct, and no faster than `0.2.3`); see "Answers in parts" in the production guide for the proxy
  settings and the four host settings above.

## [0.2.3] - 2026-12-21

A patch release of the 0.2.0 line: the code of `0.2.2` with the changes below. See the
[release notes](docs/release/notes-0.2.3.md): they repeat "Behaviour to review in an existing app" and say that
reads must be idempotent since `0.2.2`. Install it with `npm create luxel@0.2.3`.

### Added

- **`<Collection label>` is the accessible name of the list.** The compiler writes the label as the list
  element's `aria-label`; it was in the manifest only (GAPS, S10 and S12.3 D4). A list that is a `<div>` (the
  default) also gets `role="group"`, because a plain `<div>` takes no name; `tbody`, `ul` and `ol` keep their
  role. A collection without a label is compiled as before. No new prop. The structural markup check
  (`@luxel-framework/check`) allows exactly this and nothing more: `aria-label` (text) on `div`, `ul`, `ol` and
  `tbody`, and `role="group"`, the only role, on `div` only. Templates of views with a labelled collection
  change (their hashes with them). Luxel Visual's semantic bridge writes the same name on its layer for the
  collection. Known gap: a page built in the browser by the dynamic projection module writes no name.
- **Container size queries are covered by tests and by the guide.** `container-type`, `container-name`, the
  `container` shorthand and `@container (…)` already came through the CSS extraction and its first-paint part
  with the same meaning; nothing in the compiler changed. New: compiler tests that prove it, a browser test on
  the lab's agencies view (a sheet that follows the width of its container, not of the viewport), and
  ["Container queries"](docs/guide/views.md#container-queries) in the views guide. Container style queries
  (`@container style(...)`, `if(style(...))`) are not supported, as before. The lab's agencies view (Luxel only)
  has a stylesheet of its own for this, `examples/03-luxel/src/styles/agencies.css`: its page CSS grows from
  4 035 B to 4 222 B raw (1 187 B to 1 248 B Brotli), and no baseline changes.

### Changed

- **The collection that sent a read is busy, and is not disabled** ([ADR-071](docs/adr/ADR-071-reads-supersede.md)
  decision 11; issue #14, item 2). While a read sent by an item of a collection (a page, a tab) is pending, the
  collection's list carries `aria-busy="true"`; it is `"false"` once the read ends: answered, refused, failed,
  superseded by another event, or the view unmounted. Nothing is disabled, so another page or tab can be pressed,
  and that press supersedes. The framework adds no indicator: a rule such as `.pager[aria-busy="true"]` is the
  app's CSS, and the compiler keeps it for a view with a collection. Writes are unchanged: the view waits, and a
  write marks no collection. In the page, a collection's items are now disabled only when the server says so;
  before, a list that happened to be painted while a write was pending had its items disabled until its next
  paint. Luxel Visual's semantic bridge follows the same rules on its layer for a collection (`aria-busy` for
  its own read, items disabled only by the server's word). Known gaps: Luxel Visual's canvas draws no busy mark
  for a collection, and neither the bridge nor the canvas was tested in a browser for this (NOT TESTED).
- Runtime modules: core `luxel-core.55f2bf77b32b.js`, 23 421 B raw and 8 259 B Brotli (0.2.2: 23 452 B and
  8 263 B; budget 8 264 B, unchanged); collection `luxel-collection.5484af0bb18e.js`, 1 665 B and 747 B (1 617 B
  and 726 B; budget 2 048 B); canvas `luxel-canvas.e611511c77be.js`, 19 144 B and 6 639 B (19 140 B and 6 641 B);
  bridge `luxel-bridge.2e39880015d7.js`, 3 499 B and 1 428 B (3 356 B and 1 391 B; budget 2 048 B). The other five module files
  are byte-identical. No budget and no size limit changed.

### Behaviour to review in an existing app

- **Every `<Collection label>` is now spoken text.** Assistive technology reads it as the name of the list
  (`aria-label`; a list that is a `div` is announced as a group). Review labels that were written as internal
  names, and translate them like any other text of the view.
- **Every collection's list now carries `aria-busy`** once it has been painted by the runtime. A CSS rule on
  `[aria-busy="true"]` with no element or class in front now also applies to a list while its read is pending:
  scope such rules (`button[aria-busy="true"]`, `.pager[aria-busy="true"]`).
- **A press on a collection item while a write is pending is dropped, as before, and the item is not shown
  disabled.** Nothing new is sent; only the look of that case changed (see "Changed", above).

### Documentation

- ADR-071 is marked accepted and shipped in 0.2.2; the roadmap lists 0.2.2 and the scope of 0.2.3; the polling
  guide has a recipe for a slow part of a view with what exists today (a second read: a poll, or an action).
- The server guide says that **reads must be idempotent** ("Reads must be idempotent"): since 0.2.2 a replaced
  read may still run on the server while the page discards its answer, so a read handler that steps or toggles
  relative to stored state drifts from what the page shows. Send the absolute target in the event's parameter
  or fields. An app upgrading from 0.2.0 should review its read handlers for this.

## [0.2.2] - 2026-12-21

A patch release of the 0.2.0 line: the code of `0.2.0` with superseding reads. Version `0.2.1` was never
published; its number is skipped. See the [release notes](docs/release/notes-0.2.2.md). Install it with
`npm create luxel@0.2.2`.

### Changed

- A read no longer locks the view ([ADR-071](docs/adr/ADR-071-reads-supersede.md), issue #11). While a read
  (an event with `effect: 'read'`) is in flight, only the action that sent it is busy and nothing is disabled.
  A newer read replaces the pending one: its request is aborted and its answer is never shown. A read that asks
  the same thing again is dropped, and a press of the poll module never replaces a read. A write pressed while a
  read is pending is sent at once and the read is aborted. Writes are unchanged: one in flight, the view waits,
  the event id and version are kept for a retry. No authoring, manifest, protocol or server change.
- An event whose view was unmounted settles nothing, for a read or a write, as in 0.2.0. The outcome
  `superseded` of `event:settled` is only a read replaced by a newer event.
- Core runtime module: `luxel-core.b970e99efe46.js`, 23 452 B raw and 8 263 B Brotli (0.2.0: 23 066 B and
  8 144 B). The other eight module files are byte-identical to 0.2.0.
- **The core budget grows from 8 144 B to 8 264 B Brotli** (owner decision, 2026-12-21; ADR-071 decision 10).
  The 0.2.0 core was at its budget exactly, so superseding reads (+119 B) do not fit in it. The other way to
  make room, folding more refusal reasons in the shipped core, changed the expected values of a security test
  and was rejected: the protocol package and the security tests are as in 0.2.0. The new budget is the measured
  size rounded up to the next multiple of 8. The frozen criteria files keep "Core ≤ 8 144 B"; read with that
  figure, the 0.2.2 core exceeds the budget (`docs/criteria-13.5-notes.md`).
- **The core is now above 8 KiB.** At 8 263 B it is 71 B over 8 KiB (8 192 B), the limit the criterion
  H-RUNTIME-MODULES states for what a compiled DOM view downloads. The owner accepted this on 2026-12-21: the
  limit its test enforces is the core budget, 8 264 B. The criterion's file keeps its text; claim 2 in
  `docs/claims.md` says which part of it 0.2.2 does not meet.

### Known gaps

- A read sent while a write is in flight is still dropped (P15). A collection that sent a read shows no busy
  mark. A row's change event waits behind a read in flight. The poll mark is passed by the DOM renderer only
  (Luxel Visual: NOT TESTED). A read answered while the view asks for its state again is replaced by that state,
  as in 0.2.0. See ADR-071, "What this does not do".

## [0.2.0] - 2026-12-07

The first stable release of the 0.2.0 line. It adds security fixes found by an internal red-team exercise to the
code of `0.2.0-beta.2`; see Security fixes below. The internal red team is not an external review. Install it
with `npm create luxel@0.2.0`. See the [release notes](docs/release/notes-0.2.0.md) and [upgrade guide](docs/guide/upgrading-0.2.0.md). No external
security review, no outside-developer study and no screen-reader session with people have been done (moved after
`0.2.0` stable by criteria note 9); the automated screen-reader pass is NOT RUN.

### Security fixes

- Production provenance covers the full standalone deployment tree and checks the startup
  environment before loading the gateway. Deployments need a new signature and a read-only
  service layout. See the [0.2.0 upgrade guide](docs/guide/upgrading-0.2.0.md#whole-tree-production-provenance).
- The host reports provenance levels at startup and in health and telemetry. Deployed applications
  refuse Git metadata at every provenance level.
- **Upgrading:** `/healthz` now answers JSON `{status, provenance}` (owner-approved behaviour change, 2026-12-07); in gateway-jwt mode it also carries `jwks`.
  HTTP status codes are unchanged. Probes that read the body must read the JSON `status`. Fields may be added.
- Selection-dependent writes carry a scoped record key and compare it to the locked selection
  before the version check. A stale key returns `409 STALE_VIEW` and asks the person to reload.
  Session views declare their subject and each write's target class.
  [Upgrade instructions](docs/guide/upgrading-0.2.0.md#declare-the-target-of-session-writes)
- Prevent duplicate writes from repeated clicks before the page is ready and from retries after a lost or unreadable answer.
  The retry sends the original event ID and state version, even after a refresh or poll. Each mounted view keeps one pending
  write. If A's answer is lost and a different write B is sent, a later retry of A gets a new ID. Per-intent records are planned
  for a later 0.2.x release.
- Bind each dynamic surface to its configured contract view and keep sign-in on its dedicated request path.
- A dynamic surface, a `noSignIn` route and gateway identity never sign in, end another session or set the session
  cookie, whatever a handler returns or an adapter answers; a refused sign-in leaves no committed write. The gateway
  validates nested data in hand-written adapter answers and requires a boolean `replayed`; it treats
  `endSession: false` and null or omitted `signIn` as absent. `@luxel-framework/check` now depends on `acorn` to parse
  handler code for the surface proof.
- **Breaking for custom `SurfaceStore` implementations:** persist `StoredSurface.surfaceId` and the `proposal` JSON string. Other nodes restore a projection only when both are present and the configured contract reproduces the stored projection.
- Separate provenance preparation from signing. Run signing directly with Node from a trusted Luxel CLI
  installation outside the prepared build. The app template no longer provides an npm signing script.
- Luxel-host returns `403` for cross-site embedded requests and for requests marked as prefetches, including
  prerenders, before charging any rate-limit budget. **Upgrading:** this applies in cookie mode as well as
  gateway-jwt mode. Health checks and build files are exempt. Ordinary top-level navigations still work.
- Screen server adapter event answers before committing writes. Ask the client to reload when a refused answer may follow a
  saved change. **Upgrading:** Event text inputs ending in `<` (including sign-in passwords), lookalikes that normalize to
  markup under NFKC, and inputs exceeding the smaller of 512 characters and the field's `maxLength` are refused. Message
  templates with `<` immediately before a placeholder fail `luxel build` and `luxel check` with `LUXEL-E022`.
- Replace invalid stored text in factory-built adapters with a fixed character and log a warning. A composed
  message that would form markup is replaced whole, and row prefills follow the input rule and the column's
  `maxLength` so they can be saved back. Refusals for invalid option and collection item keys now carry
  diagnostic codes in the server log.
- Handlers receive an opaque `session.id` in every identity mode, and dynamic responses are screened for the request's
  session cookie. Values stored from `session.id` by earlier versions are live session secrets. Purge them.
- When screening for a gateway JWT, `luxel-host` and the server's event results check the request's whole token
  and its signature. Public token segments in application data can be served to other users. Matches in event
  results roll back writes.
- Generated apps: `npm start` runs `luxel-host` in production (`npm run dev` for development), and the starter ships
  Caddy and nginx examples with a request-body limit at or below the host's, header size caps and the forwarded client
  address (nginx also a per-address read limit).
- A security test now asserts the per-address and per-session rate limits on page and view-state reads.
- Gateway rate limits consistently group equivalent client addresses, including through trusted proxies (K8).
- Gateway JWT identity rejects `jwksMinRefreshSeconds` greater than `jwksCacheSeconds` with `LUXEL-E024` in `luxel check` and `LUXEL-S011` at host start-up.
- Under gateway JWT identity, production `luxel-host` refuses an event store that does not declare
  `rollsBackOnThrow: true` (`LUXEL-S057`): with such a store, a failed last session check before commit could keep
  the write and lose its idempotency claim. `luxel check` warns with `LUXEL-W002` when the bindings show such a store.
- Gateway JWT identity keeps cached keys until their original expiry after a failed fetch, returns 503 for unknown key IDs during the failure, and retries with bounded backoff. `/healthz` now returns JSON with `status` and, in gateway-jwt mode, `jwks`. JWKS failures alone keep the health probe at HTTP 200. See [the upgrade note](docs/guide/upgrading-0.2.0.md#health-probes-and-jwks-failures).
- Production `luxel-host` refuses a bound event store that does not declare `shared: true` when `LUXEL_NODES` is above 1 (`LUXEL-S004 binding=eventStore`). See the [0.2.0 upgrade note](docs/guide/upgrading-0.2.0.md#event-stores-on-several-nodes).
- Multi-node production startup requires shared bindings for the rate limiters and dynamic surface storage used by the app. [Production guide](docs/guide/production.md#before-more-than-one-node)

### Documentation

- README and `docs/claims.md` describe `0.2.0` stable: what it is (the beta.2 code with security fixes), what it
  still loses, what has not been done yet, and the code each timing figure was measured on.
- Production guide: read-route rate limits corrected (the beta.2 text said read routes were not rate limited by
  the framework; anonymous page loads and view state reads are limited per client address and signed-in loads per
  session), with measured results and an nginx example; the proxy's request-body limit must be at or below the
  host's event limit (Caddy `max_size 16KB`, nginx `client_max_body_size 16k;`), so the proxy cuts first with a
  clean `413`; luxel-host's limit is fixed at 16 KiB in `0.2.0`: per-route configuration of the host limit is
  planned for a later 0.2.x release; until then, never set the proxy above 16 KiB; measured results; operator
  responsibilities.
- New guide pages: [When not to use Luxel](docs/guide/when-not-to-use.md) and
  [Upgrading to 0.2.0](docs/guide/upgrading-0.2.0.md).
- Luxel Visual (the Canvas renderer) is labelled experimental wherever it is described.
- The same read-route correction in `GAPS.md`, `ROADMAP.md` and the threat model.

### Documentation site

- Site build fix: guide view ids are generated without dots (dots in file names become dashes).
- HTML comments in the Markdown sources are not published on the site.

### Criteria

- Criteria note 9: the owner's deferrals for `0.2.0` stable (`docs/criteria-12.3-notes.md`).
- Criteria note 10 (rows moved to 0.2.x).

### Known limitations

Read routes ([the framework does not limit build files, `404` answers, `/healthz` or the favicon](docs/guide/production.md#read-route-rate-limits)),
[request bodies](docs/guide/production.md#request-body-limits) (an oversized upload can make a proxy report `502`;
set the proxy limit at or below the host's), refusal messages (B2), B3, P4, B1 and C9 limits, exposure check
coverage, hand-written bindings until host-enforced policies land, a few manifest revalidations, the View
Transitions snapshot check, manifest delivery signing, the stale-view guard's limits (handlers must write
`ctx.target`; `select`/`own`/`none` declarations are not verified), and no final review or red-team pass on the
final tree (owner decision). Full list with mitigations:
[release notes](docs/release/notes-0.2.0.md#known-limitations).

## [0.2.0-beta.2] - 2026-12-07

This prerelease moves the npm `beta` dist-tag to `0.2.0-beta.2`. The `latest` tag stays at `0.1.0-beta.1`.
Install it with `npm create luxel@beta`. See the [release notes](docs/release/notes-0.2.0-beta.2.md) and
[upgrade guide](docs/guide/upgrading-0.2.0-beta.2.md).

- Luxel-host serves every manifest with `Cache-Control: private, no-cache` and an ETag. Matching
  revalidation requests receive `304`. When upgrading, purge manifest entries from shared caches.
- View Transitions (C10) browser acceptance, measured with Playwright's engines: Chromium 159 and WebKit 27.2
  run the cross-document transition; Firefox 159 does not support it and loads the page normally, with no errors;
  with reduced motion no transition runs; the CSP and the runtime module hashes are unchanged by the opt-in. Other
  browser versions are NOT TESTED. The test shows that a transition runs with the named element, not that both
  pages contribute its snapshot (`tests/browsers/view-transitions.spec.mjs`).
- Docs: the rollback requirement (`rollsBackOnThrow`, `LUXEL-S047`) and `LUXEL-S049` apply only to non-static views
  that mix writes with and without `lock` (static views are exempt). The threat model is updated (trust boundaries,
  what a hand-written adapter must do, the beta.1 security changes).

- View Transitions (C10, opt-in): `transitions: true` in `luxel.config.ts` and `transitionName` on `View`, `Stack`
  and `Row` compile CSS-only cross-document View Transitions into one linked stylesheet per page, inside
  `prefers-reduced-motion: no-preference`. No JavaScript is added and the runtime modules are unchanged.
  `LUXEL-E069` reports an invalid, reserved or repeated name. No pending feedback is compiled (GAPS.md). Browser
  acceptance is NOT TESTED.
- Security: the build's exposure check (`LUXEL-E027`) and `luxel check` read every public output as written and
  with the escapes of its format decoded (CSS escapes, character references, JSON escapes, percent-encoding). A
  server state path, a server-only name or a secret spelled with escapes in a stylesheet, a template, an SVG or a
  JSON output is now reported; a build that passed with one now fails. The build also judges every state path of
  the contract, as `luxel check` does, not only the paths a zone binds.

## [0.2.0-beta.1] - 2026-12-06

This prerelease uses the npm `beta` dist-tag. The `latest` tag stays at `0.1.0-beta.1`.
See the [release notes](docs/release/notes-0.2.0-beta.1.md) and
[upgrade guide](docs/guide/upgrading-0.2.0-beta.1.md).

Install it with `npm create luxel@beta`; it builds on 0.2.0-alpha.1, and the `alpha` tag stays at `0.2.0-alpha.1`.
The authoring API is still a draft and an external security review is still pending. There is one release line from
now on, 0.2.0: the 0.1.x line is frozen (no 0.1.0-beta.3, no 0.1.0 stable) and what was planned for 0.1.0-beta.3
moves into 0.2.0. "0.2.0 stable" means the former v0.1 closing criteria.

### Added

- **Design tokens and themes (C9).** The CSS extractor keeps the custom properties (design tokens) a page reads: it
  keeps the selectors the page can use, follows their `var()` references across all the page's stylesheets (a token
  that references another keeps both), and keeps `@media (prefers-color-scheme)`, `@supports` and `@layer` overrides,
  `light-dark()` and `color-scheme`. A stylesheet with more than 64 nested group rules is refused at build with
  `LUXEL-E000` (syntax). New guide page: [theming a view](docs/perf/theming.md), with a fixture and a byte-size
  report script.
- **View Transitions (C10, opt-in).** `transitions: true` in `luxel.config.ts` and `transitionName` on a View, Stack or
  Row compile CSS-only cross-document View Transitions, inside a reduced-motion query; invalid, reserved or duplicate
  names fail the build with `LUXEL-E069`. No pending feedback is compiled. Browser acceptance is NOT TESTED. Nothing
  changes for apps that do not set the flag. Guide: [views](docs/guide/views.md) (section "View Transitions (opt-in)").

### Changed (breaking)

- **Security, breaking (P4, ADR-068).** Every write event is compared with the current version in its transaction,
  before its handler, under the lock scope its view declares (`lockScope: 'user'` or `'view'`, required for every view
  with a write event, no default). Any other version is `STATE_CONFLICT` (409, `refresh`): nothing changes, the
  runtime reloads state and the person sends again. A missing or invalid version is `VALIDATION` (400). On a
  non-static view where no write has a `lock`, or where some writes have one and some do not, every applied write
  advances the version; where every write has a `lock`, the version is the app's locked rows' version, so whether
  a write advances it depends on the application.
- Fail closed: `LUXEL-E067` at `luxel build` and `luxel check` when a view with a write event has no valid
  `lockScope`, `LUXEL-S048` at luxel-host start, and `LUXEL-S047` when a custom event store lacks `lockScopes`,
  `lockScope(tx, scope)`, `discardEffects(tx, work)` or `appliedVersion(tx, scope, version?)`
  (`createMemoryEventStore` has them). Writes use READ COMMITTED.
- Non-static views that mix writes with and without `lock` require a store that declares `rollsBackOnThrow: true`
  (forward it if you wrap the store). Otherwise, `luxel-host` refuses to start with `LUXEL-S047`. If a write in a
  non-static view that mixes writes with and without `lock` returns changes and fails to advance the loaded version,
  `LUXEL-S049` rolls back the write, frees its event ID, and leaves the previous version available to later
  writes. A load version at or below a previously applied version is refused before the handler runs.
  `createMemoryEventStore` takes a `snapshot` callback for tests.
- Upgrade steps, in the [upgrade guide](docs/guide/upgrading-0.2.0-beta.1.md): declare `lockScope` on every view with
  a write event (`'view'` when unsure); custom stores add the four members; scripts and tests that post events send
  the version they last read; give every write of a non-static view a `lock` or none to avoid the rollback requirement,
  and make the load of a view with a write without `lock` not write (the check runs it READ ONLY, and loads using
  `SELECT ... FOR UPDATE`/`SHARE` are refused too). `ctx.version` in such a write no longer sets the answer's version.
  A static view's writes at the page version are all applied in turn.

### Changed

- P4 refinements, no new behaviour for normal apps: a write that would advance a view's version past
  `Number.MAX_SAFE_INTEGER` is refused with `VALIDATION` (400) and loads keep working; the docs now state that the
  version check runs the view's load READ ONLY, so a load that writes, takes a sequence value or uses
  `SELECT ... FOR UPDATE`/`FOR SHARE` fails the write (mixed and static views included).
- A failed start (`luxel-host`, `luxel-host --check`, `startHost`, `luxel dev`) prints a stable code (for example
  `LUXEL-S011 (config-invalid)`) with parameters from closed sets, plus a pointer to the
  [start-up codes](docs/guide/reference/start-up-codes.md) reference page; it never prints a diagnostic's text, a
  configured value or a file path. The code and parameters are on `HostStartError.code` and `HostStartError.params`.
  Scripts or alerts that matched the old start-up text must match the code instead. Finer codes and parameters are
  planned for a later 0.2.0 beta.
- A bindings `views` export that is not an array or iterable now refuses to start with a coded start-up error instead
  of being read as empty.
- The exposure check: `luxel build` (`LUXEL-E027`) and `luxel check` read each public output as written and with the
  escapes of its format decoded (CSS escapes, character references, JSON escapes, percent-encoding); the build also
  judges every state path of the contract, not only the paths a zone binds. A build that passed before can now fail
  with `LUXEL-E027` if a public output spells a server state path, a server-only name or a secret with escapes, or
  repeats a state path no zone binds: rename the text.
- `luxel verify` checks a build's signature, files and dependencies before importing its bindings.
- Release tooling: the public export now records the scanned package tarballs (no user-facing change).

### Fixed

- Gateway identity with the PostgreSQL session store (B3, security, ADR-065 §26 "the seal"): luxel-host opens every
  session for a request sealed until its delivery is decided (new column `sealed_until`, added in place by the store's
  schema step; `OpenOptions.sealed`, `SessionStore.unseal(id, { timeoutMs })`, `GatewayOptions.unsealSession`, identity
  option `sealOpens`, all set by luxel-host from the same store). A sealed session is returned only to the request that
  opened it and before its deadline; the final read of a sealed session writes nothing and is bounded by the delivery
  cutoff (`LUXEL_OPEN_DELIVERY_MS`); the gate unseals once, after the final read passed and before the response head,
  never for a refused request. If the store cannot unseal, the answer is the generic 503 with no cookie and no session
  is usable on any node; if the unseal's answer is lost or late at the cutoff, the response is still sent (the session
  may stay sealed and ends at its deadline). One extra store round trip per delivered sign-in. `abandon` again waits for
  the session row, so event order is kept. Upgrade: allow the schema step (it adds `sealed_until` and
  `pending_purge_at`); a custom `SessionStore` may implement `unseal` (stores without it, such as the memory store and
  `luxel dev`, do not seal); during a rolling upgrade, 0.2.0-alpha.1 hosts sharing the table do not know the seal, so
  upgrade every host.
- B3 follow-up: after a failed unseal the store queues a ROLLBACK before releasing the connection, and a known unseal
  failure is answered at once (503, no cookie).
- PostgreSQL session store (B4, ADR-065 §25): an unconfirmed provisional session is swept only once the sweeping
  host's clock has passed its deadline plus twice the opener's clock margin (new column `pending_purge_at`, added in
  place by the store's schema step; rows written by 0.2.0-alpha.1 fall back to their unused mark). Rolling upgrade:
  alpha.1 sweepers still use the original cutoff, so run `purgeExpired()` only on beta.1 hosts, with the same
  `LUXEL_OPEN_CLOCK_MARGIN_MS`.

### Known limitations

Follow-ups are planned for a later 0.2.0 beta unless noted. See `GAPS.md`.

- App and adapter refusals (B2): free-text refusal messages can reveal request-specific identifiers. Mitigation: use
  fixed refusal messages without request data. Codes for app and adapter refusals are planned for a later 0.2.0 beta.
- B3: if a database driver drops a queued ROLLBACK on timeout and the pool ignores release(error), a connection that
  held an uncommitted unseal could be reused (node-postgres with its default pool destroys it; use it); a refusal by
  the last credential check after a successful unseal relies on the bounded `abandon`; stores without `unseal` and
  0.2.0-alpha.1 hosts do not seal.
- P4: the per-scope applied-version rows are never swept and grow with sessions on `'user'`-scope views. With
  `lock`, a write that does not move its locked row is not detected. The framework cannot verify a custom store's
  contract. See the [upgrade guide](docs/guide/upgrading-0.2.0-beta.1.md).
- B1: a successful start still prints view-key ids and the port.
- C9: animations inside nested CSS rules can lose their `@keyframes` and the tokens those keyframes read; an animation
  name supplied through a custom property can lose its keyframes; unread custom properties can survive inside nested
  rules (a few extra bytes). Mitigation: declare animations and their keyframes at the top level with literal names.
- Exposure check: some encodings (for example base64), values split across several parts of a file, some character
  references, decoding steps applied in an order a reader would not use, and names the host writes from its
  configuration at request time are not covered. Mitigation: keep server-only names and secrets out of stylesheets,
  templates and asset names; review public output. A follow-up is planned for a later 0.2.0 beta.
- View Transitions: no pending feedback; browser acceptance NOT TESTED.
- Framework-built adapters exported through `bindings.views` are checked like hand-written ones: one extra load per
  event for them (no security impact).
- Moved to a later 0.2.0 beta: the remaining small fixes (state value checks, request-body limit plan, exposure-gap triage) and
  the event store follow-ups. Deferred with no target: `luxel deploy init` and `luxel doctor`.

## [0.2.0-alpha.1] - 2026-12-05

An **alpha**, published under the npm dist-tag `alpha`. The `latest` tag stays at `0.1.0-beta.1`. Install it with
`npm create luxel@alpha`. No external security review, not "production ready", no WCAG or OWASP conformance
claimed; the authoring API (ADR-061) is still a draft. Upgrade guide:
[Upgrading to 0.2.0-alpha.1](docs/guide/upgrading-0.2.0-alpha.1.md). Release notes:
[docs/release/notes-0.2.0-alpha.1.md](docs/release/notes-0.2.0-alpha.1.md).

### Added

- Identity from a trusted gateway, `identity.mode: "gateway-jwt"` (ADR-065), stage **S1-A**: complete responses
  with the bundled memory or PostgreSQL session store. Confirm, and the check after it, run before any byte of the
  response; a failed, timed-out or ambiguous confirm is a 401 or 503 with no cookie, and the session is closed with
  bounded retries. A `HEAD` request never opens a session. Guide: `docs/guide/behind-a-gateway.md`.
- Logout under `gateway-jwt`: the logout clears the cookie; closing the prior session is bounded, and an outage
  after an unacknowledged close counts as a failed close.
- Support-matrix refusals at start (`docs/guide/support-matrix.md`): `LUXEL-M001` (gateway identity with streamed
  pages, stage S1-B) and `LUXEL-M002` (gateway identity with a delegated or third-party session store, stage S1-C).
  Exported as `SUPPORT_MATRIX_CODES` from `@luxel-framework/check`.
- New environment variables for `gateway-jwt`: `LUXEL_OPEN_DELIVERY_MS`, `LUXEL_OPEN_CLOCK_MARGIN_MS`,
  `LUXEL_OPEN_CONFIRM_MS`.

- E4 (clock margin): `SessionStore.now()`, an optional reference clock (the PostgreSQL store reads the database's
  clock; a delegated store offers its backend's when the delegate has `now`). luxel-host compares its clock with it
  at start, as an interval as wide as the call's round trip (monotonic; a host clock step during the call widens it):
  readiness holds only once the whole interval is within `LUXEL_OPEN_CLOCK_MARGIN_MS` (default 5 s). Wholly beyond it
  logs `luxel.clock.skew` (LUXEL-C001) and `/healthz` answers 503 `clock-skew`; a reference clock that fails, does not
  answer within 3 s or answers no time, or an interval that straddles the margin, logs `luxel.clock.unmeasured`
  (LUXEL-C002), `/healthz` answers 503 `clock-unmeasured`, and the measurement is retried until it decides. The
  clock-margin assumption is documented in `docs/guide/production.md`. No runtime module changes.

- Sprint 12.6 E5 (item 19): `identity.signOutPath` (gateway-jwt only). A `<Logout>` form ends the Luxel session, then
  answers `303` to the gateway's own sign-out path (Envoy Gateway's `logoutPath`, oauth2-proxy's `/oauth2/sign_out`,
  Cloudflare Access's `/cdn-cgi/access/logout`) instead of its public view. One plain absolute path of this origin; the
  build and luxel-host refuse any other value (`isGatewaySignOutPath`, `@luxel-framework/check`; `gatewaySignOut` in
  `createGateway`). No runtime module change.
  E5 review round 2 fix: a sign-out form with identity headers (`X-Actor`, `X-User-*`) and no verified token is
  refused (401) instead of being redirected to the gateway's sign-out path; a clearing cookie the request earned
  stays on the refusal.

- Sprint 12.6, E7 (items 5 and 22): measurements in `docs/perf/`, with their scripts and a first run. They cover the
  heap per request with and without A4's second copy of a load answer, and the p50/p95 latency that `confirm` adds to
  the first request of a session under `gateway-jwt`. No package changes.

### Changed

- **Breaking for log consumers: allowlist logging** (owner decisions (a) and (1) of 2026-12-05). Framework sinks
  write only a fixed event name from a closed set and framework-chosen field names, with numbers, booleans,
  framework enums, coded errors (`LUXEL-xxxx` or a fixed error class), the matched route template (or
  `unmatched`), the method, status, durations, sizes, counts and a random request id. Never raw paths or query
  strings, exception messages or stacks, app-supplied keys. No verbose mode. Error envelopes refuse protected
  values: envelopes are built from a checked record (code from the wire grammar, one of the four recoveries,
  bounded integers, copied string arguments), and a refusal holding a session id, its store key, the bearer JWT,
  the session cookie value or a credential-shaped run (any run of 43 or more base64url characters included)
  becomes a generic 500 (the framework's clearing cookie is kept). `luxel dev`, `luxel-host` and
  `luxel-host --check` print start failures by code and reference (`startFailure`, new export of
  `@luxel-framework/gateway`); `luxel dev` prints build diagnostics by code, severity and count; the `LUXEL-M002`
  refusal names no store kind supplied by an adapter.
- Version of the ten published packages (`@luxel-framework/*` and `create-luxel`): `0.2.0-alpha.1`.

- **Breaking:** `LUXEL_TRUST_PROXY` is now the list of trusted proxies, addresses or CIDRs separated by commas
  (`10.0.4.17`, `10.0.4.0/24,2001:db8::/48`), and the default trusts nothing (Sprint 12.6, E1). Only a request
  from a listed peer has its `X-Forwarded-For` read: from the right, past the listed hops, to the first address
  that is not one. A forged `X-Forwarded-For` from any other peer no longer changes the address the rate limits
  (A8) key on. There is no trust-all value: `1`, a CIDR wider than /8 (IPv4) or /16 (IPv6), entries that together cover more than a /6 (IPv4) or /14
  (IPv6) or a malformed list refuses to start; replace
  `LUXEL_TRUST_PROXY=1` with your proxy's address. `clientAddress(req, trusted?)` takes the list as its second
  argument instead of a boolean. Envoy setup: [Behind a gateway](docs/guide/behind-a-gateway.md#the-client-address).
  E1 review fix: every spelling of an IPv4-mapped IPv6 address (dotted `::ffff:1.2.3.4`, hexadecimal
  `::ffff:102:304`, expanded, any case) is normalized once to its IPv4 address, which both the trusted-hop match
  and the rate-limit buckets (A8, S1) use: two IPv4 clients written in hexadecimal no longer share one bucket, and
  one client no longer gets a second budget by changing spelling. `clientAddress` returns the normalized address.

### Fixed

- E6 (GAPS: the confirmed orphan session): under `identity.mode: "gateway-jwt"`, a session the store confirmed whose
  request was refused before the check after the confirmation (its id was delivered to nobody) no longer stays until
  its ordinary expiry (8 hours when signed in). The memory and PostgreSQL session stores mark a session opened with a
  delivery deadline until it is read after its confirmation, and their expiry sweep deletes one still marked
  `unusedMs` (new store option, 30 minutes by default) after that deadline. luxel-host reads every session it
  delivers that way before the head that carries its cookie, so a delivered session is never swept. In the
  PostgreSQL store the read that clears the mark is one conditional `UPDATE ... RETURNING`, atomic with the sweep. It
  adds an `unused_until` column in place; rows written before it carry no mark and end at their ordinary expiry.
  E4 x E6 review fix: two hosts each within the clock margin of the database may differ by twice it, so the
  PostgreSQL store keeps the unused mark of a session opened under gateway-jwt `2 x LUXEL_OPEN_CLOCK_MARGIN_MS` longer
  (new open option `clockMarginMs`, which luxel-host gives): a faster host's `purgeExpired` no longer deletes a session
  a slower host has confirmed and is still delivering (its sign-in was refused). An orphan lives that much longer.
  E4 x E6 review round 2 fix: the session's delivery deadline is one cutoff for the response gate and the sweep. The
  gate delivers a session only if the confirmation's answer and its final read are both back before that deadline
  (the opening host's clock); a later reply is the generic 503 and the session is ended, whether or not a faster host
  swept it meanwhile. Before, a confirmation answered late was still read and served when no sweep had run.
  E6 review round 2 fix (`luxel dev`): when the memory store's sweep cannot remove an orphan's session file, the
  unused mark is kept and the next sweep retries the removal (before, the file came back without its mark and the
  orphan stayed until its ordinary expiry). Also under `luxel dev`: a provisional session is no longer dropped by the
  store's look at its session files before it is confirmed (it has no file until then), so it can be confirmed.

- Gateway identity (S1-A follow-up): a session close's logout retry no longer starts after the close's deadline
  when its backoff wait wakes late (event-loop delay); the close goes on to the abandon and fails closed. The
  PostgreSQL store's comment on `revocationEpoch` now says its read waits for a revocation in progress.

### Known gaps

- **Allowlist logging, known gaps** (owner decision 2026-12-05c; gaps 1 and 2 must close before 0.2.0-beta.1):
  1. A start-up failure (`HostStartError`) still embeds the configuration diagnostic it came from
     (`invalid configuration: …`), which can quote a configured value. Operator-facing, once, at start.
  2. A refusal message written by an app or adapter that quotes another request's custom session id is not
     detected when that id is short and not credential-shaped. Only custom session ids are affected; the bundled
     stores issue 43-character ids, which are always protected.
  3. The `luxel.start` line keeps the view key ids (`viewKeys`), which a frozen harness assertion needs.
- **Cover review of the allowlist, open (not blockers; `GAPS.md`):** a listen failure (port in use) and a timing
  collector that throws from `dump()` can still print a raw Node exception and stack to stderr; a request cookie
  whose value contains a word of a fixed refusal text turns that framework refusal (429, 413) into a generic 500
  and drops its `Retry-After` / `Connection: close`; `luxel-host --check` prints module names and log records carry
  an ISO timestamp and a build-digest prefix; the canary sweep does not drive the `luxel dev` rebuild failure, the
  dev session-file warning or the sweeper.
- **Review round 3 of the easy items, open (not blockers; `GAPS.md`):** with PostgreSQL, the response gate checks
  the delivery cutoff only after the final read returns, so a stalled final read can hold the response past the
  cutoff without the 503 and the bounded undo; a host whose clock runs ahead (within the margin) can sweep a
  provisional row before the opener confirms it (a refused sign-in, fails closed). Both must close before
  0.2.0-beta.1. Also: under `luxel dev` a failed unlink after `abandon()` can lose the unused marker; the E7
  measurements are exploratory (one or two runs per series; the 20-run criterion is unverified).
- **Redaction scope (a):** text an app or adapter deliberately puts in its own refusal messages is outside the
  guarantee, except that a refusal quoting a protected value (a session id, its store key, the bearer JWT, the
  session cookie value) must not reach the client or a log.
- **Not in this release:** E3; A4 (host-side enforcement of load and event policies; its pieces M1, M3 and M5 were
  not accepted, M5 has no review verdict). E2, E8 and E9 were reclassified out of this release.
- **A5, request bodies over the limit:** not fixed. An early host refusal can leave an unread event body on a
  kept-alive connection.
- **D5 / D6 and the exposure-policy gaps** (S12.3-D5-1 to D5-9): deferred. Do not rely on `luxel check` alone to
  prove that a build's public output holds no secret.
- **Confirmed orphan session** (now swept by E6 when it was never read; see `GAPS.md` for the cases that still end
  at expiry) and **refusal delay under a failing store** (`GAPS.md`, ADR-065 §13 and §24). With PostgreSQL, the
  scheduled `purgeExpired()` must run on a host whose clock is within `LUXEL_OPEN_CLOCK_MARGIN_MS`, and every host
  needs the same margin (documented, not enforced).
- Gateways named in the guide (Envoy, oauth2-proxy, Cloudflare Access) were tested only with a Node stand-in, a
  hand-written Envoy bootstrap and Keycloak.

## [0.1.0-beta.2] - 2026-12-03

**No package behaviour changes in this release: only the version.** The published packages are the same
code as `0.1.0-beta.1`; the runtime module files are byte-identical (same names and hashes), and the runtime
manifest differs only in its `protocol` field (the version). The fixes below are in the repository's tests,
comparison lab, CI and texts, not in any package. Still a beta: no external security review; not "production
ready"; no WCAG or OWASP conformance is claimed; the authoring API (ADR-061) is a draft. Install it with
`npm create luxel@beta`.

### Fixed

- K7: the rate-limit end-to-end test of the lab's HTMX device panel (`tests/e2e/htmx-device-panel.spec.mjs`) no
  longer depends on request timing: it runs against a lab server of its own with a pinned refill rate and burst.
  Its assertions are unchanged. Test only.
- K8: a layout shift of the lab's device-panel page (ADR-062). The shared lab stylesheet centred the card
  vertically, so a page painted before all its rows were parsed moved when they arrived; the card is now anchored
  to the top (`place-items: start center`). The test's threshold (cumulative layout shift at most 0.02) is
  unchanged. Lab only; it applies alike to the two implementations that load the file (03-luxel and 05-htmx).
- The CI of the development repository failed at checkout: two agent worktrees had been committed as gitlinks.
  They were removed from the index.
- Texts: README, roadmap, claims, guides and the security changelog describe `0.1.0-beta.2`.

### Changed

- The version of the ten packages (`@luxel-framework/*` and `create-luxel`): `0.1.0-beta.2`. Nothing else.

### Not in this release

- `luxel deploy init` and `luxel doctor` (D8) come in a later beta. Deploy by hand with
  `docs/guide/production.md`.
- The diagnostics D5 + D6 (limits explained at the point of failure, the position of an error in a template),
  with the fixes of the nine known gaps in `luxel check`'s exposure policy (S12.3-D5-1 to D5-9), come in a later
  beta. Until then the nine gaps are open, as in `0.1.0-beta.1`: do not rely on `luxel check` alone to prove that
  a build's public output holds no secret (`docs/security/CHANGELOG.md`).

## [0.1.0-beta.1] - 2026-12-03

The first public release, a beta. No external security review yet; not "production ready"; no WCAG or
OWASP conformance is claimed. Install it with `npm create luxel@beta`. Luxel is a framework for CWP
(Compiled Web Projection; defined in `README.md`). The authoring API (screen files) ships as a draft
(ADR-061), and no session with a developer outside the project has run.

### Added

- `@luxel-framework/compiler`: TSX views written with `@luxel-framework/ui` compiled once into public HTML templates,
  slot maps and VSA manifests, deterministic and content-hashed, with diagnostics that give
  file:line:column, a code and a suggestion (`packages/compiler/DIAGNOSTICS.md`), including 26
  common React habits.
- `@luxel-framework/runtime`: a set of universal modules (core, forms, collection, poll, styles, dynamic,
  bridge, numeric, canvas). Each has the same hash in every app; a page loads only the modules its
  manifest declares. It resumes the server's page without hydrating, writes values and sends events.
  No third-party run-time dependency; core 8 113 B Brotli (8 106 B before `<Logout>`, below,
  added 61 B raw and 5 B Brotli; the scope rename then moved it by 2 B Brotli with no source change).
- `@luxel-framework/protocol`: VSA 0.9 (`docs/spec/vsa-0.9.md`): closed-grammar validators, the compact wire,
  reads without an event id, and the capability extensions.
- `@luxel-framework/gateway` and `luxel-host`: the single business event endpoint (`POST /_luxel/event`),
  view tokens (HMAC-SHA256), CSRF and exact Origin checks, Fetch Metadata, idempotency in the same
  transaction as the effect, state-version control, static public views, sign-in limits, a strict
  CSP with the runtime modules' hashes and Trusted Types, signed build provenance (ed25519, with an
  SBOM) and build revocation. Production mode refuses to start unsafe.
- `@luxel-framework/server`: `defineLoad` and `defineEvent`, typed from the compiled contract; policies,
  scopes, versions and one transaction per event.
- `@luxel-framework/check` and `@luxel-framework/cli`: `luxel build`, `luxel dev` (rebuild and reload on save),
  `luxel check` (JS budget, ASEF = 0, exposure, bounded collections, allowed events and components),
  `luxel sign`, `luxel verify`, `luxel keygen`, `luxel revoke`.
- `@luxel-framework/ui`: the author components (View, Stack, Row, Text, Field, Action, Collection, Status,
  Select, Chart, Bar).
- `@luxel-framework/postgres`: a shared session store and a shared rate limiter for several nodes.
- `create-luxel`: `npm create luxel@beta <dir>` makes an app with a static sign-in, a form
  validated on the server, a paginated table, an E2E test and `luxel check` in the build.
- Screen files (the authoring API, a **draft**: ADR-061 is not accepted, and names and shapes can still
  change): `src/screens/<view id>.screen.tsx` holds everything one view needs, declared once with
  `screen()` from `@luxel-framework/server/screen`: its state, its messages, who may load it and send each event,
  the handlers and the view. The build generates the contract from it. The view names state, events and
  inputs with typed references (`bind={state.summary}`, `event={events.add}`), never with strings
  (`LUXEL-E061`, `LUXEL-E062`). At build time a screen's server imports are replaced by inert stand-ins
  (`LUXEL-E060`) and the screens are evaluated in a separate Node process with nothing allowed (a guard
  against a build that reads server code by mistake, not a sandbox). A project written with `src/views/`,
  `server/contract.ts` and `server/events.ts` keeps working and can live next to screens
  (`docs/guide/screens.md`).
- `<Link to="view">` in `@luxel-framework/ui`: a plain `<a href>` to another view of the app, its address a view id
  fixed at build time (`LUXEL-E059` for a target that is not a route; ADR-058). Pages follow links without
  JavaScript, and crawlers can follow them. The documentation site navigates with links.
- A view with no events and no bound state needs no handler (`@luxel-framework/server`).
- `<Logout to="view">` in `@luxel-framework/ui`: a sign-out button that works without JavaScript, compiled to a
  same-origin form (`<form method="post" action="/_luxel/logout">`). `POST /_luxel/logout` answers that
  form with `303` to one destination per app, a public view fixed at build (`LUXEL-E066`), after checking Fetch
  Metadata and Origin; a script's request keeps the CSRF header and its `204`. `ctx.signOut()` is
  unchanged.
- Routes: a view declares a clean, static address with `path` (`route: { path: '/pricing' }` in a screen;
  `views.<id>.path` or `pages.<id>.path` in `luxel.config.ts`). The set of paths, plus the id addresses of
  the views without one, is the app's route table, fixed at build: `luxel build` writes it to the host
  configuration (`routes`), links are written with the table's addresses, and `luxel-host` answers a page
  at no other address (anything else is a 404; nothing is decoded or case-folded). Two views cannot declare
  one path (`LUXEL-E065`); a path outside the grammar, a reserved prefix or a parameter segment does not
  build (`LUXEL-E064`; route parameters are not available yet). An app that declares no path keeps its
  addresses and builds to the same bytes. `home` is optional when a view declares `/`.
- `luxel test` and `@luxel-framework/cli/test` (preview, not frozen; ADR-061 §5): screen tests without a browser.
  A test opens a page of the built app on the real host, fills fields and presses actions by the names
  the served page shows, and reads its texts, status and rows; the page is driven by the runtime's own
  core. `--mutate-bindings` removes each bound zone of each compiled view in turn and reports the zones
  no test would miss. It refuses `LUXEL_ENV=production`. Guide: `docs/guide/testing-screens.md`.
- `luxel dev`: with the memory session store, a session survives the host restart a server edit causes.
  Under `luxel dev`, and only there, each session is also kept in a file under
  `node_modules/.cache/luxel/dev-sessions-<project>/` (the user, the roles and the two times; never the
  session id or the CSRF token). `luxel-host` never reads or writes these files and does not start with
  `LUXEL_DEV_SESSION_FILE` set (`docs/guide/tooling.md`).
- `collection({ …, page: false, maxItems })` exempts a short, fixed list from `policies.pageSize` where it is
  declared (C14); `luxel check` lists every declared exemption with its bound.

### Changed

- The `create-luxel` template is written as screen files (`src/screens/login.screen.tsx` at `/sign-in`,
  `src/screens/contacts.screen.tsx` at `/`): no `server/contract.ts`, `server/events.ts` or `src/views/`, and
  the sign-out is `<Logout>`. It has screen tests (`tests/app.test.mjs`; `npm test` is `luxel build && luxel test`).
- `luxel dev`: saving a screen file whose server bundle changed starts a new host process, so an edited
  handler is the code that runs next. The host used to be reloaded in place and kept the old handlers.
  The comparison is with the bundle the running host process loaded, so a handler edited while the build
  was broken, or before a host start that failed, also runs once the build is good (apps with
  `server/events.ts` included).
- A composite page and a view can no longer share an id (`LUXEL-E024`): the page used to replace the view
  silently in the host configuration.
- `home` must be an address of the app: a `home` that names no page now fails the build, `luxel check` and
  the start of `luxel-host` (`LUXEL-E024`).
- `luxel.config.ts`, the server contract and each view file are evaluated synchronously under the build-time
  traps a view function already ran under. Reading `process.env`, the clock, `Math.random` or the network
  there no longer builds (`LUXEL-E054`, `LUXEL-E026`, `LUXEL-E052`), and neither does a top-level `await`.
  The configuration and the contract must be plain data (text, numbers, booleans, lists, plain objects): a
  function, a class instance, a `Date` or a `Map` in them no longer builds (`LUXEL-E024`).
  Write literals; read per-environment configuration on the server.
- A collection's `maxItems` is enforced wherever its state leaves the server, for every collection and
  every adapter (the gateway checks what any adapter gives, a hand-written one too): a
  load (the filled page, `GET /_luxel/view`) and an event's answer (`set`/`update`, `sync`, its inserts).
  A list over its bound is refused whole (HTTP 500, `CollectionBoundError`, `LUXEL-E029` in the log),
  never shortened. Before, only the filled page was refused. A handler that returned more items than
  its `<Collection maxItems>` now fails.
- An insert into a list the answer does not give whole (`ctx.insert` alone) is settled on the server.
  For form rows the event carries (a row collection with inputs declared in the action's `fields`), the
  count is on the rows received, with no load. For any other list the view's load runs once more inside
  the event's transaction: the answer must match that state (its inserted keys in the list, its removed
  keys not) and the list its bound. `ctx.sync` or `ctx.set` avoids the second load. A handler that
  answered an insert without storing the row now fails. The runtime does not change: the browser applies
  what the server answers.
- A `<Collection>` bound by a path string always writes `maxItems` (`LUXEL-E029`), also for an exempt
  list; only a screen's accessor carries the declared bound.

### Security

- A `process.env` read at the top of a view file, or anywhere in `luxel.config.ts` or the contract, was
  compiled into public outputs (a template, a page title, a message, a route and the links to it). It is
  now a build error (`docs/security/CHANGELOG.md`, S12.3-C5-1).
- See `docs/security/threat-model.md` for what Luxel protects and what it does not, and
  `docs/security/CHANGELOG.md` for every issue found and fixed before this release.

[Unreleased]: https://github.com/IntiOps/luxel/compare/v0.2.0-beta.2...HEAD
[0.2.0-beta.2]: https://github.com/IntiOps/luxel/compare/v0.2.0-beta.1...v0.2.0-beta.2
[0.2.0-beta.1]: https://github.com/IntiOps/luxel/compare/v0.2.0-alpha.1...v0.2.0-beta.1
[0.1.0-beta.2]: https://github.com/IntiOps/luxel/compare/v0.1.0-beta.1...v0.1.0-beta.2
[0.1.0-beta.1]: https://github.com/IntiOps/luxel/releases/tag/v0.1.0-beta.1
