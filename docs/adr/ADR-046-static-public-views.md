# ADR-046 — Static public views (no session before login) and VSA 0.8.1 (the `Avt` header)

- Status: accepted (Sprint 10, 2026-11-30). **To be reviewed by the security sprint (Sprint 11)**,
  together with ADR-042 (the context in headers).
- Changes: `packages/protocol/src/wire.ts` (`VIEW_TOKEN_HEADER`), `messages.ts` (0.8.1),
  `packages/runtime/src/transport/http.ts`, `packages/runtime/src/core/context.ts`,
  `packages/gateway/src/gateway.ts` (static path, `STATIC_SESSION`, `signIn`),
  `packages/gateway/src/view-token.ts` (form tokens), `packages/gateway/src/support.ts`
  (`ReplayGuard`, `clientAddress`), `packages/gateway/src/host.ts` (static pages, bindings,
  production checks), `packages/postgres` (`createPgReplayGuard`), `packages/compiler`
  (`views.<id>.static`, `identity`, AEGIS-E051), `packages/server` (`ctx.signIn`, `ctx.signOut`),
  `specs/VSA-0001-core.md` §2 and §11, `tests/security/sprint10.test.mjs` (SEC-S10).

## Context

- **H-PILOT (Sprint 9)** was refuted by one number: the login page cost 4.8 ms of CPU per view in
  Aegis against 1.8 ms for Next.js's prerendered page. Aegis opened an anonymous session for every
  view of the login page, only to have a CSRF token for its form, and signed a view token for it.
- **H-WIRE-A** regressed by 6 B on HTTP/1.1 in Sprint 9: the header name `X-Aegis-View` costs more
  than the body position it replaced.

## Decision

### 1. VSA 0.8.1: the view token's header is `Avt`

- Three characters, no `X-` prefix (RFC 6648). It is not in the IANA message-header registry nor a
  known de-facto header. It is not a CORS-safelisted name, so a cross-origin request that sends it
  needs a preflight, which the gateway never grants (unchanged from ADR-042 §2).
- 9 bytes less per event on HTTP/1.1. The runtime writes it in lower case (`avt`): header names are
  case-insensitive, HTTP/2 sends them in lower case, and it is 4 B less in the core.
- A gateway refuses `X-Aegis-View` (alone or beside `Avt`) with `INCOMPATIBLE` / `full-sync`: an
  open 0.8.0 page loads again and gets the 0.8.1 runtime.

### 2. Static public views

A view declared `views.<id>: { public: true, static: true }` (the compiler refuses `static` without
`public`, or with `whenAuthenticated`: AEGIS-E051):

- **The page.** aegis-host fills it ONCE at start-up, per slots variant, with the state its load
  returns when called with no session (`STATIC_SESSION`: no id, no user, no CSRF token). Its resume
  block holds an empty CSRF token and a placeholder view token (`aegis-static-page`) that no gateway
  accepts. The page is served without reading the Cookie header, without opening a session and
  without `Set-Cookie`: `Cache-Control: public, no-cache` with an ETag (any cache may store it and
  must revalidate it; a revalidation is a 304). The bytes are the same for everyone.
- **The form token.** A page whose resume block has an empty CSRF token asks the gateway for its
  state (`GET /_aegis/view/<id>`) right before each event (the core: `this.#csrfToken ||
  await this.resync()`). For a static view that answer opens no session and sets no cookie; its
  `viewToken` is a **form token**:

  ```text
  f1.<kid>.<nonce>.<iat>.<exp>.<mac>    mac = HMAC-SHA256(key, "f1|kid|viewId|buildId|nonce|iat|exp")[0..16]
  ```

  It binds the form (the view) and its build (the manifest hash), expires after 2 minutes
  (`formTokenTtlMs`), and is stored nowhere when it is issued.
- **The event** (`POST /_aegis/event` for a static view) is accepted only when, in this order:
  1. the general rate limit (by client address) passes;
  2. `Sec-Fetch-Site: same-origin` is present (mode `cors`/`same-origin`, destination `empty`) AND
     `Origin` is present and names this host — both required, unlike session views, where a missing
     Fetch Metadata is left to Origin and CSRF;
  3. `Content-Type: application/json`, the size limit;
  4. the protocol version is compatible and `X-Aegis-View` is absent;
  5. the body decodes against the view's manifest and **`Avt`** holds a token (the custom header:
     without it the request is refused, and a cross-site page cannot send it without a preflight);
  6. the form token verifies (signature, view, build, key, expiry);
  7. the **login rate limit** passes: one bucket per client address and one per account (the value of
     the input named by `views.<id>.identity`, trimmed and lower-cased, hashed). Default in memory:
     10 attempts, then one every 6 s. `AEGIS_TRUST_PROXY=1` takes the address from the last entry of
     X-Forwarded-For (a host reachable only through one proxy);
  8. the **replay guard** claims the token's nonce (hashed) until the token expires: a token is used
     once, whatever the handler answers.
- **Signing in.** The handler checks the credentials and returns `ctx.signIn({ userId, roles })`
  (defineEvent) or a principal (`signIn` in a hand-written adapter). The framework opens a NEW session
  (`SessionStore.rotate(previous, principal)`: new id, new derived CSRF token) and sets the
  `__Host-` cookie (HttpOnly, Secure, SameSite=Strict). If the request carried a session cookie (a
  signed-in or anonymous session from elsewhere), that session is passed as `previous` and dropped.
  The handler never sees or writes a cookie.
- **Several nodes.** `AEGIS_ENV=production` with `AEGIS_NODES > 1` and a static view refuses to start
  unless the bindings export a shared `replayGuard` (`createPgReplayGuard`) and a shared
  `publicRateLimiter` (`createPgRateLimiter`), so a token is spent once and the limit is global.

### 3. What the lab keeps

The lab's `login` view (examples/03-aegis) stays session-based. Every regression since Sprint 4 and
the protected security suites log in through it (the suites take anonymous sessions from
`/_aegis/view/login`). The static login is exercised by the create-aegis template (its E2E and
SEC-S10) and by the internal pilot copy measured for H-PUBLIC-STATIC and H-PILOT v2.

## Why this does not reopen login CSRF

Login CSRF is a third-party page making the victim's browser sign in to the attacker's account (so
the victim's later actions land in it). Before this ADR the form was protected by the anonymous
session's CSRF token. Without a session, the protections are:

- **Origin and Fetch Metadata, both required.** A browser sets them and a page cannot forge them. A
  cross-site form post, `fetch` or `navigator.sendBeacon` carries `Sec-Fetch-Site: cross-site` (or
  `same-site`) and a foreign Origin: refused at step 2.
- **The custom header.** The event needs `Avt` and `Content-Type: application/json`; a cross-origin
  page can send neither without a CORS preflight, which the gateway never grants (no
  `Access-Control-Allow-*` header is ever sent). A plain HTML form cannot set headers at all.
- **The form token** is NOT a secret: anyone can GET one. It adds a bound on time (2 minutes), on
  the form (another view's or build's token fails), on integrity (any change fails the MAC) and on
  replay (single use). It does not, alone, stop CSRF; the browser-enforced checks above do.

A same-site attacker (a sibling subdomain) still fails: Fetch Metadata says `same-site`, not
`same-origin`, and the `__Host-` cookie cannot be set by a sibling.

## Why this does not reopen session fixation

Fixation is an attacker making the victim use a session id the attacker knows. Here:

- No session exists before the login succeeds: there is no id to plant through the login page.
- On success the framework always creates a new id (`rotate`), and drops the session the request
  carried, if any. A planted cookie (known or made up) is never adopted: SEC-S10 checks a new id after
  login, that the carried id stops resolving, and that a made-up id is ignored.
- The `__Host-` prefix forbids a `Domain` attribute and requires `Secure` and `Path=/`, so a sibling
  subdomain cannot set the cookie.

## What changes in the threat model

| Before (Sprint 9) | After (static view) |
|---|---|
| Every view of the login page created a session row (a cheap way to fill the session store) | No session before success; the store grows only with real sign-ins |
| CSRF token from the anonymous session | Origin + Fetch Metadata (required) + custom header + single-use form token |
| A client without Fetch Metadata (old browser, scripts) could log in with Origin and CSRF | Refused: the static form needs Fetch Metadata. Old browsers cannot log in through it |
| Login rate limit: the general per-session/per-address bucket | Dedicated limit per address AND per account (global with a shared limiter) |
| A view token bound to the session | A form token bound to view and build, single use, 2 minutes; spent nonces kept until expiry |
| The page varied per request (session, token) | One page for everyone: a shared cache may store it (it holds no user data) |

New things that can go wrong, and the answer:

- **Replay-guard storage.** Spent nonces are kept until expiry (bounded in memory: 100 000; one
  row each in PostgreSQL). An attacker can make the guard store at most one entry per form token it
  obtains, and obtaining tokens is rate limited per address. Issued tokens are stored nowhere.
- **Account lockout by the per-account limit.** Anyone can spend a victim's account bucket (10
  attempts, then one every 6 s). The limit slows guessing; it can also slow the victim. This is the
  usual trade-off of per-account limits; a CAPTCHA or a second factor is the app's (GAPS.md).
- **Proxies.** Without `AEGIS_TRUST_PROXY=1` behind a proxy, every client shares the proxy's address
  bucket. With it set but the host reachable directly, a client could choose its address. The
  checklist says which (docs/production.md).
- **Enumeration** is the app's handler: the template answers the same message for an unknown user
  and a wrong password and runs scrypt in both cases (SEC-S10 checks identical bytes and similar
  time). The framework cannot enforce it for an arbitrary handler.
- **A cached page after a deploy** references the previous build's runtime modules and manifest
  hash. `no-cache` makes caches revalidate (ETag changes with the build), so a stale page is served
  only by a cache that ignores revalidation; its form token request would then fail (TOKEN_INVALID:
  another build) and the person reloads.

## Consequences

- H-PUBLIC-STATIC is measured on the internal pilot's login with `static: true` (the pilot copy's patch
  is in the pilot harness (not published)).
- The core held its budget (8 144 B) with three shorter programmer-error texts; no check removed.
- A static view's load must not read anyone's data: it runs once, without a session, and what it
  returns is shown to everyone. `aegis check` cannot prove what a load reads (GAPS.md).
