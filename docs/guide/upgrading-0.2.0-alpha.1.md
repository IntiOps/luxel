# Upgrading from 0.1.0-beta.2 to 0.2.0-alpha.1

For application developers and operators. This release carries S1-A gateway identity, its support matrix,
allowlist logging and the items E1 (trusted proxies), E4 (clock margin check), E5 (sign-out to the gateway), E6
(orphan-session sweep), E7 (measurements) and E10 (S1-A follow-ups). A4 (host policies) and E3 are **not** in
this release.

0.2.0-alpha.1 is an alpha: no external security review, not "production ready". It is published under the
`alpha` dist-tag. The `latest` tag stays at `0.1.0-beta.1`.

## Do these first (breaking or refused changes)

1. If you set `LUXEL_TRUST_PROXY=1`, replace it. `1` now makes `luxel-host` refuse to start. See "Trusted proxies".
2. If you use `identity.mode: "gateway-jwt"` and `stream` (app, view, screen route or composite page) or
   `LUXEL_STREAM=1`, remove them. The host refuses with `LUXEL-M001`.
3. If you use `identity.mode: "gateway-jwt"` with any session store other than `createMemorySessionStore()` or
   `createPgSessionStore({ pool })`, switch. The host refuses with `LUXEL-M002`.
4. If you rely on framework log lines for diagnosis (paths, exception messages), read "Logs" below.

## What is new

### Gateway identity: `identity.mode: "gateway-jwt"` (ADR-065)

A gateway in front of your app (Envoy Gateway with OIDC, oauth2-proxy, Cloudflare Access) signs people in with
your identity provider and forwards the provider's JWT. `luxel-host` verifies the token against the provider's key
set (JWKS) on every request that uses a session and turns it into a Luxel session. Headers such as `X-User-*` are
never read. Your app has no sign-in screen of its own. The full guide is
[Luxel behind a gateway](behind-a-gateway.md); the shape that runs through a real Envoy and a real Keycloak in
`tests/identity/envoy.test.mjs` is:

```ts
// luxel.config.ts
identity: {
  mode: 'gateway-jwt',
  issuer: 'https://idp.example.net/realms/development',
  authorizedParty: 'app-frontend-dev',   // Keycloak access tokens carry aud "account": check azp only
  jwksUrl: 'http://keycloak.oauth.svc.cluster.local:8080/realms/development/protocol/openid-connect/certs',
  jwksHttpInCluster: true,               // an http jwksUrl in production: only a cluster service name
  tokenHeader: 'authorization',          // the default; Envoy's forwardAccessToken
  signOutPath: '/oauth2/logout',         // optional, see below
},
```

Fields of `identity` (`checkIdentityConfig`, `packages/check/src/identity-config.ts`; an unknown field, or a field
given as `null`, is refused):

| Field | Rule and default |
|---|---|
| `mode` | must be `"gateway-jwt"` |
| `issuer` | required string |
| `audience`, `authorizedParty` | a string or 1 to 16 strings; at least one of the two is required |
| `jwksUrl` | required; http(s); no credentials, query or fragment; https in production unless `jwksHttpInCluster` |
| `jwksHttpInCluster` | default `false`; `true` only for an http URL whose host ends in `.svc` or `.svc.cluster.local` |
| `algorithms` | default `RS256`, `ES256`; allowed set RS/PS/ES 256, 384, 512; never `none` or `HS*` |
| `clockSkewSeconds` | default 30, 0 to 300 |
| `requiredClaims` | default none, at most 32 claim names |
| `tokenHeader` | `authorization` (default), `x-forwarded-access-token` or `cf-access-jwt-assertion` |
| `jwksCacheSeconds` | default 600, 60 to 86400 |
| `jwksMinRefreshSeconds` | default 30, 1 to 3600 |
| `signOutPath` | optional; see below |

`luxel build` applies the same rules to the values it writes into `luxel.config.json`, so a value the host would
refuse fails the build (`LUXEL-E024`).

Your bindings module exports `identityPrincipal` (type it with `defineIdentityPrincipal` from
`@luxel-framework/gateway`). It maps the verified claims to `{ userId, roles?, displayName? }`, or returns `null`
to refuse the identity (403, no session). It runs once per new session. In this mode the bindings must not export
`resolveSession` or `startSession`, and `ctx.signIn` is refused.

### Trusted proxies: `LUXEL_TRUST_PROXY` (E1, breaking)

`LUXEL_TRUST_PROXY` is now a comma-separated list of the proxies in front of the host, as addresses or CIDRs
(`10.0.4.17`, `10.0.4.0/24,2001:db8::/48`). Unset, empty or `0` trusts nothing (the default). Only a request from a
listed peer has its `X-Forwarded-For` read, from the right, past the listed hops, taking the first address that is
not listed. Any other peer is keyed on its socket address, so a forged `X-Forwarded-For` no longer changes the
address the rate limits use. The host refuses to start (without printing the value) for: `1` or any trust-all
value; a CIDR wider than /8 (IPv4) or /16 (IPv6); entries of one family that together cover more than a /6 (IPv4)
or /14 (IPv6); an IPv6 entry in the IPv4-mapped range (write the IPv4 form); anything that is not an address or a
CIDR. Behind Envoy, list Envoy's pod addresses and leave `skip_xff_append` at its default `false` with
`use_remote_address: true`; if a cloud load balancer sits in front of Envoy, list it too
([The client address](behind-a-gateway.md#the-client-address)). `clientAddress(req, trusted?)` now takes the list
string as its second argument instead of a boolean.

### Sign-out to the gateway: `identity.signOutPath` (E5)

A `<Logout>` form ends the Luxel session, clears the cookie, then answers `303` to the gateway's own sign-out path
(Envoy Gateway `logoutPath`, oauth2-proxy `/oauth2/sign_out`, Cloudflare Access `/cdn-cgi/access/logout`) instead of
the public view. It applies only when the app config also sets `logout` (the form's public view). The value is one
absolute path of this origin: no scheme, host, query, fragment, encoding, empty or dot segment, nothing under
`/_luxel/`, at most 256 characters (`isGatewaySignOutPath`, `@luxel-framework/check`). The build and the host refuse
any other value. When the store does not acknowledge the end of the session, the browser is not redirected. A
sign-out form that carries identity headers (`X-Actor`, `X-User-*`) without a verified token is refused (401, no
redirect; a clearing cookie already earned is kept). A sign-out address on another host is not supported yet.

### Orphan-session sweep (E6)

Under gateway identity, a session the store confirmed whose request was then refused before the check after the
confirmation (its id went to nobody) used to stay until its expiry (8 hours when signed in). The memory and
PostgreSQL stores now mark such a session until it is read after its confirmation, and their expiry sweep deletes
one still marked `unusedMs` after its delivery deadline (with PostgreSQL, after its delivery deadline plus twice
the clock margin, so that a host whose clock runs ahead never sweeps a session another host is still delivering;
the response that delivers a session is sent only if its confirmation and the final read come back before that
deadline). `unusedMs` is a new store option, default
`DEFAULT_UNUSED_SESSION_MS` (30 minutes), a positive integer of milliseconds. A delivered session is read before its
cookie is sent, so it is never swept. The memory store sweeps itself; with PostgreSQL, run `purgeExpired()` on a
schedule. The PostgreSQL store adds an `unused_until` column through its own schema migration
(`ADD COLUMN IF NOT EXISTS`), so its database role needs the right to alter the sessions table; rows written
before the upgrade carry no mark and end at their normal expiry.

### Sign-out retry deadline (E10)

A session close's logout retry no longer starts after the close's deadline when its back-off wait wakes late; the
close goes on to the abandon and fails closed.

### Clock margin

`LUXEL_OPEN_CLOCK_MARGIN_MS` (default 5000) bounds how far the clocks of the hosts and of a session backend may
differ when a session opened for a request is closed again. Keep your nodes' clocks within it. E4: at start,
luxel-host compares its clock with the session store's reference clock (the PostgreSQL store reads the
database's); outside the margin it logs `luxel.clock.skew` (LUXEL-C001) and `/healthz` answers 503 `clock-skew`; a
reference clock that cannot be measured logs `luxel.clock.unmeasured` (LUXEL-C002) and `/healthz` answers 503
`clock-unmeasured` until a measurement decides. Every host needs the same margin.



## What the host refuses at start

Both codes are stable and name the combination and the stage that will support it. Nothing is degraded in their
place (a streamed page is not served whole, a foreign store is not accepted). Reference:
[Support matrix](support-matrix.md).

### `LUXEL-M001`: gateway identity with streamed pages (stage S1-B)

Raised when `identity` is set and early send is asked anywhere: `"stream": true` for the app, on a view or screen
route, or on a composite page (`pages`), or `LUXEL_STREAM=1` in the host's environment. It comes from `luxel build`
(as a `LUXEL-E024` diagnostic that carries `LUXEL-M001`; nothing is written), `luxel-host --check`, `luxel-host` at
start (and `luxel dev`), again after the bindings are loaded and just before listening. If `LUXEL_STREAM` becomes `1`
after the start, every request, `/healthz` included, is answered 503 until it is unset. Fix: remove `stream` from
every view and the app, and do not set `LUXEL_STREAM`.

### `LUXEL-M002`: gateway identity with a delegated or third-party session store (stage S1-C)

Raised by `luxel-host` (and `luxel dev`) after the bindings are loaded, before listening, when `identity` is set and
`bindings.sessionStore` was not made by `createMemorySessionStore` or `createPgSessionStore`, directly or under
`watchSessionStore`. It is judged from the factory that made the store, not its `kind`: `createDelegatedSessionStore(...)`,
a third-party store, a copy, proxy or relabelled object of a bundled store, and a bundled store whose methods were
replaced after it was made, are all refused. `luxel-host --check` does not load the bindings, so it cannot raise
this one. Fix: export `createMemorySessionStore()` (one node) or `createPgSessionStore({ pool })` (several nodes;
with your event store on the same database also `sessionsInEventTransaction = true`), and wrap it with
`watchSessionStore(store, { before, after, failed })` only to observe it.

Without `identity`, none of this changes: streamed pages and any session store keep working.

## What changes for operators

### Logs (allowlist logging; final for alpha.1)

Owner decision of 2026-12-05, binding for 0.2.0-alpha.1: framework logs are allowlist-only. Framework sinks write
only a fixed event name from a closed set and allowlisted field names chosen by the framework, with values that are
numbers, booleans, framework enums, coded error identifiers (`LUXEL-xxxx` or a fixed error class), the matched route
template (or the literal `unmatched`), the HTTP method from a closed list, status, durations, sizes and counts, and
a random request id. Never written: raw paths or query strings, exception messages or stacks, app-supplied field
names, span names outside a closed list, file names derived from session ids. There is no verbose or detail mode in
alpha.1. Apps keep their own loggers. The framework never writes a session id, its store key, the bearer JWT or the
session cookie value into logs, diagnostics (timing included) or error envelopes. An error envelope is built from
a checked record: a refusal holding a protected value or a credential-shaped run (including any run of 43 or more
base64url characters) becomes a generic 500 that keeps the framework's clearing cookie. `luxel dev`, `luxel-host`
and `luxel-host --check` print start failures and build diagnostics by code, severity and count. If you parse
framework log lines or the access log, check your parsers against the new, smaller fields.

Known gaps of the allowlist in alpha.1 (owner decision 2026-12-05c; the first two must close before 0.2.0-beta.1):

1. A start-up failure (`HostStartError`) still embeds the configuration diagnostic it came from
   (`invalid configuration: …`), which can quote a configured value. It is printed once, to the operator, at start.
2. A refusal message written by an app or adapter that quotes another request's custom session id is not detected
   when that id is short and not credential-shaped. Only custom session ids are affected: the bundled stores issue
   43-character ids, which are always protected.
3. The `luxel.start` line keeps the view key ids (`viewKeys`), because a frozen harness assertion depends on it.

### Environment variables

New in this release:

| Variable | Meaning | Default and range |
|---|---|---|
| `LUXEL_OPEN_DELIVERY_MS` | gateway-jwt: how long a session opened for a request lives without the confirmation that its cookie was delivered | 30000; 100 to 300000 |
| `LUXEL_OPEN_CLOCK_MARGIN_MS` | gateway-jwt: how far the clocks of the hosts and of a session backend may differ | 5000; 0 to 60000 |
| `LUXEL_OPEN_CONFIRM_MS` | gateway-jwt: how long the response that delivers a new session waits for the store's confirmation; after it the request is refused (503, no cookie) and the session is closed | 5000; 50 to 60000 |

Out of range or not a whole number: the host does not start.

Changed: `LUXEL_TRUST_PROXY` (above). Not read by the host and unchanged: the other `LUXEL_*` variables of
[Production](production.md#environment-variables). In production the host still refuses `LUXEL_STREAM` and
`LUXEL_SERVER_TIMING`.

New store option: `unusedMs` on the memory and PostgreSQL session stores (above).

## Upgrade steps

1. Install `0.2.0-alpha.1` of every `@luxel-framework/*` package you use (alpha dist-tag).
2. Replace `LUXEL_TRUST_PROXY=1` with your proxy's addresses or CIDRs, or unset it. Update any call to
   `clientAddress(req, trusted)` to pass the list string.
3. Not using gateway identity: run `luxel build` and your tests; nothing else is required.
4. Using gateway identity: add the `identity` block, export `identityPrincipal`, remove `resolveSession` and
   `startSession`, remove `stream` and `LUXEL_STREAM`, and export a bundled session store.
5. Optional: set `identity.signOutPath` (and `logout`) to send `<Logout>` on to the gateway's sign-out.
6. PostgreSQL store: let it migrate (it adds `unused_until`), run `purgeExpired()` on a schedule, and keep clocks
   within `LUXEL_OPEN_CLOCK_MARGIN_MS`.
7. Run `luxel build`, then `luxel-host luxel.config.json --check`, then start the host (`--check` does not load the
   bindings).
8. Review your log parsers and alerts for the allowlist logging change.

## Known gaps in this release

See the [beta.1 release notes](../release/notes-0.2.0-beta.1.md#known-limitations) for what shipped and
what moved to beta.2.

- Redaction scope (owner decision (a)): text an app or adapter deliberately puts in its own refusal messages is not
  filtered, unless it holds a protected value (session id, store key, bearer JWT, session cookie value). Such a
  refusal must not reach the client or a log.
- A4 M1 (a write event's transaction holds the session), M3 (a stored surface is one session's grant) and M5
  (the commit check bound to the attempt that owns the transaction) are not merged.
- A5 (request-body findings): reproduced, fix planned for a later beta.
- D5/D6: diagnostics at the point of failure and the nine known gaps in `luxel check`'s exposure policy
  (S12.3-D5-1 to D5-9) stay open. Do not rely on `luxel check` alone to prove that a build's public output holds no
  secret.
- The three allowlist-logging gaps listed under "Logs" above.
- With PostgreSQL and gateway identity, a stalled final read can hold a new session's response past its delivery
  cutoff, and a host whose clock runs ahead can sweep a provisional row before it is confirmed (a refused
  sign-in). Both are to close before 0.2.0-beta.1 (GAPS.md).
- Confirmed orphan sessions that were refused after the post-confirmation read (an outage or expiry seen right
  after the store's answer, a client that left before the head) and PostgreSQL rows written before the upgrade
  still end at their normal expiry or at a revocation of their user (GAPS.md).
- Host-side policy enforcement for hand-written bindings (A4) and E3 are not in this release; E2, E8 and E9 were
  reclassified out of it.
- Envoy Gateway's control plane, oauth2-proxy and Cloudflare Access were not tested in the repository; the Envoy
  run uses a hand-written bootstrap. Browser cookie handling and TLS termination in front of the host are not
  tested.
- Not available yet: streamed pages under gateway identity (S1-B), delegated and third-party session stores
  (S1-C), sign-out addresses on another host.
