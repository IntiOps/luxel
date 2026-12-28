# Security

Luxel puts every business decision on the server and keeps the browser's part small and generic. This
page describes what the framework checks, in what order, what it sends, and, just as important, what
it does not protect against.

Nothing here claims conformance with OWASP, WCAG or any other standard, or that Luxel is production
ready. An external security review is still pending.

## The model in five lines

1. The server is the only authority: it computes, formats and decides everything.
2. The browser runs universal runtime modules with no app code (ASEF = 0).
3. One endpoint takes business events: `POST /_luxel/event`. The gateway checks every request before
   any handler runs.
4. Every event declares who may send it (deny by default), and every id it carries is re-checked
   against the session's scope.
5. Pages that hold user data are never cached by shared caches; public files are hashed and immutable.

## The order of checks

Luxel-host checks for [cross-site embeds and prefetches](#cross-site-embedded-requests) before the
gateway checks below.

For `POST /_luxel/event` on a view with a session, cheapest and least revealing first:

1. **rate limit** (per session, or per client address without one). Without a session the state load,
   event, sign-out and page routes take the address's token before any answer, a refusal included: one
   budget per address (route redirects have a bucket of their own) ([Sessions](sessions.md#rate-limits) lists what is not limited);
2. **Fetch Metadata**: a cross-site request is refused;
3. **Origin**: it must be exactly this host's origin, with the request's scheme (https; http only on
   loopback). Behind a TLS proxy on a loopback name, the proxy's `X-Forwarded-Proto` gives the scheme;
4. **Content-Type**: `application/json`;
5. **size** limit;
6. **session**: from the `__Host-` cookie;
7. **CSRF**: the `X-CSRF-Token` header must match the token derived from the session;
8. **grammar** of the request (the closed VSA grammar);
9. **protocol version**;
10. **view**: the event names its view;
11. **view token**: signature, view, build, session, expiry. The inputs of the event are read against the
    view's manifest before it, but a request whose token does not verify is answered about its token
    (`TOKEN_INVALID` or `TOKEN_EXPIRED`, recovery `refresh`) whatever its inputs are (since `0.6.0`): a page of
    an older build is told to read its state again, not that its input is wrong;
12. then the framework: the event's policy and the object scope of every id, input kinds, idempotency,
    resource versions, and your business rules, in one transaction for a write.

Static public views follow their own order, with Fetch Metadata **and** Origin both required and a
single-use form token instead of a session (see [Sessions](sessions.md#static-public-views)).

## Dynamic surface contracts

Luxel-host checks runtime proposals against the single view configured in
`surfaces.<id>.contract`. A proposal naming another view receives `422` before the host
registers it. A shared projection can be restored only for its configured surface and contract.

Static views and views with an `identity` field are ineligible as surface contracts in both cookie
and gateway-jwt mode. Surface events use the ordinary session event path and the configured
contract's authorization, rate limits and input validation. See [Dynamic surfaces](surfaces.md).

## CSRF, Origin and Fetch Metadata

- The CSRF token is derived from the session id: it changes with every sign-in and is never stored.
  The runtime sends it in a header on every event.
- Origin is checked on every event and on `POST /_luxel/logout`.
- The form of `<Logout>` has no CSRF header: see [The sign-out form](#the-sign-out-form).
- Fetch Metadata (`Sec-Fetch-Site`): a request marked cross-site is refused. On session views a
  request without Fetch Metadata is left to the Origin and CSRF checks; on static views it is refused.
- The view token travels in the `Avt` header. It is not a CORS-safelisted header, so a cross-origin page
  cannot send it without a preflight, and the gateway never grants one (it sends no
  `Access-Control-Allow-*` header).

### Cross-site embedded requests

In both cookie and gateway-jwt mode, luxel-host returns a fixed `403` when `Sec-Fetch-Site: cross-site`
marks a request other than a top-level navigation (`Sec-Fetch-Mode: navigate` and
`Sec-Fetch-Dest: document`). It also returns `403` when `Sec-Purpose` or `Purpose` contains the
`prefetch` token, including for prerenders and requests that look like top-level navigations.
The host refuses before using any rate-limit budget, reading credentials or contacting the session
store. Health checks and build files are exempt.

| 0.2.0 known limitation | Severity | Follow-up |
|---|---|---|
| Same-site sibling origins, browsers without Fetch Metadata, attacker-driven top-level navigations and other clients sharing an address can still spend the same address-based budget. Proxies that strip `Sec-Fetch-*` disable cross-site embed detection. Prefetch detection needs the `Sec-Purpose` or `Purpose` header to reach the host (a proxy that strips it disables the check), and older vendor-specific prefetch markers are not recognised. Servers calling `gateway.handle()` directly keep the original check order, without the host's early cross-site or prefetch refusal. | Low | 0.3.0 |

### Browsers without Fetch Metadata

Session views fall back on Origin and the session's CSRF token when a browser sends no Fetch Metadata.
**Static forms** (a sign-in without a session) do not: they require `Sec-Fetch-Site: same-origin`.
Supported for static forms: Chrome/Edge 76/79+, Firefox 90+, Safari 16.4+. Older browsers are told
so (`403`). Use a non-static sign-in if you must support them ([Sessions](sessions.md#browsers)).

### The sign-out form

`<Logout>` is a form the browser submits on its own, so its request cannot carry the CSRF header, and
the form holds no token (the template is public). `POST /_luxel/logout` accepts a request that says it
is a navigation (`Sec-Fetch-Mode: navigate`) only with all of this, and only when the app has a
`<Logout>`:

1. `Sec-Fetch-Site: same-origin`, present. A page of another site, of a sibling subdomain
   (`same-site`), a sandboxed frame or a `data:` document cannot make a browser send it, and a script
   cannot set it. A browser that sends no Fetch Metadata cannot use the form (the same browsers as a
   static form, above); nothing falls back to a weaker check.
2. `Sec-Fetch-Dest: document`: the page's own navigation, not a frame.
3. `Origin`, present: this origin, or `null`. Pages are served with `Referrer-Policy: no-referrer`,
   and under that policy the Fetch standard has a browser write `Origin: null` in a form's
   navigation, so `null` is accepted beside `Sec-Fetch-Site: same-origin`; any other origin is
   refused whatever the rest says.

The session cookie is `SameSite=Strict` besides: a cross-site navigation does not carry it. This is one
proof less than an event has (no token): what such a request can do is end the session of the person
who pressed the button, and nothing else. The answer is `303` to an address the build fixed; the
query, the body and the headers of the request are never read to make it, so it cannot be turned into
a redirect to another site. A request without a session gets the same `303` and changes nothing. Every
other request to this route (a script's) keeps the checks of an event, CSRF header included.

## View tokens

Each page carries a view token: an HMAC-SHA256 that binds the **view**, the **session** and the
**build** of the view (the hash of its manifest). It is a token of the view's version, not an
authentication token.

- An event with a token of another view, another session or another build is refused. The gateway
  decodes the event's indices against the manifest of that build only.
- Tokens expire (`LUXEL_VIEW_TOKEN_TTL_MS`, 15 minutes by default) and are re-issued with the state.
- Keys come from `LUXEL_VIEW_KEYS=kid:base64secret[,kid:base64secret…]`, at least 32 random bytes each,
  the same on every node. The first key signs; all verify, so keys rotate without signing anyone out
  ([checklist](../production.md)).

## Object authorization

Roles say which events a session may send. Scope functions say which objects. Every id an event
carries (its `param`, a select value, a select column of a rows input) is re-checked by the app's scope
function for its resource kind, inside the event's transaction, before the handler runs. An id outside
the scope gets the same answer as an id that does not exist. See
[Server](server.md#object-authorization-scopes).

## Idempotency and versions

- A write claims its event id in the same transaction as its effect: a retried or duplicated event gets
  the stored answer, never a second effect.
- Every write is compared with the current version in its transaction, under the lock scope its view declares
  (`lockScope`, required since 0.2.0-beta.1, ADR-068), and a write moves that version (unless every write has a `lock`, where the app's locked rows decide): a write sent at
  any other is refused with `STATE_CONFLICT`. A read is never refused for its version.

## A closed grammar: no HTML travels

- Views are compiled from a closed set of components. No HTML, no handler comes from a view, and no URL
  except a `<Link>`'s address: a view id of this app, fixed at build time, checked by the build
  (`LUXEL-E059`), by the structural check (an `href` must be a view id, so it holds no scheme, host,
  path or query) and by luxel-host at start-up (the view must be one it serves).
  A `<Logout>`'s form posts to one constant address, the framework's sign-out route (`/_luxel/logout`).
  The structural check accepts a form with an `action` in that exact shape only: `method="post"`, that
  address, and one submit button with a text; no field, no second button, no `name` or `value`, and no
  element anywhere may carry a `form` attribute. The runtime leaves only that form to the browser.
- Slots are text, enumerated attributes (`state` + `stateClasses`), numbers (`Chart`, `Bar`) and input
  values only. Data aimed at `id`, `name`, `style`, `href`, `src`, an event handler or any free attribute
  is `LUXEL-E043`.
- The server fills slots with escaped text. Messages and texts are always painted as text, never as
  HTML. `javascript:` URLs are never accepted.

### The structural markup check

What a compiled template may contain is checked by parsing it, not by searching it for patterns
([ADR-054](../adr/ADR-054-structural-markup-check.md)). `luxel build` (before it writes a template),
`luxel check` (on a build) and `luxel-host` (at start-up, before it serves a view) parse every template,
every collection item template and every number-list child with a conformant HTML5 parser (parse5,
pinned) and walk the tree the parser builds:

- **Allowlists.** Only the elements the compiler writes (`main`, `section`, `header`, `footer`,
  `figure`, `div`, `p`, `span`, `strong`, `h1`, `h2`, `output`, `label`, `form`, `input`, `select`,
  `button`, `ul`, `ol`, `li`, `table`, `thead`, `tbody`, `tr`, `td`, `th`; in SVG, `svg`, `g`, `rect`),
  each with its own attributes and a rule for each value (`type` of an input is `text`, `password` or
  `date`; a class list is class tokens; SVG geometry is numbers). There is no URL-valued attribute,
  no `style`, no event attribute and no foreign element beyond those three SVG ones. `<template>`,
  `<option>` and `role="alert"` are allowed only where the projector writes them.
- **Literal markup.** No parse error, no comment, no CDATA, and the tree must be the markup as written:
  nothing implied (a `<tbody>` the parser inserts), ignored (a `<td>` outside a table), moved (foster
  parenting) or closed by the parser instead of by its own end tag. That is where parsers, and browsers,
  disagree; compiled markup never relies on it.
- **Character references** are decoded by the tokenizer before any value is checked, so
  `java&#x09;script:` and `&colon;` are seen as what they are. Only unambiguous references are accepted
  (numeric ones, and `&amp;` `&lt;` `&gt;` `&quot;` `&apos;` `&nbsp;`, each with its `;`).
- **Holes.** Each item template is assembled with typed sample values and checked in the very element
  its items are written into; filled with escaped hostile data instead, its tree must keep exactly the
  same shape (a hole in an unquoted value or in an attribute name changes it). At start-up the host also
  checks that its split points are the parser's, and fills the whole page once with samples and once
  with hostile data: the same tree.

A template that fails is refused: `luxel build` reports LUXEL-E022, `luxel check` reports LUXEL-E022 on
the template file, and `luxel-host` does not start. The check costs nothing per request. A differential
fuzzer compares the tree the check accepts with the tree Chromium, Firefox and WebKit build
(`tests/fuzz/markup-diff.mjs`).

## CSP, hashes and Trusted Types

Every page is served with a strict Content-Security-Policy:

```text
default-src 'none'; script-src '<hash of each runtime module the page loads>';
style-src 'self' '<hash of the inline page CSS>'; img-src 'self'; font-src 'self';
connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none';
require-trusted-types-for 'script'; trusted-types 'none'
```

- `script-src` lists only the hashes of the runtime modules this page's manifest needs. No inline
  script runs without its hash, and no app script exists to allow.
- The inline CSS is allowed by its hash. Inline style attributes are not allowed, which is why `style`
  is not a prop.
- Since `0.6.0`, `style-src` also holds the hashes of two constant styles the host writes into every
  document for the link of a page whose runtime does not start
  ([Production](production.md#when-a-pages-runtime-does-not-start)), and a document with pending values holds
  one more ([Server](server.md#a-load-may-leave-values-pending)). Each is the same for every app, page and
  request of a framework version; none holds anything of the app, the session or the request.
- Trusted Types are required and no policy may be created: no code on the page can assign strings to
  HTML sinks.

## The security headers Luxel sends

On pages and static files:

| Header | Value |
|---|---|
| `Content-Security-Policy` | As above |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `no-referrer` |
| `Permissions-Policy` | Camera, microphone, geolocation, payment, USB, serial, HID, Bluetooth, clipboard read and display capture all disabled |
| `X-Frame-Options` | `DENY` |
| `Cross-Origin-Opener-Policy` | `same-origin` |
| `Cross-Origin-Resource-Policy` | `same-origin` |

On state and event JSON answers: `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`,
`Cross-Origin-Resource-Policy: same-origin`.

The session cookie is `HttpOnly`, `Secure`, `SameSite=Strict`, with the `__Host-` prefix.
Handlers receive an opaque `session.id` in every identity mode. Hand-written view adapters under
`bindings.views` and session bindings and hooks receive the raw session ID, which is a secret.
Never store it in application data or render it. The host screens dynamic answers for the
requester's session cookie. A framework-built event adapter that detects the cookie in its result
refuses the answer before committing the write.

Together these cover the 10 items of the common list the project measures against (CSP, Trusted Types,
COOP, CORP, nosniff, `frame-ancestors`, Referrer-Policy, and the cookie's HttpOnly, Secure and
SameSite). `luxel-host` does not send `Strict-Transport-Security`; set it at your TLS terminator.

## Caching

- Filled pages and state answers are private: `Cache-Control: no-store`, `Vary: Cookie`.
- Templates, slot maps, CSS and runtime modules are public, hashed and immutable.
- All manifests use `Cache-Control: private, no-cache` with an ETag. A browser must revalidate its
  copy before reuse. Session-owned surface manifests check ownership before revalidation.
  See [manifest caching and the shared-cache purge on upgrade](production.md#caching).
- A static public page holds no user data and uses `Cache-Control: public, no-cache` with an ETag.
- No user data is kept in browser storage (`localStorage`, `sessionStorage`, IndexedDB, Cache Storage).

## Logs

Per-request logs omit cross-site embeds and prefetches refused by the host's early check. Logs never
carry a view token, a CSRF token, a session id, a cookie or a body. A session appears as a prefix of a
hash of it.

## Start-up refusals

With `LUXEL_ENV=production`, `luxel-host` refuses to start (exit 1, a reason that names no value) when
`LUXEL_VIEW_KEYS` is missing or a key is malformed or shorter than 32 bytes, when `LUXEL_NODES` is above 1
without shared stores, when the configuration is invalid, or when `LUXEL_STREAM` is set. `luxel dev`
refuses to run at all with `LUXEL_ENV=production`.

## luxel check policies

`npm run build` runs `luxel check`, which proves these from the build:

| Policy | What it checks | Code |
|---|---|---|
| `asef` | No app-specific executable code is published | `LUXEL-E031` |
| `jsBudgetKiB` | Executable JavaScript per page (Brotli) | `LUXEL-E030` |
| `maxCollectionItems`, `pageSize`, `maxRows`, `maxOptions` | Bounds of lists, pages, rows, options. A collection declared `page: false, maxItems: n` in the contract is exempt from `pageSize` only, and the check lists it ([Collections](collections.md#a-short-fixed-list-longer-than-the-page-size)) | `E032`, `E048`, `E046`, `E047` |
| `maxPayloadBytes` | The largest event request a view can produce | `LUXEL-E033` |
| `allowedEvents`, `allowedComponents` | What views may send and use (`<Logout>` is `Logout`, a `<Link>` counts as `Text`) | `E034`, `E035` |
| `exposure` | Secrets, internal host names, secret environment values, server-only names and state paths in public outputs | `E027`, `E036`, `E037`, `E038` |
| `publicMaxDataClass` | The most sensitive data class a public view may show | `LUXEL-E039` |

`initialTransferKiB` and `scalability` need a measurement and are reported as NOT VERIFIABLE STATICALLY
(`LUXEL-W002`).

The exposure check finds the kinds of leak it knows. A clean report means "no leaks of these kinds",
not "no leaks".

Since 0.2.0-beta.1 the build (`LUXEL-E027`) and `luxel check` read each public output as written and
with the escapes of its format decoded: CSS escapes and percent-encoding in a stylesheet (`demo\.heading`
is the name `demo.heading`), character references in a template or an SVG, JSON escapes in a manifest or
a slot map. The build judges every state path of the contract, bound to a zone or not.

Not read (GAPS.md): a value in base64, a value split over several elements or tokens, a named character
reference for a character outside ASCII, and the names the host writes into a page from
`luxel.config.json` (asset file names, view ids).

## What Luxel does NOT do

- **It does not protect data from whoever controls the browser.** Authorization, scopes, validation
  and versions are enforced on the server. The experimental Canvas renderer (Luxel Visual) provides
  no browser-side security boundary.
- **It does not compute in the browser.** Totals, pages, searches, chart scales, formats and versions are
  the server's, by design. The cost is a round trip for every recalculation, page or search, and every
  read event carries its security context.
- **It does not push.** Data that changes on the server is polled.
- **It does not keep user data in browser storage**, so the browser cache cannot revalidate user data
  the way an ETag-based client can.
- **It does not hydrate, and does not run components per request.**
- **It does not log detail** (0.2.0-alpha.1, ADR-065): framework lines carry fixed events and allowlisted
  fields only (route template, method, status, durations, codes); keep your own logger for more. Text your
  handlers put in a refusal reaches the client as written, unless it quotes the request's session id, its
  store key or token, or holds a run of 43+ base64url characters (the grammar of a bundled store's session
  id and store key, whatever its letters) or of 32+ with 2 digits or 4 capitals: that refusal becomes the
  generic 500; its code, recovery and numbers must be the protocol's (else the same 500). A short custom
  session id of another request is not detected (known gap). Start failures print `startFailure(error)`: a
  [start-up code](reference/start-up-codes.md) and parameters from closed sets, never a value.
- **It is not certified or conformant with WCAG or OWASP**, and it is not "production ready" by claim:
  nothing in the project proves it. Treat the [deploy checklist](../production.md) as a checklist, not
  a guarantee.

The full list of claims, each with its evidence and conditions, is in [docs/claims.md](../claims.md).
