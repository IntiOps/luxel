# Sessions

Sessions are the framework's job. Your handlers say who signs in (`ctx.signIn`) and when a session
ends (`ctx.signOut`). They never read or write a cookie. This page covers where sessions are kept,
sign-in and sign-out, static public views (a sign-in page without a session), rate limits, the replay
guard, and running several nodes.

## How a session works

- The session id is 256 random bits. It lives only in an `HttpOnly`, `Secure`, `SameSite=Strict`
  cookie named `__Host-luxel_session`. The `__Host-` prefix makes the browser require `Secure` and
  `Path=/` and forbid a `Domain` attribute, so a sibling subdomain cannot set it.
- The id is **never stored**. A store keeps a hash of it.
- The CSRF token is **derived** from the id (another hash). No store keeps it; it is the same on every
  node, and a new id gives a new token.
- Signing in **rotates** the id: the previous one stops resolving (no session fixation).
- Logout and revocation happen in the store, so with a shared store every node refuses the session on
  its next request. Expiry is checked on every request.
- Default lifetimes: 30 minutes for an anonymous session, 8 hours for a signed-in one.

## The three session stores

Export one from `server/bindings.mjs` as `sessionStore`.

### Memory: one process

```js
import { createMemorySessionStore } from '@luxel-framework/gateway';
export const sessionStore = createMemorySessionStore();
```

Use it for development and for a single node. A restart of `luxel-host` signs everyone out (under
`luxel dev` a session survives the host restart a server edit causes: see
[Tooling](tooling.md#the-development-session-files)). It is not shared, so the
host refuses `LUXEL_NODES` above 1 with it in production. It keeps at most 50 000 live sessions by
default (`maxSessions`) and sweeps expired ones itself. Lifetimes can be changed with
`{ lifetimes: { anonymousMs, authenticatedMs } }`.

### PostgreSQL: several nodes, or restarts that keep sessions

```js
import pg from 'pg';
import { createPgSessionStore } from '@luxel-framework/postgres';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
export const sessionStore = createPgSessionStore({ pool });
```

One table (`luxel_session` by default; `table` changes it), created at start-up under an advisory lock
so several nodes can start at once. Logout, revocation and expiry are rows deleted or filtered.
`createPgSessionStore` takes any pool with `query(text, values)`, such as node-postgres' `Pool`.

`create-luxel` does not add `@luxel-framework/postgres` or `pg` to a new app. Install them yourself; until Luxel is
on npm, the adapter comes from the packed tarball:

```sh
npm install <path-to-luxel>/.packs/luxel-framework-postgres-<version>.tgz pg
```

### Delegated: your backend owns sessions

When an existing backend already keeps sessions (for example a JWT it issued), luxel-host can keep
nothing and ask the backend:

```js
import { createDelegatedSessionStore, httpSessionDelegate } from '@luxel-framework/gateway';

const { SESSION_BACKEND_URL: url, SESSION_BACKEND_SECRET: secret } = process.env;
export const sessionStore = createDelegatedSessionStore(httpSessionDelegate({ url, secret }));
```

The backend implements five operations, each keyed by the hash luxel-host sends (it never sees the
session id or the cookie): `open`, `validate`, `revoke`, `revoke-user`, `purge`. Behind a gateway
(`identity.mode: "gateway-jwt"`) it also implements `revocation-epoch`, `abandon` and `confirm`, and `open`
becomes conditional: an `open` carrying `revocationEpoch` that no longer matches the user's counter, or whose key
was abandoned (a tombstone kept until the `until` it was given), is refused with 409 and stores nothing. An `open`
there also carries `pendingUntil`: the session ends by itself at that time unless `confirm` removed it first (see
behind-a-gateway.md for the full contract).
`httpSessionDelegate` calls them as `POST <url>/<op>` with a JSON body and `Authorization: Bearer
<secret>`, server to server. The backend decides whether a session is still valid; luxel-host checks the
expiry too. You can also pass your own `SessionDelegate` object instead of the HTTP one; one with a `now()` (the
backend's clock, epoch ms) gives luxel-host a reference clock to check its own against at start
([clock margin](production.md#clock-margin)). `httpSessionDelegate` has none.

When a gateway in front of the app signs people in (Envoy Gateway with Keycloak, oauth2-proxy,
Cloudflare Access), luxel-host opens sessions from the JWT the gateway forwards: see
[Luxel behind a gateway](behind-a-gateway.md). In stage S1-A that mode runs on the memory and PostgreSQL
stores only: a delegated store is refused at startup there (`LUXEL-M002`, [support matrix](support-matrix.md)).

### Which one

| Situation | Store |
|---|---|
| Development, tests, one node where a restart may sign people out | Memory |
| Several nodes, or sessions that survive restarts | PostgreSQL |
| An existing backend keeps and revokes its own sessions | Delegated |

## Sign-in: ctx.signIn

```ts
export const login = defineEvent(events.sessionLogin, async ({ username, password }, ctx) => {
  if (username.trim() === '' || password === '') return ctx.reject('VALIDATION', ctx.message('missing'));
  const user = await checkCredentials(username, password);
  if (!user) return ctx.reject('VALIDATION', ctx.message('invalid'));
  return ctx.signIn({ userId: user.id, roles: ['user'], displayName: user.name }).navigate('contacts');
});
```

After the answer, the framework opens a **new** session (new id, new CSRF token), drops the session
the request carried if any, and sets the cookie. The handler checks the credentials; the framework
handles everything about the session.

What the template does that you should keep:

- one message for an unknown user and a wrong password;
- the same work in both cases (it runs scrypt against a dummy hash for an unknown user), so neither
  the answer nor its time tells who exists.

The framework cannot enforce these for an arbitrary handler: they are yours.

The sign-in event is `publicEvent()`, or `anyone()` in a screen file. In the template it is
`anyone({ effect: 'read' })`: it reads the user store and changes no business data.

`displayName` is kept by the session store and is never a secret. Handlers see `ctx.session` as
`{ id, userId, roles }` only: to show a name, read it from your user store by `userId` in the load.

## Sign-out

Three ways. Each ends the session in the store (on every node) and clears the cookie.

- **`<Logout>`**, a sign-out button that needs no JavaScript:

```tsx
import { Logout } from '@luxel-framework/ui';

<Logout to="login" className="button">Sign out</Logout>
```

  The compiler writes a form of its own, `<form method="post" action="/_luxel/logout">` with one submit
  button. The browser submits it; the server ends the session and answers `303` to the page of `to`.
  With the runtime loaded it works the same way: the runtime leaves this form to the browser.

  - `to` is a public view of the app (`public: true`), fixed when you build; without it, the view's
    `loginView` (`login` by default). The visitor has no session when they arrive, so a private view
    or a page is refused (`LUXEL-E066`): the host would only redirect it to its own `loginView`. The form does not carry it: the build writes the address into the host's
    config (`logout: "/<variant>/<view>"`, the variant of `home`), and the answer never reads where to
    go from the request. So **an app has one destination**: every `<Logout>` names the same one, a
    route served in the variant of `home`, or the build stops (`LUXEL-E066`).
    If that view has a `path` ([Routes](concepts.md#routes)), the address in the config is still its id
    address; the host answers it with a redirect to the path, like any id address of a view with a path.
  - The form holds no token and nothing of the session, so the view's template stays public and the
    same for everyone. What the server asks of the request instead is in
    [Security](security.md#the-sign-out-form).
  - It is a text zone (`id`, default `logout`), styled with `className` (the button's). It cannot be
    inside a form (`as="form"`) or in a collection's item template, and it exists only in filled pages
    (variants with `projection: 'slots'`): a view served in another kind of variant signs out with an
    event (`LUXEL-E066` says so).
  - It needs `sessionStore` in the bindings (the host does not start without one).
  - For `policies.allowedComponents`, `luxel check` counts it as `Logout`, not as a `Text`: a policy that
    sets the list must name `'Logout'` to allow it (`LUXEL-E035` otherwise). Without the policy every
    component is allowed.

- **An event**, when signing out has something else to do (the handler runs first):

```ts
export const logout = defineEvent(events.sessionLogout, async (_input, ctx) => ctx.signOut().navigate('login'));
```

  In a screen file: `signOut: s.event({ policy: allow(USER, { effect: 'read' }) }, async (_input, ctx) => ctx.signOut().navigate(login))`,
  sent by an `<Action event={events.signOut}>`. An event needs the runtime (JavaScript).

- **The framework route from a script** `POST /_luxel/logout`: same origin, with the CSRF header, and
  the same checks as an event (rate limit, Fetch Metadata, Origin, session, CSRF). It answers 204 with
  the cookie cleared and `Clear-Site-Data: "cache"`.

An administrator can end every session of a user with `sessionStore.revokeUser(userId)`. Expired
sessions are deleted by `sessionStore.purgeExpired()`; run it on a schedule with a shared store (the
memory store sweeps itself). Under `identity.mode: "gateway-jwt"` the same sweep also deletes a session
opened for a request and never read after its confirmation, 30 minutes after its delivery deadline (the store
option `unusedMs` of the memory and PostgreSQL stores, default `DEFAULT_UNUSED_SESSION_MS`): the confirmed orphan of
[Behind a gateway](behind-a-gateway.md), whose id was sent to nobody. A delivered session is always read after its
confirmation before its cookie is sent, so this sweep never ends one.

## Routing by session

```ts
views: {
  login: { public: true, static: true, identity: 'username' },
  contacts: { loginView: 'login' },
},
```

- `loginView`: where an anonymous visitor of a private view is sent.
- `public: true`: the view accepts anonymous sessions.
- `whenAuthenticated`: for a public (non-static) view, where a signed-in user is sent instead.

## Static public views

A sign-in page shows no user data. Luxel can serve it as a **static** page: the same bytes for everyone,
with no session before the sign-in succeeds.

```ts
login: { public: true, static: true, identity: 'username' },
```

- `static` needs `public: true` and cannot be combined with `whenAuthenticated` (the page cannot depend
  on who asks). `identity` must name an input of the view's events. Otherwise: `LUXEL-E051`.
- The host fills the page **once** at start-up, with what its load returns without a session (or no
  load at all). It serves it without reading the Cookie header, without opening a session and without
  `Set-Cookie`, as `Cache-Control: public, no-cache` with an ETag: any cache may store it and must
  revalidate it.
- A page with anyone's data is never static.
- **Its load has no session** (Sprint 11). A static view's `defineLoad` gets a context without
  `session`: no user, no roles, no scopes. Reading them fails the build (`LUXEL-E056`, also in
  `luxel check`), and at run time `ctx.session` throws, so the host does not start. Show only what is
  the same for everyone.
- **A static page is part of the build.** `luxel sign --prepare` fills it and records its hash. If its load
  returns something else at start-up (the time, a database row, an edited module), a production host
  refuses to start.

### Browsers

A static form needs **Fetch Metadata** (`Sec-Fetch-Site`). There is no session CSRF token to fall
back on. Supported: Chrome and Edge 76/79 and later, Firefox 90 and later, Safari 16.4 and later.
Checked in Chromium 159, Firefox 159 and WebKit 27.2 (`tests/browsers`, Sprint 11). An older browser
gets `403 FORBIDDEN` with a message that says it needs a current browser.

If your users include older browsers, keep the sign-in view **non-static** (drop `static: true`).
It then gets an anonymous session and its CSRF token, and Origin and that token protect it, as before
Sprint 10. That costs a session row per visit of the sign-in page. Keep `identity` on it: since
Sprint 11 (red team RT-1) the per-address and per-account sign-in limits apply to non-static sign-in
views too, and a public view whose handler calls `ctx.signIn` without `identity` gets a build warning
(`LUXEL-W004`).

### How the form is protected without a session

There is no session, so there is no session CSRF token. Instead, right before each send, the runtime
asks the gateway for a **form token** (`GET /_luxel/view/<id>`, which opens no session for a static
view). The token is signed, bound to the view and its build, valid for 2 minutes, single use, and stored
nowhere when issued.

The event (`POST /_luxel/event`) is accepted only if, in order:

1. the general rate limit (by client address) passes;
2. `Sec-Fetch-Site: same-origin` is present **and** `Origin` names this host (both required);
3. `Content-Type: application/json` and the size limit;
4. the protocol version is compatible;
5. the body decodes against the view's manifest and the `Avt` header carries a token;
6. the form token verifies (signature, view, build, key, expiry);
7. the **sign-in rate limit** passes: one bucket per client address and one per account (the value of
   the input named by `identity`, trimmed and lower-cased, hashed);
8. the **replay guard** claims the token's nonce: a token is used once, whatever the handler answers.

What stops a cross-site sign-in attempt is what the browser enforces: Fetch Metadata and Origin, which
a page cannot forge, and the custom `Avt` header with a JSON content type, which a cross-origin page
cannot send without a CORS preflight that the gateway never grants. The form token is not a secret
(anyone can get one); it bounds time, form, integrity and replay.

### Why there is no session before sign-in

- No session row is created per visit, so the store grows only with real sign-ins.
- There is no id to plant through the sign-in page (no fixation), and a session cookie the request
  carries is dropped on success, never adopted.
- One page for everyone: a shared cache may store it, because it holds no user data.

The trade-offs: a browser without Fetch Metadata cannot sign in through a static form (see Browsers),
and anyone can spend an account's sign-in bucket (10 attempts, then one every 6 seconds by default).

### When someone spends an account's limit: `accountLimit`

The per-account limit slows down guessing a password. It also lets anyone slow down the real user, by
sending wrong passwords for that account. Choose what a spent account bucket does (Sprint 11):

```ts
login: { public: true, static: true, identity: 'username', accountLimit: 'delay' },
```

| `accountLimit` | When the account's bucket is spent |
|---|---|
| `'refuse'` (default) | `429` until it refills: the real user waits too |
| `'delay'` | The attempt waits for the account's next slot (at most 6 s), then goes on. The wait holds no exclusive slot (red team RT-3: an attacker with two addresses used to keep the one waiting slot and lock the victim out). The real user signs in a few seconds later |
| `'handler'` | The attempt goes on, and the handler sees `ctx.throttled === true`: ask for a second factor or a CAPTCHA before `ctx.signIn`. A handler that never reads `ctx.throttled` fails the build (`LUXEL-E057`, RT-4) |

The per-address limit refuses in every mode.

```ts
export const login = defineEvent(events.sessionLogin, async ({ username, password, code }, ctx) => {
  if (ctx.throttled && !(await secondFactorOk(username, code))) return ctx.reject('VALIDATION', ctx.message('secondFactor'));
  // …
});
```

## Rate limits

| Binding | What it limits | Default |
|---|---|---|
| `rateLimiter` | Every event and logout, by session or client address; a read answered in parts takes one token per pending value from a bucket of its own (`p:<session>`), is answered whole when they are missing and is never refused for it (0.3.1, ADR-072); and, by client address, every request without a session on the routes listed below (`a:<address>`, one budget per address), plus route redirects in a bucket of their own (`r:<address>`); an address that is no route is not limited (Sprint 13.5, A8) | Memory: a burst of 30, refilling 10 per second |
| `publicRateLimiter` | Static events per address and sign-in attempts per account on static and non-static public views | Memory: 10 attempts, then one every 6 s |
| `anonymousRateLimiter` | Events from anonymous sessions on public views, per address (IPv6 per /64) | Memory: a burst of 30, then one per second (RT-1) |
| `sessionStartLimiter` | Anonymous sessions started, per address (IPv6 per /64) | Memory: a burst of 600, then 10 per second (RT-2) |
| `loadRateLimiter` | Page and state loads, per session, or per address without one (Sprint 12, RT-6) | luxel-host: the configured `rateLimiter` (global when it is shared); otherwise memory: a burst of 30, then 10 per second |

**Warning:** static views do not have a per-view limit yet (row C23, moved after 0.2.0 stable by criteria note 9). `publicRateLimiter` is shared by sign-in and static views' events, so loosening it for a busy static view also loosens sign-in throttling for every account. Keep its sign-in settings and put a separate limit for the busy view in the reverse proxy instead.

The memory session store keeps anonymous sessions under their own cap (`maxAnonymousSessions`, half
of `maxSessions` by default); they only evict each other, never a signed-in session (RT-2).

With several nodes, an in-memory limiter multiplies the limit by the number of nodes. Use the shared
PostgreSQL limiter, which takes each token with one atomic statement:

```js
import { createPgRateLimiter } from '@luxel-framework/postgres';

export const rateLimiter = createPgRateLimiter({ pool, capacity: 30, refillPerSecond: 10 });
export const publicRateLimiter = createPgRateLimiter({ pool, capacity: 10, refillPerSecond: 1 / 6, table: 'luxel_login_bucket' });
```

A request without a session (none, expired or invalid) spends one token of its client address's
`rateLimiter` bucket, `a:<address>`, before it gets any answer on these routes: the state load
(`/_luxel/view/…`), the event and sign-out routes, any other `/_luxel/` address, pages (the redirect to
the sign-in page included), a page address with another method (`405`), and a dynamic surface's page and
both manifest routes (in memory and from the shared store). These share that one budget, so a burst from
one address gets `429` with `Retry-After` whatever it asks for (Sprint 13.5, A8).

- A route redirect (an id address's `302`, a trailing slash's `308`) spends from a bucket of its own per
  address, `r:<address>` (the same size), not from `a:<address>`.
- An address that is no route (`404`) is not limited.
- A request that carries no `Cookie` header takes its address token before the session lookup, so once the
  budget is spent it causes no lookup at all. A request with a cookie is looked up first (its bucket is its
  session's); when no session matches, it then spends the address token: a cookie that matches no session
  still costs one lookup per request.
- A malformed event (another method, a query string) or a sign-out with another method is refused without a lookup.
- A limiter or session resolver that fails (it throws or rejects) gets `500`.

The host refuses [cross-site embeds and marked prefetches](security.md#cross-site-embedded-requests)
before charging any rate limit. The built-in `/favicon.ico` fallback goes through this check and
uses no rate-limit budget. Public files (hashed, immutable), `/healthz`, an address that is no route
(`404`), and the `421` / `503` a host answers for a name it does not serve or a revoked build also
use no rate-limit budget. The default memory limiters keep at most `DEFAULT_LIMITER_KEYS` (100 000)
buckets each (the least recently used goes first). The PostgreSQL limiter removes idle rows but
has no such bound.

**Behind a proxy**, every request comes from the proxy's address, so every client shares one address
bucket: every client without a session then shares one budget (30, then 10 a second by default), and a
burst from one of them gets `429` for all of them. Set `LUXEL_TRUST_PROXY` to your proxy's address or
CIDR (several, separated by commas, behind several proxies). For a request from a listed peer the host
reads `X-Forwarded-For` from the right, skips the listed proxies and takes the first address that is not
one. A request from any other peer keeps its socket address: a client that reaches the host directly
cannot choose its address with a forged header. There is no trust-all value: `1`, a CIDR wider than /8 (IPv4) or /16 (IPv6)
or entries that together cover more than a /6 (IPv4) or /14 (IPv6) refuses to start.

## Replay guard

The replay guard remembers spent form tokens of static views until they expire. The default is in
memory, bounded at 100 000 entries. When it is full of unexpired entries it **refuses** new claims
(sign-ins wait until entries expire, at most 2 minutes): it never forgets a spent token early. Filling
it takes 100 000 accepted sign-in attempts within 2 minutes, through the per-address limits. Measured
in Sprint 11: about 0.2 µs per claim in memory, and about 0.4 ms and 120 bytes per claim in
PostgreSQL, swept after expiry. With several nodes a token could be spent once per node, so use
the shared one:

```js
import { createPgReplayGuard } from '@luxel-framework/postgres';
export const replayGuard = createPgReplayGuard({ pool });
```

It keeps one row per nonce hash until the token expires, claimed with one atomic statement.

## Several nodes

With `LUXEL_ENV=production` and `LUXEL_NODES` above 1, required bindings must declare `shared: true`.
Share `sessionStore`, `rateLimiter` and `revocations`, plus `loadRateLimiter` if you supply it.
Static views use a shared `replayGuard`. Static views and public sign-in views that name an `identity`
use a shared `publicRateLimiter`. Use shared `anonymousRateLimiter` and `sessionStartLimiter` for public
non-static views and public dynamic surfaces, or when supplying either binding. [Production](production.md#before-more-than-one-node)

The template's bindings carry the multi-node setup as comments:

```js
import pg from 'pg';
import { createPgRateLimiter, createPgReplayGuard, createPgRevocationList, createPgSessionStore } from '@luxel-framework/postgres';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
export const sessionStore = createPgSessionStore({ pool });
export const rateLimiter = createPgRateLimiter({ pool, capacity: 30, refillPerSecond: 10 });
export const publicRateLimiter = createPgRateLimiter({ pool, capacity: 10, refillPerSecond: 1 / 6, table: 'luxel_login_bucket' });
export const anonymousRateLimiter = createPgRateLimiter({ pool, capacity: 30, refillPerSecond: 1, table: 'luxel_anonymous_bucket' });
export const sessionStartLimiter = createPgRateLimiter({ pool, capacity: 600, refillPerSecond: 10, table: 'luxel_session_start_bucket' });
export const replayGuard = createPgReplayGuard({ pool });
export const revocations = createPgRevocationList({ pool });
```

Any node can serve a session through the shared session store. Use a shared surface store if your app serves
dynamic surfaces. Replace the starter's in-memory event store with one backed by the same database on every
node so idempotency holds across nodes. [The event store contract](server.md#the-eventstore-contract)

### Normalized inputs (Sprint 12)

`views.<id>.normalize` maps input names to `"NFKC"`, `"NFC"` or `"none"`. The gateway removes
zero-width characters (U+200B–U+200D, U+2060, U+FEFF) and control characters other than tab and line
breaks, then applies the Unicode normal form, before the sign-in limits and before your handler sees
the value. NFKC also folds compatibility forms (full-width letters and other look-alikes), so
`ｖｉｃｔｉｍ` and `vic\u200Btim` are the account `victim`. A view's `identity` input is NFKC by default;
write `normalize: { username: "none" }` to keep it as typed. Use it for names people compare by eye
(a payee, a reference); a free-text note is better left as written.
