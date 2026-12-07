# Luxel 0.2.0-beta.2 release notes

Release date 2026-12-07. This prerelease builds on `0.2.0-beta.1`. The authoring API remains a draft, and an
external security review is still pending.

| npm dist-tag | Before 0.2.0-beta.2 | After publication |
|---|---|---|
| `latest` | `0.1.0-beta.1` | `0.1.0-beta.1` |
| `beta` | `0.2.0-beta.1` | `0.2.0-beta.2` |
| `alpha` | `0.2.0-alpha.1` | `0.2.0-alpha.1` |

Publication moves `beta` to `0.2.0-beta.2`. The `latest` tag stays at `0.1.0-beta.1`. Install this prerelease
with `npm create luxel@beta`.

## What changed since 0.2.0-beta.1

All published Luxel packages and the starter's generated framework dependency pins move to `0.2.0-beta.2`.

- **Manifest caching (security).** Luxel-host serves every view manifest (`/_luxel/m/...`) with
  `Cache-Control: private, no-cache` and its ETag, and answers a matching revalidation with `304`. Before, manifests
  were public and immutable for a year. Runtime modules, templates and public assets keep the immutable cache. The
  cost is one conditional request per manifest load (NOT MEASURED).
- **View Transitions browser acceptance (C10, opt-in).** Beta.1 shipped this with browser acceptance NOT TESTED. It
  is now measured with Playwright's engines: Chromium 159 and WebKit 27.2 run the cross-document transition;
  Firefox 159 does not support it and loads the page normally, with no errors; with reduced motion no transition
  runs; the CSP and the runtime module hashes are unchanged by the opt-in. The spec is
  `tests/browsers/view-transitions.spec.mjs`. Other browser versions are NOT TESTED.
- **Docs.** The rollback requirement (`rollsBackOnThrow`, `LUXEL-S047`) and `LUXEL-S049` apply only to non-static
  views that mix writes with and without `lock`; static views are exempt. The threat model is updated (trust
  boundaries, what a hand-written adapter must do, the beta.1 security changes).

## Upgrading

From `0.2.0-beta.1`, pin every `@luxel-framework/*` package your app uses to `0.2.0-beta.2`, rebuild the app,
and run its tests. See the [beta.2 upgrade guide](../guide/upgrading-0.2.0-beta.2.md).

Purge the manifest entries (`/_luxel/m/...`) that a shared cache (a CDN or a reverse proxy) stored under an earlier
release, because those were served as public and immutable. From beta.2 on, manifests are private and revalidated.

From `0.2.0-alpha.1`, first follow the [beta.1 upgrade guide](../guide/upgrading-0.2.0-beta.1.md) for the
breaking changes, PostgreSQL schema and rollout steps, then follow the beta.2 upgrade guide.

## Known limitations

- **App and adapter refusals (B2).** Free-text refusal messages can reveal request-specific identifiers. Use fixed
  refusal messages without request data. Coded refusals are planned for a later 0.2.0 beta.
- **B3 limits.** Use a pool that destroys connections released with an error, such as the default `node-postgres`
  pool. This prevents reuse of a connection with an uncommitted unseal after a timeout. A refusal by the last
  credential check after a successful unseal relies on the bounded abandon. Session sealing requires a store with
  `unseal` and a host on `0.2.0-beta.1` or later.
- **P4 limits.** The per-scope applied-version rows are never swept and grow with sessions on `'user'`-scope views.
  With `lock`, a write that does not move its locked row is undetected. The framework relies on custom stores to
  implement the contract correctly.
- **B1 limits.** A successful start still prints view-key IDs and the port.
- **C9 limits.** Animations inside nested CSS rules can lose their `@keyframes` and the tokens those keyframes read.
  An animation name supplied through a custom property can lose its keyframes. Unread custom properties can survive
  inside nested rules and add a few bytes. Declare animations and their keyframes at the top level with literal names.
- **C10 limits.** No pending feedback is compiled. Browser acceptance is NOT TESTED.
- **Exposure check limits.** Coverage gaps include some encodings (for example base64), values split across several
  parts of a file, some character references, decoding steps applied in an order a reader would not use, and names
  the host writes from its configuration at request time. Keep server-only names and secrets out of stylesheets,
  templates and asset names, and review public output. A decoding follow-up is planned for a later 0.2.0 beta.
- **Framework-built adapters.** The checks for adapters exported through `bindings.views` cost one extra load per
  event for framework-built adapters, with no security impact.
- Until host-enforced policies land (planned for a later 0.2.0 beta), per-event authorization, idempotency and
  parameter-key validation depend on the app's bindings when the bindings are hand-written; adapters built by
  the framework enforce them.

- **Read routes.** Page fills and view state reads are not rate limited by the framework. Put a per-address rate
  limit on them in the reverse proxy. Planned for a later 0.2.0 beta.
- **Request bodies.** Events keep the 16 KiB body limit of earlier releases. Other POST routes do not refuse an
  oversized declared body early, and an oversized upload is not drained or closed in a proxy-friendly way in every
  case. Set a request-body limit (for example 64 KiB) in the reverse proxy. A full fix is planned for a later 0.2.0
  beta. <!-- E8-LIMITATION -->
- **Manifest revalidation.** A few valid conditional requests for surface manifests are answered in full instead of
  `304`. This affects performance only.
- **View Transitions.** The acceptance test shows that a transition runs with the named element, not that both pages
  contribute its snapshot.

## Not in this release

Host-enforced policies, coded refusals, finer start-up diagnostics, state value checks, request-body limit work,
exposure-gap triage and decoding, event store follow-ups, and `luxel audit` are planned for later 0.2.0 betas.
`luxel deploy init` and `luxel doctor` remain deferred with no target. See the [roadmap](../../ROADMAP.md).
