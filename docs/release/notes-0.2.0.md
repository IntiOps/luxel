# Luxel 0.2.0 release notes

Release date 2026-12-07. `0.2.0` is the first stable release of the 0.2.0 line. It adds security fixes
found by an internal red-team exercise to the code of `0.2.0-beta.2`; see Security fixes in the
[CHANGELOG](../../CHANGELOG.md). The internal red team is not an external review. The authoring API remains a draft. There is no external security review, and Luxel is not
"production ready"; nothing here claims WCAG or OWASP conformance.

"Stable" means that the release gates of the frozen criteria, as the owner amended them in
[criteria note 9](../criteria-12.3-notes.md), are the gates of this release.

| npm dist-tag | Before 0.2.0 | After publication (expected) |
|---|---|---|
| `latest` | `0.1.0-beta.1` | `0.2.0` |
| `beta` | `0.2.0-beta.2` | `0.2.0-beta.2` |
| `alpha` | `0.2.0-alpha.1` | `0.2.0-alpha.1` |

The tags after publication are expected, not verified until the packages are published: read them with
`npm view <package> dist-tags`. Install this release with `npm create luxel@0.2.0`.

## What changed since 0.2.0-beta.2

All published Luxel packages and the starter's generated framework dependency pins move to `0.2.0`.

- **Security fixes.** `0.2.0` adds security fixes found by an internal red-team exercise; see Security fixes in
  the [CHANGELOG](../../CHANGELOG.md). Some of them refuse configurations that `0.2.0-beta.2` accepted (several
  production nodes with a per-process event store, a JWKS minimum refresh above the cache time), and the
  starter's `npm start` now runs production (`npm run dev` for development). See
  [Upgrading to 0.2.0](../guide/upgrading-0.2.0.md).
- **Behaviour change.** `/healthz` now answers JSON `{status, provenance}` (owner-approved). HTTP status codes are unchanged. In gateway-jwt mode it also carries `jwks` (`ok`, `stale` or `failing`). Probes that read the body must read the JSON `status`. Fields may be added.
- **Docs: release framing.** README, `docs/claims.md` and the guide describe `0.2.0` stable: what it is, what it
  still loses, and what has not been done yet.
- **Docs: read-route rate limits (correction).** The beta.2 notes said that read routes are not rate limited by
  the framework. That was wrong. The framework limits anonymous page loads and view state reads per client address
  (a burst of 30, then 10 per second) and signed-in loads per session. The production guide now gives the measured
  results and a proxy example ([read-route rate limits](../guide/production.md#read-route-rate-limits)).
- **Docs: request-body limit at the proxy.** The proxy's body limit must be at or below the host's event limit
  (fixed at 16 KiB in `0.2.0`), so the proxy cuts first with a clean `413`, with Caddy (`max_size 16KB`) and
  nginx (`client_max_body_size 16k;`) examples and the measured results. Per-route configuration of the host
  limit is planned for a later 0.2.x release; until then, never set the proxy above 16 KiB
  ([request-body limits](../guide/production.md#request-body-limits)).
- **Docs: operator responsibilities** in the production guide (application authentication and authorization, a
  compromised host, volumetric DoS, TLS termination).
- **Docs: when not to use Luxel.** A new guide page, [When not to use Luxel](../guide/when-not-to-use.md), for
  apps that need offline work or browser-side execution.
- **Docs: Luxel Visual** (the Canvas renderer) is labelled experimental wherever it is described.
- **Docs: upgrade guide** [Upgrading to 0.2.0](../guide/upgrading-0.2.0.md).
- **Documentation site.** The site build maps dots in guide file names to dashes in view ids, and HTML comments
  in the Markdown sources are not published.
- **Criteria.** Criteria note 9 (the owner's deferrals for `0.2.0` stable) and criteria note 10 (rows moved to
  0.2.x).

## Measured for this release

Measured on `0.2.0-beta.2` (before the security fixes):

- **Read routes**, the starter template on luxel-host, one client address, 150 rapid anonymous requests: `GET /`
  39 × `302` then `429`; `GET /sign-in` 38 × `200` then `429`; `GET /_luxel/view/<id>` 38 × `200` then `429`;
  compiled manifests (`/_luxel/m/…`) 150 × `200` (not limited: public and cacheable). Behind nginx with
  `limit_req` at 10r/s and a burst of 20: 29 passed, then `429`.
- **Oversized uploads behind Caddy:** without a proxy body limit, 12 of 60 uploads of 2 MB and 8 MB got a `502`.
  On the `0.2.0` release branch with a 16 KB proxy limit (2026-12-07): 160 oversized requests (bodies of 20 KiB,
  60 KiB, 2 MB and 8 MB, to `/_luxel/event` and `/_luxel/logout`, with `Content-Length` and chunked) got
  157 × `413` from the proxy and 3 early answers from the host (2 × `401`, 1 × `429`); 0 of 160 got a `502`.
  nginx is NOT MEASURED.

No timing figure of `docs/claims.md` was re-measured on `0.2.0`, except the lab figures marked for today's
measurement window. Each timing figure says the code it was measured on.

## Not done yet

The owner moved these after `0.2.0` stable (criteria note 9). None of them has happened:

- **External security review.** No independent party has checked Luxel's security claims or the specification.
  The review pack is ready (`docs/security/review-pack/`).
- **Outside-developer study.** No person outside the project has created, modified, tested and deployed a screen
  with Luxel. H-DX-EXTERNAL is not claimed.
- **Screen-reader session with people.** The automated screen-reader pass is NOT RUN: there is no result of it in
  the repository. The accessibility evidence for `0.2.0` is limited to the automated checks that have been run.

## Upgrading

From `0.2.0-beta.2`, pin every `@luxel-framework/*` package your app uses to `0.2.0`, re-run `npm install`, rebuild
the app, and run its tests. Check the configurations the security fixes now refuse (a multi-node production
event store must declare `shared: true`; `jwksMinRefreshSeconds` at or below `jwksCacheSeconds`), and note that a
generated app's `npm start` now runs production. Set the recommended proxy settings (body limit at or below the host's, a per-address rate limit). See
[Upgrading to 0.2.0](../guide/upgrading-0.2.0.md).

From earlier releases, follow the [beta.2 upgrade guide](../guide/upgrading-0.2.0-beta.2.md), and before it the
[beta.1 upgrade guide](../guide/upgrading-0.2.0-beta.1.md) and the
[alpha.1 upgrade guide](../guide/upgrading-0.2.0-alpha.1.md), as they apply.

## Known limitations

The known limitations of `0.2.0-beta.2` still apply, with the corrections and additions below.

- **Forms before the runtime runs.** A compiled form has no native target. A submit made before the runtime file
  has run, or without JavaScript, is a plain browser POST to the page, which answers `405` and loses what was typed.
  Once the runtime has run, early actions are queued as documented. Pages, links and sign-out work without
  JavaScript; actions do not. See [Forms](../guide/forms.md).
- **App and adapter refusals (B2).** Free-text refusal messages can reveal request-specific identifiers. Use fixed
  refusal messages without request data. Coded refusals are planned for a later 0.2.x release.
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
- **C10 limits.** No pending feedback is compiled. Browser acceptance was measured for the engines named in the
  beta.2 notes; other browser versions are NOT TESTED.
- **Exposure check limits.** Coverage gaps include some encodings (for example base64), values split across several
  parts of a file, some character references, decoding steps applied in an order a reader would not use, and names
  the host writes from its configuration at request time. Keep server-only names and secrets out of stylesheets,
  templates and asset names, and review public output.
- **Framework-built adapters.** The checks for adapters exported through `bindings.views` cost one extra load per
  event for framework-built adapters, with no security impact.
- Until host-enforced policies land (planned for a later 0.2.x release), per-event authorization, idempotency and
  parameter-key validation depend on the app's bindings when the bindings are hand-written; adapters built by
  the framework enforce them.
- **Read routes (corrected).** The framework limits anonymous page loads and view state reads per client address
  (a burst of 30, then 10 per second) and signed-in loads per session. It does not limit compiled manifests and
  other build files, `404` answers, `/healthz` or the favicon. Add a per-address rate limit in the reverse proxy as
  well ([production guide](../guide/production.md#read-route-rate-limits)).
- **Request bodies.** The host refuses event bodies above 16 KiB (`maxEventBytes`), but an oversized upload is not
  always drained or closed cleanly, so a proxy in front can report `502`. Routes other than events (logout,
  auxiliary routes) do not refuse an oversized declared body early. Set the proxy's body limit at or below the host
  limit, on every route, for example 16 KB in Caddy or `16k` in nginx, so the proxy cuts first with a clean `413`
  ([production guide](../guide/production.md#request-body-limits)). A clean host-side `413` is planned for a later
  0.2.x release.
- **Manifest revalidation.** A few valid conditional requests for surface manifests are answered in full instead of
  `304`. This affects performance only.
- **View Transitions.** The acceptance test shows that a transition runs with the named element, not that both pages
  contribute its snapshot.

<!-- OWNER-CONFIRM manifest-signing START -->
- **Manifest delivery signing.** Compiled manifests are hashed into the build's list of served files, which is
  signed (ed25519 provenance) and verified when the host starts in production (a mismatch stops the start with
  `LUXEL-S063`), and the page loads them with subresource integrity hashes. No signature is delivered to the browser
  with a manifest, and surface manifests, which are generated at run time, are not covered by the build signature.
  Mitigation: production verifies the build provenance at start, pages load compiled manifests with subresource
  integrity, and manifests are served with `Cache-Control: private, no-cache`; serve the app only over TLS.
<!-- OWNER-CONFIRM manifest-signing END -->

- **Two tabs, one session (stale views).** A view that keeps a stored selection declares it, and every write that acts
  on the selected record carries that record's key. Inside the event's transaction the framework compares the key
  with the current selection and refuses a stale tab's write with `409 STALE_VIEW` ("This page is out of date. Reload
  the page."). It checks again before commit. The framework cannot prove that a handler writes only `ctx.target`: a
  handler that reads the selection again on its own is application code. Writes declared `target: 'select'` or
  `target: 'own'`, and views declared `subject: 'none'`, are not compared with any selection; the build requires the
  declaration but cannot check that it is true. Hand-written adapters cannot have `target: 'subject'` writes in
  `0.2.0`. A queued action whose record left the page is dropped without a message. See
  [Two tabs and one session](../guide/views.md#two-tabs-and-one-session).
- **Luxel Visual (experimental) and checked writes.** A Canvas layout of a view with checked writes must not have
  overlapping action areas (`LUXEL-E077`).
- **No final review pass.** The last review round and the focused red-team pass planned for the final `0.2.0` tree
  were not run (owner decision). The stale-view guard had design and implementation reviews; the fixes made after
  its last review were verified by tests, not re-reviewed.

## Not in this release

Host-enforced policies (A4), coded refusals (B2), finer start-up diagnostics (B1), state value checks (E2),
request-body limit work (E8), exposure-gap triage and decoding (E9), event store follow-ups, and `luxel audit` are
planned for later 0.2.x releases. The rows of criteria note 9, among them `luxel deploy init` and `luxel doctor`
(D8), navigation by cached template and values (P12), push (C1) and the load test with concurrent users (P17),
moved after `0.2.0` stable. Route parameters and record links (C3) are still open. See the
[roadmap](../../ROADMAP.md).
