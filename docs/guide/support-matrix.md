# Support matrix: gateway identity (stage S1-A)

Sprint 13.5, owner decisions of 2026-12-04 (ninth set, "S1 in stages"). Gateway identity
(`identity.mode: "gateway-jwt"`, [Luxel behind a gateway](behind-a-gateway.md)) is delivered in stages. Each
stage supports a set of combinations and keeps the owner's boundary (the seventh set: confirm and the last check
before the first byte, no store call after the head) in full for them. **Every other combination is refused when
the host starts**, with a stable code that names the combination and the stage that will bring it. Nothing is
degraded in its place: a streamed view is not quietly buffered, and a delegated store is not quietly accepted. A
session store is judged by the factory that made it, never by the `kind` it declares.

This page is the reference the release notes quote. It applies to any app; nothing in it is specific to one
deployment.

## The matrix

| `identity` | Responses | Session store (`bindings.sessionStore`) | Stage S1-A (0.2.0-alpha.1) |
|---|---|---|---|
| none | complete or streamed | any | supported, unchanged |
| `gateway-jwt` | complete (no `stream`) | `createMemorySessionStore()` (one node), as made or wrapped with `watchSessionStore` | **supported** |
| `gateway-jwt` | complete (no `stream`) | `createPgSessionStore({ pool })` from `@luxel-framework/postgres`, as made or wrapped with `watchSessionStore` | **supported** |
| `gateway-jwt` | streamed (`stream: true` on the app, a view, a screen route or a composite page, or `LUXEL_STREAM=1`) | any | refused: `LUXEL-M001`, stage S1-B |
| `gateway-jwt` | any | `createDelegatedSessionStore(…)` (a delegated backend) | refused: `LUXEL-M002`, stage S1-C |
| `gateway-jwt` | any | any other adapter (a third-party store), including a copy, proxy or relabelled object of any store, whatever its `kind` | refused: `LUXEL-M002`, stage S1-C |

A host with both a streamed page and a delegated store stops at the first refusal it meets (`LUXEL-M001`,
which is checked with the configuration, before the bindings are loaded).

## The refusals

### `LUXEL-M001`: gateway identity with streamed pages (stage S1-B)

Raised when `identity` is set and the configuration asks for early send anywhere: `"stream": true` for the app
(luxel-host's `stream`), `"stream": true` on any view or screen route, `"stream": true` on a composite page
(luxel.config `pages`), or the measurement override `LUXEL_STREAM=1` in the host's environment. It is raised by:

- `luxel build`, as a `LUXEL-E024` configuration diagnostic whose message carries `LUXEL-M001` (nothing is
  written; a composite page's `stream` is never dropped to serve it buffered);
- `luxel-host --check` and `luxel-host` at start (and `luxel dev`, which starts the same host), before anything
  of the build is loaded: `luxel-host: not starting: LUXEL-M001 (streamed-pages-need-stage-S1-B); …`;
- `luxel-host` again after the bindings are loaded and once more just before it listens, so a `LUXEL_STREAM=1`
  that the bindings set (an environment loader, say) stops the start the same way;
- a running `luxel-host` whose `LUXEL_STREAM` becomes `1` after the start: every request is answered 503
  (`unsupported configuration (LUXEL-M001)`, `/healthz` included so a balancer takes the node out) before any work,
  and one `luxel.matrix.refused` line is logged. Nothing is served buffered in its place;
- the same host for a request that was already being served when `LUXEL_STREAM` became `1` (set by the bindings'
  own code: an identity mapping, a load, a configuration refresh). The variable is asked again in every check of
  the response gate, the synchronous one in the turn that writes the response included, and in the turn that
  commits the head of any other response. That request is answered 503 too: no cookie, no data, and a session
  opened for it is closed again in the store first (the refusal of an outage). Once the variable is unset the
  host serves again.

Why: a streamed page writes its head before its data, and its data needs one more read of the session after that
head. The seventh set forbids any store call after the head. Stage S1-B (its own ADR) brings streaming under
gateway identity with all session work (confirm and the last check) before the head, and a streamed body that uses
only data authorized before it.

What to do now: leave `stream` out of every view (and of the app) and do not set `LUXEL_STREAM`. Pages are then
sent whole.

### `LUXEL-M002`: gateway identity with a delegated or third-party session backend (stage S1-C)

Raised by `luxel-host` (and `luxel dev`) at start, after the bindings are loaded and before the host listens,
when `identity` is set and `bindings.sessionStore` is not a store that `createMemorySessionStore` or
`createPgSessionStore` made (directly, or under `watchSessionStore` layers): `luxel-host: not starting:
LUXEL-M002 (session-backend-needs-stage-S1-C) store=…`. The host establishes this from the store object itself: each factory records the stores it made
and their properties as made, and the host asks it (for PostgreSQL, `isPgSessionStore` of the
`@luxel-framework/postgres` the bindings resolve). The store's `kind` only names it (`store`: a bundled kind, else `custom`). A delegated or
third-party store that says `"memory"` or `"postgres"`, a copy (`{ ...store }`), proxy or relabelled object of a
bundled store, and a bundled store whose methods were replaced, added or removed after it was made, are refused.
`luxel-host --check` does not load the bindings, so it cannot raise this one.

What is judged is what runs:

- a `watchSessionStore` layer records the functions it took from the store when it was made, and the host
  compares them (and the layer's `kind`, `shared` and set of properties) with the store beneath it, layer by
  layer. A store that was altered while it was wrapped and put back afterwards is refused;
- the store that was judged is frozen in the same turn (a layer is frozen when made), so no method can be
  replaced, added or redefined while the host runs;
- the bindings are read once: assigning the `sessionStore` export again later changes nothing.

The boundary: the matrix judges the code that implements the session contract (the factory's own methods). What
a bundled factory was given (its `pool`, its options) is the operator's storage and is not judged, and neither is
code that alters the JavaScript runtime itself or the installed `@luxel-framework` packages. The bindings run
with the host's authority: the matrix refuses unsupported configurations, it is not a sandbox.

Why: a delegated or third-party backend decides confirmation and revocation in code Luxel does not ship. Stage
S1-C (its own ADR) brings a strict confirm schema (an acknowledgement with the session id and the revocation
epoch), an idempotent confirm, revocation checked when an event commits, and a conformance kit a third-party
backend must pass.

What to do now: export `createMemorySessionStore()` (one node) or `createPgSessionStore({ pool })` (several
nodes; with your event store on the same database, also `sessionsInEventTransaction = true`). To observe a
bundled store (metrics, fault injection in tests), wrap it with `watchSessionStore(store, { before, after, failed })`
from `@luxel-framework/gateway`: the watcher sees each call (a copy of its arguments and answer) and may delay or
fail it, never change it, so the store keeps every guarantee. Any other wrapper is a third-party store.

## Reading the codes

Both codes are stable: they never change meaning, and a later stage that supports a combination stops raising
its code. In code they are `SUPPORT_MATRIX_CODES` of `@luxel-framework/check`. A refusal at start is a
`HostStartError` whose `code` is the matrix code; since 0.2.0-beta.1 its message is the coded text of the
[start-up codes](reference/start-up-codes.md), which holds no view or page id and no configuration value.

## What stage S1-A keeps from the earlier rounds

The seventh set applies in full to the supported combinations: confirm and the check after it come before any
byte of the response; no store call follows the head; a confirm that fails, times out or answers ambiguously, or a
last check that refuses, is a 401 or 503 with no cookie and a session closed with retries; a `HEAD` never opens a
session; a prior session whose revocation fails clears the cookie; an undelivered session id is never logged; a
confirmed orphan is a recorded gap (GAPS.md).

The S1v review findings that only the refused combinations could reach are out of S1-A's scope, and the tests that
prove them stay in the repository, set aside for their stage:

| Finding (review S1v) | Combination | Refused by | Stage |
|---|---|---|---|
| A streamed page of an existing session reads the store after the head | gateway-jwt + streamed pages | `LUXEL-M001` | S1-B |
| An ambiguous confirm followed by `true` is accepted | gateway-jwt + delegated backend | `LUXEL-M002` | S1-C |
| A delegated revocation lands after the commit hook's validate read | gateway-jwt + delegated backend | `LUXEL-M002` | S1-C |
