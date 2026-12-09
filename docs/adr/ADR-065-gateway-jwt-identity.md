# ADR-065 — Identity from a trusted gateway (`identity.mode: "gateway-jwt"`)

- Status: proposed (Sprint 13.5, Step 1, 2026-12-03). For the owner's review with the step's branch.
- Criteria: H-GATEWAY-ID and SEC-GATEWAY-ID (`docs/criteria-13.5.md`, frozen).
- Changes: `packages/gateway/src/jwt.ts` (new: the JWT verifier and the JWKS cache),
  `packages/gateway/src/identity.ts` (new: configuration, token header, untrusted headers, the identity
  gate and the session binding), `packages/gateway/src/host.ts` (`HostConfig.identity`,
  `Bindings.identityPrincipal`, the gate before every request that uses a session),
  `packages/gateway/src/gateway.ts` (`SessionResolver` also receives the request),
  `packages/gateway/src/session-store.ts` (`SessionPrincipal.identityKey`), `packages/compiler`
  (`identity` in `luxel.config`, written to `luxel.config.json` as it is), the guide
  `docs/guide/behind-a-gateway.md`, tests (below).
- Relates to: ADR-039 (SessionStore, delegated sessions), ADR-046 and ADR-049 (static public views),
  ADR-061 (bindings). No runtime module changes: the browser side is untouched (core keeps its hash).

## Context

The owner's pilot puts Luxel behind Envoy Gateway. Envoy runs OIDC against Keycloak, then forwards the
access token as `Authorization: Bearer`, plus `X-User-*` and `X-Actor` headers. Until now luxel-host
could not turn that identity into a session: sessions came only from a sign-in handler (`ctx.signIn`),
and a server function cannot read request headers (by design: it must not). Keycloak access tokens often
carry `aud: "account"`; the client the token was issued to is in `azp`.

## Amendment 2026-12-07 (owner-approved): stale-if-error for cached keys

When a JWKS fetch fails, already-cached keys can still verify tokens until the set's original
expiry. At expiry those keys cease to verify tokens. An unknown `kid` during the failure gets 503
and leaves any session it carries intact. With no usable set, every gated request gets 503 and no
session is touched. While the cached set still holds, the usual credential and session checks apply.

This keeps one failed fetch from denying every signed-in user. The security bound is the same as
for a normal JWKS cache. A failed fetch cannot extend the deadline, which is at most
`jwksCacheSeconds` after the last successful fetch. A key removed by a successful refresh is
discarded immediately.

Retries begin after one second and double up to the smaller of 30 seconds and
`jwksMinRefreshSeconds`. Requests and health probes share one fetch in flight. A health probe
reports the state already held and starts any due refresh in the background. `GET /healthz`
reports `jwks` as `ok`, `stale` or `failing` in JSON in gateway-jwt mode. JWKS health is
independent of the HTTP readiness status, which still reflects draining and the clock check.

The earlier wording below is superseded wherever it treats a failed fetch alone as invalidating an
unexpired set.

## Decision

### 1. Configuration

`identity` in `luxel.config` (the compiler writes it into `luxel.config.json` as it is; luxel-host
checks it field by field at start and refuses to start on any problem, with a message that names the
field and the rule, never a value):

| Field | Meaning | Default / rule |
|---|---|---|
| `mode` | `"gateway-jwt"` | the only mode in this sprint |
| `issuer` | the token's `iss`, compared exactly | required |
| `audience` | the token's `aud` must hold one of these | optional |
| `authorizedParty` | the token's `azp` (the client id) must be one of these | optional; **at least one of `audience` and `authorizedParty`**; both must match when both are given |
| `jwksUrl` | the provider's key set | required; http(s), no credentials, no fragment; **https in production** |
| `algorithms` | allowed signature algorithms | `["RS256", "ES256"]`; any of RS256/384/512, PS256/384/512, ES256/384/512; **never `none`, never HS\*** (refused in the config, and the verifier cannot verify them) |
| `clockSkewSeconds` | tolerance on `exp`, `nbf`, `iat` | 30; integer 0–300 |
| `requiredClaims` | claim names every token must carry | none |
| `tokenHeader` | where the gateway puts the token | `"authorization"` (`Bearer`; Envoy `forwardAccessToken`); `"x-forwarded-access-token"` (oauth2-proxy); `"cf-access-jwt-assertion"` (Cloudflare Access) |
| `jwksCacheSeconds` | how long a fetched key set is used | 600; 60–86 400 |
| `jwksMinRefreshSeconds` | least time between two fetches for an unknown `kid` | 30; 1–3 600 |

The bindings module must export a `sessionStore` (delegated, for the pilot: its backend establishes
each session) and `identityPrincipal(claims)`, and must not export `resolveSession` or `startSession`
(the host alone resolves sessions in this mode). Otherwise the host does not start.

### 2. Verification (`jwt.ts`, reusable by the native OIDC of Sprint 14)

A module with no knowledge of HTTP, sessions or the host; node:crypto only (claim 39: luxel-host keeps
no third-party run-time dependency). A token verifies only if:

1. it is a JWS compact serialization: three strictly encoded base64url parts, at most 16 KiB, a JSON
   object in header and payload, decoded as UTF-8 that must be well formed (malformed bytes are refused,
   never replaced by U+FFFD, so two byte strings cannot decode to one subject; S1 review round 2), no
   `__proto__`/`constructor`/`prototype` key, no `crit` header;
2. `alg` is in the allowed list (exact, case-sensitive);
3. `kid` names a key of the key set whose type fits the algorithm (RSA of at least 2048 bits, or EC on
   the algorithm's curve), and whose own `alg`, `use` and `key_ops`, when present, allow it. Keys come
   only from the configured URL: the token's `jku`, `x5u`, `jwk` and `x5c` are never read. A symmetric
   key (`kty: "oct"`) is never loaded. A `kid` named twice anywhere in the set (by usable entries or
   not) is trusted for no key; a set with more than 32 keys (`maxKeys`) is refused whole, never read in
   part (a failed fetch: the fail-closed rule below applies; S1 review round 2);
4. the signature verifies with that key (checked before any claim is read);
5. `iss` equals the issuer; `aud` holds an audience and `azp` equals an authorized party, each when
   configured;
6. `exp` is present and not past (with the skew); `nbf` and `iat`, when present, are not in the future
   (with the skew); `sub` is a non-empty, well-formed Unicode string (a lone surrogate is refused: two
   such subjects would hash alike once encoded as UTF-8); every required claim is an own property of
   the payload (an inherited member such as `toString` is not a claim).

**Key set cache.** The key set is fetched with `redirect: "error"`, a 5 s timeout and a 64 KiB bound
enforced while the body streams in (a body without `Content-Length`, or one that decompresses past the
bound, is cancelled at the bound, never buffered whole), and used for `jwksCacheSeconds`. Rotation is by `kid`: a token naming a `kid` the set does not hold
refreshes it, **at most once per `jwksMinRefreshSeconds`** (tokens with made-up `kid`s cannot make the
host hammer the provider); fetches are coalesced. The set is fetched once at start.

**Verification cache.** A verified token is kept by its SHA-256 hash (never the token itself) with its
claims, until it expires (plus the skew) and **never longer than the key set it was checked with**.
Bounded (10 000 entries; at capacity the oldest entry leaves, in constant time, and an expired one is
dropped when read; S1 review round 2). A refused token is not cached. A cache hit still asks the key set
for the token's key, so the fail-closed rule below covers cached tokens too, and **the key it gets must be
the very key that checked the signature** (`KeyObject.equals`; S1 review round 2): a set that now holds
another key under the same `kid` makes the token verify again, so a token signed by the retired key is
refused.

**Fail closed (the owner's rule: if the JWKS cannot be fetched, everything is denied).** From the moment
a key set fetch fails, whatever triggered it (start-up, an expired set, an unknown `kid`), every request
that carries a token is refused with **503** and a generic body: tokens already verified and cached,
tokens signed by a key the held set still lists, and tokens naming an unknown `kid` (503, never the 401
that would end a session). No session is touched. A failed fetch is retried at most once per
`jwksMinRefreshSeconds`, triggered by the next request; the first fetch that works ends the denial. The
same holds with no set held, or one older than `jwksCacheSeconds` that cannot be refreshed.

*Superseded by the [2026-12-07 amendment](#amendment-2026-12-07-owner-approved-stale-if-error-for-cached-keys).*

**During an outage nothing is judged (S1 review round 2).** A failed fetch makes every request that could
end a session answer the same generic 503, and keep the session: before it reads a token, the verifier
asks the key source whether it can serve keys (`KeySource.available()`; the JWKS cache tries one fetch
when the cool-down has passed), so a malformed token, a `crit` header, an algorithm not allowed or a
malformed `kid` answers `unavailable`, not the refusal that would end the session. The gate and the
event re-check ask the same before refusing a header that holds no usable token (another scheme, the
header sent twice) and before ending a signed-in session that arrives without a token. A request without
a token and without a signed-in session (a visitor) is not affected.

*Superseded by the [2026-12-07 amendment](#amendment-2026-12-07-owner-approved-stale-if-error-for-cached-keys).*

*(S1 review round 1 replaced the earlier wording, which let cached tokens and known keys through while a
fresh set was held and a refresh had failed.)*

### 3. Every request that uses a session passes the identity gate

In luxel-host the gate runs after the public immutable files and before anything reads a session:
pages, `/_luxel/view/*`, `/_luxel/event`, `/_luxel/logout`, the manifests of dynamic surfaces. Not
gated (the token is not read): `/healthz`, the favicon, public immutable files, and a **static public
view's page and state** (ADR-046: the same bytes for everyone, no session read or opened; a cookie must
never be set on a page a shared cache may keep).
The earlier `/healthz` response is superseded by the [2026-12-07 amendment](#amendment-2026-12-07-owner-approved-stale-if-error-for-cached-keys).

**Admission first (S1 review round 1).** Before a token is verified or a session opened, the host applies
the checks that cost nothing, and a request that fails them is answered **without a session** (its token
is not verified, nothing is opened):

- the route must use a session: a page of the route table (not a redirect), a view's state, an event, the
  sign-out route, a surface's manifest. Anything else (an unknown path, a wrong method) is answered as
  without a session (404, 405);
- an event, and a script's sign-out, must pass Fetch Metadata and Origin and carry the `X-CSRF-Token`
  header (its value is checked by the gateway after the session is resolved). The sign-out form must pass
  its own form checks (ADR-039, C15);
- an event must also pass every other refusal the gateway makes from its headers alone (S1 review round
  2): `POST` without a query, `Content-Type: application/json`, a declared `Content-Length` within the
  event limit, the `Avt` view token header present, the obsolete `X-Luxel-View` header absent. A view's
  state is gated only for `GET`; a surface's manifest only at an address of the one shape such addresses
  have (`/_luxel/m/<view>.<12 hex>.json`). Anything else is answered as without a session (404, 405, 413,
  415, 400…), its token never verified;
- the client's address takes a token of its own bucket (`id:a:<address>`) on the bindings' `rateLimiter`
  (a default in-memory limiter, 30 then 10/s, at most 100 000 addresses, without one): 429 before
  verification. Behind a gateway the address is the gateway's unless `LUXEL_TRUST_PROXY=1` (the guide says
  so).

**Only pages and a compiled view's state open sessions.** An event, the sign-out route and a run-time
surface resolve the session bound to the token but never open one: an event's CSRF token could never match
a session opened in the same request.

**An event's session is checked again before its handler runs (S1 review round 1).** The gate resolves
the session when the headers arrive; reading the body can take long. After the body is read and the
event decoded, right before dispatch, the gateway calls the host's `recheckSession`: the request's token
must still verify (not expired since the gate; the key set still fetchable), and the store must still
hold the session, bound to that token's subject. Otherwise the event is refused (401, or 503 when the key
set cannot be fetched) and does not run; a session whose token is no longer valid is ended. It costs one
store lookup per event (a call to the backend with the delegated store). The token is verified first
(it may wait for a key set fetch) and the store read last (S1 review round 2), so a session closed while
the token was verified is seen.

**And once more inside the handler's transaction (S1 review round 2).** For a session that is not the
static one, the gateway gives the adapter `ViewEvent.sessionLive()` (from `GatewayIdentity.live`, through
`GatewayOptions.sessionLive`): whether the store still holds the session, for the same user. The adapters
of `@luxel-framework/server` call it inside the event's transaction, right before the app's handler; a
closed session throws `SessionClosed`, the transaction rolls back (nothing is stored under the event id)
and the event answers `UNAUTHENTICATED`. What remains: a revocation that lands after that call, while the
handler runs, is not seen by it; and a **hand-written adapter** that does not call `sessionLive` keeps
the window between the gateway's re-check and its handler (GAPS.md).

The gate:

| Request | Outcome |
|---|---|
| No token in the configured header | Goes on **without a signed-in session**: a signed-in session in the cookie is ended in the store and its cookie cleared; an anonymous session is kept (public views work as for any visitor). Identity headers (`X-User-*`, `X-Actor`, `X-Forwarded-User`, `X-Auth-Request-*`, `Remote-User`, the other two token headers…) are **ignored** and logged as `luxel.identity.untrusted-headers` with fixed family labels, never their names as received, never their values |
| The header present but not one well-formed token (another scheme, two values joined, two fields of the header, empty) | As an invalid token |
| Invalid token (any refusal of §2 except `unavailable`): wrong signature, key, `kid`, `alg`, `iss`, `aud`, `azp`, expired, not yet valid, malformed | **401**, generic; the session in the cookie (if any) is ended and its cookie cleared; nothing else runs |
| Key set unavailable | **503**, generic; no session is touched (the provider may come back) |
| Valid token, the cookie's session bound to the **same subject** | Goes on with that session (a renewed token keeps it: gateways refresh tokens) |
| Valid token, the cookie's session bound to **another subject** | **401**; that session is ended and its cookie cleared; no new session in this request |
| Valid token, a signed-in session bound to no subject, on an event or the sign-out route | **401**; that session is ended (a page replaces it, below) |
| Valid token, no session (or an anonymous one, or a signed-in one bound to no token), on a page or a compiled view's state | The app's `identityPrincipal(claims)` gives the principal (null: **403**, nothing opened); the store opens a **new** session (`rotate`: new id, new CSRF token, the previous one dropped) whose principal carries `identityKey`; the answer sets the `__Host-` cookie |

`identityKey` is SHA-256 over the issuer and the subject (a domain label first). It lives in the
principal the store keeps. The host checks, once per new session, that the store gives it back (a store
that drops it would close every session on the next request): if not, that session is ended and the
request answers 503, logged as `luxel.identity.store`. New sessions per subject are rate-limited (in
memory: 30, then one every 2 s; 429; at most 10 000 subjects kept, the oldest out).

The app's mapping runs once per new session, never per request, and receives only verified claims. A
server function never reads a request header: `ctx.session` carries the principal the mapping gave. If
the mapping throws, the request answers 500 and only `luxel.identity.failure` with a fixed reason is
logged: the app's error message is never logged, since it may quote claim values. The same holds for any
other failure of the gate (a session store or a rate limiter that throws): the host logs
`luxel.identity.failure` with one fixed reason, never the request path nor the exception's message (S1
review round 2).

The in-memory limiters (per address, per subject) evict the bucket used least recently, in constant time,
when a new key comes past their bound (S1 review round 2).

**The build.** `luxel build` writes `identity` into `luxel.config.json`. It accepts only the known fields,
each of its known kind (strings, lists of strings, integers): an unknown field (a client secret, say) or a
nested object is refused before anything is written, and only the known fields are written (S1 review
round 2). It refuses a `jwksUrl` that is not http(s) or that carries credentials, a query or a fragment
(LUXEL-E024; no message repeats a value). luxel-host refuses the same at start, with every other rule.

Under this mode `ctx.signIn` is refused with a clear error: the verified token is the only identity.

### 4. Sign-out in this sprint

`<Logout>` still goes to a public view and ends the Luxel session (ADR-039, Sprint 12.3 C15). On the
sign-out route the gate opens no new session for a token without one. With a valid gateway token, the
next request opens a new session: **the real sign-out is the gateway's.** A link to the gateway's
logout needs declared external destinations, which come in 0.2.0-beta.2; the guide says so.

Sprint 12.6 E5 (item 19): `identity.signOutPath`, one plain absolute path of this origin (the grammar is
`isGatewaySignOutPath` of @luxel-framework/check, run by the build and at host start). With it, the answer to a
`<Logout>` form is `303` to that path instead of the public view, written only after the Luxel session ended (the
same `endSession` as before, unchanged); a refusal is unchanged too. No change to the gate (M-GATE) or to the opening
of sessions (M-OPEN). Addresses on another host stay with the general external destinations (phase 3).

### 5. Logs and pages

No token, no claim value, no subject and no session id is logged: lines carry a reason code, a family
label (allowlist logging since S1-A, below; no session text at all). Refusals are generic (`401
Unauthorized`, `503 Service Unavailable`, or the VSA error codes `UNAUTHENTICATED`/`INTERNAL` on
`/_luxel/*`); no reason is sent to the client. The token never enters a page: pages are filled from the
principal only.

### 6. Review round 3 (S1c)

- **The in-transaction check asks more than the store** (as written in round 3; replaced in round 4, below). `live(session)` holds only for a session the recheck
  passed on this request. The token the recheck verified must still hold (its `exp`, with the same clock skew)
  and the key set must still be usable without a fetch (`JwksCache.usableNow()`: a set held, not past its age,
  no failed fetch since). The store is asked after that, then the time and the key set once more. Otherwise
  the event rolls back and is UNAUTHENTICATED.
- **A set past its age counts as no set.** `available()` fetches it first, and false if that fetch fails. So a
  missing or malformed credential cannot end a session on the strength of a stale set, while a well-formed token
  would get 503.
- **Static public form events go through the gate.** An event without the CSRF header may be a static form's
  (it carries a form token instead), so it is no longer served past the gate. The gate never opens a session for
  it: an invalid token is refused (401), and during a key set outage every event is refused with the generic 503,
  with or without a token (`failClosed`).
- **Only a compiled page opens a session.** A run-time surface's page resolves one and never opens one.
- **No path is logged** (allowlist logging since S1-A, below): only the matched route template or `unmatched`.
- **The build writes fresh plain copies of the identity values**, checked again on the copy, and refuses a list
  with a hole. Through `luxel.config.ts` this was already unreachable: the loader copies the configuration as
  plain data and refuses a function such as `toJSON`. The copy is defence in depth.

### 7. Review round 4 (S1d)

- **The in-transaction check is a full re-verification, with no network call.** `live(req, session)` reads the
  request's token again and verifies it against the key set held now (`JwksCache.keyNow`, which never fetches):
  a key retired by a refresh, an expired token, or a set that is unusable (a failed fetch, past its age) makes it
  false. It is asked for every event: a signed-in session (the store must still hold it, bound to that token's
  subject), a visitor's session, and a static form's event without a session. During an outage no event runs.
  The time and the key set are asked once more after the store answers.
- **The gate asks again after its last await.** After the store lookup, the app's mapping and the store's
  rotation, the token must still be unexpired and the key set usable. Otherwise nothing is served: 401, or 503
  during an outage. A session the gate had just opened is closed again.
- **A handler's sign-in under gateway identity fails inside the transaction.** `ViewEvent.noSignIn`: the
  adapters of @luxel-framework/server throw before the answer is stored, so nothing the handler wrote is
  committed. It still answers 500, as before; a hand-written adapter is told the same through the event.
- **What remains.** A page or a state read served after the gate's last check reads with a credential that held
  at that check. Reads change nothing; that check is their point of decision.

### 8. Review round 5 (S1e)

- **After every late await, the very key.** Every check made after a store answer verifies again: in the gate,
  the recheck and the in-transaction `live`. The token must still be unexpired, and the key that verified it must
  still be the key the held set gives for its `kid` (`stillHolds`, through `keyNow`, with no fetch). A key that a
  successful refresh retired while the store answered fails the request.
- **No session ends during an outage, however the refusal was reached.** `closeSession` refuses when the key set
  is not usable now. The gate and the recheck then answer the generic 503 and touch nothing; `live` answers false.
  S1-A (b), review round 1: when the outage begins after a `logout` call was sent and not acknowledged, the close
  stops there (no further call, no abandon) and counts as a close that failed (set 7, item 5): the session may still
  be in the store, so the request fails closed with its cookie cleared (the gate's and the recheck's 503, `live`'s
  and `end`'s refusal through `clearing`). Clearing the cookie asks nothing of the store.
- **A credential that stopped holding ends its session.** An expired token, a retired key, or another subject's
  token found after a late await ends the signed-in session it carried, as the gate ends one for such a token on
  arrival. This happens in the gate, the recheck and `live`.
- **Failures of the session recheck and of the in-transaction check are logged with a fixed message.** "the
  session recheck failed" or "the session check failed": a store's error text (which may quote an id or a
  backend's answer) goes no further.

### 9. Review round 6 (S1f)

- **No session ends or is replaced during an outage, by any route.**
  - The sign-out route, by the form or by the script, answers the generic 503 while the key set is unusable
    (`GatewayOptions.sessionsFrozen`, given by luxel-host as `identity.frozen()`).
  - An event's sign-out answers 503 too. Its answer is stored under its event id, so a retry ends the session
    once the provider is back.
  - The gate never rotates (drops the previous session and opens one) while the key set is unusable, or for a
    token that stopped holding while the limiter and the app's mapping answered.
- **The verifier's cache hit asks the time again after its key lookup.** The lookup may have waited for a fetch.
  Past the token's time, the token is verified again and refused as expired.
- **An identity field given as `null` is refused at start.** It is not taken as left out: no default stands in
  for it. An undefined field is a field left out.

### 10. Review round 7 (S1g)

- **A session is opened before the previous one ends.** The gate opens the new session first, with no previous
  session, and ends the previous one only once every check has held. A fetch that fails during the store's
  rotation then leaves the previous session as it was, and the new one is closed. A store's own rotation may end
  the previous session before it opens the new one; the gate no longer relies on that.
- **No credentials in any URL-shaped identity value.** The issuer, an audience and an authorized party are
  checked by the build and by luxel-host at start; the issuer carries no query or fragment either (an OIDC issuer
  has none). As for `jwksUrl`, nothing is written and the message never repeats the value.
- **The in-transaction check is the transaction's last step for every outcome.** A refusal reached before the
  handler, such as a version conflict, is stored under the event id like any answer, so the session is also asked
  last, whatever the outcome. It is still asked right before the handler too.

### 11. Review round 8 (S1h)

- **During a key set outage, everything through the gate is denied.** This is the owner's rule as written.
  *Superseded by the [2026-12-07 amendment](#amendment-2026-12-07-owner-approved-stale-if-error-for-cached-keys).*
  - Every request that passes the gate (pages, states, events, sign-out, surface manifests) gets the generic 503,
    with or without a token. No session is opened, used or ended.
  - Public files, /healthz, the favicon and static public views do not pass the gate and are served as before.
    The earlier `/healthz` response is superseded by the [2026-12-07 amendment](#amendment-2026-12-07-owner-approved-stale-if-error-for-cached-keys).
  - The gateway itself opens no visitor session while sessions are frozen, which covers an outage that starts
    after the gate (`sessionsFrozen`: 503 for a state, `{ unavailable }` and 503 for a page).
- **Replacing a session: nothing follows the last credential check.**
  - A signed-in session not bound to any subject ends first. That is a refusal, so never during an outage.
  - A visitor's session is left as it is. It carries no identity: the browser gets the new cookie, and the old id
    stays a visitor's until it expires.
  - The new session is opened with no previous one, and the credential is asked after every store call.
- **A replayed event asks the session too.** A replay runs nothing in the transaction, so the adapter asks
  `sessionLive` before giving back the stored answer.
- **A sign-out asks the request's credential right before the session ends.** The rate limiter may have waited
  past the token's time, or a refresh may have retired its key. A credential that no longer holds gets 401 (503
  during an outage).

### 12. Review round 9 (S1i)

- **Replacing an unbound signed-in session:** after its revocation, the credential is asked again before anything
  is opened.
- **A visitor session whose open outlives the start of an outage** (state and page routes): it is closed again,
  no cookie is set, and the answer is 503.
- **An event that ends its session** asks the request's credential right before, as the sign-out route does
  (401; 503 during an outage).
- **A static form** asks the identity before its single-use token is spent, so a refused form keeps its token.
- **A query or a fragment** is refused in every URL-shaped identity value (audience and authorized party too), at
  build and at start.
- **The guide's outage tables** say what the gate does: every gated request gets 503, with or without a token.
- **Residual, stated plainly:** no store call can be made atomic with the observation of an outage or with a
  token's expiry. Each check runs after the store call it guards, and what was opened meanwhile is closed again.
  A store that records an open still records it.

### 13. Decision (owner, 2026-12-04): admission as of the gate, undo on a late refusal

Applied under the owner's decisions of 2026-12-04 (third set), §1, and the criteria note of the same date. Review
rounds 7 to 10 each found "a check made before a store call is not repeated after it". The owner accepts this
boundary instead of an endless chase:

- **Admission as of the gate.** A request is admitted when the gate verifies its token and the key set. A store
  call that starts after that check acts for an admitted request, even if the token expires or the key set fails
  while it is in flight.
- **Undo on a late refusal.** Every check made after a store call returns is made before anything is delivered.
  When one refuses (the token expired, the key set failed, the subject changed, the session was revoked
  meanwhile), every session that call opened is closed again before the response is sent, and the response is the
  refusal. A revocation racing with an open is made effective.
- **Still blockers:** a forged or unverified token admitted; a session usable after the undo; a refusal answered
  with data; a token in a log or a page; JWKS failure failing open; a window larger than one store call; an undo
  that an error path can skip.

**Amended by the owner's seventh decision set (2026-12-04).** The decision is the file
`docs/sprints/13.5-owner-decisions-2026-12-04-set7.md`; from review round S1v on that file is part of the review
criterion. It supersedes the "confirm after delivery" design of rounds S1t and S1u (the success head and the cookie
written before the store's confirmation: §24, "The fix as built" and "Round 20"), and it amends "Undo on a late
refusal" above. Where the rest of this section (written for the third set) and this amendment differ, the amendment
holds. The owner's words, as that file records them:

> S1: opción A. confirm y el chequeo posterior ocurren antes de enviar cualquier byte; después de la cabecera no hay
> llamadas al almacén. El chequeo posterior a confirm es el último: una revocación que llegue después aplica al
> request siguiente. Si confirm falla, expira o es ambiguo, o si el chequeo rechaza: 401/503 sin cookie y cierre de
> sesión con reintentos. HEAD nunca abre sesión. Si la revocación de una sesión previa no se logra tras los
> reintentos: fallo cerrado y borrado de la cookie. El id de una sesión no entregada no se registra en logs. La
> sesión huérfana confirmada se anota en GAPS.

Its translation, normative, as the same file gives it:

1. `confirm(id)` and the check after it both happen BEFORE any byte of the response is written. After the head is
   written there are NO store calls. The 2 s `Promise.race` is removed.
2. The check after confirm is the last one. A revocation that arrives after it applies to the next request.
3. If confirm fails, times out or answers ambiguously, or the last check refuses: answer 401/503 with no cookie, and
   close the session with retries.
4. A HEAD request never opens a session.
5. If revoking a previous session (e.g. a token for another subject) still fails after the retries: fail closed and
   clear the cookie.
6. The id of an undelivered session is never written to logs.
7. A confirmed orphan session (confirmed, then refused, and its close failed; its id was never delivered) is
   recorded in GAPS.

And, from "How it is applied" in that file: the retries of items 3 and 5 are bounded (the earlier "retry until
acknowledged, response held" no longer applies: with confirm before the head, no undelivered id ever reaches the
client); the response is sent after the close is acknowledged or the retries are exhausted; the bound is chosen by
the fix author and recorded in this ADR.

**The boundary as it stands.**

- *Admission as of the gate:* unchanged.
- *Undo on a late refusal* now reads: every check that can refuse the delivery of a session is made before anything
  of the response is written, the store's confirmation and the check after it included. When one refuses, the
  session is closed again with bounded retries, and then the response is sent: the refusal (401 or 503), whole,
  with no cookie. The check after confirm is the last one: a revocation that lands after it applies to the next
  request, and after the head is written nothing is asked of the store.
- *Still blockers:* unchanged. Two readings follow from the set. "A session usable after the undo" does not cover
  the confirmed orphan of item 7, on the condition the set states: its id was delivered to nobody (no response,
  no log line). "An undo that an error path can skip" stands as it was: every exit of the response gate that does
  not deliver the session runs the close.

**The bounds chosen (items 3 and 5), and why.**

| Bound | Value | Why this one |
|---|---|---|
| The wait for the store's confirmation (item 3, "times out") | `confirmWaitMs`: 5 s by default (`LUXEL_OPEN_CONFIRM_MS`, 50 ms to 60 s). Within it `confirm` is called at most four times (waits of 25, 50 and 100 ms after a call that failed or answered ambiguously); a call that has not answered when the bound passes is not waited for | The first byte of the response that delivers a session waits for it. Longer than a store's ordinary timeout serves nobody; shorter turns a slow store into refusals. A confirmation that lands after the bound finds the tombstone of the close |
| The final read after the confirmation (item 2; 0.2.0-beta.1, gate item B3) | The session's delivery cutoff: its deadline by the host's clock, 30 s after the open by default (`LUXEL_OPEN_DELIVERY_MS`), the one cutoff the gate already judges the confirmation's answer and this read's answer by (E4 x E6). The gate waits for the read until the cutoff at most; a read still out then is the generic 503, written after the close of the row below. The store is given what is left of that time (`resolve(id, { provisional: true, timeoutMs })`). The PostgreSQL store bounds the WHOLE read by it: the pool's checkout (a connection handed over later goes back unused), every statement (sent only while time is left, awaited within it), and one transaction that commits only within the budget; the database bounds each statement too (`statement_timeout` of what is left, a little earlier than the client) and ends a quiet transaction (`idle_in_transaction_session_timeout`, 1 s past the budget). On a failure or a spent budget the connection is destroyed, not pooled, so a lost reply pins no connection. The final read of a sealed session (§26) writes nothing; the one write between the confirmation and the head is the unseal, bounded the same way. A reply that arrives later is ignored | One cutoff, no new setting. Before, the cutoff only judged the read's answer once it came back: a read held by a row lock or a lost reply held the response until it answered. A read whose reply is lost is refused like any other. The refusal does not depend on the undo reaching the store (fix round 3, §26): the session is sealed until its delivery is decided, so when the refusal is written it is unusable for every node, whether the abandon was acknowledged, waits for a row lock or never got a connection |
| The close of a session opened for the request (item 3) | The store's `abandon`, retried with a back-off (25 ms, doubling to 1 s) until the store acknowledges it or the session's deadline plus the clock margin has passed by the host's clock: 30 s + 5 s after the open by default (`LUXEL_OPEN_DELIVERY_MS`, `LUXEL_OPEN_CLOCK_MARGIN_MS`). The same bound in every state of the open; at least one call is always made | It is the moment at which a session that was never confirmed has ended by itself in every store, so a retry after it gains nothing for those. It was already the latest moment of a refusal that the owner accepted (the liveness cost of the fifth set). One rule for every state, and no new setting |
| The close of a previous session (item 5) | The store's `logout`, 3 calls (`SESSION_CLOSE_ATTEMPTS`; waits of 50 ms and 200 ms between them), then the store's `abandon`, once. S1-A (S1v major): all of it within the close's DEADLINE, `closeWaitMs` after its first call, by default the confirmation's bound (`confirmWaitMs`: 5 s, `LUXEL_OPEN_CONFIRM_MS`). A call still unanswered at the deadline is not acknowledged, no `logout` is sent after it (nor a retry whose wait would reach it), and the abandon is always sent once and awaited until the deadline | An existing session has no deadline to wait for, and the request that asks is refused either way: a quarter of a second covers a transient failure without holding refused requests on a store that is down. The abandon is the store's other way to end a session (a tombstone), so it is tried before failing closed. The deadline is the bound a request already waits on one store call (the confirmation), so a store that hangs costs a refused request no more than one that is slow to confirm, and no new setting is added |

What the code does for each item is in §24: the amended M-OPEN and M-GATE texts, and "Round 21 (S1u) and the
owner's seventh set".

**One mechanism.** There are two places that open a session in this mode, and each is written the same way: the
open, then one section whose only admitting exit sets `admitted = true`, wrapped in `try … finally`. Every other
exit (a late refusal, a `return` of any refusal, a throw or a rejection of any call in the section) runs the undo
in `finally`, before the outcome leaves the function, so before the host writes any byte. The undo closes the
session even during a key set outage (it ends no session anyone holds: the id never left the server). If the undo
itself fails, the error goes on: the answer is 500 with no cookie, and the id that the store may still hold was
never delivered to anyone.

**No store call renews a session in this mode.** A token renewed by the gateway keeps the session with no store
write (the gate only resolves it); the bundled stores' `resolve` has no side effect (a delegated backend's
`validate` is the app's own). So "opened or renewed" reduces to the two opens below.

**Every store call on the identity path, its post-call checks and its undo:**

| Where | Store call | What it does | Checked after it returns, before admitting | Undo on a late refusal or a throw | Test |
|---|---|---|---|---|---|
| `identity.ts` gate, no token | `resolve(cookie)` | lookup | signed in: ends it (a refusal, never during an outage); visitor: **the key set again** (S1j blocker) | nothing opened | `s13-5-gateway-undo` "S1j blocker" (refresh fails; set ages out) |
| gate, invalid token | `resolve(cookie)` | lookup | the request is refused anyway; ending the session is refused during an outage (`OutageAtClose`, 503) | nothing opened | `identity-outage.test.ts`, SEC 2–6 |
| gate, valid token | `resolve(cookie)` | lookup | the credential (unexpired, the very key, a usable set: `stillHolds`) | nothing opened | SEC review B1/M2, `identity.test.ts` |
| gate, unbound signed-in session | `logout(old)` | ends a session (a refusal) | the credential again before anything is opened (round 9) | nothing opened yet | `identity.test.ts` "review round 9: an unbound signed-in session…" |
| gate, new session | `revocationEpoch(user)` (S1k), then **`rotate(null, principal, { id: chosen, revocationEpoch })`** (S1l: conditional on the counter, atomically with any revocation; `SessionRevokedError` → 401) | **opens** | S1l: the credential and the key set after EACH of these calls (`fresh()`), before the next one starts; the id is the chosen one (else 503); `resolve(opened)`: gone → revoked at open (401); binding dropped → 503; the revocation counter unchanged (else 401) | `undoOpen(chosen)` in `finally`, also when `rotate` itself rejects (S1k), and the answered id too when it differs (S1l); the undo is `abandon` (S1m: a tombstone, so an open still pending is refused when it lands) | `s13-5-gateway-undo`: "late refusal" (expired, refresh failed, revoked), "a store call that rejects…", "an undo whose own store call fails…" |
| gate, new session | `resolve(opened)` | validates the binding | (inside the section above) | a rejection runs the undo (S1j major) | `s13-5-gateway-undo` "S1j major: a store call that rejects…" |
| `identity.ts` recheck (events) | `resolve(session)` | lookup | the credential (`stillHolds`); visitor: **the key set again** | nothing opened | `s13-5-gateway-undo` "S1j blocker (re-check)" |
| `identity.ts` live (in the transaction) | `resolve(session)` | lookup | the key set held now, the token against it, the same user | nothing opened | `identity.test.ts`, `server.test.ts` |
| `gateway.ts` `openVisitor` (a public view's state; `pageSession` for a page) | **`startSession({ id: chosen })`** (S1k); never for a request with identity headers and no verified token (S1k) | **opens** a visitor session | the id is the chosen one (else 503); `sessionLive(req, null)` (the key set usable, the request's token, if any, valid) and `sessionsFrozen` | `abandonSession` (else `endSession`) in `finally`: the chosen id (also when `startSession` rejects, S1k) and, when it differs, the session answered (S1l); S1m: a tombstone | `s13-5-gateway-undo`: "visitor session … public view's state" (expired, outage, throwing check, failing undo), "… page (pageSession)" |
| `gateway.ts` static form | `replay.claim(nonce)` | spends the form's single-use token (no session) | `sessionLive(req, cookieSession)` (S1j major) | none possible: the token stays spent (below) | `s13-5-gateway-undo` "S1j major: a static form…" |
| `gateway.ts` sign-out, event `endSession` | `logout(session)` | ends a session | the credential is asked right before (rounds 8–9) | nothing opened | `s13-5-gateway-late`, SEC sign-out |
| `gateway.ts` `signIn` | `rotate` | would open | not reachable: refused under gateway-jwt | — | SEC |

**The static form's single-use token.** A `ReplayGuard` can only claim (the shared one is the app's, e.g. PostgreSQL;
adding a release would widen an interface apps implement, and a released token could be presented again). So the
conservative option: the identity is checked before the claim (round 9) and again after it; a refusal after it
leaves the token spent. That fails closed: the form does not run, the answer is 401 (503 for the key set), and the
next send of that token answers `TOKEN_INVALID` with recovery `refresh`, which gives the page a fresh form token.

**A revocation racing with an open** (`revokeUser` while `rotate` is in flight) is seen by the `resolve(opened)` that
follows: the request is refused (401, `revoked-at-open`) and the session is closed again. A revocation that starts
after that check also ends this session, because it is already in the store when the revocation runs. S1k: a
revocation that runs entirely before the insert (it finds nothing to end) is seen through the user's revocation
counter instead (§16).

**Residual, stated plainly:** the window is one store call: no store call can be made atomic with the observation of
an outage or a token's expiry. A store that records an open still records it (and its close).

### 14. What the pilot needs from S1 (owner's decisions of 2026-12-04, §1: check, do not widen)

| Need | Status | Where |
|---|---|---|
| The token header configurable, `Authorization` working | present (`tokenHeader`, default `authorization`) | SEC headers; `identity-pilot.test.ts`; the Envoy proxy run (a static bootstrap, not Envoy Gateway's generated configuration) |
| Issuer and JWKS URL set separately; the JWKS from an in-cluster http URL while `iss` is the public https address | separate: present. In production an http `jwksUrl` was refused: **added** `jwksHttpInCluster: true`, accepted only for an http URL whose host ends in `.svc` or `.svc.cluster.local` | `identity-pilot.test.ts`, `identity-config.test.ts` |
| `azp` checked without a matching `aud` (`aud` is often `account`) | present (`authorizedParty` alone is enough) | `identity-pilot.test.ts` |
| The app reads `sub`, `email` and the raw token from the session | **added** `session.identity` (`subject`, `email`, `token`, `claims`): the token of the request being served, set by the gate, not enumerable, never stored or logged; passed to `@luxel-framework/server` handler contexts (screens too) | `identity-pilot.test.ts`, `server.test.ts` |
| Claims such as `locale` and `groups` present, not enforced | present (`session.identity.claims`, frozen; nothing enforces them) | `identity-pilot.test.ts` |
| The API reference shows a complete configuration for Envoy + Keycloak | **added** (generated by `scripts/gen-guide-reference.mjs`); neutral placeholder names of the same shape (the repository's private-terms rule keeps the pilot's own names out of published guides) | `docs/guide/reference/api.md` |

### 15. With A8 (ADR-066): the identity gate and the address's budget

A8 makes every dynamic answer without a session spend from its address's bucket first, and a request without a
Cookie header takes that token before the session lookup, so an address over its budget causes no session-store
work. Under gateway-jwt the order is:

1. Public files, `/healthz`, the favicon and static public views: as before (no gate).
   The earlier `/healthz` response is superseded by the [2026-12-07 amendment](#amendment-2026-12-07-owner-approved-stale-if-error-for-cached-keys).
2. The gate's own admission bucket (`id:a:<address>`), then the token's verification and the key set. This is CPU
   and the key set cache only: no session-store work. An outage still answers 503 here, a bad token 401: the gate
   runs first and fails closed, as before.
3. If the request has a session cookie, the gate resolves it (store work decided by the cookie, as A8 does for any
   request with a cookie). Its bucket is the session's, taken downstream.
4. A request that the gate would open a session for (S1k, §16: also one with a visitor's cookie or an unbound
   session, not only one with **no session record**) spends A8's address token **before the open's store work** (`beforeOpen`: `a:<address>` for a view's state, the load bucket `l:a:<address>` for a page). Over
   budget: 429, and nothing is opened. Then the per-subject limiter, the mapping, the credential again, and the
   undo section of §13 (still the only admitting path). The request is marked as having paid, so the gateway's and
   the host's cookieless pre-take do not spend a second token; the session it opened then takes its own load token.
5. A request without a token and without a session does no store work in the gate; downstream, A8's address token
   is taken before a visitor session is opened (`openVisitor`, §13).

Test: `s13-5-gateway-undo.test.mjs` "S1 + A8 (ADR-065 §15)"; A8's own `s13-5-anon-limit.test.mjs`.

### 16. Review round 11 (S1k)

Five findings against `5e607b8`, each fixed in the design with a failing-first test and a control
(`tests/security/s13-5-gateway-s1k.test.mjs`; the stores in `packages/gateway/test/s1k-stores.test.ts`).

1. **A revocation that completes before the insert (blocker).** The `resolve(opened)` of §13 only sees a revocation
   that can already see the new record. A revocation that runs entirely while `rotate` is in flight, before the
   insert, finds nothing to end and leaves no trace on the record. **Fix:** a revocation is observable
   independently of the record. `SessionStore.revocationEpoch(userId)` is a per-user counter, shared like the
   sessions. `revokeUser` raises it when it starts and again when it ends (memory: in the process; PostgreSQL: a
   `<table>_revocation` row, raised by its own statements before and after the delete; delegated: the backend's
   `revocation-epoch` operation, `{ epoch }`). The gate reads it before the open and again after the open's
   `resolve`. Any change means a revocation overlapped the open, and the open is closed (401, `revoked-at-open`).
   A revocation that ended before the first read did not race with this open, so it is not refused (the token
   still holds; the revocation ended the sessions that existed). A revocation that starts after the second read
   sees the record (§13). gateway-jwt refuses at start a store with no `revocationEpoch`. `httpSessionDelegate`
   always asks for it, so a backend that does not answer `revocation-epoch` makes every sign-in fail (closed).
   **Test:** the revocation runs in a hook *before* the inner `rotate`. Fails before: admitted (`refused`
   assertion). Controls: no revocation, and a revocation that ended before the open began.
2. **An open that is recorded and then rejects (blocker).** `rotate` and `startSession` were awaited before the
   `try`, and a rejection left no id to undo. **Choice:** the caller chooses the new session's id before the call
   (`OpenOptions.id`, a valid session id; every bundled store opens under it, or refuses an invalid or already-open
   id). The undo in `finally` targets the chosen id, so it covers a rejection of the open itself. A store answer
   under another id is closed and answered 503 (a store that ignores the id cannot serve this mode). This was
   chosen over "on a rejection, revoke by subject" because that would end the user's other, legitimate sessions,
   and a visitor open has no subject. **Tests:** the gate (`rotate` records, then rejects) and the gateway
   (`startSession` records, then rejects). Fail before: the session stays (`ended` is `[]`). Controls: admitted,
   nothing closed.
3. **The raw token in a log line (blocker).** Handlers receive `session.identity.token`, and the route, stream and
   `handle()` error handlers logged the error message verbatim. **Fix:** one redaction step on the logger path.
   luxel-host runs each request inside `withLogSecrets` with the values of `Authorization` and the configured token
   header (with and without the `Bearer` scheme, and each JWT segment of 16 characters or more). `jsonLogger`
   scrubs every line it writes; the gateway wraps any logger (an app's too) with `scrubFields`. A backstop
   replaces anything JWT-shaped (`eyJ….….…`) outside the request context. **Test:** through the real host, a
   screen whose load and event fail with `Bearer <token> (signature <sig>)`: the page, the streamed page
   (`stream: true`), the view's state and the event. No line holds the token or any of its segments. Fails before:
   the full token in `luxel.page`. Control: each failure is still logged with its message.
4. **Forged identity headers open a visitor session (blocker).** A request with `X-User-*` / `X-Actor` headers and
   no verified token got a visitor session on a session-backed public view. **Fix:** the gate answers it
   `noSession` (no session, and a signed-in session is still ended as before). The host marks the request and the
   gateway's `mayOpenVisitor` refuses the visitor open, so **the public view is refused (401)** for it, on its page
   and its state. **Why refused rather than served without a session:** a session-backed view has no sessionless
   form (its handlers and its state token are bound to a session). Such headers without a token mean the gateway
   was bypassed or misconfigured, so refusing fails closed and serves nothing of the view. Static public views
   are unchanged: they read no session and no header. **Test:** the page and the state, with and without a
   visitor cookie. Fails before: 200 with the view. Control: without the headers, 200 and one visitor session.
5. **A visitor's cookie skipped the address budget (major).** `beforeOpen` ran only when there was no session
   record. **Fix:** it runs before every open the gate makes (a visitor's or an unbound session included); §15
   item 4 updated. **Test:** a visitor cookie with a valid token pays once; an exhausted budget answers 429 with
   nothing opened. Fails before: not paid. Control: a bound session pays nothing.

**Residual, stated plainly:** the revocation counter closes an open that a revocation overlapped. It does not
make a revocation and an open atomic: a revocation that starts after the gate's second read is handled by the
record (it is in the store by then). The redaction covers lines the framework writes. An app handler that writes
its own logs (`console.log`) is the app's. *(Superseded in part by §17: the open is now conditional on the counter,
atomically with the revocation, because a PostgreSQL revocation in separate statements could still be missed.)*

### 17. Review round 12 (S1l)

Seven findings against `721c9fe` and one from its container run, each fixed in the design with a failing-first test and a control
(`tests/security/s13-5-gateway-s1l.test.mjs`; all 8 of its tests fail on `721c9fe`).

1. **The credential is re-checked after every call (blocker).** The gate checked the token, then awaited the
   revocation counter and called `rotate`, and then `resolve`, without asking again in between. **Rule, applied
   uniformly:** on the gate's opening path, after EVERY awaited call (the address budget, the per-subject limiter,
   the app's mapping, the counter read, `rotate`, `resolve`) the credential and the key set are asked again
   (`fresh()`: `stillHolds`, cache only, no fetch) before the next call starts. A refusal returns at once; inside
   the undo section it closes the open. **Audit of the other chains:** the no-token and invalid-token paths open
   nothing; their only follow-up store call ends a session (a refusal, never during an outage). The bound-session
   path checks after its one `resolve`. `recheck` checks after its `resolve`. `live` checks the key set, the token
   and the user after its `resolve`. `openVisitor` asks `sessionLive` after `startSession`. The static form asks
   before and after its claim. So no chain runs two store calls without a check between them. **Tests:** the
   token expires, or the key set stops being usable, during the counter read: `rotate` is never called (401 / 503).
   The token expires during `rotate`: no `resolve`, and the open is undone. During `resolve`: no second counter
   read, and the open is undone. Fail before: the next call was started. Control: the full path is admitted.
2. **A PostgreSQL revocation in separate statements could miss an open (blocker).** Raise, DELETE, raise as three
   statements let an open read the intermediate counter twice around its insert and survive. **Design:** the
   open itself is conditional on the counter and serialized with the revocation. `rotate(…, { revocationEpoch })`
   inserts only if the user's counter still holds that value. On PostgreSQL that is one statement:
   `INSERT … SELECT … WHERE EXISTS (SELECT 1 FROM <table>_revocation WHERE user_id = $2 AND epoch = $9 FOR SHARE)`.
   Otherwise it inserts nothing and throws `SessionRevokedError`; the gate answers 401 `revoked-at-open`.
   `revokeUser` is one transaction: the counter's raise (which holds the row until COMMIT), then the DELETE. Under
   READ COMMITTED an open that reaches the row while a revocation holds it waits, then re-reads the row (now
   changed) and inserts nothing. An open that holds it first commits before the revocation's raise, so the
   revocation's later DELETE sees and deletes it. The gate's counter read creates the user's row first
   (`ON CONFLICT DO NOTHING`), so the lock always has a row. The memory store does both in one synchronous step.
   The delegated store passes `revocationEpoch` to `open`, and the backend must refuse with 409; its guarantees are
   in the guide (one transaction for `revoke-user`; the conditional open serialized with it). **Why not "odd =
   in progress":** a revocation that died between its two raises would lock its user out for good, and two
   concurrent revocations break the parity. The conditional open has neither problem. The gate's second counter
   read (§16) stays as a defence for a store that ignores the condition. **Tests:** the PostgreSQL store's own
   statements run over a fake pool that models autocommit, a transaction's row lock, FOR SHARE and READ COMMITTED
   re-reads. The revocation is paused for 150 ms right after its DELETE while the gate runs. Fail before: the gate
   admitted the open and the session survived the revocation. Control: with no revocation the session stays. On a
   real PostgreSQL: `tests/sessions/pg-identity-key.test.mjs` "S1l" holds the row in a second transaction and
   checks that the open waits and is refused, and that an open committed first is deleted. NOT RUN here (no
   database in S1's environment; GAPS.md).
3. **A static public form ran with forged identity headers (blocker).** The `noSession` marker only stopped
   visitor opens. **Fix:** `GatewayOptions.unverifiedIdentity(req)` (it replaces S1k's `mayOpenVisitor`), set by
   luxel-host for a request the gate answered `noSession`. It refuses the visitor open and, at the top of the
   static form path, the form (401) before the address and account limits are counted and before the form's
   single-use token is claimed. Nothing of the form runs and the token stays valid. Every other effectful path
   needs a session, which such a request does not have. **Tests:** the gateway with a valid form token, and
   luxel-host with a static public form whose handler writes to a list. Fail before: the form ran (200, the write
   done). Control: the same token afterwards runs once (so it was not spent).
4. **The token in a response body (blocker).** A handler can put `session.identity.token` in its output.
   **Fix:** luxel-host already runs each request with its credential values (`withLogSecrets`, §16).
   `sendDynamic`, which writes every dynamic body (filled pages, view states, event answers, errors, surface
   manifests), checks the body before compression. If it holds the token, a Bearer form or a JWT segment of 16
   characters or more, nothing of it is sent: 500 with a generic body, logged `luxel.response.refused` without the
   value. The streamed page checks its data part before writing it; on a hit it ends the document with the view's
   compiled error state (the early part, already sent, is public). **Test:** through the real host, a screen whose
   slot and event answer hold the request's token: the page (500), the streamed page (error state, no token), the
   state (500) and the event (500), each logged. Fail before: the token in the page. Control: the same screen with
   plain output is sent. (A token split across streamed pieces or encoded is not caught: GAPS.md.)
5. **Authorization ignored on hosts with another token header (major).** **Fix:** `untrustedIdentityHeaders`
   reports `authorization` when `tokenHeader` is another header, so the request is logged (names only) and gets
   `noSession`, like `X-User-*`. **Test:** a visitor cookie plus `Authorization: Bearer …` on a host whose token
   header is `x-forwarded-access-token`: no session, reported, and the value never logged. Fail before: the
   visitor session was handed on. Controls: no header (the visitor session), and Authorization as the configured
   header (the token).
6. **A visitor undo under another id (major).** **Fix:** `openVisitor`'s `finally` closes the chosen id and, when
   the starter answered another id, that one too. Each is in its own `try … finally`, so a failing first close
   cannot skip the second. The gate's undo does the same. **Test:** a starter that ignores the id: both are
   closed. Fail before: only the answered id. Control: a matching open closes nothing.
7. **Minor:** the PostgreSQL overlap test (above). GAPS.md now separates what is tested (the Envoy proxy with
   the oauth2 filter; Keycloak with a stand-in) from what is not (the Envoy Gateway control plane, oauth2-proxy,
   Cloudflare Access, a browser, TLS).
8. **Log fields keep their shape (container run of `721c9fe`).** `scrubFields` rebuilt the fields through JSON and
   dropped keys whose value is undefined, so three protected assertions of `tests/security/critical/
   gateway-exact.test.mjs` (lines 198, 274, 650) failed. It now copies the same keys in the same order, keeps
   undefined values and scrubs only string values. Test: `packages/gateway/test/s1l-log-fields.test.ts`. The
   protected file passes unchanged (failed 3 before, locally too).

### 18. Review round 13 (S1m)

Five findings against `4a40b5b`, each fixed in the design with a failing-first test and a control
(`tests/security/s13-5-gateway-s1m.test.mjs`, 6 tests, all failing on `4a40b5b`; two tests appended to
`packages/server/test/server.test.ts`, both failing on `4a40b5b`).

1. **A stored event result could give a token back after renewal (blocker).** A handler's result was kept by the
   event store before `sendDynamic` refused the first answer. A replay with a renewed token (sharing no segment
   with the first) passed the response guard and returned the stored text. **Fix, at the point of persistence:**
   the server adapter checks every result inside the store's transaction, before the store keeps it. A result
   holding the request's token (whole, or a segment of 16 characters or more) or anything JWT-shaped throws
   there: the transaction rolls back, nothing is stored under the event id, and the event fails (500, logged
   without the value). **Backstop on replay:** a stored result holding anything JWT-shaped is not given back,
   whatever the current token is. **Tests:** through the real host, the echo screen's event with an RS256 token,
   then the same event with a renewed ES256 token (another key, another header, no shared segment): no token in
   either answer. Fail before: the replay returned a segment of the first token. Control: the session keeps
   working with the renewed token. In the server: a result with the token rolls back and stores nothing (control:
   a plain result is stored and replayed); a stored JWT-shaped result is refused on replay (control: a clean one
   is given back).
2. **A pending open could land after its undo (blocker).** A timed-out open may still be on its way to the
   backend; a `logout` of its id before the insert deletes nothing, and the insert then lands. **Fix:**
   `SessionStore.abandon(id)` ends the session if present and leaves a **tombstone** of the id until the longest
   session lifetime has passed. An open under a tombstoned id is refused atomically. Memory: one synchronous
   step. PostgreSQL: the tombstone is a row of the session table (`abandoned = true`, no user). One statement
   (`INSERT … ON CONFLICT (id_hash) DO UPDATE SET … abandoned = true`) turns a landed session into a tombstone or
   inserts one, and a later insert of that id fails on the primary key. `resolve` ignores tombstones and
   `purgeExpired` removes them. Delegate: the `abandon` operation and the 409 on a tombstoned key, in the guide.
   **Why the lifetime is enough:** an open's expiry is set when it is sent, so one that lands after its tombstone
   expired is already expired, and `resolve` refuses it. The gate's undo and the visitor undo (`abandonSession`,
   given by luxel-host) use it. gateway-jwt refuses at start a store without `abandon`. **Tests:** the gate and a
   visitor open whose answer is lost before the insert, and whose insert lands after the undo: the insert is
   refused and no session exists. The same on the PostgreSQL store's statements (a fake pool with the primary
   key). Fail before: the late insert opened a live session. Controls: opens that answer are kept, and an
   abandon after an open ends it.
3. **A refused body lost the page's security headers (major).** **Fix:** the refusal keeps every header the
   caller gave (CSP with its hashes, Trusted Types, framing, referrer…). It drops only those that described the
   refused body (type, length, encoding, validators, cache). It now also keeps the session cookie: the request
   was admitted and only its body is refused, so no orphan session is left (this replaces the S1l behaviour).
   **Test:** a refused page carries the same CSP and security headers as a sent page. Fail before: no CSP.
4. **Unbounded revocation counters (major).** **Design:** every counter value comes from one sequence and is never
   given twice for any user: on the row's creation (the gate's read) and on each revocation. So a row may be
   removed at any time without weakening the race guarantee: an open that read a removed row's value can never
   see it again (a new row takes a new value), so it is refused (`SessionRevokedError`), never admitted. That is a
   cost in liveness, not safety. The gate's read takes no lock (`ON CONFLICT DO NOTHING`, then a plain SELECT).
   `purgeExpired` removes counters of users with no session left whose row was untouched (created or raised) for
   10 minutes. The memory store does the same in its sweep, and drops expired tombstones. **Why not "remove
   only when no open can be in flight":** the store cannot know an open's deadline, while the sequence makes
   removal safe whatever is in flight. **Tests:** memory and the PostgreSQL statements: an idle counter of a user
   with no session is removed; an open that read it is refused; a new read gives a new value. Control: a user
   with a session keeps the counter. Fail before: the counter stayed (memory: the open was admitted).
5. **Minor:** the guide's "Tested" list and §14 now scope what each run exercised: the Envoy proxy with a static
   bootstrap, the missing and expired token through a test-only route, and the PostgreSQL cases written but not
   run (GAPS.md).

**Residual:** a tombstone lives for the longest session lifetime. Abandons happen only on a refused open, which is
rate-limited per address and per subject, so the tombstones are bounded by those limits. The delegate's
guarantees are documented, not enforced: a backend that ignores them loses the guarantees above.

### 19. Review round 14 (S1n)

Five findings against `1cd98fd`. Each blocker and major is fixed in the design, with a failing-first test and a
control: `tests/security/s13-5-gateway-s1n.test.mjs` (5 tests) and one test appended to
`packages/server/test/server.test.ts`.

1. **A delayed visitor open could outlive its tombstone (blocker).** Tombstones lasted `authenticatedMs`, while a
   visitor open lasts `anonymousMs`, which may be longer. **Fix:** a tombstone lasts the longest lifetime the store
   gives any session: `max(anonymousMs, authenticatedMs)`. Sessions are never extended. This holds in the memory
   store, the delegated store (the `until` it sends) and PostgreSQL. **Why this is enough:** every store fixes an
   open's expiry before it awaits anything. The delegated and PostgreSQL stores compute `createdAt` and `expiresAt`
   before the backend call, and the memory store's open is one synchronous step, so sending and landing are the
   same instant. An open sent before the abandon therefore expires no later than the abandon plus the longest
   lifetime. If it lands after the tombstone is gone, it is already expired and `resolve` refuses it. **Tests:**
   with `anonymousMs` (2 h) longer than `authenticatedMs` (1 h):
   - memory: after 1 h and a purge, the abandoned id still refuses a visitor open;
   - delegated: `until` = abandon time + `anonymousMs`;
   - PostgreSQL statements: a visitor open sent before the abandon is held, then lands after 1 h and a purge, and is
     refused.

   Control: past the longest lifetime the tombstone is purged, and a delayed open that lands then is stored but
   already expired. Fail before: the memory open was admitted, `until` was the abandon time + 1 h, and the
   PostgreSQL late insert opened a live session.
2. **A hand-written adapter could send the token in a cookie (blocker).** **Fix:** `sendDynamic` checks every byte
   that leaves, before `writeHead`: the body and every header value (Set-Cookie, Location, any custom header).
   On a hit the answer is 500 and the header holding the credential is not sent. Only that one cookie is dropped
   when there are several. The security policy headers are kept. The log line names the headers, never their
   values. Every adapter result reaches the browser through `sendDynamic`. The other responses written directly
   (the sign-out 303, route redirects, 304) carry only configuration constants and framework-made cookies.
   **Tests:**
   - `sendDynamic` with the token in a cookie, a segment in a cookie, the token in a Location and a segment in a
     custom header: each refused, with no credential in any header or the body and the CSP kept. Control: clean
     headers are sent as given.
   - Through `createGateway`: a hand-written adapter's cookie holding the token gets a 500 and no token. Control: a
     clean cookie is set.

   Fail before: the cookie, the Location and the header were sent with a 200.
3. **The persistence guard changed apps without gateway identity (major).** **Fix:** both checks (the result inside
   the transaction and the replay backstop) run only when the session carries a gateway identity. Without
   gateway-jwt an event is unchanged. **Test:** an app without identity whose message shows a sample JWT is
   answered, stored and replayed unchanged, and a stored JWT-shaped result is given back. Control: with identity
   it is refused. Fail before: the event failed.
4. **Changes to branch-only assertions (major).** The S1m adaptations of `s1k-stores.test.ts` and
   `s13-5-gateway-s1l.test.mjs` were in `1cd98fd` ("Changes to security tests:"), with their reasons. A search of
   the whole branch found earlier changes to branch-only tests made outside such commits: `5d80b32`, `1d1fff8`,
   `e310b4e`, `75aecec` and `3bebfa7`. A new commit with an empty diff, titled "Changes to security tests:",
   records each one and why. History was not rewritten. No assertion that exists on main was changed.
   **Merge plan (review S1s, §24 class V):** those commits stay in this branch's history, and this branch's
   history never reaches `main`. S1 reaches `main` as two new commits on a fresh branch from `main`. As decided
   in the owner's fifth set (2026-12-04, decision 4): the marked second commit carries the changes under
   `tests/security/` only; tests under `packages/*/test`, `tests/sessions` and `tests/identity` go with the code
   in the first commit.
5. **Minor:** `docs/guide/sessions.md` and `docs/production.md` list `abandon` and the conditional `open` (409).

### 20. Review round 15 (S1o)

Six findings against `db292b8`. Each blocker and major is fixed in the design, with a failing-first test and a
control: `tests/security/s13-5-gateway-s1o.test.mjs` (7 tests).

1. **A client could strip a page's CSP by naming it as its credential (blocker).** luxel-host registered every
   Authorization value as a request secret, on every request and also without gateway identity. `sendDynamic`
   then dropped any header holding a secret, its CSP included. **Fix, two parts:**
   - Each request starts with no secrets. The identity gate adds only a token it VERIFIED for the request (and its
     segments of 16 characters or more): `addLogSecret`, called after each successful verification in `gate`,
     `recheck` and `live`. That happens only under gateway-jwt. A value a client merely sent is never a secret (a
     log line still loses anything JWT-shaped).
   - `sendDynamic` takes the framework's headers and the app-supplied headers apart. Only the body and the
     app-supplied headers are examined (an adapter's `setCookies` today). The framework's own headers (CSP, Trusted
     Types, framing, referrer, HSTS, its cookies) are never examined or dropped.

   **Tests:**
   - the reviewer's case on `sendDynamic`: a clean page whose CSP holds the registered value is sent with its CSP;
   - a host without gateway identity: an Authorization value equal to the CSP directive changes nothing.

   Controls: an app header or a body holding the secret is still refused, with the CSP kept. Fail before: a 500
   without CSP in both tests.
2. **A just-opened session could be delivered after its credential stopped holding (blocker).** **Fix, one
   mechanism (`gateway.holdOpen` / `stillHeld` / `admit`):** a session opened for a request is admitted only when
   the response that delivers its cookie starts. This covers the gate's open (luxel-host holds it with the gate's
   new `undo`) and a guarded visitor open (state path and page). Until then the open is held:
   - every awaited call on the way is followed by `stillHeld`. In the state path: after the load limiter, the view
     lookups, the load policy and the load. In the page path: after the load limiter, the page's session and
     policies, and each view's state. `stillHeld` asks `sessionLive` and checks for an outage. A failure undoes the
     open (the store's `abandon`) and answers 401 or 503 with no cookie;
   - the cookie is added only by `admit`, right before the first byte, with no await since the last check;
   - a `writeHead` (or `close`) guard undoes any open still held when another response starts: a 429, a refusal,
     an error. Node's implicit headers go through `writeHead`.

   **Tests:**
   - through the real host, page and state: the token (2 s, no clock skew) expires while the session load limiter
     holds the request. The answer is 401, with no session cookie, the open undone (an `abandon` at the backend)
     and no live session;
   - the limiter refusing: 429, no cookie, the open undone;
   - at gateway level, state path: an outage (503) and an expired credential (401) while the limiter waits. The
     protected load never runs, and the open is undone. The limiter refusing undoes it too.

   Controls: delivered with the cookie and the session live. Fail before: 200 with the cookie and the protected
   data, and a 429 that carried the cookie.
3. **A hand-written event adapter could commit after its session was closed (blocker).** **Fix:**
   `ViewAdapter.checksSessionInTransaction: true` declares that the adapter asks `event.sessionLive()` inside the
   transaction that commits, as its last step, refusing when it answers false. Under gateway-jwt luxel-host refuses
   to start with a hand-written adapter that does not declare it. The gateway answers 500 (and logs
   `luxel.adapter.contract`) when a declaring adapter accepts an event without having asked. The framework's
   adapters always ask. GAPS no longer lists the undeclared adapter as a supported path. What stays out of the
   host's sight is whether the ask is really inside the transaction: that is the documented contract. **Tests:**
   - at host start, an undeclared adapter is refused; control: a declared one passes that check;
   - at gateway level, a declaring adapter that asks is answered, and refuses when `sessionLive` answers false; one
     that never asks gets a 500.

   Fail before: the undeclared adapter started and the non-asking one was answered 200.
4. **The mapping could change nested claims for the next request (major).** **Fix:** the verifier keeps and hands
   out a deep, frozen copy of the claims (`structuredClone`, then frozen at every level). The mapping's output was
   already copied (`checkedPrincipal`: new roles array, strings). **Test:** a mapping that pushes to
   `realm_access.roles` and adds a nested field changes nothing, for that request or the next one, which reads the
   cached claims. Fail before: the second request saw `['user', 'admin', …]`.
5. **History (major).** `d86e283` restores, in an ordinary commit, the original form of the branch-only
   assertions adapted outside marked commits: `5d80b32`, `1d1fff8`, `e310b4e`, `75aecec`, `3bebfa7`, and also
   `0093b5b`, which db292b8 had missed. `d980838` ("Changes to security tests:") re-applies each one with its
   reason. The net diff of the two commits is zero. History was not rewritten. The S1o adaptation of the
   branch-only S1n test (app headers passed apart) is in its own marked commit.
   **Merge plan (review S1s, §24 class V):** the unmarked commits stay in this branch's history, and this
   branch's history never reaches `main`. S1 reaches `main` as two new commits on a fresh branch from `main`: the
   code and the documents (with the tests under `packages/*/test`, `tests/sessions` and `tests/identity`), then
   every change under `tests/security/`, and only those, in one commit titled "Changes to security tests:" (the
   owner's fifth set, 2026-12-04, decision 4).
6. **Minor:** PostgreSQL behaviour at the current head comes from the coordinator's container run of `db292b8`.
   GAPS and the guide now say which revision ran on PostgreSQL.

### 21. Review round 16 (S1p): one invariant

Six findings against `4f0101c`. Instead of fixing each interleaving, every path now goes through one invariant.

**The invariant.** Under gateway-jwt, no byte that carries protected data or a session cookie is written unless a
full credential check completed after the last await that precedes that write. The check covers the token (valid
by the clock and against the key set held now), the key set (no outage) and the session (signed in or visitor, new
or existing, still live in the store). One helper, `gateway.checkBeforeWrite(req, session)`, runs immediately
before:
- the state answer;
- the event answer (accepted or refused; since §22, a sign-out's answer too, in credential-only mode);
- the buffered page;
- the streamed page's head and its data chunk;
- surface pages and surface manifests;
- a redirect or the boot page of a request that holds an open.

Nothing is awaited between the check and the write. Tests: `tests/security/s13-5-gateway-s1p.test.mjs` (7 tests,
all failing on `4f0101c`); the two-transaction case "S1p" appended to `tests/sessions/pg-identity-key.test.mjs`.

1. **A refusal could reach the client while the session it opened was still live (blocker).** **Fix:** a held
   response defers every `writeHead`, `write` and `end` until the undo completed at the store (its abandon and
   tombstone). Only then is the response written, without any cookie. A failed undo writes a 503 instead.
   `checkBeforeWrite` itself awaits the undo before reporting a refusal. Nothing writes while an undo is in
   flight. **Test:** a 429 to a held request arrives after the store finished the undo (timestamps), and a failed
   undo answers 503. Control: the delivered cookie. Fail before: the headers arrived before the undo completed.
2. **Streaming delivered a new cookie before the protected load (blocker).** **Fix:** a request that opened a
   session is never streamed: its page is buffered, checked, then sent with its cookie. An existing session's
   streamed page is checked before its head, and again before the chunk that carries the views' data. A failure
   after the first byte ends the document with the view's generic error state, without data, and is logged.
   **Tests (host):**
   - an opened session revoked while its view loads under `LUXEL_STREAM=1`: 401, no cookie, the abandon done
     before the answer arrived. Control: buffered (Content-Length) with the cookie and data;
   - an existing session revoked during the load limiter: 401 before the head;
   - an existing session revoked while the views load: the stream ends without data, logged. Control: streamed
     with the data.

   Fail before: 200 with the cookie and data, and data after the revocation.
3. **A visitor session was checked without the store (blocker).** **Fix:** the held session (visitor included) is
   always passed to `sessionLive`. `identity.live` resolves any non-null session in the store. **Test:** a visitor
   session revoked in the store while its first state loads gets 401, no cookie, no data. Fail before: 200 with
   the cookie.
4. **Events: check and commit (blocker).**
   - **Fix:** `sessionLive(tx)` receives the event's transaction. When the bindings declare
     `sessionsInEventTransaction` (the PostgreSQL session store on the event store's database), the gate's `live`
     reads the session with `resolveLocked(tx, id)`: `SELECT … FOR SHARE` on the event's own client. logout and
     revokeUser (DELETE) and abandon (UPDATE) take conflicting locks. A close or a revocation therefore waits for
     the event's commit, and a lock taken after one committed sees the row gone, so the event is refused. A
     declaration with a store that cannot do this stops the host at start.
   - With a memory or delegated session store, the in-transaction check is the transaction's last await before
     COMMIT. The residual window is the commit itself, within the owner's "one store call" boundary (§13); it is
     recorded in GAPS.
   - Hand-written adapters: `asked` is recorded only when `sessionLive` resolved true. The gateway's 500 is not
     claimed to protect a commit; the check is the adapter's documented responsibility.
   - Every event answer is also checked before its write.
   - **Tests:**
     - an answer whose session was revoked after the adapter returned gets 401 with no data;
     - a declaring adapter whose ask answered false and that accepted anyway gets a 500. Control: the answer;
     - PostgreSQL, two real transactions: a revocation waits for the event transaction that holds the lock, and
       a lock waiting on an uncommitted revocation then sees no session (NOT RUN here; it needs a database).

     Fail before: 200 with data in both gateway cases.
5. **Existing sessions were not checked after the limiter (major).** **Fix:** `checkBeforeWrite` covers existing
   sessions on every path above. **Tests:** state at gateway level (revoked: 401; outage: 503) and through the
   host (page buffered and state). Fail before: 200 with data.
6. **Minor:** GAPS states what is outside the evidence: Envoy Gateway's control plane, oauth2-proxy, Cloudflare
   Access, browser cookie handling and TLS termination. The PostgreSQL run of the current head is the container's.

### 22. Review round 17 (S1q): the guarantee, and what is hardening

Eight findings against `c2f46b4`. Tests: `tests/security/s13-5-gateway-s1q.test.mjs` (5 tests), three tests
appended to `packages/server/test/server.test.ts`, three real-PostgreSQL tests appended to
`tests/sessions/pg-identity-key.test.mjs`.

**The guarantee, stated as the owner's boundary (§13).** This is what S1 promises under gateway-jwt:

- **Admission as of the gate.** A request is admitted when the gate verified its token and the key set. A store
  call that starts after that check acts for an admitted request.
- **Undo on a late refusal.** Every session a request opened is closed again (abandon, with its tombstone) before
  any refusal is written. A refusal, an error or a client that left never gets a cookie, and the undo is awaited
  first (a failed undo answers 503).
- **A revocation that races an open or an event commit is made effective.** Against an open, the revocation counter
  and the tombstones make it effective (§16–§18). Against an event commit, the session check is the store's last
  statement before COMMIT (ADR-067), with the row locked FOR SHARE when the PostgreSQL session store shares the
  event database (`sessionsInEventTransaction`). With another session store the residual window is the commit
  itself, within the boundary of one store call (GAPS).

**Hardening, beyond that guarantee** (kept; nothing is weakened):

- the full check immediately before every write (§21), existing sessions included;
- the deferral of a held response until its undo completed;
- no streaming for a request that opened a session;
- the check before a streamed page's data chunk;
- the check of a sign-out answer and of a static form's success (below);
- the response watched from the request's start.

A failure of the hardening is a defect to fix. The guarantee above is what a review measures as "S1 holds".

1. **A sign-out answer could carry data after the credential stopped holding (blocker).**
   - **Fix:** every event answer passes the check, a sign-out's included. The credential is asked before the
     session ends (as before). After the end, it is asked again in credential-only mode: the token valid by the
     clock and against the key set, no outage. The session itself was ended by this request on purpose, so it is
     not asked. If the credential fails, the answer is the refusal (401, or 503 in an outage) carrying only the
     clearing cookie: no ops, navigation, view token or app cookies.
   - **Test:** the session ends, then the token expires (or the key set fails): 401 (503) with only `sid=; Max-Age=0`,
     no ops, no view token, no app cookie, and the session still ended. Control: 200 with the ops and both cookies.
   - Fail before: 200 with the ops and the app cookie.
2. **A static form's success was sent without the check (blocker).**
   - **Fix:** `writable(req, res, ctx, cookieSession)` runs right before the success's write, after the handler and
     any load.
   - **Test:** a static form sent with a session whose session is revoked while the handler runs: 401, no data.
     Control: 200.
   - Fail before: 200 with the data.
3. **Event check and commit were two operations apart (blocker).**
   - **Fix:** the framework EventStore contract gains `write(scope, work, { beforeCommit })` and the declaration
     `callsBeforeCommit` (ADR-067). A declaring store calls the hook after its own writes (the stored result) and
     immediately before COMMIT, and the framework passes its last session check there. The memory store and the
     lab's PostgreSQL store (`examples/shared/server/vsa/event-store.mjs`) declare it. A store that does not keeps
     the check as the work's last step (residual window: its own remaining writes and the commit, recorded in GAPS).
     A declaring store that commits without calling the hook fails the event (500): nothing of the answer leaves,
     but that commit stays.
   - **Tests:**
     - unit, with a fake store: the order is begin, check, stored, check, COMMIT; revoked at the commit check:
       rolled back, nothing stored, UNAUTHENTICATED;
     - unit: a declaring store that never calls the hook gives 500; a store without the hook keeps the old order;
     - real PostgreSQL (NOT RUN here): the lab store's hook sees the stored result on the event's client; a throw
       rolls back the business write and the key; a revocation started inside the hook waits for the COMMIT.

     Fail before: the order was begin, check, check, stored, COMMIT, and the declaring store was accepted.
4. **A self-deadlock when the token expired during the handler (blocker).**
   - **Fix:** inside an event's transaction (`tx` given), `identity.live` never closes a session. It answers false,
     and the transaction rolls back. The gateway's check before the refusal's write runs outside any transaction,
     closes the session there, and the response waits for it.
   - **Tests:**
     - without a database: an expired token in the transaction answers false with no logout, and the check outside
       ends the session;
     - real PostgreSQL (NOT RUN here): the row is locked FOR SHARE by the event's transaction and the token expires;
       the final in-transaction check returns within the 3 s guard and answers false; nothing closed before the
       ROLLBACK; then the outside check closes the session.

     Fail before: a logout from inside the transaction (on PostgreSQL, a DELETE waiting on its own transaction's
     lock).
5. **Read events and FOR SHARE (major).**
   - **Fix:** a read event's checks pass `{ readOnly: true }` to `sessionLive`, and `resolveLocked(tx, id, { lock:
     false })` is a plain SELECT. Nothing commits in a read, and the check before the answer's write still runs.
   - **Tests:**
     - unit: a read event's checks are told readOnly, a write event's are not;
     - real PostgreSQL (NOT RUN here): live on a `BEGIN READ ONLY` transaction answers true. Control: FOR SHARE is
       refused there.
6. **A client that left while a session was being opened (major).**
   - **Fix:** the response is watched from the request's start (`gateway.watchResponse`, called by luxel-host on
     every request and by `gateway.handle`), before any store call that opens a session. `holdOpen` on a response
     already gone starts the undo and returns its promise. The caller awaits it and serves nothing. `admit` and
     `checkBeforeWrite` never admit on a gone response, and an undo in flight is awaited before a refusal.
   - **Tests:**
     - visitor (gateway): the client leaves while `startSession` runs, so the open is abandoned and no visitor
       session stays. Control: the cookie;
     - signed in (luxel-host's gate, delegated backend): the client leaves while the backend opens, so the backend
       sees the abandon and no session of that user stays. Control: the page with its cookie and the session kept.

     Fail before: the session stayed open (no abandon) in both.
7. **Minor: the Envoy Gateway examples.** The guide and the API reference now carry `refreshToken: true`, and state
   that the callback and logout paths must match an HTTPRoute the policy covers.
8. **Minor: runtime module bytes.** Reported in the hand-back: each built runtime module's SHA-256 at this head and
   at `main`, from `scripts/reproducible-build.mjs` in separate empty work directories. `packages/runtime` has no
   change on this branch.

### 23. Review round 18 (S1r): one ordering, tokens without sessions, stores without the hook

Four findings against `43654bf`. Tests: `tests/security/s13-5-gateway-s1r.test.mjs` (4 tests), one test appended to
`packages/server/test/server.test.ts`. One branch-only adaptation is in its own commit ("Changes to security tests:"):
S1q's plain-store control.

1. **A refusal by the credential scan could deliver a new cookie (blocker).**
   - **Fix: one ordering for every dynamic answer.** The scan for the request's credential runs first, over the
     body and the app-supplied headers (`responseHoldsRequestSecret`, the scan `sendDynamic` makes). Then
     `checkBeforeWrite`, then the admission (the held open's cookie), then the write.
   - A scan hit admits nothing. The 500 that `sendDynamic` writes reaches the held open's interceptor (§21), which
     awaits the undo and drops any cookie before the headers.
   - Applied to the state answer and to luxel-host's buffered page, surface page and surface manifests (both
     paths). Redirects and the boot page carry no app output.
   - **Tests:**
     - gateway state with an open held and a token echo: 500, no cookie, the undo completed before the headers, no
       live session. Control: the cookie;
     - host page and host state with a fresh open (the gate's, delegated backend) and the token echoed: 500, no
       session cookie, the backend's abandon before the headers, no live session. Control: 200 with the cookie.
       These are new assertions for S1l's echo case, in a new test; S1l's test is unchanged.
   - Fail before: 500 carrying the new session's cookie, and no abandon.
2. **A sessionless static form with a gateway token (blocker).**
   - **Fix:** a request that carried a gateway token gets the credential-only check before every write, without a
     Luxel session too. The check is `sessionLive(req, null)`: the key set usable, the token valid by the clock and
     against the key set held now. It is followed by `sessionsFrozen`.
   - "Carried" means the configured token header is present (`GatewayOptions.credentialCarried`; luxel-host gives
     it under gateway-jwt). A token that does not verify fails that check.
   - A request without that header (no token: a visitor, a static form sent without one, a path the gate does not
     run on) has no credential to check, and is judged by its session alone. The static view's state is checked
     the same way.
   - **Test:** a static form sent with a token and no session. The credential expires while the handler runs: 401;
     an outage: 503; no result either way. Control: 200. Without a token: judged by the (absent) session alone,
     200.
   - Fail before: 200 with the result.
3. **An event store without the hook was accepted (blocker).**
   - **Fix:** under gateway-jwt, luxel-host refuses at start a `bindings.eventStore` that does not declare
     `callsBeforeCommit: true`. In `@luxel-framework/server`, a write event that carries a session check is
     refused before anything runs when the store does not declare it (a read commits nothing). The stores shipped
     in `packages/`: `createMemoryEventStore` declares it, and `@luxel-framework/postgres` ships no event store.
     The lab's store declares it.
   - **Tests:**
     - host: a copy of the built app whose event store lacks the declaration fails to start. Control: the memory
       store starts;
     - unit: a write with a session check on such a store is refused and nothing runs. Controls: the same store
       without gateway identity, and a read event.
   - Fail before: the host started, and the event ran with its check before the stored result.
4. **Minor: H-MODULE-BUDGETS v8.** Reported in the hand-back. The built runtime files are compared with the published
   0.1.0-beta.2 package (from the local npm cache, offline), and luxel-core's Brotli size (the build's
   `runtime-manifest.json`, the measure the bench summaries read) is compared with 8,144 B. The PostgreSQL results at
   the current head are the container's.

### 24. Invariants by class (consolidation after review round 19, S1s)

Applied under the owner's decisions of 2026-12-04 (fourth set, item 3). Nineteen review rounds (S1 to S1s)
produced 112 findings. Each round fixed the case it was shown, and a later round found the same class on another
path. This section sorts every finding into a class. For each class it gives the invariant as it is seen from
outside, the findings it covers, the ONE mechanism that enforces it, and the tests that prove it. A change that
does not go through a class's mechanism does not close that class.

A finding is named by its round and its position in that round's review output: `S1k-2` is the second finding of
round S1k. The index at the end of this section lists all 112.

**Status, stated plainly.**

- This section is written BEFORE the structural fix, in the order the owner gave. At the commit that adds it, the
  code is `ad10108`: a work-in-progress commit for round S1s on top of `c82f476`, the last reviewed head. It was
  handed over as compiling. No suite was run on it, and no result is claimed here for it.
- **In place** means: the mechanism exists at `c82f476`, with the tests named. **WIP** means code that exists only
  in `ad10108`: NOT TESTED. **Target** means the structural fix as designed here: NOT STARTED.
- The owner tied the start of the fix to the adversarial tests of a separate author
  (`tests/security/adv-s1-<class>.test.mjs`). None exists at this commit, so the class names below are this
  section's own.
- Where this section and an earlier one name different mechanisms, the earlier one records what its round did, and
  this one is the design the fix follows.
- **After the fix.** The structural fix was then made from this list (the owner's fifth set). What the code does
  now is in "The fix as built", at the end of this section. The words *In place*, *WIP* and *Target* in the class
  list, and its "To write with the fix" items, describe the commit that added the list (`50d7a6f`), not the code
  after the fix.
- **Round 20 (S1t).** The fix was then reviewed blind (round 20, S1t): eight findings, the second last row of the
  index (120 with the 112 above). What they changed is in "Round 20 (S1t): the gate's invariant and its one exit".
- **Round 21 (S1u) and the owner's seventh set.** Round 20's fix was reviewed blind (round 21, S1u): fifteen
  findings, the last row of the index (135 in all). The owner then decided the boundary of a session's delivery
  (the seventh set, quoted in §13). The texts of M-OPEN and M-GATE below were amended in place for it (M-OPEN: the
  first paragraph, steps 2, 4 and 5 and what follows from them; M-GATE: step 3 and the last paragraph); the words
  they replaced are in this file's history at `3680751`. "The fix as built" and "Round 20" keep what their rounds
  did, and say where the seventh set replaced it. What the code does now is in "Round 21 (S1u) and the owner's
  seventh set", the last subsection.

**The frame** is the owner's boundary (§13; the criteria note of 2026-12-04): admission as of the gate; an undo on
a late refusal, awaited before the response; a revocation that races an open or an event commit made effective.
Its blockers, and the class that owns each:

| Blocker (the owner's words) | Class |
|---|---|
| a forged or unverified token admitted | T, H |
| a session usable after the undo | S, R |
| a refusal answered with data | W |
| a token in a log, a page, a cookie, a header or a result | L |
| JWKS failure that fails open | O |
| a window larger than one store call | S, E, W (each through M-CRED) |
| an undo that can be skipped by an error path | S |

#### The mechanisms

Twelve, each in one place. A path that needs what a mechanism gives calls it and does not write it again.

| Id | What it is | Where | Status |
|---|---|---|---|
| M-VERIFY | The verifier and the key set cache: the only code that turns a header value into verified claims | `jwt.ts` (`createJwtVerifier`, `createJwksCache`), `identity.ts` (`readIdentityToken`) | in place |
| M-PLAN | The admission plan: which requests pass the identity gate and whether the gate may open a session for them, decided from the route and the headers before any token is verified; the address budget before verification and before an open | `host.ts` (`identityPlan`, `identityExempt`, the `id:a:` bucket, `beforeOpen`) | in place |
| M-UNTRUSTED | The untrusted-header rule: one list of header families, one gate outcome (`noSession`), and one predicate for every path that could open a session or have an effect | `identity.ts` (`untrustedIdentityHeaders`, the gate), `gateway.ts` (`unverifiedIdentity`) | in place |
| M-CRED | The credential check: what the gate verified for the request (a token with the key that checked it, or no token) and one synchronous question, "does it still hold now?" | `identity.ts` | **target**. Today the same rule is written in four shapes: `stillHolds` (gate, re-check), a second verifier inside `live`, `frozen()`, and the gateway's own combination of `sessionLive`, `sessionsFrozen` and `credentialCarried` |
| M-OPEN | The open path: the one function that opens a session under gateway-jwt (signed in or visitor), and the request's ledger of what it opened | `identity.ts` (the open), `gateway.ts` (the ledger) | **target**. Today two paths (the gate's `rotate`, the gateway's `openVisitor`), each with its own `try … finally`, joined afterwards by `holdOpen`. WIP: pending opens |
| M-GATE | The response gate: one function that runs before the head of every response of a request that passed the identity gate | `gateway.ts` | **target**. Today each path that writes calls the check itself: 7 call sites in `gateway.ts` and 10 in `host.ts`, 6 more checks that apply only while an open is held, and responses are intercepted only while an open is held |
| M-COMMIT | The commit check: the event store calls the framework's last check as its last statement before COMMIT | `@luxel-framework/server` (`EventStore.write(…, { beforeCommit })`, `callsBeforeCommit`; ADR-067), `identity.ts` (`live`) | in place |
| M-END | The one way a session ends for a request: `closeSession`, refused while the key set is unusable | `identity.ts`; the gateway's three `endSession` sites | in place in `identity.ts`; **target** for the three sites in `gateway.ts`, which each ask before `endSession` |
| M-SECRET | The request's credential registry (a token enters it only once it VERIFIED) and its three sinks: the log scrub, the output scan of `sendDynamic` (body and app-supplied headers), and the check of an event result before the event store keeps it | `support.ts`, `@luxel-framework/server` | in place |
| M-REPLACE | The replacement rule: a response that replaces another keeps the framework's security headers of the one it replaces, and drops only the body, what described that body, and app-supplied headers | `support.ts` (`sendDynamic`) | in place for the output scan; WIP: a second copy in `holdOpen`'s 503; **target**: one function, and that 503 no longer exists |
| M-CONFIG | The identity configuration read field by field from an allow-list, on both sides, as fresh plain copies; a message names a field and a rule, never a value | `identity.ts` (`parseIdentityConfig`), `packages/compiler` (`checkConfig`, `identityForHost`) | in place |
| M-EPOCH | In the store: the per-user revocation counter, the open conditional on it (atomic with `revokeUser`), and the tombstone of an abandoned id | `session-store.ts`, `packages/postgres` | in place |

#### The three target mechanisms

**M-CRED, the credential check.** One synchronous function per request. It has three answers:

- **it holds;**
- **unavailable:** the key set held now cannot be used (a failed fetch, no set, a set past its age). The request
  answers the generic 503. Nothing is judged and no session is opened, used, ended or confirmed;
- **no longer valid:** the token the request carried is past `exp` plus the skew, or the set no longer holds, under
  its `kid`, the very key that verified it. The request answers the generic 401.

A request that carried no token has nothing that can expire, and is still refused during an outage. The absence of
a session or of a token is never a reason to pass (S1r-2, S1s-2). The function awaits nothing, so it can run after
every awaited call and immediately before a write, with nothing between it and what it guards. A caller that
arrives without the gate's verification (the check inside an event's transaction) first verifies the token against
the key set held now, without a fetch, and then asks the same function. The hooks luxel-host gives the gateway
(`sessionLive`, `sessionsFrozen`, `credentialCarried`, `recheckSession`) become views of this one function.

**M-OPEN, the open path.** Both opens (the gate's, for a verified subject; a visitor's, for a public view) go
through one function. It is one critical section. It starts when the request's ledger records the id, it ends at
the response gate, and it has two exits: delivered, or closed. A HEAD request never enters it (the owner's seventh
set, item 4): the admission plan gives it no open, the gate does not establish a session for it, and a page that
would open a visitor's session answers a HEAD with its static head, without a session. Its steps:

1. **The ledger first.** Before the store is called, the request's ledger records the id chosen for the session and
   its deadline: the host's clock plus the delivery lifetime (30 s by default as built, see "The fix as built";
   this list first said 60 s, the value of `DEFAULT_PENDING_LIFETIME_MS` at `ad10108`). From that moment the request owes a closure for that id, whatever
   happens next: an answer that is lost, a throw, a client that leaves.
2. **A provisional open.** The store opens the session under the chosen id, with no previous session (an open
   replaces nothing), conditional on the revocation counter (M-EPOCH), and with the deadline. A provisional session
   ends by itself at its deadline: a store read after the deadline does not return it. Until it is confirmed it is
   resolved for the request that opened it and for no other (round 21): the stores return it only to a read that
   says `provisional`, which the response gate alone makes, for the open on its own ledger; an ordinary read, and
   an event's, do not return it.
3. **A check after every call.** After each awaited call (the counter read, the open, the read that validates the
   binding, the second counter read, and then every limiter, policy and load until the response), M-CRED runs
   before the next call starts. The window is one store call.
4. **Confirmed and checked before any byte; delivered by the response gate only (the owner's seventh set, items 1
   and 2).** When the response that would deliver the session is ready (held whole by M-GATE, its status below
   400, the gate's check passed), the store's `confirm(id)` removes the deadline. It is awaited, within a bound
   (§13); nothing of the response has left. Then the gate's one decision runs once more: the credential, the
   session read in the store, the credential again. That is the last check. In the turn of its answer the cookie
   is added and the head and the body are written. After that head nothing is asked of the store for the request:
   a revocation that lands after the last check applies to the next request.
5. **Closed in every other case, before any byte (item 3).** Any other end of the request closes what the ledger
   holds: a refusal, a limit, an error, a client that left before anything was written, a confirmation that
   failed, did not settle within its bound or was answered with anything but `true`, a last check that refused.
   The close is `abandon(id)` (the tombstone of §18), retried with a back-off. The request waits until the store
   acknowledges it **or the deadline plus the clock margin has passed**, whichever comes first, in every state of
   the open; a call that never answers does not extend the wait. Only then is the response written (the 401 or
   503, the 429, the error), without the cookie. When the client is gone, the same closure runs with no response
   to write. Past that bound, a session whose confirmation was never asked, or was answered "not confirmed", has
   ended by its own expiry; one whose confirmation may have been applied is the confirmed orphan (below).
6. **An open that was not delivered within its lifetime** (a load that outlasts it): the gate's read finds it gone
   after its deadline and answers the generic 503, without a cookie. The request can be sent again.

What follows from it:

- No error path can skip the undo. Ending is what happens by default (the deadline). Keeping the session takes a
  positive act (the confirmation), asked only for a response that is ready to be sent. From that call on the
  session may be confirmed, and what ends it is the store's `abandon` (step 5), no longer the deadline.
- A refusal is never written while a session opened for its request is live in the store: either the store
  acknowledged the abandon, or the deadline passed first (S1s-1). Since the seventh set there is one exception,
  which the owner accepted as a recorded gap: the confirmed orphan.
- **The confirmed orphan (the seventh set, item 7).** A session the store confirmed (or whose confirmation has no
  known outcome: no answer within the bound, a call that failed, an ambiguous answer), whose request was then
  refused, and whose `abandon` the store did not acknowledge within the bound of step 5. It stays in the store
  until its ordinary expiry or a revocation of its user, or, since Sprint 12.6 (E6), the store's sweep: the
  bundled stores mark a session opened with a delivery deadline until it is read after its confirmation (step 4's
  check, before the head that delivers it, is such a read, so a delivered session is never swept), and their
  expiry sweep deletes one still marked `unusedMs` (30 minutes by default) after that deadline. An orphan refused
  after that read was applied ends at its expiry, as before. Its id was delivered to nobody: the refusal carries no
  cookie, and no log line holds the id or the store's key of it. It is reported once (`luxel.session.orphan` or
  `luxel.identity.session.orphan`, error). In GAPS.
- An open that lands after its undo carries the deadline it was sent with, and meets the tombstone when the
  abandon was acknowledged (S1m-2, S1n-1).
- There is no replacement response for a failed undo (the 503 of §21), so no such response can lose its headers
  (S1s-3).
- It is where GAPS already pointed for an undo whose store call fails ("a store with expiring opens confirmed by a
  second call"). That GAPS line is removed with the fix.
- **The cost, stated plainly:** while a store keeps failing `abandon`, a refused request that had opened a session
  is answered late, by up to the delivery lifetime. That is availability under a failing store, not exposure. It
  goes to GAPS with the fix.
- **The clock.** The memory store and the PostgreSQL store compare the deadline with the clock of the host that
  reads (the PostgreSQL store passes the host's time to its statements), and a delegated backend with its own. The
  wait of step 5 therefore runs to the deadline plus a fixed margin, and the guarantee assumes that the hosts of
  one deployment, and a delegated backend, keep their clocks within that margin. The margin and the assumption go
  to GAPS with the fix.
- **The store contract:** an open that carries its deadline, and `confirm(id)`; both required under gateway-jwt,
  beside `abandon`, the conditional open and the counter. A delegated backend keeps the deadline it is given at
  `open`, stops answering `validate` for that key after it, and clears it on `confirm`. The guarantee is as strong
  as that contract: a store that opens under another id or ignores the deadline cannot serve this mode.
- **What is kept of `ad10108` and what is not.** Kept: the `pending_until` column, `confirm`, the delegate's
  `confirm` operation. Changed: the deadline is chosen by the host and sent with the open (in `ad10108` the store
  adds its own `pendingLifetimeMs`), and a provisional session is returned by `resolve` until its deadline (in
  `ad10108` a pending session is returned only by `resolvePending`, which is dropped). The reason: in `ad10108`
  the confirmation comes before the last check, so a session that was confirmed, then refused, and whose `abandon`
  then failed, stayed live. That is the open point `ad10108` was handed over with. Moving that confirmation after
  the last check does not remove it either: a confirmation that lands in the store while its answer is lost leaves
  the same session. With the confirmation after the delivery, every state that was not delivered ends by itself.
  (The owner's seventh set moved the confirmation back before the first byte, with the last check after it: a
  success head followed by a cut is not a refusal. The state this paragraph describes is the confirmed orphan,
  now bounded, reported and recorded in GAPS. And since round 21 a provisional session is returned only to the
  request that opened it, by a flag of the ordinary `resolve`.)

**M-GATE, the response gate.** Installed for a request when the identity gate starts for it, before the gate's
first store call. The framework's response helpers call it, and it is enforced at `writeHead` for any response that
did not (an error path, a path added later). Before the head leaves, in this order:

1. M-CRED. Unavailable: the response is replaced by the generic 503. No longer valid: by the generic 401, and the
   signed-in session the token was bound to ends (M-END).
2. The session the gate resolved or opened for the request is read in the store once more, then M-CRED again.
   Gone, or another user's: 401. A request that ended its own session (a sign-out) is asked step 1 only.
3. What the ledger holds is confirmed, checked once more (steps 1 and 2 again, after the confirmation: the last
   check) and delivered with the head (M-OPEN step 4), or closed first (step 5). Nothing of the response is written
   before this step has its answer, for any method; after the head is written the gate asks nothing of the store
   (the owner's seventh set, item 1).
4. The identity gate's own refusals pass through step 3 only.

A replaced response carries no session data: no state, ops, view token or navigation, and no app cookie. It keeps
the framework's security headers (M-REPLACE) and, where the request itself ended a session, the clearing cookie.
The output scan (M-SECRET) runs before the head is offered to the gate, so a response refused by the scan is a 500
when it reaches step 3, and never delivers a cookie (S1r-1). A streamed page passes the gate at its head and the
same function once more before the chunk that carries the views' data; after the first byte a failure ends the
document with the view's error state. A request that opened a session is never streamed. (That second pass is the
one read of the store that follows a head. The head it follows is the public shell of a page of a session
delivered earlier; the read delivers and confirms nothing, and without it a revoked session's data would be sent
after a load of any length. It is recorded as the scope of item 1 in "Round 21" and in GAPS, for the owner to
confirm.)

#### The classes

**T (`token`) — only a verified token is a credential.**

- *Invariant.* A request is given an identity only by one token, in one field of the configured header, that
  verifies now: a signature by the key the provider's set holds under the token's `kid`, an allowed asymmetric
  algorithm, `iss`, `aud` and/or `azp`, `exp`, `nbf`, `iat`, a well-formed `sub`, every required claim as an own
  property. Two different subjects never share a binding. Verified claims cannot be changed by the app for a later
  request.
- *Findings.* S1-2, S1-3, S1-4, S1-6, S1b-1, S1b-7, S1f-3, S1o-4.
- *Mechanism.* M-VERIFY. In place.
- *Tests.* `packages/gateway/test/jwt.test.ts` (whole file); `identity-hardening.test.ts` (review B2, B3, M1, M3);
  `tests/security/s13-5-gateway-id.test.mjs` (SEC-GATEWAY-ID 2–6, review M3); `s13-5-gateway-s1o.test.mjs`
  (major 4).

**H (`headers`) — identity headers without a verified token.**

- *Invariant.* A request that carries `X-User-*`, `X-Actor`, a forwarded-user header or a token header other than
  the configured one, and no verified token, gets no session of any kind, opens none, runs no effectful path and
  spends no single-use token. It is logged by family label, never by a name as received or a value.
- *Findings.* S1k-4, S1l-3, S1l-5.
- *Mechanism.* M-UNTRUSTED. In place. With the fix M-OPEN is its only reader on the open side; the static form
  path is the other reader.
- *Tests.* `identity.test.ts` ("untrusted identity headers…", "gate: identity headers without a token…");
  `s13-5-gateway-id` (SEC-GATEWAY-ID 1, headers); `s13-5-gateway-s1k` (blocker 4: gate, host); `s13-5-gateway-s1l`
  (blocker 3: gateway, host; major 5).

**A (`admission`) — what passes the gate, in what order, and what may open.**

- *Invariant.* Every request that reads a session or can have an effect passes the identity gate: pages, a view's
  state, events (a static form's too), sign-out, a surface's manifest. Nothing is verified and nothing is opened
  for a request the host refuses from its route and headers alone. The address pays before verification and before
  an open. Only a compiled page and a compiled view's state open a session. Bounded caches and limiters cost
  constant time at capacity.
- *Findings.* S1-9, S1b-5 (the admission half), S1b-6, S1c-2, S1c-6, S1k-5.
- *Mechanism.* M-PLAN. In place.
- *Tests.* `s13-5-gateway-id` (review M6, S1b major 5 "refuses from their headers alone", S1c blocker 2);
  `identity-hardening.test.ts` (M6, round 2); `jwt.test.ts` (round 3, eviction); `identity.test.ts` ("gate: on the
  sign-out route…", "gate: new sessions per subject are limited"); `s13-5-gateway-undo` (S1 + A8, §15);
  `s13-5-gateway-s1k` (major 5); A8's `s13-5-anon-limit.test.mjs`.

**O (`outage`) — a key set failure fails closed and touches nothing.**

- *Invariant.* From an observed failure of the key set (a failed fetch, no set, a set past its age that cannot be
  refreshed) until a fetch works, every request through the gate answers the generic 503, whether it carries a
  token, a session, both or neither. No session is opened, used, ended, replaced or confirmed. No event runs or
  commits. No response carries a result. This holds when the failure is observed while the request is in flight.
- *Findings.* S1-5, S1b-4, S1c-2, S1c-5, S1d-2, S1e-2, S1f-1, S1f-2, S1h-2, S1j-1, S1s-2.
- *Mechanism.* M-CRED, whose first question is the outage, asked by every decision point (M-OPEN step 3, M-GATE
  step 1, M-COMMIT, M-END). Today per path (`jwks.available()` and `usableNow()` at each point, `OutageAtClose`).
  WIP for S1s-2: `checkBeforeWrite` refuses every write while `sessionsFrozen` answers true.
- *Tests.* `identity.test.ts` ("gate: the key set unreachable…", round 3, "round 3, then round 8", round 5 "a
  fetch that fails while a refusal waits…", rounds 6 and 7); `identity-outage.test.ts` (whole file);
  `identity-hardening.test.ts` (M2); `jwt.test.ts` ("JWKS: unreachable, non-200, invalid or too large…", "JWKS: a
  set older than its age…", round 3 `available()`); `s13-5-gateway-id` (SEC-GATEWAY-ID 8, review M2, S1b major 4,
  S1c blocker 2, S1h blocker); `s13-5-gateway-undo` (S1j blocker, both); `s12-3-logout` (S1 rounds 6 and 9);
  `s13-5-gateway-s1r` (finding 2, the outage case). **To write with the fix:** S1s-2 (a static form without a
  session and without a token, an outage observed while its handler runs: 503 and no result). No test covers it at
  this commit.

**S (`open`) — a session opened for a request: admitted, or gone before the answer.**

- *Invariant.* A session opened for a request can be used by anyone only after the response that delivers its
  cookie was written, following a check that passed. In every other outcome no session of that open is live in the
  store when the response is written, and the response carries no cookie of it. The outcomes include: a late
  refusal of any kind (an expired token, a failed key set, a retired key, a revocation, another response such as a
  429, a 403, a 404 or a 500, a credential echoed in the output); a throw or a rejection of any call; an open whose
  answer is lost; an open that lands after its undo; a store that answers under another id or drops the binding; a
  client that left; an undo whose own store call fails. No two store calls are made without a credential check
  between them. An open replaces no session: a visitor's session is left as it is.
- *Findings.* S1-10, S1d-1, S1e-1, S1f-2, S1g-1, S1h-1, S1h-2, S1i-1, S1i-2, S1j-3, S1k-2, S1l-1, S1l-6, S1m-2,
  S1n-1, S1o-2, S1p-1, S1p-2, S1p-3, S1q-6, S1r-1, S1s-1.
- *Mechanism.* M-OPEN, delivered or closed by M-GATE. **Target.** Today: the two paths and `holdOpen` (§13, §16–§23).
  WIP for S1s-1: pending opens confirmed before the last check, the undo retried three times.
- *Tests (existing).* `identity.test.ts` ("a store that drops the binding…", rounds 4 to 9); `s13-5-gateway-undo`
  (S1j major, both; owner boundary, all three); `s13-5-gateway-s1k` (blocker 2: gate, gateway); `s13-5-gateway-s1l`
  (blocker 1, both; major 6); `s13-5-gateway-s1m` (blocker 2: gate, visitor, PostgreSQL statements);
  `s13-5-gateway-s1n` (blocker 1: memory, delegated, PostgreSQL statements); `s13-5-gateway-s1o` (blocker 2:
  gateway, host); `s13-5-gateway-s1p` (blockers 1, 2, 3); `s13-5-gateway-s1q` (finding 6: visitor, host);
  `s13-5-gateway-s1r` (finding 1: gateway, host); `s12-3-logout` (S1 round 9); real PostgreSQL:
  `tests/sessions/pg-identity-key.test.mjs` (review M7, S1m), NOT RUN in this environment.
- ***To write with the fix:*** an undo whose store call keeps failing (the refusal is written only after the
  deadline, and the id does not resolve then); a confirmation that fails (the session ends at its deadline); an
  open that lands after an undo that was not acknowledged (it ends at its deadline); a throw between the open and
  the response (closed before the 500); the store contract on the three stores (memory, delegated, PostgreSQL
  statements; real PostgreSQL in `tests/sessions`, which this environment cannot run). Branch-only assertions that
  describe the replaced mechanism are adapted in a commit titled "Changes to security tests:", with the reason for
  each. Known now: the 503 of a failed undo (`s13-5-gateway-s1p`, blocker 1) and the gate that fails when its undo
  fails (`s13-5-gateway-undo`, S1j major). The full list is known only once the suites run.

**R (`revocation`) — a revocation that races an open is effective.**

- *Invariant.* Once `revokeUser(u)` has returned, no session of `u` is live that was opened by a request whose open
  began before the revocation ended, whatever the interleaving (the revocation entirely before the insert, between
  its own statements, after it). The counters and tombstones this takes are bounded.
- *Findings.* S1k-1, S1l-2, S1m-4.
- *Mechanism.* M-EPOCH. In place. M-OPEN is its only caller.
- *Tests.* `s13-5-gateway-s1k` (blocker 1, and the start-up refusal of a store without a counter);
  `packages/gateway/test/s1k-stores.test.ts`, `s1l-stores.test.ts`; `s13-5-gateway-s1l` (blocker 2, PostgreSQL
  statements over a fake pool); `s13-5-gateway-s1m` (major 4: memory, PostgreSQL statements); `s13-5-gateway-undo`
  (owner boundary, the case "the user is revoked while the session is opened"); real PostgreSQL:
  `pg-identity-key.test.mjs` (S1l, S1m), NOT RUN in this environment.

**E (`event-commit`) — an event commits only while its credential and its session hold.**

- *Invariant.* An event's effects (the business writes and the stored answer) are committed only if, as the last
  statement before COMMIT and inside the event's own transaction, the request's token is valid against the key set
  held now, no outage is observed, and the store holds the session for the same user (its row locked when the
  session store shares the event database). Otherwise the transaction rolls back, nothing is stored under the
  event id, and the event is refused. A replay gives a stored answer back only after the same check. A sign-in
  asked for under gateway-jwt fails inside the transaction. No session is closed from inside the transaction. A
  declaration is never taken as proof: an adapter or an event store that cannot give this is refused at start, and
  the gateway's 500 for a declaring adapter that never asked is not claimed to protect a commit.
- *Findings.* S1-1, S1b-2, S1c-1, S1d-2, S1d-3, S1d-4, S1e-1, S1g-3, S1h-3, S1i-4, S1j-2, S1o-3, S1p-4, S1q-3,
  S1q-4, S1q-5, S1r-3.
- *Mechanism.* M-COMMIT. In place. With the fix its check is M-CRED plus the store read in the transaction: the
  same rule as everywhere else, in one function.
- *Residual, inside the boundary.* With a session store that does not share the event database, the COMMIT itself
  is one store call after the check (GAPS). A static form refused after its single-use token was claimed loses that
  token and fails closed (S1i-4, S1j-2; GAPS).
- *Tests.* `packages/server/test/server.test.ts` (S1 rounds 2, 4, 7, 8; S1q ADR-067, both; S1q finding 5; S1r
  ADR-067); `identity.test.ts` (round 2 re-check; round 4 `live`); `s13-5-gateway-id` (review B1, both);
  `s13-5-gateway-s1o` (blocker 3: gateway, host); `s13-5-gateway-s1p` (blocker 4); `s13-5-gateway-s1q` (finding 4);
  `s13-5-gateway-s1r` (finding 3); `s13-5-gateway-undo` (S1j major, the static form); `s13-5-gateway-late` (the
  static form keeps its token); real PostgreSQL: `pg-identity-key.test.mjs` (S1p; S1q, all three), NOT RUN in this
  environment.

**W (`write`) — one check before every response; a refusal is only a refusal.**

- *Invariant.* Under gateway-jwt no response of a request that passed the gate leaves unless, after the last await
  before its head: no outage is observed (else 503); the token the request carried still holds (else 401); and the
  session whose data the response carries is still in the store for the same user (else 401). This holds for every
  path that writes, the ones that exist and the ones added later. A refusal carries no state, ops, view token,
  navigation or app cookie. A streamed page is checked before its head and before its data.
- *Findings.* S1d-1, S1o-2, S1p-2, S1p-3, S1p-5, S1q-1, S1q-2, S1r-2, S1s-2.
- *Mechanism.* M-GATE. **Target.** Today `checkBeforeWrite`, called by each path (§21–§23).
- *Tests (existing).* `s13-5-gateway-s1p` (major 5; blocker 3; the three host tests: an existing session on a
  buffered page and a state, on a streamed page, and blocker 2); `s13-5-gateway-s1q` (findings 1 and 2);
  `s13-5-gateway-s1r` (finding 2); `s13-5-gateway-s1o` (blocker 2).
- ***To write with the fix:*** a response written by a path that calls no check (a handler's error path) is gated
  all the same; S1s-2 (with class O).

**X (`end`) — a session ends only as the criterion says.**

- *Invariant.* A signed-in session ends when a request arrives for it with no token, with a token that does not
  verify or has expired, or with another subject's token; and when its user signs out with a credential that holds
  immediately before the end. It never ends during an outage, and never from inside an event's transaction. A
  token that stops holding while a request is in flight ends the session it was bound to, and the 401 is written
  after that end. When the end itself fails, the request gets an error with no data and no cookie.
- *Findings.* S1e-2, S1e-3, S1f-1, S1h-4, S1i-3, S1q-4.
- *Mechanism.* M-END. In place in `identity.ts`. Target in `gateway.ts`: the two sign-out branches and an event's
  `endSession` ask M-CRED through one helper, right before the end.
- *Tests.* `identity.test.ts` ("gate: no token closes…", "gate: an invalid or expired token…", round 5, all three);
  `s13-5-gateway-id` (control "no token closes…", SEC-GATEWAY-ID 7, sign-out); `s12-3-logout` (S1 rounds 6 and 8);
  `s13-5-gateway-late` (round 9, an event that ends its session); `s13-5-gateway-s1q` (finding 4); real PostgreSQL:
  `pg-identity-key.test.mjs` (S1q finding 4), NOT RUN in this environment.

**L (`leak`) — the token never leaves the server.**

- *Invariant.* No token, token segment, claim value, subject or session id is written to a log line, by the
  framework or through an error a handler reports. The request's token never reaches a page, a streamed page, a
  state, an event answer, a stored event result (so a replay cannot give it back to a renewed token), a cookie, a
  `Location` or any app-supplied header. Only a token that verified is treated as a credential, so a client cannot
  name a response's own text as its secret. Without `identity.mode` nothing of this changes an app.
- *Findings.* S1-7, S1b-5 (the logging half), S1c-3, S1e-4, S1k-3, S1l-4, S1m-1, S1n-2, S1n-3, S1o-1.
- *Mechanism.* M-SECRET. In place.
- *Residual.* A token that a handler encodes or splits across streamed pieces is not caught (GAPS). A handler's own
  `console.log` is the app's.
- *Tests.* `identity-hardening.test.ts` (M4; round 3, the logged path); `s1l-log-fields.test.ts`;
  `identity-pilot.test.ts` (a serialized session never carries the token); `s13-5-gateway-id` (review M4, S1b
  major 5 "a throwing session store…", S1c blocker 3, S1e major, SEC-GATEWAY-ID 9); `s13-5-gateway-s1k` (blocker 3:
  gateway, logger, host);
  `s13-5-gateway-s1l` (blocker 4); `s13-5-gateway-s1m` (blocker 1); `s13-5-gateway-s1n` (blocker 2: `sendDynamic`,
  gateway); `s13-5-gateway-s1o` (blocker 1, both); `server.test.ts` (S1m, both; S1n); `tests/identity/*.test.mjs`
  (no access token in any log line).

**P (`policy`) — no response loses the framework's security headers.**

- *Invariant.* Every response the framework writes in place of another (a body refused by the output scan, a
  refusal by the response gate) carries the Content-Security-Policy with its hashes, Trusted Types, framing,
  referrer and transport headers of the response it replaces. Nothing a client sends can make one be dropped.
- *Findings.* S1m-3, S1o-1, S1s-3.
- *Mechanism.* M-REPLACE. In place for the output scan. WIP for S1s-3 (the 503 of a failed undo keeps them). Target:
  one function for the scan's refusal and the gate's, and no 503 of a failed undo.
- *Tests.* `s13-5-gateway-s1m` (major 3); `s13-5-gateway-s1n` (blocker 2, "the other headers are kept");
  `s13-5-gateway-s1o` (blocker 1, both). **To write with the fix:** a response replaced by the gate (401, 503)
  keeps the page's security headers. No test covers S1s-3 at this commit.

**C (`config`) — no secret in the build; an invalid configuration does not start.**

- *Invariant.* `luxel build` writes only the known identity fields, each of its known kind, as fresh plain copies.
  No URL-shaped value carries credentials, a query or a fragment. An unknown field, a `null`, a nested object or a
  value with its own `toJSON` is refused before anything is written. luxel-host refuses the same at start. No
  message repeats a value.
- *Findings.* S1-8, S1b-3, S1c-4, S1f-4, S1g-2, S1i-5.
- *Mechanism.* M-CONFIG. In place.
- *Tests.* `packages/compiler/test/identity-config.test.ts` (whole file); `identity.test.ts` (config, both; round
  6 null; round 7; round 9); `identity-hardening.test.ts` (M5, host side); `identity-pilot.test.ts` (config, both);
  `s13-5-gateway-id` (config).

**V (`evidence`) — what a result claims, and how the branch reaches `main`.** Not an invariant of the code.

- *Rules.*
  1. A test of a refusal measures the effect before and after the refused request (sessions of every kind, the
     backend's records, the response), and has a control.
  2. A result names what ran and where. The PostgreSQL cases run in the coordinator's container and are reported
     with their revision; here they are NOT RUN. The Keycloak and Envoy runs cover what their file headers say;
     Envoy Gateway's control plane, oauth2-proxy, Cloudflare Access, a browser's cookie handling and TLS termination
     are outside them (GAPS). H-MODULE-BUDGETS v8 is reported against the published 0.1.0-beta.2 files.
  3. No assertion that exists on `main` is changed. At `ad10108`,
     `git diff origin/main...HEAD --numstat -- tests 'packages/*/test'` shows no removed line (against the merge
     base, `11932a0`). A branch-only assertion is adapted only in a commit titled "Changes to security tests:",
     with its reason.
  4. **The merge plan (S1s-4).** Six early commits adapted branch-only assertions outside marked commits (§19, §20).
     They stay in this branch's history, which is never rewritten, and this branch's history never reaches `main`.
     The plan, recorded here as the coordinator gave it: S1 reaches `main` as two NEW commits on a fresh branch
     from `main`: first the code and the documents, with the tests under `packages/*/test`, `tests/sessions` and
     `tests/identity` (they go with the code: the owner's fifth set, decision 4); then every change under
     `tests/security/`, and only those, in one commit titled "Changes to security tests:", with the reasons.
     Against `main` every S1 assertion is a new one. The coordinator makes those two commits; nothing is merged
     or pushed from this branch.
- *Findings.* S1-11, S1-12, S1-13, S1b-8, S1c-7, S1c-8, S1d-5, S1e-5, S1g-4, S1i-6, S1j-4, S1l-7, S1m-5, S1n-4,
  S1n-5, S1o-5, S1o-6, S1p-6, S1q-7, S1q-8, S1r-4, S1s-4, S1s-5.

#### Round 19 (S1s), finding by finding

1. **S1s-1 (blocker, class S).** `ad10108` (WIP, NOT TESTED): an open is pending and never resolved until
   `confirm`; an undo is retried three times. Its open point: the confirmation comes before the last check, so a
   session that was confirmed, then refused by that check, and whose `abandon` then failed four times, stays live
   (the answer is 503 and the id never left the server). The target removes the case instead of deciding it: the
   confirmation follows the delivered response (M-OPEN step 4), and an undo that is not acknowledged waits for the
   deadline (step 5).
2. **S1s-2 (blocker, classes O and W).** `ad10108` (WIP, NOT TESTED): `checkBeforeWrite` refuses every write while
   the key set is unusable, with or without a session or a token. Target: M-GATE step 1.
3. **S1s-3 (major, class P).** `ad10108` (WIP, NOT TESTED): the 503 of a failed undo keeps the framework's security
   headers. Target: that response no longer exists.
4. **S1s-4 (major, class V).** The merge plan above.
5. **S1s-5 (minor, class V).** PostgreSQL at the reviewed head is the container's run. NOT RUN in this environment.

#### Every finding, by class

| Round | Findings, in the order of the review output |
|---|---|
| S1 | 1 E · 2 T · 3 T · 4 T · 5 O · 6 T · 7 L · 8 C · 9 A · 10 S · 11 V · 12 V · 13 V |
| S1b | 1 T · 2 E · 3 C · 4 O · 5 A, L · 6 A · 7 T · 8 V |
| S1c | 1 E · 2 A, O · 3 L · 4 C · 5 O · 6 A · 7 V · 8 V |
| S1d | 1 S, W · 2 O, E · 3 E · 4 E · 5 V |
| S1e | 1 S, E · 2 O, X · 3 X · 4 L · 5 V |
| S1f | 1 X, O · 2 S, O · 3 T · 4 C |
| S1g | 1 S · 2 C · 3 E · 4 V |
| S1h | 1 S · 2 O, S · 3 E · 4 X |
| S1i | 1 S · 2 S · 3 X · 4 E · 5 C · 6 V |
| S1j | 1 O · 2 E · 3 S · 4 V |
| S1k | 1 R · 2 S · 3 L · 4 H · 5 A |
| S1l | 1 S · 2 R · 3 H · 4 L · 5 H · 6 S · 7 V |
| S1m | 1 L · 2 S · 3 P · 4 R · 5 V |
| S1n | 1 S · 2 L · 3 L · 4 V · 5 V |
| S1o | 1 P, L · 2 S, W · 3 E · 4 T · 5 V · 6 V |
| S1p | 1 S · 2 S, W · 3 S, W · 4 E · 5 W · 6 V |
| S1q | 1 W · 2 W · 3 E · 4 E, X · 5 E · 6 S · 7 V · 8 V |
| S1r | 1 S · 2 W · 3 E · 4 V |
| S1s | 1 S · 2 O, W · 3 P · 4 V · 5 V |
| S1t | 1 S, O · 2 C · 3 P · 4 S, O · 5 V · 6 V · 7 S, O · 8 V |
| S1u | 1 S, W · 2 S · 3 S · 4 C · 5 S, W · 6 X · 7 V · 8 V · 9 S · 10 V · 11 V · 12 V · 13 S, W · 14 S · 15 S |

#### The fix as built (the owner's fifth set, 2026-12-04)

*Superseded in part.* This subsection records the fix of that round: the head with the cookie written before the
store's confirmation, `deliver()`, the 2 s wait. The owner's seventh set replaced that order (§13); what the code
does now is in "Round 21 (S1u) and the owner's seventh set". Everything here that is not about that order stands.

The owner's fifth set ordered the structural fix from this list, and decided its open questions: the target
design of this section (not the confirm-before-check of `ad10108`), because every undelivered state then ends by
itself; the liveness cost and the clock assumption accepted and recorded; branch-only assertion adaptations only
in commits titled "Changes to security tests:"; the merge plan as amended above. What follows states what the
code does at the commit that adds this subsection. Results are in the round's report, not here.

**M-CRED (`identity.ts`, `jwt.ts`).** `jwks.heldKey(kid, alg)` is the synchronous key lookup. `judge(credential)`
is the one check: unusable key set → `unavailable`; a token past `exp` plus the skew, or whose very key the set no
longer holds under its `kid` → `invalid`; otherwise `holds`. The gate records what it verified for each request it
lets through (a token with its key and subject, or "no token"); `stillHolds`, `frozen()`, `live()` and the new
`credential(req)` are views of `judge`. `live()` asks it before the store read and again after the store's answer
with nothing awaited after it; a caller that arrives without the gate's record first verifies the token against the
key set held now (no fetch) and records it. The gateway takes it as `credentialNow` and asks it before the store
read, after it, and once more in the turn of the write.

**M-OPEN (`session-open.ts`, new).** `createSessionOpener().run(hooks, section, register)` is the one open path:
the gate's open (`identity.ts`) and a visitor's (`gateway.ts`, `openVisitor`) both go through it. The id and the
deadline are chosen first and given to the request's ledger (`register`) before the store is called. The store
opens the session provisional (`OpenOptions.pendingUntil`). An outcome that is not `ok`, a throw or a rejection
closes the open before the outcome goes on: `abandon`, retried with a back-off, until the store acknowledges it or
the deadline plus the clock margin has passed by the host's clock (a call that never answers does not extend the
wait). `deliver()` is the only way to keep the session: the store's `confirm`, called by the response gate right
after the head with the cookie is written (the first call in the turn of the gate's last credential check),
retried three times, and only while the request's credential still holds (no two store calls without a check
between them; nothing is confirmed during an outage); a confirmation that fails leaves the session to its
deadline. There is no 503 for a failed undo any more. (Round 20: a delivered session is not final. `end()` undoes
an open in any state; see the last subsection.)

- **Defaults:** the delivery lifetime is 30 s (`DEFAULT_DELIVERY_LIFETIME_MS`; `LUXEL_OPEN_DELIVERY_MS`, 100 ms to
  300 s) and the clock margin 5 s (`DEFAULT_CLOCK_MARGIN_MS`; `LUXEL_OPEN_CLOCK_MARGIN_MS`, 0 to 60 s). 30 s and
  not the 60 s of `ad10108`: the lifetime bounds how late a refusal can be under a failing store, and a page that
  opens a session is buffered, so its load must fit in it; a load that outlasts it gets the generic refusal and
  the request can be sent again.
- **The store contract, strict.** Under gateway-jwt `createGatewayIdentity` refuses a store without `confirm`
  (as it refuses one without the revocation counter or `abandon`), and luxel-host reports that as a start error.
  The gateway refuses to open a visitor session under the identity hooks without `confirmSession`. The more
  conservative of the two options: a store that cannot confirm would leave either sessions that never end by
  themselves or a second, weaker mode. `resolvePending` and `validate({ pending })` of `ad10108` are gone: a
  provisional session is an ordinary session until its deadline (the client's next request may reach another node
  before the confirmation lands).
- **Stores.** Memory: a provisional row is not written to the development file until confirmed. Delegated: the
  deadline is sent with `open`, the host refuses a provisional session past its deadline whatever the backend
  answers, `confirm` is the backend's operation (`{ confirmed: true }`). PostgreSQL: `pending_until`, one `LIVE`
  predicate for `resolve`, `resolveLocked` and `confirm`; `abandon` clears `pending_until` so that the purge of
  expired provisional rows cannot remove a tombstone early.
- **The liveness cost (accepted).** While a store keeps failing `abandon`, a refused request that had opened a
  session is answered late by up to the lifetime plus the margin (35 s by default). Availability under a failing
  store, not exposure. In GAPS.
- **The clock assumption (accepted).** The deadline is chosen by the opening host and judged by the reader (the
  reading host's clock for the memory and PostgreSQL stores, the backend's for a delegated one). The guarantee
  assumes those clocks agree within the margin relied on: 5 s by default. In GAPS.

**M-GATE (`gateway.ts`, `guard`).** For a request under gateway identity the response's `writeHead`, `write` and
`end` are held from the start of the request (luxel-host: before the identity gate's first store call; the
gateway's own routes: at `handle`, for the requests that passed the host's gate). The first write runs the one
decision, `decide`: M-CRED; the store read for the session the request acts with (`carry`), or for none when it
ended its own session; M-CRED again. Passed: with an open on the ledger and a status below 400, M-CRED is asked
once more, the cookie is added to that head, the head is written alone (flushed), `deliver()` follows in the same
turn, and the rest of the response is written when the confirmation has answered (or after 2 s, `DELIVERY_WAIT_MS`,
whichever comes first) and the one decision has passed once more, in the turn of its answer (a refusal there
cannot be a status any more: the session is ended first, since round 20, and then the response ends without its
body); any other response first closes the open
(awaited), loses what it carried of that session (the `X-Luxel-CSRF` header) and asks the credential again, and
when its status is below 400 it is replaced by the 401 all the same (a success written after the session of its
request was closed has no session to stand on). Refused: the open is closed first, then the response is replaced
(M-REPLACE: the security headers of the replaced head are kept, and a clearing cookie the framework had set;
everything else is dropped) by the refusal of the request's kind (a page's plain text, an API error). The
framework's own identity refusals are marked and pass the closing step only. Nothing more is taken from a handler
whose response was replaced or whose client left.

- **Every status is gated, errors too.** A 4xx or 5xx of a request whose session is gone is replaced by the
  identity refusal like any other response (an error can quote what a handler computed). One visible change: an
  event whose adapter ignored a false answer of its session check got a 500; when the session is still gone at
  the write, the client now gets the 401 (the 500 remains when the session is back).
- **The head leaves before the confirmation, the rest after it.** A client that has read the whole response finds
  no store call of that request still to come: a confirmation cannot land during a later request's outage (class O:
  nothing is confirmed during one), and a host that stops between the head and the confirmation leaves a session
  that ends by itself. Because the confirmation is awaited, the body is not covered by the head's check: `decide`
  runs again after it and the body leaves in the turn of that answer, like every other write; when it refuses, the
  session is ended in the store (round 20: awaited until the store acknowledges it) and then the response is cut
  after its head (no data; logged as `luxel.session.check`). The cost: the first response of a
  session (the one that carries its cookie) is sent in two writes, and its body waits for two store calls (the
  confirmation and one read), at most 2 s for the first under a store that does not answer. Not measured.
- **`flushHeaders` is held too.** It sends a head without `writeHead`; it is the fourth held method.
- **An open that outlived its deadline.** A response refused because its provisional session ended at the deadline
  (a load longer than the delivery lifetime) is the generic 503 with `Retry-After`, not a 401: the request can be
  sent again.
- **The identity gate's own failure.** When a store call of the gate itself fails (an end, an open), luxel-host's
  500 is written past the gate's check, like its other refusals, after any open was closed. Otherwise the check
  would answer for the credential (a 401 for an end that did not happen).
- **Streamed pages.** The head is written, then `headPassed(req)` is awaited before anything is loaded or written;
  the data chunk asks `decide` again (`checkBeforeWrite`). A request that opened a session is never streamed.
- **Call sites removed.** `delivered` (9 sites) in `host.ts`, `checkBeforeWrite`/`admit`/`writable` (7 sites) in
  `gateway.ts`. Kept as early refusals only (they save work; the gate does not depend on them): `held()` after
  awaited calls of a request that holds an open, the two checks around a static form's token claim, and
  `mayEnd` (M-END) right before each of the three `endSession` sites.

**M-END with M-EPOCH (`gateway.ts`, `mayEnd`, `decide`; option `revocationMark`).** A request that ends its own
session (the sign-out route, an event that signs out) reads its user's revocation counter right before the end
and once more before its answer. A counter that moved means the user was revoked while the session was being
ended: the answer is the identity refusal with the clearing cookie and nothing the handler produced (no ops, no
navigation). luxel-host wires `revocationMark` to the session store's `revocationEpoch`, which gateway-jwt already
requires. Before this the gate could not see that revocation: the session it would have read was gone either way.

**M-SECRET, the logging half (`support.ts`, `addLogIdentity`).** A request's log context now also holds what
identifies its user or session without being a credential: every string value of the claims the gate verified
(the subject, an email, a name, roles, groups; not `iss`, `aud`, `azp`, `typ`, which are configuration), the user
id and display name the app's `identityPrincipal` made of them, the user id of the session the request acts with,
the id of the session the request presents and of any session opened for it. They are replaced by `[redacted]` in the
string fields of every log line of that request (the gateway's logger and luxel-host's), so an error a handler
or the app's mapping reports cannot carry them into the log. A value of 8 characters or more is replaced wherever
it appears; a shorter one (a given name, a role) only as a whole word; one under 3 characters is left; at most 256
values a request. They are not response secrets: a page may show the user's own name.

**Allowlist logging (S1-A, owner decisions (a) and (1) of 2026-12-05,
`docs/sprints/13.5-owner-decisions-2026-12-05-redaction-scope.md`)** replaces the log scrub (M-SECRET's
first sink and the class L text above), which is removed: six review rounds found a new bypass each time. Every framework sink (the gateway's logger, an app's logger given
to it, `jsonLogger`, luxel-host, the access log, the dev session files, the sweeper) writes through `safeRecord`
(`log.ts`): an event of `LOG_EVENTS` and the fields of a fixed allowlist, each value of its kind (numbers, booleans,
framework enums, `LUXEL-X000` codes or `uncoded`, the matched route template or `unmatched`, a method, a random
request id or error reference). Keys are the allowlist's, never a caller's; anything else is dropped and counted.
Timing span names are a closed list. Each request has a scope (`withRequest`) that protects, before routing, its
cookie and bearer values, then every session id it resolves, opens, rotates or closes, with its store key: an error
envelope that holds one, raw or JSON-escaped, is replaced by the generic 500. Known gap (alpha.1): other text an app
or adapter puts in its own refusal reaches the client as written. Tests: `log-allowlist.test.ts`,
`tests/security/s13-5-gateway-s1a-logsafe-sweep.test.mjs`.

**M-CONFIG (`load.ts`, `build.ts`).** The loader's plain-data copy refuses, by name, a list that has a field of
its own (a `toJSON`, a named property, a symbol): it used to copy the items and drop the field without a word, so
an `audience` list with its own `toJSON` was accepted as the list it showed. The identity check on the copy
(`isPlainList`) asks the same. (Round 20: the build also runs the host's own rules on `identity`; see the last
subsection.)

**Status of the twelve mechanisms after the fix:** M-VERIFY, M-PLAN, M-UNTRUSTED, M-COMMIT: in place, unchanged.
M-CRED, M-OPEN, M-GATE: built as above. M-END: the three gateway sites ask through `mayEnd`, now with M-EPOCH.
M-SECRET and M-CONFIG: extended as above. M-REPLACE: two functions remain, each with one job: the output scan's 500 in `sendDynamic` (`support.ts`)
and the gate's `replace` (`gateway.ts`); both keep the same header set (`SECURITY_HEADERS`), and the 503 of a
failed undo no longer exists. (Round 20: the gate's `replace` also writes the fixed 500 of the gate's own failure.)

**The adversarial tests (the owner's fifth set).** `tests/security/adv-s1-<class>.test.mjs`, twelve files (99
tests) written by a separate author from the findings and this section's invariants, without sight of the fix, and
committed unchanged each time they were received. They forced five of the points above: the head before the
confirmation and the rest after it, the session headers taken off another response, the gate's own failure
written past the check, M-END with M-EPOCH, and the two extensions (M-SECRET's log identity, M-CONFIG's lists).
Their history:

- `71f273b`, as first received. Their stub backend answered an unknown operation with `200 {}`, so they did not
  verify `confirm`. One test did not pass with the fix (98 of 99): in `adv-s1-write`, the streamed page with a
  fault injected in the load applied its "outage" and "key retired" faults to the key set of one host while the
  request under test went to another host with its own key set. It was reported with that reason, left as received,
  not changed and not skipped.
- `af01f9f`, corrected by their author (the fault armed on the host that is requested; two lint errors; a token
  case that now really signs the value it names). All 99 pass at that commit.
- `0d2c6ec`, revised by their author after round 20's two findings about them (S1t-5, S1t-8): the shared stub
  models the provisional session (the open keeps `pendingUntil`; `confirm` answers `{ confirmed: true }` only for
  a live row; `abandon` and `revoke` mark the row ended; an unknown operation answers 404), and the tests of a
  permanently failing undo and of the open assert that no usable row exists when the refusal's head arrives and no
  live row after `pendingUntil`. These were the first runs of the provisional path against a stub that models it:
  all 99 pass on the code of `af01f9f` and all 99 pass with round 20's fix (`40a8644`). The delegate's protocol
  and the stub's agree: `confirm` is sent `{ key }` and answered `{ confirmed: true }`; `abandon` is sent
  `{ key, until }`.

**Tests.** `packages/gateway/test/session-open.test.ts` (the open path and the three stores' contract),
`packages/gateway/test/log-allowlist.test.ts` (class L), `packages/compiler/test/build-time-traps.test.ts` ("a list
holds its items and nothing else"),
`tests/security/s13-5-gateway-s24.test.mjs` (M-OPEN, M-GATE, M-CRED and M-END on the built gateway; S1s-1, S1s-2,
the header rule of S1s-3, the delivery order, the session headers, the sign-out revoked meanwhile),
`tests/sessions/pg-identity-key.test.mjs` "S24" (the provisional open on PostgreSQL: NOT RUN
in the environment that wrote it). The branch-only tests that described the replaced mechanism (a store wrapper
without `confirm`, a gateway without `confirmSession`, the 503 of a failed undo, fake PostgreSQL pools that match
statement text) are adapted in commits titled "Changes to security tests:", each with its reason.

#### Round 20 (S1t): the gate's invariant and its one exit

*Superseded in part.* The one exit (`finish`) stands. Replaced by the owner's seventh set (§13, "Round 21"): the
head no longer leaves before the confirmation, so no response is cut after its head; `end` is bounded in every
state (no wait without a time bound); a response that does not complete after its head does not end its session
(no store call after the head).

Blind review S1t read the fix at `af01f9f` in three parts (the whole diff exceeded the reviewer's input limit; the
same header and criterion for each part). Verdict: BLOCK. Eight findings, five distinct:

1. **S1t-1, S1t-4, S1t-7 (blocker, classes S and O; one finding, reported by each part).** The head with the
   cookie leaves before the store's confirmation. The confirmation succeeds (PostgreSQL: `pending_until` cleared)
   while a concurrent key set refresh fails. The check after the confirmation refuses, and the gate only cut the
   response: `deliver()` had marked the open delivered, and `close()` does nothing to a delivered open. After the
   outage the cookie, with a token that was still valid, reused the session. That is two of the owner's blockers at
   once: a session usable after the refusal, and an undo that a path can skip.
2. **S1t-2 (blocker, class C).** `luxel build` accepted any text of up to 2,048 characters in
   `identity.algorithms` and copied it into `luxel.config.json`; luxel-host's allowlist refused it only at start,
   after the artifact existed. The review's example was `algorithms: ['RS256', process.env.OIDC_CLIENT_SECRET]`.
   That exact line did not build: a read of the environment while `luxel.config.ts` is evaluated is refused by the
   build-time traps (`LUXEL-E054`, Sprint 12.3; `identity-config.test.ts` keeps the case). The finding stands all
   the same: the traps are a guard against mistakes, not a sandbox, and the same value reaching the config another
   way (a literal, a constant of another module, a file read through Node's modules) was written.
3. **S1t-3 (major, class P).** The gate's fallback for its own failure (a throw during the decision, for example a
   credential hook that throws) removed the staged headers and answered 500 with the API headers only: without the
   Content Security Policy and Trusted Types of the response it replaced, which every other replacement keeps.
4. **S1t-5, S1t-8 (major, class V).** Two points about the adversarial tests' stub backend (it did not model
   `pendingUntil` or `confirm`). They went to the tests' author; the revised files are `0d2c6ec`.
5. **S1t-6 (minor, class V).** The API reference example uses placeholder names, and the real-Envoy test ran with
   `audience` and `authorizedParty` and a key set on the loopback address: nothing ran the pilot's shape
   (`authorizedParty` only, an in-cluster http key set address).

**Why the class was open.** M-OPEN made every UNDELIVERED state end by itself, and the fix treated "delivered" as
final. But the head leaves before the confirmation and the last check comes after it, so there is a state that is
delivered, possibly confirmed, and then refused. Nothing owned that state. The cut of the response was one branch
among several ways out of the gate, each of which did its own cleanup.

**The invariant.** No exit from the response gate leaves a session that was opened for the request live, unless
the response that delivers that session is sent whole.

**The mechanism: one finalizer (`gateway.ts`, `guard`: `pass` and `finish`).** The gate's decision (`pass`) no
longer writes, replaces or cuts anything; apart from the head of a delivery it only answers how the gate is left:
*send* (and whether this response keeps the session opened for its request), *refuse* (401 or 503), *fail* (the
gate itself failed: any throw in the decision) or *gone* (the client left). Every one of them, exceptions included,
goes to `finish`, the gate's one exit:

1. An exit that does not keep the session ENDS it first, in whatever state it is (`SessionOpen.end`, below),
   awaited. A response that would keep its session and fails the synchronous credential check of the write
   (M-CRED) goes round once more as a refusal, so it is ended too; so is one whose client has left by then.
2. Only then is anything written: the held response released (in the turn of that last check), the refusal or the
   fixed 500 put in its place (M-REPLACE), or, when a head has already left, the connection cut without the body.
3. A failure inside the exit itself (a refusal writer or a credential hook that throws) runs the exit once more as
   a failure of the gate; if that fails too, the session is ended and the connection destroyed.

A response that kept its session and then does not complete (its client leaves during the confirmation or in the
middle of the body, its connection fails) ends the session as well: the response's `close` event without
`writableFinished` (`watchResponse`). In luxel-host this is always a buffered response: a request that opened a
session is never streamed (§21, S1p).

**`SessionOpen.end(reason)` (`session-open.ts`).** The undo in any state. Held: what `close` did (the store's
`abandon`, retried until acknowledged or until the deadline plus the margin). Delivered: the store's `abandon`,
retried with a back-off until the store ACKNOWLEDGES it. No deadline ends that wait, because a confirmed session
has none; the one exception is a confirmation the store ANSWERED with "not confirmed", which leaves the session
provisional, so its deadline plus the margin ends the wait as for a held one. A confirmation that failed without
an answer may have been applied, and is treated as applied. A call that does not answer within 10 s does not stop
the retries (the next one starts; the first still counts if it answers). No confirmation is sent once `end` was
called, and `deliver()` never rejects (a check that throws counts as a credential that does not hold). `close()`
keeps its meaning: it does nothing to a delivered open, so the paths that call it (an early refusal) cannot end a
session whose response is on its way; only the gate (its decision, for a response that is not the delivery, and
its finalizer) and the incomplete-response listener call `end`.

- **The stores.** `abandon` ends a confirmed session in all three: the memory store, a delegated backend (the
  contract of `abandon` since §18: delete if present, tombstone the key) and PostgreSQL (one statement: the row,
  whatever it was, becomes a tombstone with `pending_until` cleared). No store or delegate contract changed.
- **During an outage.** The end of a session the request itself opened is not an identity judgement: it is the
  undo of this request's own open, as the undo of a held open already was during an outage. No other session is
  touched during one.
- **What the client sees.** The head had left: status 200, the session cookie, no body, a closed connection. The
  client may therefore hold the cookie of an ended session. Its next request with a valid token is given a new
  session (the gate finds none under that cookie); without a token it is a visitor with an unknown cookie. Logged
  as `luxel.session.check` (warn) with that statement.
- **The cost (accepted with the design, recorded in GAPS).** While the store keeps refusing `abandon`, the cut
  response stays open and uncut: the client waits with the head, and the session may still be live in the store,
  for as long as the store refuses. The alternative, cutting first, is exactly the finding. The undo's timers do
  not keep a stopping host alive: a host that stops while it retries leaves a confirmed session that the undo did
  not reach, until its ordinary expiry or a revocation. Logged as `luxel.session.undo` or
  `luxel.identity.session.undo` (error) on the first failed try and then every twentieth; the retries back off to
  one call a second for each such response.
- **The check after the confirmation stays.** It is what makes a body leave in the turn of a check. Dropping it
  would remove the refused-after-delivery state at the price of a body sent on the head's check alone.

**M-REPLACE for the gate's own failure.** `replace(401 | 503 | 500)`: the fixed 500 of a failed gate goes through
the same function as the identity refusals, so it keeps the security headers of the response it replaces (read
once, so a second replacement after a writer that threw keeps them too) and nothing else of it: no cookie, no
header of the app, no CSRF token.

**M-CONFIG: one set of rules for the build and the host (`@luxel-framework/check`, `identity-config.ts`).** The
finding was one field, the class is every rule the host applies at start and the build did not: the fields with a
closed set of values (`mode`, `algorithms`, `tokenHeader`, `jwksHttpInCluster`), the numeric ranges, the shape of
a claim name, the relations between fields. `checkIdentityConfig` is now the single function that states
them. luxel-host's `parseIdentityConfig` is a call to it; `luxel build` calls it in `checkConfig`, before anything
is written, and again on the very copy it writes (`identityForHost`); the JWT verifier's algorithm table is typed
by its allowlist. So a value luxel-host would refuse at start is refused by the build (`LUXEL-E024`, naming the
field and the rule, never the value), and nothing is written. The build asks with `production: false` (it does not
know where its output will run: an http key set address on the loopback interface is valid in development);
luxel-host asks again at start with its own environment. What this does not and cannot close: the free-text
fields (`issuer`, `audience`, `authorizedParty`, `jwksUrl`, the names in `requiredClaims`) are names the build
writes as given. They are bounded (length, characters, no URL credentials, query or fragment), but no rule tells a
secret from a name there; they are public by their nature, and the guide says so.

**The pilot's shape through a real Envoy (`tests/identity/envoy.test.mjs`).** A second luxel-host behind a second
listener of the same Envoy, with the configuration `luxel build` wrote from `luxel.config.ts`: `authorizedParty`
and no `audience`, the token in `Authorization`, the issuer on one host and the key set at
`http://keycloak.oauth.svc.cluster.local:<port>/…` with `jwksHttpInCluster: true`. Its negative control is a real
Keycloak token of another client of the same realm (same issuer, same keys, same user), refused by `azp` alone.
Not established by it: a cluster's DNS and network (a lookup stub in the test process resolves the service name to
the loopback address), luxel-host in production mode (only the identity block is checked against the production
rule), the pilot's own names. The API reference keeps placeholder names (it is public) and now says so, and names
the shape and this test.

**Tests.** `packages/gateway/test/session-open.test.ts` (`end` in each state; the stores end a confirmed
session), `packages/compiler/test/identity-config.test.ts` (a secret-looking value in a closed field is refused,
not written, not repeated; the build accepts exactly what the host's rules accept),
`tests/security/s13-5-gateway-s1t.test.mjs` (the real luxel-host on the memory store, the delegated store over
HTTP and the PostgreSQL store over a fake pool: an outage, a revocation and a store error during the
confirmation; then, on the gateway with stubbed hooks, every exit of the gate, the undo not bounded by the
deadline, the 500 with the kept headers, the incomplete response). `tests/sessions` on a real PostgreSQL: NOT RUN
in the environment that wrote this. One branch-only assertion of `s13-5-gateway-s24` that stated the replaced
behaviour ("nothing else is asked of the store" after a refusal that follows the delivery) is adapted in a commit
titled "Changes to security tests:".

#### Round 21 (S1u) and the owner's seventh set: confirm and the last check before the first byte

Blind review S1u read round 20's fix at `3680751` in four parts. Verdict: BLOCK. Fifteen findings, seven distinct:

1. **S1u-1, S1u-5, S1u-13 (blocker, classes S and W).** The owner's boundary says the session is closed again
   before the response is sent *and the response is the refusal*. The gate flushed a 200 head with the cookie
   before the confirmation, so a refusal found then could only cut a success; a HEAD request, complete at its
   head, received a whole 200 with a cookie.
2. **S1u-9, S1u-14 (blocker, class S).** The 2 s `Promise.race` discarded the confirmation's result: the body was
   released with the confirmation still in flight, and a confirmation that succeeded later removed the deadline
   with no check and no undo after it.
3. **S1u-2 (blocker, class S).** The cookie was usable by another request (a renewed token of the same subject)
   while the first request was waiting to undo: ordinary resolution returned provisional rows before their
   deadline.
4. **S1u-6 (blocker, class X).** The subject-mismatch path closed an EXISTING session with one `logout` call; when
   that call failed, the request answered an error and the session stayed live.
5. **S1u-3, S1u-15 (major, class S).** An ambiguous confirmation answer of a delegated backend (an empty 2xx,
   `{}`) was read as "not confirmed", so an undo that the store refused stopped at a deadline the backend might
   have cleared.
6. **S1u-4 (minor, class C).** A bare `?` or `#` at the end of `issuer` or `jwksUrl` passed both validators
   (`URL.search` and `URL.hash` are empty for them) and was written by the build.
7. **S1u-12 (minor, class V).** The address-budget test showed that requests are throttled, not that a throttled
   request skips verification (§15's order).

S1u-7, S1u-10 and S1u-11 are about the adversarial tests and went to their author (the revisions below); S1u-8
(luxel-host in production mode with the pilot's configuration is not run) stays in GAPS as it was.

**The decision.** After the review the owner decided the boundary: the seventh set, quoted in §13. Everything
below follows it. Its seven items, and where each one is:

| Item | Mechanism | Where |
|---|---|---|
| 1. confirm and the check after it before any byte; no store call after the head | M-GATE, M-OPEN step 4 | `gateway.ts` (`pass`, `finish`, `watchResponse`), `session-open.ts` (`confirm`) |
| 2. the check after confirm is the last one | M-GATE | `gateway.ts` (`pass`: `decide` after the confirmation; `finish`: the synchronous M-CRED in the turn of the write) |
| 3. a refusal is a 401/503 without cookie; the session closed with bounded retries | M-GATE, M-OPEN step 5 | `gateway.ts` (`finish`, `replace`), `session-open.ts` (`end`) |
| 4. a HEAD request never opens a session | M-PLAN, M-OPEN | `host.ts` (`identityPlan`, the page's `headOnly` answer), `identity.ts` (the gate), `gateway.ts` (`pageSession`, `openVisitor`) |
| 5. a previous session whose close fails: fail closed, the cookie cleared | M-END | `identity.ts` (`closeSession`, `CloseFailed`, `clearing`), `host.ts` (the guard's refusal) |
| 6. no id of an undelivered session in a log line | M-SECRET (the log identity), M-OPEN | `session-open.ts` (the ledger registers the id for the scrub before the store is called; the log names a session by a handle), `support.ts` |
| 7. the confirmed orphan is a recorded gap | M-OPEN step 5 | `session-open.ts` (`<label>.orphan`), GAPS |

**M-GATE (`gateway.ts`, `guard`): the order.** For a request that holds an open and whose response has a status
below 400:

1. the response is held whole, as before (its head, its body, `flushHeaders`), for every method;
2. `decide` (M-CRED, the store read of the session, M-CRED) and the synchronous M-CRED once more;
3. `open.confirm()`: the store's confirmation, awaited within `confirmWaitMs`. There is no race that releases
   anything: the outcome is `confirmed`, `gone` (the store answered `false` and every earlier call had answered)
   or `unknown` (a call failed, the answer was neither `true` nor `false`, or nothing answered within the bound);
4. `confirmed`: `decide` again. This is the last check. `gone`: `decide` says which refusal (a revocation: 401; an
   open that outlived its lifetime: the generic 503). `unknown`: the generic 503;
5. `finish`, the one exit: for the response that keeps its session, M-CRED synchronously, the cookie added to the
   held head, and the head and the body released in that turn. For every other exit the session is closed first
   (`end`, bounded) and then the refusal replaces the held response (M-REPLACE: the security headers of the
   replaced head, no cookie, no data, no CSRF token).

After a head is written `finish` and the response's `close` listener make no store call. A client that leaves
while the store confirms, before anything was written, has its session closed (nobody holds its id). A client
that leaves after the head changes nothing in the store: the head, written after the confirmation and the last
check, was the delivery. `DELIVERY_WAIT_MS` and `deliver()` no longer exist.

**M-OPEN (`session-open.ts`).** An open is `held`, `confirming`, `confirmed` or `closed`.

- `confirm(holds)`: at most four calls of the store's `confirm`, each after a synchronous credential check, the
  whole bounded by `confirmWaitMs`. Only `true` confirms. `false` is `gone` when every earlier call had answered,
  and `unknown` after a call that failed (that call may still land). Anything else (an empty answer, `{}`,
  `null`, a text, a number) counts as a failed call: the store may have applied it. The HTTP delegate and the
  delegated store report such an answer as an error and never as a boolean.
- `close(reason)`: the undo of a held open, unchanged; it does nothing once the confirmation was asked.
- `end(reason)`: the undo in any state, **bounded in every state**: `abandon`, retried until the store
  acknowledges it or the deadline plus the clock margin has passed. It answers `acknowledged`, `expired` (not
  acknowledged, and the session cannot be confirmed: it ended by its deadline) or `unacknowledged` (not
  acknowledged, and the session may be confirmed: the orphan, logged as `<label>.orphan`). The gate logs the
  closure with its refusal (`luxel.session.check`) and writes the refusal in each case.
- **Provisional rows.** `SessionStore.resolve(id, { provisional: true })` is the read of the request that opened
  the session; `resolve(id)` never returns a provisional row, in the three stores: the memory store, the
  PostgreSQL store (the ordinary read adds `pending_until IS NULL`; `resolveLocked` always does, so an event
  never acts with an unconfirmed session) and the delegated store (a row the backend answers with `pendingUntil`
  is not returned to an ordinary read). Under the seventh set no undelivered id reaches a client, so this is
  defence in depth: a second request cannot present the id, and if it could, nothing would resolve.
- **The delegate's contract** (the guide states it): `open` receives `pendingUntil`; `validate` answers the row
  with that `pendingUntil` until `confirm` clears it, and nothing after the deadline; `confirm` answers
  `{ "confirmed": true }` or `{ "confirmed": false }` and nothing else; `abandon` ends a confirmed session too.

**M-END (`identity.ts`, `closeSession`): item 5.** The close of the session a request carries (no token with a
signed-in session, a token of another subject, an invalid token) is the store's `logout`, called up to three
times, the key set asked before each call (during an outage nothing is ended: the 503 of class O, no cookie).
When none is acknowledged, the store's `abandon` is tried once. Then:

- the abandon was not acknowledged either: the request **fails closed**: the generic 503, no data, nothing
  opened, and a `Set-Cookie` that clears the session cookie. The gate and the re-check answer it themselves;
  for the check before a write (`live`), luxel-host adds the clearing cookie to the refusal it writes
  (`identity.clearing(req)`). The session may still be in the store (GAPS): that browser no longer holds its
  cookie, and every later request that carries it with anything but its own subject's valid token meets the same
  close;
- the abandon was acknowledged: the session is ended. The request still fails closed (the 503: the close it
  asked for failed), with no cookie of any kind: the cookie it carried names nothing any more. The adversarial
  test of an end whose own store call fails requires exactly that answer (an error, no data, no cookie).

S1-A (S1v blocker, ninth set item 2 (b)): every refusal of a sign-out (the route, the `<Logout>` form, an event that
signs out) leaves through the cookie-clearing writer. In the gateway that writer is `refuseNow` (each identity refusal
of its routes, and the response gate's refusal on them, which replaces luxel-host's writer there) and the route's own
early refusals (`deny`): both add `identity.clearing(req)` (the gateway option `clearingCookie`) when a close this
request asked for was not acknowledged, so an early refusal whose closes all failed (the check right before the end,
`mayEnd`; a refusal the response gate writes after its check tried to close the session) clears the cookie. Never for
the request's own provisional session, whose id reached nobody (item 3: its refusal carries no cookie). The user's own end of the
session takes the same bounded close (`identity.end`, luxel-host's `endSession` under gateway identity); an end that
was not acknowledged fails closed: the generic 503 through `refuseNow`, with the clearing cookie unless the abandon
ended the session (then no cookie, as above), never the 500 of an unhandled store error.

Chosen over "retry until the store acknowledges, the response held": the seventh set bounds the retries, and a
request that waits on a store that is down holds a connection for nothing.

**HEAD (item 4).** Under gateway identity: the admission plan (`identityPlan`) gives a HEAD of a page `resolve`
instead of `establish`; the gate never establishes for a HEAD whatever its caller asks; `pageSession` answers
`headOnly` where it would open a visitor's session, and luxel-host then writes the page's static head (200, the
page's headers, no cookie, nothing loaded); `openVisitor` refuses a HEAD as a backstop. So a HEAD of a private
page with a valid token and no session answers as a request without a session does (the redirect to the sign-in
view, or the 401), and a HEAD with a delivered session is served with it. The state route does not exist for HEAD
(405).

**Logs (item 6).** The id of a session is registered for the request's log scrub when the ledger records it,
before the store is called, so no line of that request can hold it, whatever an error quotes. The lines about a
session name it by a handle: the first six characters of a hash made for logs and view tokens, which is neither
the id nor the store's key and derives neither. A store's error message is not copied into the lines of the
close or of the confirmation.

**M-CONFIG (`@luxel-framework/check`, `identity-config.ts`): S1u-4.** `issuer` and `jwksUrl` are checked as
written: a `?`, a `#` or an `@` in the string is refused whether or not the parsed URL shows a query, a fragment
or credentials (`writtenDelimiters`, `writtenAuthority`). The build and the host share the rule.

**The scope of item 1 for a streamed page (an interpretation, for the owner to confirm).** "After the head is
written there are no store calls" is enforced for every response that is written whole and for the response that
delivers a session, which is never streamed. A streamed page (`stream: true`) of a session delivered EARLIER
writes its public head first and still reads the session once in the store before the chunk with the views' data
(`checkBeforeWrite`). Reasons: that response delivers and confirms nothing; without the read, the data of a
session revoked during the load would be sent after a load of any length; and the adversarial test of the
streamed page (`adv-s1-write`: revoked "while the views load (after the head) sends no data") requires it, with a
control that requires the page to be streamed. If the owner reads item 1 as forbidding that read too, the
conservative change is to not stream under gateway identity. In GAPS.

**Costs, stated plainly.**

- The first response of a session waits whole for the open, the load, the confirmation and one more read. NOT
  MEASURED (no bench run covers gateway-jwt). In GAPS.
- A refused request that had opened a session can be answered late by up to the delivery lifetime plus the
  margin while the store refuses the close, in every state. The cost the owner accepted in the fifth set; no
  response is held longer than that any more.
- The confirmed orphan (item 7), and the previous session that stays when both its close and its abandon fail
  (item 5): in GAPS.

**The adversarial tests.** Committed unchanged each time they were received: `6ce0edb` (r4, tightened by their
author after S1u-7, S1u-10 and S1u-11: "live at the head" uses the store's own predicate, a refused case must be a
refusal, a revocation race requires that nothing of the user resolves at the head or after) and `a0544a4` (r5,
106 tests, enforcing items 1 to 6 of the seventh set: each store call's arrival and answer against the response
head; a HEAD opening nothing; every close failing for a token of another subject; no undelivered id or key in a
log line). The r5 host with a 400 ms confirmation timeout uses the HTTP delegate's own `timeoutMs`; the gate's
bound is `openDelivery.confirmWaitMs` (`LUXEL_OPEN_CONFIRM_MS`). The counts of each run are in the round's
report.

**Tests.** `packages/gateway/test/session-open.test.ts` (`confirm` and its outcomes, `end` bounded in each state,
the orphan, the three stores and a provisional row), `packages/gateway/test/identity.test.ts` (the close in three
calls and its outcomes, `clearing`, a HEAD at the gate, a provisional session at the gate),
`packages/compiler/test/identity-config.test.ts` (the delimiters as written),
`tests/security/s13-5-gateway-s1u.test.mjs` (items 1 to 6 on the real luxel-host over the memory and delegated
stores, with a store that records each call against the head write, and on the gateway with stubbed hooks for a
visitor's session; the bound of the close and the orphan; the stated scope for a streamed page),
`tests/sessions/pg-identity-key.test.mjs` "S1u" (a provisional row on PostgreSQL, two nodes: NOT RUN in the
environment that wrote it). The branch-only tests that stated the replaced behaviour ("200, then cut"; an undo
with no time bound; a session ended after its head) are adapted in a commit titled "Changes to security tests:",
each with its reason.

### 25. 0.2.0-beta.1, B4: the sweep of provisional rows and the clock margin

**The gap (E4 x E6 review round 3).** A provisional session carries its deadline `pending_until` (P), chosen by the
opening host's clock; the opener confirms it only while its own clock is before P (`confirm`, the `LIVE` predicate),
and the response gate delivers it only if the confirmation's answer and its final read are back before P. The
PostgreSQL store's sweep (`purgeExpired`) ran `pending_until <= cutoff` with the clock of whichever host called it.
Every host proves its clock within the margin M of the database's at start (E4), so two hosts may differ by up to 2M:
a sweeping host up to 2M ahead could delete an unconfirmed row while the opener still had up to 2M to confirm it. The
confirmation then found no row and the sign-in was refused: fail closed, availability only.

**Decision: a persisted purge deadline, P + 2M.** The open stores a second bound beside the deadline,
`pending_purge_at = pendingUntil + 2 * clockMarginMs` (the margin luxel-host already passes for the unused mark of E6).
The sweep deletes an unconfirmed provisional row only when `pending_until IS NOT NULL AND pending_purge_at <= cutoff`.
`pending_until`, the confirmation cutoff, is unchanged, and so is `confirm`: a confirmation at or after P by the
opener's clock is still refused.

**Why it holds for every pair of host clocks within the margin.** Let the opener's clock be `o`, the sweeper's `s` and
the database's `d`, with `|o - d| <= M` and `|s - d| <= M`, so `s - o <= 2M` at every instant. The sweep's statement
carries `s` read when it is sent (`t1`) and runs at `t2 >= t1`; it deletes the row only if `s(t1) >= P + 2M`, so
`o(t2) >= o(t1) >= s(t1) - 2M >= P`. The confirmation and the DELETE are serialized by the row lock: a confirmation
that ran first cleared `pending_until`, so the DELETE no longer matches the row; one that runs after the DELETE runs
when the opener's clock has passed P: sent after P, its own predicate refuses it; sent before P and delayed, its
answer can only be back after P, which the response gate refuses whatever it says. So the sweep never removes a row
its opener can still confirm and deliver. It still removes every unconfirmed row: by the sweeping host's clock, at
P + 2M (the control of the tests: kept 1 ms before, swept at it). A sweeper behind the opener only sweeps later.

**Rejected: the database clock in the sweep** (`pending_until + M <= clock_timestamp()`). It needs one bound and does
not depend on the sweeping host's clock, but the store does not know the opener's margin at sweep time (each open
carries its own), `purgeExpired(at)` takes the caller's time by contract (tests and schedules pass it), and the unused
mark of E6 already uses the persisted, host-clock form; one form for both marks is easier to reason about. A host that
calls `purgeExpired()` without having proven its clock (a cron outside luxel-host) can be ahead by more than M and
sweep early; the sign-in then fails closed as before. The production guide says to run the schedule on a host whose
clock is within the margin.

**Schema and rows written by 0.2.0-alpha.1.** The migration adds `pending_purge_at bigint` in place (`ADD COLUMN IF
NOT EXISTS`, no row changed, NULL on existing rows). The sweep's clause is
`pending_until IS NOT NULL AND COALESCE(pending_purge_at, unused_until, pending_until) <= cutoff`:

- a row written by beta.1 has `pending_purge_at`;
- a provisional row written by alpha.1 has no `pending_purge_at` but always has `unused_until = P + 2M + unusedMs`
  (alpha.1 sets both together). It is swept at that later bound, which is safe for the same reason, and still swept;
- a row with a deadline and neither bound (no release wrote one) falls back to its deadline, as before.

`pending_until IS NOT NULL` keeps a confirmed row out of this clause whoever confirmed it, so a confirmation by an
alpha.1 host during a rolling upgrade (it clears only `pending_until`) never leaves the row exposed to its stale purge
deadline. beta.1's `confirm` does not clear `pending_purge_at` either (its statement is unchanged; the clause ignores
the column once `pending_until` is NULL). An alpha.1 host that still runs the sweep keeps the old clause
(`pending_until <= cutoff`) for every row: the guarantee holds once the hosts that run `purgeExpired` are on beta.1.

**Scope.** The PostgreSQL store only. The memory store has one clock (its host's). A delegated backend judges the
deadline with its own clock, and is refused under gateway-jwt in S1-A (stage S1-C).

**Tests.** `tests/sessions/pg-provisional-sweep-skew.test.mjs` (real PostgreSQL: two stores with simulated clocks, the
sweeper from 2M ahead of the opener to 2M behind it; the controls; a table as alpha.1 left it, migrated in place; and
through luxel-host, a host 8 s ahead of the opening host, each within 4 s of the database, sweeping after the open
and right before the confirmation: served, nothing swept). `tests/security/b4-provisional-sweep-skew.test.mjs` (the same cases at store level, with a
fake pool that evaluates the WHERE clause the store sends). The fake pools of `s13-5-gateway-s1m`, `-s1n` and `-s1t`
accept the new statement, in a commit titled "Changes to existing assertions:".

### 26. 0.2.0-beta.1, B3: a session opened for a request is sealed until its delivery is decided

Blind review of gate item B3, round 3. Two findings on the PostgreSQL store:

1. **Blocker.** A refusal could be written while the session it refused was usable. The final read's COMMIT is
   applied, its reply lost; the gate refuses at the cutoff and starts the bounded undo; the undo's `abandon` does not
   reach the database before its bound (no connection in time). The 503 leaves, and the confirmed row is resolved by
   any node until the abandon lands. Fix round 2 had made the abandon faster (a record in a table of its own); it
   still had to arrive.
2. **Major.** That faster abandon gave up the row lock after 250 ms and was acknowledged anyway, so a close could be
   acknowledged while an event transaction that had already checked the session (`resolveLocked`, `FOR SHARE`) was
   still open: the ordering of §21 was lost.

The cause of 1 is in the shape, not in the speed: between the confirmation and the head, the session was already an
ordinary one, and only a write that reaches the store could take that back. Whatever is done last before the head,
its reply can be lost. So the refusal must not need a write.

**Decision.** With a store that has `unseal` (PostgreSQL), luxel-host opens every session for a request SEALED
(`OpenOptions.sealed`; column `sealed_until`, the delivery deadline).

- A sealed session is given to no reader but the request that opened it (`resolve(id, { provisional: true })`), and
  to that one only before the deadline. The ordinary `resolve` and `resolveLocked` never return it, confirmed or
  not, whatever clock the reader has. `confirm` works as before (it removes `pending_until`); the seal stays.
- The final read of a sealed session only reads. The unused mark (E6) is cleared with the seal.
- `unseal(id, { timeoutMs })` clears the seal and the mark in one statement, for a session that is live and
  confirmed. The response gate calls it once: after the final read is back before the cutoff and passed, before the
  head. It is never sent for a request the gate refuses.
- Its answer: `true`, the response is sent. `false` (the store knows the call unsealed nothing: the session is
  gone, or the call was stopped before its COMMIT was sent, for example by a row lock at the cutoff), the generic
  503; the session is still sealed. A rejection, or no answer by the cutoff, is an outcome that is not known: the
  response is sent. Refusing there would bring finding 1 back (a refusal with a session that may be usable). If the
  unseal was not applied, the cookie names a session that ends at its deadline and the next request opens another:
  it fails closed.
- The PostgreSQL `abandon` is the single statement of §18 again, unchanged from before B3: it waits for the row, so
  it is acknowledged only after an event transaction that locked the row has ended (§21). The `<table>_abandon`
  table and the 250 ms lock wait of fix round 2 are removed. An undo that waits (a row lock) or cannot arrive (no
  connection) still ends at the deadline plus the clock margin, and the refusal is written then, as before; the
  session it leaves is sealed and past its deadline.

So for every refusal the gate decides from the store's answers (a confirmation not answered or answered late, a
final read that is late, lost or refused), the session is unusable on every node when the refusal is written, with
no condition on the undo.

**What is not covered.** After an acknowledged unseal the gate makes its synchronous credential check in the turn
that writes the response (M-CRED, §24). If the token stops holding or a key set outage is observed in exactly that
turn, the request is refused with the session already unsealed. The session also stays unsealed if the client
leaves before the write or if a response head has already left past the gate. The session id is never delivered
on these exits. Each relies on the bounded abandon to close the session. If the store does not acknowledge the
abandon, the session is the confirmed orphan of §13 item 7. Moving the unseal after the credential check would put
a store call after the last credential check or after the head, which §24 forbids. Stores without `unseal`
(memory, `luxel dev`, delegated) are unchanged. A host of 0.2.0-alpha.1 that shares the table does not
know the seal (its reads do not look at `sealed_until`): during a rolling upgrade it treats a sealed, confirmed row
as an ordinary session, as it did before. A sealed row that was never unsealed is removed by its
abandon's tombstone, by the unused sweep (its mark is kept), or at its expiry; `purgeExpired` has no clause of its
own for it.

Tests: `tests/sessions/pg-final-read-cutoff.test.mjs` ("fix round 3": the undo held back past its bound; the
abandon and an open event transaction; the seal at the store; a lost reply of the unseal).

## Threats

| Threat | Mitigation | Test |
|---|---|---|
| Forged identity headers (`X-User-Id: admin`) sent by a client, or by a gateway that does not strip them | Never read; logged by family without values; identity comes only from a verified token | `tests/security/s13-5-gateway-id.test.mjs`, `identity.test.ts` |
| `alg: none`, or HS256 signed with the public key (algorithm confusion) | Allowed list, asymmetric only; `none`/HS\* refused in the config; `oct` keys never loaded | `jwt.test.ts`, SEC |
| A token signed by another key, or naming a key it was not signed with | Signature verified with the `kid`'s key; key type and curve must fit the algorithm | `jwt.test.ts`, SEC |
| A key injected through the token (`jku`, `x5u`, `jwk`) | Never read; keys only from `jwksUrl` | by construction (`jwt.ts`) |
| A token for another client of the same provider (Keycloak `aud: account`) | `azp` (and/or `aud`) required by the config | `jwt.test.ts`, SEC |
| An expired or not-yet-valid token, a replayed old token | `exp`/`nbf`/`iat` with a bounded skew; the session closes with an expired token | SEC, H-GATEWAY-ID |
| A stolen session cookie used with the thief's own valid token | The session is bound to the subject: another subject's token ends the session and is refused | SEC |
| A stolen session cookie used without a token | No token closes a signed-in session | SEC, H-GATEWAY-ID |
| A flood of tokens with unknown `kid`s (provider hammering) | One refresh per `jwksMinRefreshSeconds`; coalesced | `jwt.test.ts` |
| A provider outage or a poisoned key set fetch | Fail closed: from a failed fetch until one works, every token is denied (503), cached ones included; https required in production; no redirects followed; the body bounded as it streams. The outage rule is superseded by the [2026-12-07 amendment](#amendment-2026-12-07-owner-approved-stale-if-error-for-cached-keys). | SEC (unreachable; failed refresh with a cached token), `jwt.test.ts`, `identity-hardening.test.ts` |
| Session-creation flood by one authenticated subject | Per-subject limit on new sessions, its map bounded | `identity.test.ts`, `identity-hardening.test.ts` |
| Verification and session opening as an amplifier (invalid tokens, unknown routes, cross-origin events) | Admission checks and the address bucket before verification; events never open sessions | SEC (review M6) |
| An event in flight acting after its session ended or its token expired | The session re-checked after the body is read, before dispatch | SEC (review B1, concurrent) |
| Two subjects sharing a binding (lone surrogates encoded to U+FFFD) | Subjects that are not well-formed Unicode refused | `identity-hardening.test.ts` |
| A required claim satisfied by an inherited property | Own properties only | `identity-hardening.test.ts` |
| Two token header fields (Node keeps the first Authorization) | Raw fields counted; two are refused | `identity-hardening.test.ts`, SEC (raw HTTP) |
| Claim values in logs through the app's mapping error | The error message is not logged | `identity-hardening.test.ts`, SEC |
| A credential in `jwksUrl` copied into the build | `luxel build` refuses credentials, query and fragment | `identity-config.test.ts` |
| Token disclosure through logs or pages | Never logged or written; refusals generic | SEC (logs and pages scanned) |
| A session ended during a provider outage by a malformed token, an algorithm not allowed, the header sent twice or no token (S1 review round 2) | During an outage the verifier, the gate and the re-check answer the generic 503 before judging anything; no session is touched | `identity-outage.test.ts`, SEC (review S1b major 4) |
| A cached verification reused after the key set put another key under the same `kid` (S1 review round 2) | A hit needs the very key that checked the signature | `jwt.test.ts` |
| Two byte strings decoding to one subject through malformed UTF-8 (S1 review round 2) | A fatal UTF-8 decoder: malformed bytes are refused | `jwt.test.ts` |
| A key set bigger than the bound read in part, or a duplicated `kid` trusted for one of its keys (S1 review round 2) | A set over `maxKeys` refused whole; a `kid` named twice anywhere trusted for no key | `jwt.test.ts` |
| Bounded caches as a CPU amplifier at capacity (S1 review round 2) | Constant-time eviction (verification cache: oldest; limiters: least recently used) | `jwt.test.ts`, `identity-hardening.test.ts` |
| An event acting after its session closed between the gateway's re-check and its handler (S1 review round 2) | `sessionLive` inside the transaction in the `@luxel-framework/server` adapters; rollback, `UNAUTHENTICATED` | `identity.test.ts`, `server.test.ts`; a hand-written adapter: GAPS |
| Verification as an amplifier through requests the gateway refuses from their headers (S1 review round 2) | Every header-only refusal before verification; manifests only at well-formed addresses | SEC (review S1b major 5) |
| Request paths or store/limiter exception messages in logs (S1 review round 2) | `luxel.identity.failure` carries one fixed reason | SEC (review S1b major 5) |
| Unknown fields (a client secret) in `identity` copied into the build (S1 review round 2) | Only known fields of known kinds accepted and written | `identity-config.test.ts` |

## What this does NOT protect

- **The gateway itself.** luxel-host trusts the identity provider's keys, not the gateway. A token the
  provider issued for this client is accepted whoever forwards it. Anyone who can reach luxel-host
  directly with a valid token (for example a user's own token taken from their browser session at the
  gateway) is that user: the network must still route traffic only through the gateway, and TLS is the
  terminator's.
- **Revocation inside a token's lifetime.** A token stays valid until `exp`; revoking it at the
  provider takes effect when the gateway stops forwarding it. Role changes in a token do not change an
  established session: the principal is mapped once per session; the backend (delegated store's
  `validate`) can end a session at any time.
- **The gateway's own session and sign-out.** Ending the Luxel session does not sign the person out of
  the gateway or the provider (§4).
- **Login CSRF through the gateway.** A cross-site top-level navigation carries the gateway's cookies
  (usually `SameSite=Lax`) but not Luxel's (`SameSite=Strict`), so it may open a new Luxel session for
  the person's own identity. It cannot act: events still need the CSRF token of a page and pass Origin
  and Fetch Metadata.
- **Stores that drop `identityKey`.** A store that does not give the binding back fails closed (503,
  `luxel.identity.store`). The bundled stores keep it: memory, delegated (whose backend must return the
  principal as it received it) and PostgreSQL (an `identity_key` column since S1 review round 1, added in
  place to an existing table; rows written before it carry no binding, so a signed-in session from before
  is replaced on a page and refused on an event).
- **Availability.** With the key set unreachable, nothing that carries a token is served.

## Consequences

- SEC-GATEWAY-ID: `tests/security/s13-5-gateway-id.test.mjs`, through the real host, with a local JWKS
  server, a delegated session backend over HTTP and a proxy that forwards the token (each header).
- Unit: `packages/gateway/test/jwt.test.ts`, `packages/gateway/test/identity.test.ts`,
  `packages/gateway/test/identity-hardening.test.ts` (S1 review round 1),
  `packages/compiler/test/identity-config.test.ts`; PostgreSQL: `tests/sessions/pg-identity-key.test.mjs`.
- `GatewayOptions.recheckSession` (optional) and `RateLimitOptions.maxKeys` (optional) with
  `MemoryRateLimiter.size()`: additive; `@luxel-framework/postgres` adds the `identity_key` column to
  its session table at start (`ADD COLUMN IF NOT EXISTS`).
- H-GATEWAY-ID: `tests/identity/keycloak.test.mjs` (`npm run test:identity:keycloak`): Keycloak in a
  container, a proxy that signs the user in with the OIDC code flow and forwards the access token in
  each configurable header, the delegated session in a test backend.
- H-GATEWAY-ID with a real Envoy (criteria note of 2026-12-04): `tests/identity/envoy.test.mjs`
  (`npm run test:identity:envoy`, also run by `test:identity:keycloak`): Envoy 1.33 with the
  `envoy.filters.http.oauth2` filter (code flow against the Keycloak container, `forward_bearer_token`,
  `use_refresh_token`) in front of luxel-host; the criterion's steps, the missing and expired token
  through a test-only pass-through route (the filter itself never forwards them). Its header says what
  it does not establish.
- The boundary of §13: `tests/security/s13-5-gateway-undo.test.mjs`.
- §16 (S1k): `SessionStore.revocationEpoch` and `SessionDelegate.revocationEpoch` (optional; required under
  gateway-jwt), `OpenOptions` (`createAnonymous`/`rotate`/`startSession` take an optional `{ id }`), the
  delegate operation `revocation-epoch` (called only under gateway-jwt), the PostgreSQL table
  `<table>_revocation` (created at start; table names are now at most 52 characters),
  `GatewayOptions.mayOpenVisitor` (optional), `IdentityOutcome.noSession`. All additive outside gateway-jwt.
- §17 (S1l): `OpenOptions.revocationEpoch`, `SessionRevokedError` (exported), the delegate's `open` takes an
  optional condition (the backend answers 409), PostgreSQL's `revokeUser` is one transaction and its counter read
  creates the user's row; `GatewayOptions.unverifiedIdentity` replaces `mayOpenVisitor` (branch-only, never
  released); every dynamic body is checked for the request's credential (`luxel.response.refused`).
- §18 (S1m): `SessionStore.abandon` / `SessionDelegate.abandon` (required under gateway-jwt), the delegate
  operation `abandon`, `GatewayOptions.abandonSession`; PostgreSQL adds `abandoned` to its session table and a
  `<table>_rseq` sequence, and `purgeExpired` also removes idle counters; event results holding a credential
  are not stored.
- §19 (S1n): tombstones last the longest session lifetime; every header value, not only the body, is checked
  for the request's credential; the persistence guard applies only under gateway identity.
- §20 (S1o): request secrets come only from a verified token; `sendDynamic(res, status, body, type,
  frameworkHeaders, appHeaders)` examines only the body and the app-supplied headers; `gateway.holdOpen` /
  `stillHeld` / `admit` and the gate outcome's `undo`; `ViewAdapter.checksSessionInTransaction` (required under
  gateway-jwt for hand-written adapters); deep-frozen verified claims.
- §21 (S1p): `gateway.checkBeforeWrite` / `isHeld`; held responses deferred until the undo completed;
  `sessionLive(tx)`; `SessionStore.resolveLocked` (PostgreSQL: FOR SHARE) and the binding
  `sessionsInEventTransaction`; a page that opens a session is never streamed.
- §22 (S1q): `EventStore.write(…, { beforeCommit })` and `callsBeforeCommit` (ADR-067); `sessionLive(tx, { readOnly })`
  and `resolveLocked(tx, id, { lock })`; `gateway.watchResponse`; `holdOpen` returns the undo's promise when the
  response is already gone.
- §23 (S1r): `responseHoldsRequestSecret` (scan before check before admission); `GatewayOptions.credentialCarried`;
  luxel-host refuses an event store without `callsBeforeCommit` under gateway-jwt.
- §14: `GatewaySession.identity` / `Session.identity` (`RequestIdentity`, optional, additive) and
  `identity.jwksHttpInCluster` (optional); `pageSession` takes the request as an optional fifth
  argument and may answer `{ unauthenticated: true }`.
- `SessionResolver` gains an optional second parameter (the request); existing resolvers are unchanged.
- No runtime module changes: `packages/runtime` is untouched and its files keep their hashes.
