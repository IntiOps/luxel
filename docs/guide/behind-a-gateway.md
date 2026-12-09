# Luxel behind a gateway

Sprint 13.5 (ADR-065; preview, stage S1-A of 0.2.0-alpha.1). Use this when a gateway in front of your app
signs people in: Envoy Gateway with OIDC, oauth2-proxy, Cloudflare Access or a similar proxy. The
gateway runs the sign-in with your identity provider and forwards a JWT the provider issued. luxel-host
verifies that JWT and turns it into a Luxel session. Your app has no sign-in screen of its own.

**What is trusted is the provider's signature, never the gateway's headers.** luxel-host checks each
token against the provider's published keys (JWKS). `X-User-*`, `X-Actor` and similar headers are never
read.

**Supported combinations (stage S1-A, 0.2.0-alpha.1).** Gateway identity works with complete
(non-streamed) responses and the bundled session stores: `createMemorySessionStore()` and
`createPgSessionStore({ pool })`. A host that asks for streamed pages does not start (`LUXEL-M001`, stage
S1-B), nor does one with a delegated or third-party session store (`LUXEL-M002`, stage S1-C). See the
[support matrix](support-matrix.md).

## How it works

```
browser ──► gateway (OIDC with the provider) ──► luxel-host ──► your handlers
                 forwards the access token          verifies it on every request,
                 (Authorization: Bearer …)          binds the session to its subject
```

On every request that uses a session (pages, state, events, sign-out), luxel-host:

0. first applies the checks that cost nothing: the request must go to a route that uses a session (a page
   of the route table, a view's state by `GET`, an event, the sign-out route, a surface's manifest at a
   well-formed address), an event must pass every check the host makes from its headers alone (the page's
   origin, its CSRF and view token headers, `Content-Type: application/json`, a size within the limit),
   and the client's address must be within its rate limit. A request that fails them is answered without
   a session, and its token is not verified;
1. reads the token from the configured header (sent once: two fields are refused);
2. verifies it: the signature against the JWKS, the algorithm, `iss`, `aud` and/or `azp`, `exp`,
   `nbf`, `iat`, the required claims;
3. resolves the session in the `__Host-` cookie, and then:

| What arrives | What luxel-host does |
|---|---|
| A valid token, a session bound to the same subject | Uses that session. A renewed token (the gateway refreshes tokens) keeps it |
| A valid token, no session | On a page or a view's state: calls your `identityPrincipal(claims)`, asks the session store to open a session for that principal, sets the cookie. An event or the sign-out route never opens one |
| A valid token of **another** subject with a session's cookie | Ends that session, answers 401 |
| No token | Ends a signed-in session; the request goes on as a visitor's (public views still work) |
| An invalid, expired or not-yet-valid token | Ends the session, answers 401 |
| The JWKS cannot be fetched, and a cached set is still within its lifetime | Continues verifying tokens with cached keys. A token whose `kid` is missing answers 503 and leaves any session it carries alone |
| No set is cached within its lifetime, and the JWKS cannot be fetched | Answers 503 to every request that passes the identity gate, including visitors. No session is opened, used or ended. Public files, the favicon and static public views remain available |

An event's session is checked once more after its body is read, before dispatch: if the session ended
meanwhile (another request closed it) or the token expired, the event is refused and does not run. The
adapters of `@luxel-framework/server` check it a last time inside the event's transaction, right before
your handler (`ViewEvent.sessionLive`): a session closed by then rolls the transaction back and the event
answers `UNAUTHENTICATED`. **If you write your own adapter**, declare `checksSessionInTransaction: true` on
it and call `event.sessionLive()` inside the transaction that commits the event, as its last step before
the commit, refusing with `UNAUTHENTICATED` (nothing committed) when it answers false. Under
`identity.mode: "gateway-jwt"` luxel-host refuses to start with a hand-written adapter that does not declare
it, and answers 500 to an accepted event of a declaring adapter whose ask never answered true (that 500
cannot undo what your adapter committed: the check inside your transaction is your adapter's job). With the
PostgreSQL session store on the same database as your event store, export `sessionsInEventTransaction = true`
from the bindings: the framework adapters then check the session inside the event's transaction with its
row locked (`FOR SHARE`), so a close or a revocation cannot commit between that check and the event's commit.
An event store you write yourself must declare `callsBeforeCommit: true` and call `write`'s
`options.beforeCommit(tx)` as its last statement before COMMIT (ADR-067): the framework makes its last session check
there. Under gateway-jwt luxel-host refuses to start with an event store that does not declare it. A read event's check reads the session without a lock (its transaction may be READ ONLY).

**The event store must roll back.** That last check can fail after your handler wrote: the session was signed out
in another tab, the token expired, or the key set could not be fetched. The store must then undo the handler's
writes and the event ID claim, so declare `rollsBackOnThrow: true` only on a store that does (a PostgreSQL
transaction, or `createMemoryEventStore({ snapshot })` in tests). In production under gateway-jwt, luxel-host
refuses to start with a bound event store that does not declare it (`LUXEL-S057`), and `luxel check` warns
(`LUXEL-W002`) when the bindings file shows such a store or does not let it tell. With a store that cannot roll
back, a failed final check can keep the write and lose its event ID claim: the event answers `UNAUTHENTICATED` or
the generic 503, and a retry of the same event ID writes again. Outside production (development, tests) the host
still starts with such a store, so this can still happen there: use `createMemoryEventStore({ snapshot })` or another
store that rolls back.

**One rule for every response:** no byte that carries a session's data or a session cookie is written
unless the full check (the token valid by the clock and against the key set, no outage, the session —
signed in or visitor, new or existing — still live in the store) completed after the last await before
that write. luxel-host enforces it in one place, the response gate (ADR-065 §24): every response of a request
that passed the identity gate is checked at its head, whichever code wrote it; a refused one is replaced by the
generic 401 or 503, which keeps the security headers of the response it replaces and nothing else of it.

A session the gate opens for a request (or a visitor session) is opened **provisional**: the store receives a
deadline with the open (the host's clock plus 30 s; `LUXEL_OPEN_DELIVERY_MS`) and ends the session by itself at
that deadline. Until it is confirmed, no request but the one that opened it can use it. The response that delivers
it (a status below 400) is held whole while two things happen, in this order: the store's `confirm` removes the
deadline (awaited for at most 5 s; `LUXEL_OPEN_CONFIRM_MS`), and the request is checked once more (its token, the
key set, the session in the store). That check is the last one: only then are the head, with the cookie, and the
body written, and nothing is asked of the store after that head. Both the confirmation's answer and that last read
must be back before the session's deadline: the gate does not wait for the read past it (a read held by a row lock
or a lost reply is the generic 503 at the deadline, with the session closed again as below), and the PostgreSQL store
bounds that read by the time left: checkout, every statement and its one transaction; a read past it is cancelled
and its connection destroyed, so it holds no connection. With PostgreSQL the session is also sealed until then:
confirmed or not, no other request on any node can use it, and it ends by itself at the deadline. The gate unseals
it once the last read has passed, right before the head, and never for a request it refuses; so a refused sign-in
leaves no usable session, whether or not its close reached the database. If the store does not answer the unseal,
the response is sent anyway; a session that stayed sealed ends at its deadline and the next request opens a new
one. A revocation that lands after the last check applies to the next request.

If the confirmation fails, does not answer in time or answers anything but `true` or `false`, or if the last check
refuses, the answer is the refusal itself (401 or 503), whole, with no cookie and no data, written after the
session was closed again at the store (its `abandon`). The same holds for any other refusal, error or 429 of a
request that had opened a session. A close the store does not acknowledge is retried, and the answer waits until
the store acknowledges it or the deadline plus a clock margin (5 s; `LUXEL_OPEN_CLOCK_MARGIN_MS`) has passed,
whichever comes first: never longer. By then a session that was never confirmed has ended by itself. One that the
store had confirmed may still be there: it is logged as an orphan (`luxel.identity.session.orphan` or
`luxel.session.orphan`, error), its id was sent to nobody, and no request ever uses it. The bundled stores (memory,
PostgreSQL) mark every session opened this way until it is read after its confirmation, and their expiry sweep
removes one still marked 30 minutes after its delivery deadline (the store option `unusedMs`). Every session that is
delivered is read that way first (the check after the confirmation, before the head that carries its cookie), so the
sweep never ends a delivered session, however long its cookie takes to come back. An orphan whose request was refused
before that read lives at most the delivery lifetime plus `unusedMs` plus the time to the next sweep (about 31.5
minutes by default with the memory store, which sweeps every minute; with PostgreSQL, until the first
`purgeExpired()` of your schedule after that), or less when it expires or its user is revoked first. One refused
after that read (an outage or an expiry seen right after the store's answer, a client that left between that read and
the head), and a PostgreSQL row written before the upgrade that added the mark, still end at their ordinary expiry
(8 hours for a signed-in session) or when their user is revoked (GAPS.md). The costs: the first response of a session waits for the confirmation and one more read of the
store before its first byte (not measured); while a store keeps failing `abandon`, a refusal is late by up to 35 s;
and the hosts and a delegated backend must keep their clocks within the margin (GAPS.md; a host checks its clock
against the session store's at start and is not ready until the skew is proven within the margin:
[Production](production.md#clock-margin)).

A `HEAD` request never opens a session. A `HEAD` of a private page with a valid token and no session is answered
like a request without a session; a `HEAD` of a public page gets the page's headers, without a cookie; a `HEAD`
with a session's cookie is served with that session. A health check or a link checker that uses `HEAD` therefore
leaves nothing in the session store.

No page is streamed under gateway identity: a host that asks for it does not start (`LUXEL-M001`), so every
page is buffered, checked, then sent whole, and no store call follows its head. Streaming comes with stage S1-B
([support matrix](support-matrix.md)). A sign-out's answer is checked too: if the token stopped
holding after the session ended, the answer is a refusal that carries only the clearing cookie. A client that leaves while its session is being
opened gets that open undone, and nothing is admitted. A request that carries the gateway's token is checked
before every write even when it has no Luxel session (a public form, a redirect). The host screens the body and
app-supplied headers for the request's session cookie and, when the gate verifies a token, for the whole token
and its signature. A match causes a 500 before a new session cookie is added.

Static public views (`static: true`) and public files are the same for everyone, so luxel-host does not
read the token for them.

Your handlers see `ctx.session.userId`, `roles` and `displayName` as usual. They receive the principal
from your mapping of the verified claims through `ctx.session`. Handlers receive an opaque
`ctx.session.id` in every identity mode, including for visitors without a token. Hand-written view
adapters under `bindings.views` and session bindings and hooks receive the raw session ID.
Treat it as a secret. Never store it in application data or render it.

On a request that carried a valid token, `ctx.session.identity` also gives the token of **that request**:
`subject` (`sub`), `email` (when the token has a string `email` claim), `token` (the raw access token, to
call your own backends with it) and `claims` (every verified claim, frozen: `locale`, `groups`… are given
to you; Luxel enforces none of them). It is read from each request, so after a refresh it is the new token;
it is never kept in the session store, never logged, and a serialized session leaves it out. Never put the
token in a state value, a page, a URL or a log.

A session opened for a request is only delivered if every check made after the store call still holds
(the token unexpired, the key set usable, the session not revoked meanwhile). Otherwise that session is
closed again before the answer, which is the refusal; a store error after the open closes it too (the
answer is then 500). See ADR-065, "Decision (owner, 2026-12-04)".

## Setup

### 1. `luxel.config.ts`

```ts
export default defineConfig({
  // …
  identity: {
    mode: 'gateway-jwt',
    issuer: 'https://sso.example.com/realms/acme',
    authorizedParty: 'luxel-pilot', // the client id: the token's azp
    audience: 'account', // optional; Keycloak access tokens often carry aud "account"
    jwksUrl: 'https://sso.example.com/realms/acme/protocol/openid-connect/certs',
    tokenHeader: 'authorization', // the default
  },
});
```

`luxel build` writes `identity` into `luxel.config.json` as it is, after checking it field by field with
the rules luxel-host applies when it starts: a value the host would refuse (an algorithm, a token header
or a mode that is not one of those listed below, a claim name with a space, a number out of its range)
fails the build with `LUXEL-E024`, and nothing is written. So a field with a fixed list of values never
carries anything else into the build. The free-text fields (`issuer`, `audience`, `authorizedParty`,
`jwksUrl`, the names in `requiredClaims`) are written as you give them: they are public names, so never
put a secret in one. The build refuses a URL with credentials, a query or a fragment there, and it
refuses `process.env` in `luxel.config.ts` (`LUXEL-E054`), but it cannot tell a secret from a name.
luxel-host checks the block again when it starts (it knows whether it runs in production) and refuses
to start on any problem. Both messages name the field and the rule, never a value.

| Field | Meaning | Default and rules |
|---|---|---|
| `mode` | `'gateway-jwt'` | the only mode for now |
| `issuer` | the token's `iss`, compared exactly | required |
| `audience` | the token's `aud` must hold one of these (a string or a list) | optional |
| `authorizedParty` | the token's `azp` must be one of these (the client id) | optional; **give at least one of `audience` and `authorizedParty`**. With both, both must match |
| `jwksUrl` | the provider's key set; set apart from `issuer`, so it can be an address inside your network | required; https in production (`LUXEL_ENV=production`) unless `jwksHttpInCluster`; no credentials, query or fragment (`luxel build` refuses them, so they never reach the build) |
| `algorithms` | allowed signature algorithms | `DEFAULT_JWT_ALGORITHMS`: RS256 and ES256. Any of `JWT_ALGORITHMS` (RS, PS and ES with 256, 384 or 512). Never `none`, never HS\* |
| `clockSkewSeconds` | tolerance on `exp`, `nbf`, `iat` | 30; 0–300 |
| `requiredClaims` | claim names every token must carry | none |
| `tokenHeader` | where the gateway puts the token (`IDENTITY_TOKEN_HEADERS`) | `'authorization'` (`Bearer`), `'x-forwarded-access-token'`, `'cf-access-jwt-assertion'` |
| `jwksCacheSeconds` | how long a fetched key set is used | 600; 60–86 400 |
| `jwksMinRefreshSeconds` | minimum interval for an unknown `kid` to refresh a healthy set | 30; 1–3 600, at most `jwksCacheSeconds` |
| `jwksHttpInCluster` | `jwksUrl` is a Kubernetes service address fetched over plain http inside the cluster | false; only for an http `jwksUrl` whose host ends in `.svc` or `.svc.cluster.local`; required for such a URL in production |

`parseIdentityConfig` (from `@luxel-framework/gateway`) is the check luxel-host runs, and the one `luxel
build` runs (with `production: false`); a deploy script can call it too.

A large `jwksMinRefreshSeconds` can delay recognition of a newly published key while the saved set is
healthy. With both settings at 3,600, a new key can take up to an hour to be recognized. Publish new
keys ahead of signing with them, with enough overlap for the refresh interval. A healthy refresh
triggered by an unfamiliar `kid` applies the provider's current keys within the original cache
lifetime. At expiry, a refresh can proceed even during the healthy unknown-key interval.

After a failed fetch, retries start after one second and double up to the smaller of 30 seconds and
`jwksMinRefreshSeconds`. Requests and health probes trigger retries when they are due. Each node
shares one fetch in flight. A failed refresh leaves the cached keys and their expiration time in place.

Why `audience` or `authorizedParty` is required: without one, a token the same provider issued to
**another** client would be accepted. With Keycloak, the access token's `aud` is often `account` (the
account console's client), which every client's tokens carry. The client the token was issued to is in
`azp`. So set `authorizedParty` to your client id.

### 2. The bindings

```js
// server/bindings.mjs
import { defineIdentityPrincipal } from '@luxel-framework/gateway';
import { createPgSessionStore } from '@luxel-framework/postgres';
import pg from 'pg';

// A bundled store (stage S1-A): PostgreSQL for several nodes, or createMemorySessionStore() for one.
// A delegated or third-party store is refused at startup (LUXEL-M002, docs/guide/support-matrix.md).
export const sessionStore = createPgSessionStore({ pool: new pg.Pool({ connectionString: process.env.DATABASE_URL }) });

// Verified claims in, principal out. Return null to refuse this identity (403, no session).
export const identityPrincipal = defineIdentityPrincipal((claims) => {
  const roles = claims.realm_access?.roles?.filter((r) => r === 'agent' || r === 'supervisor') ?? [];
  if (roles.length === 0) return null;
  return { userId: String(claims.sub), roles, displayName: String(claims.name ?? '') };
});
```

- `identityPrincipal` runs **once per new session**, not per request. A role change in later tokens does
  not change a session that is already open; end a session at any time with
  `sessionStore.revokeUser(userId)`.
- The bindings must not export `resolveSession` or `startSession` in this mode: luxel-host resolves every
  session from the verified token. `ctx.signIn` is refused too.
- luxel-host adds `identityKey` to the principal: a hash of the issuer and the subject, which binds the
  session. **The store must return the principal exactly as it was opened**, every field included.
  luxel-host checks this once per new session; a store that drops the field answers 503 and logs
  `luxel.identity.store`.
- Supported stores (stage S1-A): the PostgreSQL store of `@luxel-framework/postgres` (it keeps
  `identityKey` in an `identity_key` column, added to an existing table when the host starts) and the
  memory store (one node). The delegated store and third-party stores are refused at startup
  (`LUXEL-M002`) until stage S1-C, which brings a strict confirm schema and a conformance kit for them.
- **A revocation that races with a sign-in is made effective.** Each user has a revocation counter.
  `revokeUser` raises it and deletes the user's sessions in one atomic step. luxel-host reads the counter
  before it opens a session and opens only if the counter still has that value, atomically with any
  revocation; otherwise the store throws `SessionRevokedError` and the request gets 401. A delegated
  backend in this mode (refused at startup in stage S1-A, `LUXEL-M002`; the contract below is kept for
  stage S1-C, which makes it stricter):
  - answers `revocation-epoch` (`{ userId }` in, `{ epoch }` out, a non-negative integer kept in the
    database every node shares). A value is never given twice for a user: take new values from one
    sequence, both when the row is created and on each revocation. Rows of users with no session may then
    be removed after a while: an open that read a removed row is refused, never admitted;
  - makes `revoke-user` (raise the counter, delete the user's sessions) one transaction;
  - refuses with HTTP 409 an `open` whose body carries `revocationEpoch` when the user's counter differs, in
    the same transaction as the insert, and serialized with `revoke-user` (for example by locking the
    counter row: `SELECT … FOR SHARE` in the open, the counter's update first in the revocation).
  - answers `abandon` (`{ key, until }`): deletes the session under `key` if present and keeps a tombstone
    of `key` until `until` (luxel-host sends the abandon time plus the longest session lifetime, anonymous
    or signed in). An `open` of a tombstoned key is refused (409), atomically with the abandon
    (one table keyed by `key` does it). luxel-host abandons the id of an open it undoes, because the open's
    answer may be lost while the open is still on its way.
  - keeps the `pendingUntil` (epoch milliseconds) an `open` carries: the session is then provisional. Until
    that time `validate` answers it WITH its `pendingUntil` (luxel-host uses the field to keep a provisional
    session from every request but the one that opened it; a backend that drops it makes the session an
    ordinary one); from that time on `validate` answers `null` for the key (the session ended by itself; the
    backend may delete it then or at its next `purge`);
  - answers `confirm` (`{ key }` in, `{ "confirmed": true }` out when the session is live after the call, its
    `pendingUntil` removed; `{ "confirmed": false }` when it is gone, abandoned or past its deadline). Exactly
    one of these two bodies: any other answer (an empty body, `{}`, `null`, another type) is read as "outcome
    unknown", the request is refused and the session is closed. The operation is repeated safely: confirming a
    confirmed session answers `true`. `abandon` ends a confirmed session too.
  Without these, every sign-in fails closed, or a revocation may miss a session opened while it runs. A store
  without `confirm` cannot serve this mode: luxel-host refuses to start with it. The PostgreSQL store does this
  with a `<table>_revocation` table and a `<table>_rseq` sequence, created at start; its tombstones are rows of
  the session table, and a provisional session is a row with `pending_until`. 0.2.0-beta.1: a session opened for
  a request is also sealed (column `sealed_until`, added in place at start) until the response that delivers it
  is decided (`unseal`).
- luxel-host chooses each new session's id before it asks the store to open it, so an open whose answer is
  lost can still be closed. A delegated backend opens under the key it is sent, as before.

## Envoy Gateway with Keycloak

The owner's pilot setup. Envoy Gateway's OIDC filter signs the person in against Keycloak and, with
`forwardAccessToken`, sends the access token upstream as `Authorization: Bearer`:

```yaml
apiVersion: gateway.envoyproxy.io/v1alpha1
kind: SecurityPolicy
metadata:
  name: luxel-oidc
spec:
  targetRefs:
    - group: gateway.networking.k8s.io
      kind: HTTPRoute
      name: luxel
  oidc:
    provider:
      issuer: https://sso.example.com/realms/acme
    clientID: luxel-pilot
    clientSecret:
      name: luxel-oidc-client-secret
    redirectURL: https://app.example.com/oauth2/callback
    logoutPath: /oauth2/logout
    forwardAccessToken: true
    refreshToken: true
```

`refreshToken: true` lets Envoy renew an expired access token itself with the refresh token (Envoy's
`use_refresh_token`, the setting the repository's Envoy test runs with); Envoy Gateway's default is false, so
without it the person signs in again whenever the access token expires. The callback (`redirectURL`'s path,
`/oauth2/callback`) and `logoutPath` must be matched by an HTTPRoute that this policy covers (here the `luxel`
route, with a `/` prefix match); otherwise the OIDC filter never sees them. Envoy Gateway's control plane itself
is not run by this repository's tests (only the Envoy proxy, with a hand-written bootstrap).

And in `luxel.config.ts`:

```ts
identity: {
  mode: 'gateway-jwt',
  issuer: 'https://sso.example.com/realms/acme',
  authorizedParty: 'luxel-pilot',
  audience: 'account',
  jwksUrl: 'https://sso.example.com/realms/acme/protocol/openid-connect/certs',
},
```

When luxel-host runs in the same cluster as Keycloak, the key set can be fetched from Keycloak's service
address while the token's `iss` stays the public address (`aud` is often `account`, so check `azp` only):

```ts
identity: {
  mode: 'gateway-jwt',
  issuer: 'https://idp.example.net/realms/development',
  authorizedParty: 'app-frontend-dev',
  jwksUrl: 'http://keycloak.oauth.svc.cluster.local:8080/realms/development/protocol/openid-connect/certs',
  jwksHttpInCluster: true,
},
```

`jwksHttpInCluster` is needed in production for the plain http address. Whoever can alter that traffic can
sign in as anyone: use it only where the cluster network is trusted (or encrypted by a mesh).

Points to check:

- **`iss` is the URL Keycloak was reached at when it issued the token.** Set Keycloak's hostname
  (`KC_HOSTNAME`) so that the gateway and luxel-host see the same issuer.
- **Refresh.** Let the gateway renew tokens before they expire (Envoy Gateway has a refresh setting in
  recent versions; check the `SecurityPolicy` reference of yours). A renewed token with the same subject
  keeps the Luxel session. A token forwarded past its `exp` closes it (401).
- **`X-User-*` and `X-Actor`.** If your Envoy configuration also sends these, luxel-host ignores them.
  When they arrive without a token, it logs `luxel.identity.untrusted-headers` with family names, never
  the values, and the request gets no session of any kind: a public view that needs a (visitor) session
  answers 401 to it, and a static public form refuses it (401) before anything is counted or its form
  token spent. Static public pages are served as usual. When `tokenHeader` is another header,
  `Authorization` counts as such a header too.
- **The request's credentials are screened before its answer leaves.** Handlers can read
  `session.identity.token` to call your APIs. Before compressing or sending a dynamic answer, luxel-host checks
  for the request's session cookie, verified token and token signature. A match returns 500 and is logged as
  `luxel.response.refused` without the value. A framework-built event adapter that detects a credential in its
  result refuses the answer before committing the write. The check covers the current request. If you store
  the token, any part of it, or the raw session ID in your application data, other users could receive it.
- **Who the user is never reaches a log line.** An error your handler or your `identityPrincipal` throws may
  quote the subject, an email or a name. In the log lines of a request, luxel-host replaces by `[redacted]` every
  string value of the claims of the token it verified (not `iss`, `aud`, `azp`, `typ`) and the request's session
  ids. A value of 8 characters or more is replaced wherever it appears, a shorter one only as a whole word, one
  under 3 characters not at all. These values are not kept out of pages: a page may show the user's own name.
  Your own `console.log` is yours.
- Keycloak access tokens are RS256 by default; the default `algorithms` cover it.

### The client address

luxel-host's rate limits key on the client's address. Behind Envoy every request comes from Envoy's
address, so list Envoy, and only Envoy, in `LUXEL_TRUST_PROXY`:

```sh
# The Envoy pods' addresses (here the gateway's pod CIDR); several entries are separated by commas.
LUXEL_TRUST_PROXY=10.42.7.0/24
```

A trusted proxy must overwrite or strip both client-supplied `X-Forwarded-For` and `Forwarded` headers.
luxel-host reads `Forwarded` only when `X-Forwarded-For` is absent. A proxy that writes only `Forwarded`
and passes through the client's `X-Forwarded-For` lets the client choose its address.

After the client-supplied headers have been cleared at ingress, Envoy can build the trusted chain
by appending the address it received the request from to `X-Forwarded-For`. Set `use_remote_address: true`
and leave `skip_xff_append` at its default of `false` in a hand-written bootstrap. For Envoy Gateway,
check your version's `ClientTrafficPolicy` reference. For requests from a listed peer, luxel-host reads
the selected header from the right, skips listed addresses, and keys on the first unlisted address. If a
cloud load balancer sits in front of Envoy, list its addresses as well so luxel-host walks past that hop.
Unlisted peers always use their socket addresses. A malformed entry stops the walk and uses a separate
bucket for the last trusted hop. See the
[production guide](production.md#read-route-rate-limits) for accepted address forms and trust-list limits.

## oauth2-proxy

With `--pass-access-token=true`, oauth2-proxy sends the provider's access token upstream as
`X-Forwarded-Access-Token`:

```ts
identity: {
  mode: 'gateway-jwt',
  issuer: 'https://sso.example.com/realms/acme',
  authorizedParty: 'oauth2-proxy', // the client id oauth2-proxy uses with your provider
  jwksUrl: 'https://sso.example.com/realms/acme/protocol/openid-connect/certs',
  tokenHeader: 'x-forwarded-access-token',
},
```

The access token must be a JWT signed by the provider; some providers issue opaque access tokens,
which cannot be verified this way. `--pass-authorization-header` sends the **ID token** as `Authorization:
Bearer` instead. Its `aud` is the client id, so with `tokenHeader: 'authorization'` set `audience` to
your oauth2-proxy client id.

## Cloudflare Access

Cloudflare Access signs its own token and sends it as `Cf-Access-Jwt-Assertion`. Its issuer is your team
domain, its key set is under `/cdn-cgi/access/certs`, and its `aud` is the application's AUD tag:

```ts
identity: {
  mode: 'gateway-jwt',
  issuer: 'https://your-team.cloudflareaccess.com',
  audience: '<the application AUD tag>',
  jwksUrl: 'https://your-team.cloudflareaccess.com/cdn-cgi/access/certs',
  tokenHeader: 'cf-access-jwt-assertion',
},
```

The browser also holds this token in a `CF_Authorization` cookie. luxel-host reads only the header,
never that cookie.

## Signing out

`<Logout>` ends the **Luxel** session and, by default, redirects to a public view
([Sessions](sessions.md)). **The real sign-out is the gateway's.** As long as the gateway keeps
forwarding a valid token, the next request opens a new Luxel session.

Declare the gateway's own sign-out path in `identity.signOutPath` to send the browser there:

```ts
identity: {
  mode: 'gateway-jwt',
  // … issuer, audience or authorizedParty, jwksUrl …
  signOutPath: '/oauth2/logout', // Envoy Gateway's logoutPath
},
```

With it, the `<Logout>` form first ends the Luxel session in the store and clears its cookie, then
answers `303` to that path, where the gateway ends its own session. When the store does not acknowledge
the end, the answer is the usual refusal and the browser is not sent on. Nothing of the request chooses
the destination: it is one value of the configuration, fixed at start.

`signOutPath` is **one absolute path of this origin** (the gateway answers on the app's own host): no
scheme, host, query or fragment, no encoding, no empty or dot segment, nothing under `/_luxel/`, at most
256 characters. The build and luxel-host refuse any other value (LUXEL-E024 at build; a start error), and
the message never repeats it. The page's `form-action 'self'` covers the redirect. An address on another
host, or one with a query (oauth2-proxy's `rd`), needs the general external destinations, which come in a
later release; until then, put that link in a page the gateway itself serves.

What each gateway's logout address ends depends on its configuration; check it against your provider:

- Envoy Gateway's `logoutPath` clears the gateway's own session. It also signs out of the provider only
  when the provider's end-session endpoint is configured or discovered.
- oauth2-proxy's `/oauth2/sign_out` clears oauth2-proxy's own cookies. The provider's session stays
  active, so the next visit can sign in again without a password, unless the `rd` parameter sends the
  browser on to the provider's end-session address.
- Cloudflare Access's `/cdn-cgi/access/logout` revokes the user's Access session across all Access applications; the domain it is called on decides which domain's cookie is cleared ([Cloudflare's session management](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/)).

The `<Logout>` form's `signOutPath` is the only external destination for now. A link (or a `<Logout>`)
to an address on another host needs **declared external destinations**, which come in a later release.

## What fails, and how

| Case | Answer | Log line (no value, no token) |
|---|---|---|
| Fetch Metadata marks a cross-site embedded request, or `Sec-Purpose` or `Purpose` marks a prefetch (including prerender) | 403 before the address limiter or identity gate | None |
| Invalid, expired, wrong `iss`/`aud`/`azp`, unknown `kid` with a healthy set, `alg` not allowed | 401 (`UNAUTHENTICATED` on `/_luxel/*`) | `luxel.identity.refused` with a reason code |
| Another subject's token with a session's cookie | 401; that session ends | `luxel.identity.refused` `another-subject` |
| The store does not acknowledge the close of the session a refused request carries (another subject's token, no token, an invalid token): 3 calls, then one `abandon` | 503, no data, nothing opened. When the abandon is not acknowledged either, the answer clears the cookie, and the session stays in the store until it expires, its user is revoked or a later close succeeds (GAPS.md) | `luxel.identity.session.close` (error), `luxel.identity.refused` `close-failed` |
| `identityPrincipal` returns null | 403 | `luxel.identity.refused` `principal` |
| Too many requests from one address (the bindings' `rateLimiter`, a bucket of its own) | 429, before the token is verified | none |
| Too many new sessions for one subject (30, then one every 2 s) | 429 | `luxel.identity.refused` `rate-limited` |
| The last JWKS fetch failed (unreachable, an error status, a body over 64 KiB, more than 32 keys, or an invalid set), and an unexpired set is cached | Usual verification for cached keys. Tokens naming a missing key get 503, with any session left as it was | `luxel.identity.jwks`, `luxel.identity.refused` `unavailable` for a missing key |
| The JWKS is unavailable and no unexpired set is cached | 503 for every gated request, including visitors. No session is opened, used or ended | `luxel.identity.jwks`, `luxel.identity.refused` `unavailable` |
| The session ended, or the token expired, while an event's body was read | 401; the event does not run | `luxel.identity.refused` |
| `identityPrincipal`, the session store or the rate limiter throws | 500; neither the error message nor the path is logged (they may quote values) | `luxel.identity.failure` with a fixed reason |
| The session closed between the host's check and your handler (adapters of `@luxel-framework/server`) | `UNAUTHENTICATED`; the transaction rolls back | none |
| The store does not give `identityKey` back | 503 | `luxel.identity.store` |
| The token expired, the key set became unusable or the user was revoked while a session was being opened (a page, a view's state, a visitor's session) | 401 (503 for the key set); the session just opened is closed again before the answer, no cookie is set | `luxel.identity.session.undone`, `luxel.session.undone`; `revoked-at-open` |
| A store call fails after a session was opened | 500; the session just opened is closed again first | `luxel.identity.failure` (the gate) or `luxel.failure` (a visitor open) |
| The token expired, the key set became unusable, the user was revoked or the store failed while the store was confirming a new session (nothing of the response had been written) | 401 (503 for the key set or the store), whole, with no cookie and no data, after the session was closed again in the store | `luxel.session.check` (warn: "a session whose confirmation was asked is closed again"), `luxel.session.undone` or `luxel.identity.session.undone`; `luxel.session.undo` or `luxel.identity.session.undo` (error) while the store does not acknowledge the close |
| The store's confirmation of a new session failed, did not answer within `LUXEL_OPEN_CONFIRM_MS` or answered ambiguously | 503, with no cookie, after the session was closed again | `luxel.identity.session.confirm` or `luxel.session.confirm` (error) |
| The store never acknowledged the close of a new session that it may have confirmed, within the session's deadline plus the clock margin | The same refusal, sent then; the session may stay in the store (its id was sent to nobody): when the request was refused before the check after the confirmation, until the store's sweep removes it `unusedMs` (30 minutes) after its delivery deadline; otherwise until it expires | `luxel.identity.session.orphan` or `luxel.session.orphan` (error) |
| The client left while the store was confirming a new session (nothing had been written) | That session is closed again in the store | `luxel.session.check` (warn: "the client left before the response that would have delivered a session was written") |
| The client left after the head of the response that delivered a new session | Nothing: the session was delivered with that head, and nothing is asked of the store after a head | none |
| A `HEAD` request that would open a session (a valid token and no session; a public page for a new visitor) | No session is opened and no cookie is set: a private page answers as it does without a session, a public page answers its headers | none |
| A static form whose identity stopped holding while its single-use token was being spent | 401 (503 for the key set); the form does not run and its token stays spent: the page asks for a fresh form token on its next send | none |

No token, claim value, subject or session id is ever logged by the framework, and no token is written into a
page. A sign-out (the route or an event that signs out) whose user is revoked while its session is being ended
answers 401 with the clearing cookie and nothing the handler produced.

### Monitor key-set health

Probe `/healthz` on each luxel-host node and read the `jwks` field from its JSON response in gateway-jwt mode.

| JSON `jwks` value | Key-set status | HTTP status when other readiness checks pass |
|---|---|---|
| `ok` | An unexpired set is available and the last fetch succeeded | 200 |
| `stale` | The last fetch failed and the cached set remains usable | 200 |
| `failing` | No usable set is available. Signed-in requests get 503 until a fetch succeeds | 200 |

Warn on `stale` and page on `failing`. Check the `luxel.identity.jwks` logs for fetch errors. Probes
return the current state immediately and can trigger a due retry in the background.
See [Alerting on the identity provider](production.md#alerting-on-the-identity-provider).

## In production

- Route every request through the gateway. luxel-host trusts the provider's keys, so anyone who reaches
  it directly with a valid token for your client is that user. That includes the user's own token, taken
  from the gateway's session.
- `jwksUrl` must be https (`LUXEL_ENV=production` refuses http): whoever can change the key set can sign
  in as anyone. The one exception is a cluster service address with `jwksHttpInCluster: true`.
- Set `LUXEL_TRUST_PROXY` to the gateway's address or CIDR, so the address limit applies per client
  ([The client address](#the-client-address)). Without it, every request comes from the gateway's address
  and shares one bucket.
- With several nodes, the PostgreSQL store is shared. Each node keeps its own JWKS cache and
  its own limit on new sessions per subject (in memory, at most 10 000 subjects kept).
- Nothing here makes Luxel production ready or conformant with any standard. It has had no external
  security review.

## Tested

- `packages/gateway/test/jwt.test.ts`, `identity.test.ts`, `identity-hardening.test.ts` and
  `identity-outage.test.ts`: the verifier, the key set cache and the identity gate, at unit level.
- `packages/server/test/server.test.ts`: the in-transaction session check of the server adapters.
- `tests/sessions/pg-identity-key.test.mjs`: the PostgreSQL store keeps the binding, refuses an open that
  overlaps a revocation, refuses an abandoned id and bounds its counters (needs a PostgreSQL; run in the
  measurement container: see GAPS.md for which revision).
- `packages/compiler/test/identity-config.test.ts`: `luxel build` refuses a key set URL with credentials, a
  query or a fragment, and any unknown field or wrong kind of value in `identity`.
- `tests/security/s13-5-gateway-id.test.mjs` (SEC-GATEWAY-ID): the real host, each refusal with its
  control, each header through a forwarding proxy.
- `tests/security/s13-5-gateway-matrix.test.mjs` and `tests/sessions/pg-identity-matrix.test.mjs`: the
  support matrix: each refused combination stops the host with its code before anything is served, and the
  supported ones (memory, PostgreSQL) start and serve.
- `tests/security/s13-5-gateway-undo.test.mjs`: a session opened for a request is closed again when a check
  after the store call refuses or a store call throws; a static form re-checked after its token is spent.
- `tests/security/s13-5-gateway-s1k.test.mjs`, `-s1l.test.mjs`, `-s1m.test.mjs`: revocations racing with an
  open, opens whose answer is lost, forged identity headers, the token kept out of logs, pages and stored
  event results. The PostgreSQL store's interleavings there run on a fake pool that models its statements
  (not on PostgreSQL).
- `packages/gateway/test/identity-pilot.test.ts`: an in-cluster http key set apart from a public issuer,
  `azp` without `aud`, and `session.identity`.
- `npm run test:identity:keycloak` (H-GATEWAY-ID): Keycloak in a container, a gateway stand-in running
  the OIDC code flow, each configurable header; and (`npm run test:identity:envoy`, also part of it) a real
  Envoy proxy (1.33.6, a hand-written static bootstrap with the `envoy.filters.http.oauth2` filter,
  `forward_bearer_token` and `use_refresh_token`) in front of luxel-host: the sign-in, the forwarded token
  and the session it opens. The missing and the expired token go through a test-only pass-through route
  (the filter itself never forwards them). They need docker.

Envoy Gateway (its Kubernetes control plane and `SecurityPolicy`), oauth2-proxy and Cloudflare Access
themselves were **not tested** in this repository; the Envoy run uses a hand-written filter configuration.
Their settings above follow each product's documentation. A browser's cookie handling and TLS termination
in front of the host are not tested either.

## Reference

From `@luxel-framework/gateway`:

- `parseIdentityConfig(value, { production })`: the configuration check (throws on a problem).
- `defineIdentityPrincipal(fn)`: types your `identityPrincipal` in a TypeScript bindings module.
- `IDENTITY_TOKEN_HEADERS`: the three header names `tokenHeader` accepts.
- `createJwtVerifier(options)` and `createJwksCache(options)`: the verifier and its key set cache. They
  know nothing about HTTP requests or sessions; the native OIDC sign-in of a later release reuses them.
- `JWT_ALGORITHMS`, `DEFAULT_JWT_ALGORITHMS`: what can be allowed, and what is by default.
