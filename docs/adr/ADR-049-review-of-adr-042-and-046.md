# ADR-049 — Security review of ADR-042 (context in headers) and ADR-046 (static login)

- Status: accepted (Sprint 11, 2026-12-01). Reviews ADR-042 and ADR-046 against the threat model
  (`docs/security/threat-model.md`), as both promised. The red team's findings on the sign-in are in
  the Sprint 11 report and `docs/security/CHANGELOG.md`.
- Changes: `packages/server` (`StaticLoadContext`; `isStatic`; `ctx.throttled`), `packages/check`
  (LUXEL-E056), `packages/compiler` (`accountLimit`, static view types), `packages/gateway`
  (`accountLimit`, the message for missing Fetch Metadata, the replay guard failing closed),
  `tests/security/static-review.test.mjs`, `tests/browsers/`.

## ADR-042: the page's context in request headers

| Decision | Verdict | Why |
|---|---|---|
| View token in a header (`Avt` since 0.8.1), CSRF in `X-CSRF-Token`, both stable per page | **Kept** | A custom header forces a preflight the gateway never grants; HPACK indexes stable headers; neither is logged nor reflected (SEC-S9, unchanged) |
| An event with a query string is refused | **Kept** | A token is never read from a URL |
| The event id stays whole in the body | **Corrected by ADR-050** | A read has no effect and needs no id; reads now carry none (VSA 0.9.0). Writes keep it: it is their idempotency key |
| The CSRF header is always sent, empty when there is none | **Kept** | An empty header is refused exactly like a missing one; it saves core bytes |
| The 0.8.0 header name is refused | **Kept, now moot** | After the rename it names `X-Luxel-View`, a header no runtime ever sent. A 0.8 page calls the endpoints of the old name, which no longer exist, and any 0.8 body gets `INCOMPATIBLE` (another minor version) |

Nothing in ADR-042 widened what a cross-site page can send. The headers are not secrets the
browser protects: whoever controls the page can read them. The tokens bind the request to the page
and session, they don't authenticate it (decision 12).

## ADR-046: static public views (no session before sign-in)

Kept: no session before sign-in, the four browser-enforced barriers (Fetch Metadata and Origin,
both required; a custom header; a JSON body), the single-use form token bound to view and build,
the per-address and per-account limits, the session rotated on sign-in, the `__Host-` cookie. The
reasoning on login CSRF and session fixation holds; the red team tried both (Sprint 11 report).

Corrected:

1. **A static view's load received a session object** (`STATIC_SESSION`: empty id, no user). Nothing
   stopped a load from reading `ctx.session` and, through a bug, showing everyone something meant for
   one person. Now its context has no `session` at all:
   - its type is `StaticLoadContext`;
   - the build and `luxel check` refuse a static load whose text reads `session`, `userId`, `roles`
     or `scopes` (LUXEL-E056);
   - at run time, reading it throws, and the host does not start.

   With ADR-048 the filled page is also part of the signed build.
2. **The memory replay guard evicted its oldest entry when full.** A token whose nonce was evicted
   could be used again before it expired. Now, when full of unexpired entries, it refuses new claims:
   availability, never a replay. Filling it needs 100 000 accepted attempts within 2 minutes, through
   the per-address limits. Measured: about 0.2 µs per claim in memory; about 0.4 ms and 120 B per claim
   in PostgreSQL, swept after expiry (SEC-STATIC-REVIEW).
3. **Account lockout.** Anyone can spend another person's account bucket. ADR-046 left the answer to
   the app. Now `views.<id>.accountLimit` chooses:
   - `refuse` (default, unchanged);
   - `delay`: the attempt waits for the account's next slot, at most 6 s. The wait no longer holds an
     exclusive slot (red team RT-3: an attacker with two addresses kept the one waiting slot and
     locked the victim out); every waiting attempt is bounded by the per-address limit;
   - `handler`: the attempt goes on, with `ctx.throttled` set, so the app can ask for a second factor
     or a CAPTCHA.

   The per-address limit always refuses. Tested: under `refuse` the victim gets 429, under `delay`
   they sign in after about 6 s, and under `handler` the app asked for a second factor.
4. **Browsers without Fetch Metadata.** ADR-046 noted it; the policy is now explicit. Static forms
   support Chrome/Edge 76/79+, Firefox 90+ and Safari 16.4+. Checked in Chromium 159, Firefox 159 and
   WebKit 27.2: each sends Fetch Metadata and the gateway accepts its event. A client without Fetch
   Metadata gets `403` with a message that says why (it was "Origen no permitido"). The safe
   alternative already exists and is now documented: a non-static sign-in view (an anonymous session
   with its CSRF token). It is a configuration choice, not a new mode. Since RT-1, the per-address
   and per-account sign-in limits apply to it too; without `identity` the build warns (LUXEL-W004).
   Under `accountLimit: 'handler'`, a handler that never reads `ctx.throttled` fails the build
   (LUXEL-E057, RT-4).
5. **The form token's build** now includes the build digest (ADR-048): a token of another deploy
   fails even for an unchanged view.
6. **The sign-in is a read** (VSA 0.9, ADR-050): its request has no event id. Replay protection is
   the single-use form token, which already applied whatever the handler answered.

Not changed, and why:

- **Enumeration** stays the app's handler's job: one answer for an unknown user and a wrong password,
  and the same work in both cases. The framework cannot enforce it for an arbitrary handler. The
  template does it, and SEC-S10 tests identical bytes and similar times.
- **A cached static page after a deploy** still references the previous build. `no-cache` makes
  caches revalidate. Its form token then fails (another build), and the person reloads.
- **No CAPTCHA in the framework.** `accountLimit: 'handler'` is the hook; the challenge is the app's.
