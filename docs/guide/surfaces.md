# Dynamic surfaces

A dynamic surface is a UI proposed as JSON at request time, for example by an agent. In
`luxel.config.ts`, set `surfaces.<id>.contract` to the compiled session view whose state and
events the surface uses. The producer's JSON must name that exact view in its `contract` field.
Luxel-host returns `422` if the proposal names another view or fails the surface's grammar or
policies. The host uses the configured surface ID when assigning the projected view ID.

Choose a non-static contract view without an `identity` field or any handler that can sign in.
Static forms and sign-in views use their own request paths. `luxel check` reports `LUXEL-E068` for
an ineligible contract and luxel-host refuses to start with `LUXEL-S056`. Both also refuse a contract
if a handler's sign-in behavior cannot be determined. Use inline handlers with explicit context
calls for surface contracts and use the app's sign-in page to authenticate.

E068 and S056 run a conservative source check on the bundled JavaScript. The bundle-wide deny list
checks JavaScript syntax and leaves ordinary string values and comments alone. E068 points to the
unsupported construct in the bundle when the parser or deny list refuses a file. Registration and
handler checks still accept a limited set of inline forms. Environment access is limited to reads
of named values, such as `process.env.NAME` and `process.env['NAME']`. A module-local helper can
take the key as a parameter where the check can establish that every use is a direct call with a
literal key. Environment mutations, aliases for `process` or `process.env`, and runtime-selected
keys are refused.

The source check has limited visibility into module-level computed names, control flow and helper
bindings. It reads the bundle and checks registered handler source at host startup. Modules imported
from outside the bundle, handler closures and processes that can change shared JavaScript intrinsics
are outside what this check can establish. Deploy trusted server modules and bindings.

The surface has its own manifest and session-bound view token. Its events run the configured
contract's handlers using the same session rate-limit bucket, authorization rules, input
normalization, server-side validation and transaction rules as the compiled view.
The framework rejects sign-in results from surface events and their configured contract views before
committing writes. On routes that cannot sign in, the gateway also refuses adapter-supplied cookies
that use Luxel's session cookie name. A surface can end the current session when it exposes a
contract event that explicitly ends it.

With a shared surface store, persist `StoredSurface.surfaceId` and the `proposal` JSON string
alongside `contractView`. Luxel-host checks the proposal against the configured contract and restores
the projection only if the rebuilt manifest and zone bindings match. Reopen the surface page to
regenerate records saved before the store persisted these fields.
