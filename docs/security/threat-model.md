# Luxel threat model

Status: updated for `0.2.0-beta.2` (2026-12-07). First written in Sprint 11 (2026-12-01) for VSA 0.9.0,
for the external review (`docs/security/review-pack/`) and the red team (Sprint 11 report). The
external security review is still pending. Each
mitigation names the test that checks it. This document makes no claim of conformance with OWASP or
anything else.

## 1. What Luxel is, in one paragraph

A TSX view is compiled once into a public template, a slot map and a manifest (`docs/spec/compiler-ir.md`).
Per request, `luxel-host` fills the template's slots with escaped text from the app's handlers and
adds a resume block. The page loads one universal runtime (the same bytes for every app). The runtime
resumes the painted page, writes values the server sends and sends events. `POST /_luxel/event` is
the only endpoint that changes anything. The browser computes nothing and decides nothing, and it
receives no code of the app (ASEF = 0).

## 2. Assets

| Asset | Where | Why it matters |
|---|---|---|
| A person's data (balances, records, what they searched) | App database; filled pages; state and event answers | Confidentiality |
| The effect of an action (a payment, a change) | App database, through `defineEvent` writes | Integrity; exactly once |
| Sessions | Session store (only the hash of the id; the CSRF token is derived) | Whoever holds a session acts as its user |
| Idempotency claims, stored answers and applied versions | The app's event store | A replayed event must get the stored answer; a stale write must change nothing |
| View keys (`LUXEL_VIEW_KEYS`) | Host environment | Mint view and form tokens |
| Signing key (`LUXEL_SIGNING_KEY`) | Separate signing environment only | A build signed with it is accepted by production hosts |
| The build (templates, manifests, runtime, handlers bundle) | Host file system | What every visitor's browser runs and sees |
| Availability of the host and its stores | — | Rate limits, bounded work per request |

## 3. Actors

| Actor | Capabilities assumed |
|---|---|
| Anonymous Internet user | Any HTTP request, any body, any header except those a browser sets for a third-party page; many addresses (botnets) |
| A malicious web page visited by a signed-in person (CSRF) | Makes the browser send requests with the person's cookies, within what browsers allow cross-site |
| A signed-in user acting against others (IDOR, escalation) | A valid session of their own; full control of their own browser (they can read and send anything the page can) |
| A same-site sibling (another subdomain) | Can set cookies for the parent domain, can make same-site requests |
| An agent producing dynamic surfaces | Writes arbitrary JSON that `luxel check` judges (ADR-017) |
| Someone with write access to the deployed files, not to the signing key | Changes, adds or removes files on a host |
| A network attacker | Out of scope behind TLS (the session cookie is `__Host-…; Secure`; TLS is the terminator's) |
| The operator and the host machine | Trusted (see §7) |

## 4. Trust boundaries

1. **Browser ↔ luxel-host.** Everything from the browser is untrusted: path, headers, cookies, body.
   The browser receives no secret beyond its own session cookie (HttpOnly) and per-page tokens that
   are bound to the page.
2. **luxel-host ↔ app handlers and bindings.** The gateway decodes and authorizes before a handler
   runs, and handlers return state paths, never HTML. Handler code, the bindings module and the app's
   own server modules are trusted app code, covered by the provenance. What the framework checks for
   every event, and what a hand-written adapter must check itself, is in §4.1.
3. **luxel-host ↔ gateway identity** (`identity.mode: "gateway-jwt"`). A trusted gateway signs the
   person in and forwards the provider's token; luxel-host verifies it on every request that uses a
   session and binds the session to its subject. Identity headers are never read. luxel-host trusts
   the provider's keys, so traffic must reach it only through the gateway (§5.8).
4. **luxel-host ↔ session store.** Trusted and shared between nodes; keys are hashes. With gateway
   identity and the PostgreSQL session store, every session is opened sealed until its delivery is
   decided: a sealed session is returned only to the request that opened it, and it is unsealed once,
   before the response head, never for a refused request (§5.8).
5. **luxel-host ↔ event store** (the app's database). Trusted. Each write runs in one transaction that
   claims the event id, locks what it changes under the view's `lockScope`, compares the version, runs
   the handler and stores the answer. A custom event store must keep that contract; the framework
   checks the declarations it can at start-up, but cannot verify a custom store's behaviour.
6. **luxel-host ↔ other stores** (rate limits, replay guard, revocations). Trusted and shared between
   nodes. Keys are hashes.
7. **Build pipeline ↔ hosts.** The build is signed (ed25519). A production host refuses any file that
   differs from the signed provenance (ADR-048). The build and `luxel check` refuse a public output
   that spells a server state path, a server-only name or a secret, also with the escapes of its
   format decoded (`LUXEL-E027`).
8. **Agent ↔ luxel check.** A dynamic surface is untrusted JSON; only what passes the grammar and the
   policies is projected.

### 4.1 Framework guarantees and what hand-written adapters must do

For every view whose events and loads are written with `defineEvent` and `defineLoad` (the framework's
adapters), the framework enforces, with no app code:

| Guarantee | How |
|---|---|
| Authorization, deny by default | Every event and every view load declares a policy (`allow([...])`, or `publicEvent` / `publicLoad` when meant); roles are checked before the handler runs. |
| Object scope | Every id an event carries (its param, a select, a select column of a rows input) is re-checked against the session by the app's scope function, in the same transaction, before the handler runs; another scope answers like a missing id. |
| Inputs | The contract's fields are re-validated by kind (integer, date, select key, required, rows bounds); the wire grammar is closed (unknown fields refused). |
| Exactly once | A write claims `(user, event id)` in the same transaction as its effect; a duplicate gets the stored answer, never a second effect. A read has no event id and stores nothing. |
| Stale writes | Every write is compared with the current version under its view's `lockScope` (`'user'` or `'view'`, required); a stale write changes nothing (`STATE_CONFLICT`, 409). |
| Session liveness | Under gateway identity the session is checked after the body is read, and again inside the event's transaction before the commit. |

**Hand-written adapters** (the `views` binding: low-level adapters that speak the zone protocol
directly) give up the framework's typed paths, policies, scopes, idempotency and version checks. Until
the host enforces load and event policies for every bindings module (planned for a later 0.2.0 beta), a
hand-written adapter **must** do these itself:

1. **Per-event authorization.** On the server, check that this session may send this event and act on
   this record, for every event and load. Otherwise any signed-in user can act on any record.
2. **Idempotency by event id.** Claim the event id in the same transaction as the effect and answer a
   repeat with the stored answer. Otherwise a retry or a double send applies twice.
3. **Parameter-key validation.** Accept only the keys and types the view expects, and refuse anything
   else before using it. Otherwise unexpected fields reach the handler or the backend behind it.
4. **Under gateway identity:** declare `checksSessionInTransaction: true` and call `event.sessionLive()`
   inside the transaction, as its last step before the commit; luxel-host refuses to start a
   hand-written adapter that does not declare it (`LUXEL-S053`). A custom event store must declare
   `callsBeforeCommit: true` and call `options.beforeCommit(tx)` last before COMMIT (else `LUXEL-S050`).

Prefer `defineEvent`: a view cannot have both a hand-written adapter and `defineEvent` handlers.

## 5. Threats and mitigations, by component

### 5.1 Event endpoint (gateway)

| Threat | Mitigation | Test |
|---|---|---|
| CSRF on a session view | `__Host-` cookie SameSite=Strict; Origin must be this host; Fetch Metadata (when sent) must be same-origin; `X-CSRF-Token` derived from the session; custom header `Avt` and JSON content type force a preflight the gateway never grants | `tests/security/matrix.test.mjs`, `sprint9.test.mjs` |
| Login CSRF on a static form | Origin AND `Sec-Fetch-Site: same-origin` required; `Avt` + JSON (preflight); single-use form token bound to view and build | `sprint10.test.mjs` (SEC-S10), red team |
| Session fixation | No session before sign-in (static); sign-in always rotates (new id, old one dropped); `__Host-` (no Domain) | SEC-S10 |
| Replay of an event | Writes: idempotency key claimed in the same transaction as the effect; reads have no effect (VSA 0.9); form tokens single use | `matrix.test.mjs`, `reads.test.mjs`, SEC-S10 |
| Replay of a form token after its nonce left the memory guard | The guard refuses when full instead of evicting (ADR-049) | `static-review.test.mjs` |
| Token of another view, build, session or key | MAC over view, build (manifest hash + build digest), session binding, key id; expiry | `sprint7.test.mjs`, `provenance.test.mjs` |
| IDOR: an id of another user | Every id an event carries (param, select, row column) is re-checked by the app's scope function before the handler runs; another scope answers exactly like a missing id | `sprint7.test.mjs`, `authz-matrix.test.mjs`, `reads.test.mjs` |
| Privilege escalation (role) | Deny by default: every event has a policy; roles checked before the handler | `authz-matrix.test.mjs` |
| A private view loaded by a role that should not see it | Every view declares `load: allow([...])` or `load: publicLoad()` (LUXEL-E058 otherwise); the roles are checked before every page and state load (Sprint 12, S12-5) | `s12-debt.test.mjs` |
| Stale writes | Every write is compared with the current version in its transaction, under the lock scope its view declares (`lockScope`: `'user'` or `'view'`, required since 0.2.0-beta.1, ADR-068); a stale write changes nothing (`STATE_CONFLICT`, 409); reads are never compared | `matrix.test.mjs`, `tests/security/p4-*.test.mjs` |
| A view with a write event and no valid `lockScope`, or a custom event store without the version contract | Fails closed: `LUXEL-E067` at `luxel build` and `luxel check`, `LUXEL-S048` at `luxel-host` start, `LUXEL-S047` for a store missing the required functions | `tests/security/p4-lock-scope.test.mjs`, `p4-start-up-codes.test.mjs` |
| A write that does not advance the loaded version in a view mixing writes with and without `lock` | Needs a store that declares `rollsBackOnThrow: true` (else `LUXEL-S047`); `LUXEL-S049` rolls the write back and frees its event id | `tests/security/p4-version-advance.test.mjs` |
| A read that writes | No event id; read-only context and connection; LUXEL-E055 at build, and at run time reading a read's event id throws (Sprint 12) | `reads.test.mjs`, `s12-debt.test.mjs` |
| Malformed or hostile body | Closed grammar (unknown fields refused), bounded sizes and counts, no prototype keys at any depth, plain text only | `wire-fuzz.test.mjs`, differential fuzzing (SEC-FUZZ-DIFF) |
| Brute force on sign-in | Per-address and per-account limits (global with a shared limiter) | SEC-S10 |
| Account lockout by others | `accountLimit: delay | handler` (the app may add a second factor) | `static-review.test.mjs` |
| User enumeration | The app's handler answers one message for an unknown user and a wrong password and does the same work; the template does | SEC-S10 (the template) |
| Cost DoS (expensive events) | Size limit, rows per request, pages bounded, rate limit per session and address | `sprint7.test.mjs` (limits) |
| Floods of page and state loads | Every load takes a rate-limit token per session or address, global over nodes with the shared limiter (Sprint 12, RT-6). Sprint 13.5 (A8, ADR-066): without a session, the state load, event, sign-out, other `/_luxel/` addresses, pages (their `405` included), a dynamic surface's page and its manifests (with their refusals) first spend a token of the address's bucket (`a:<address>`), one budget per address; route redirects (`302`, `308`) spend from a bucket of their own (`r:<address>`); an address that is no route (`404`) is not limited. A request without a `Cookie` header takes its token before the session lookup. Open: a cookie that matches no session costs one lookup per request (GAPS) | `s12-debt.test.mjs`, `tests/cluster/production.test.mjs`, `s13-5-anon-limit.test.mjs` |
| Look-alike names (zero-width or compatibility characters) | `views.<id>.normalize` per input; identity inputs NFKC by default; zero-width and control characters removed before the limits and the handler (Sprint 12, RT-13) | `s12-debt.test.mjs` |
| A forged `Host` (DNS rebinding, Host-based cache poisoning) | `LUXEL_HOSTS`, required in production: any other Host gets 421 before anything runs (Sprint 12) | `s12-debt.test.mjs` |

### 5.2 Pages and the projector

| Threat | Mitigation | Test |
|---|---|---|
| XSS through data | Slots are filled only with escaped text by slot kind; no slot may hold an id, a name, a style, an `on*` attribute, a URL, `srcdoc`, `formaction` (compile-time refusal); since Sprint 12 every template, item part and number-list child is parsed (parse5) and checked against allowlists of what the compiler writes, at build, in `luxel check` and at host start (ADR-054); the state is validated before filling | `slots-projector.test.mjs`, `mxss.test.mjs`, `markup-structural.test.mjs`, `markup-diff.test.mjs` (differential against Chromium, Firefox and WebKit), forbidden-slots corpus, the projector fuzz target |
| A link to another site, a `javascript:` address or an open redirect through a link | `<Link to>` compiles to `<a href="<view id>">`, fixed at build time and checked against the app's routes (LUXEL-E059); no slot can write `href`; the structural check accepts `href` on `<a>` only and only a view id (no scheme, host, path, query or fragment can match); luxel-host refuses to start when a link names a view it does not serve (Sprint 12.1, ADR-058) | `s12-1-link.test.mjs` |
| A page of another site signs the user out (CSRF on the sign-out form), or turns the answer into a redirect to another site | `<Logout>` compiles to `<form method="post" action="/_luxel/logout">`, with no token (the template is public). The route accepts a navigation only with `Sec-Fetch-Site: same-origin`, `Sec-Fetch-Dest: document` and an `Origin` that is this origin or `null` (pages have `Referrer-Policy: no-referrer`); no Fetch Metadata, no form. The cookie is `SameSite=Strict`. The answer is 303 to one address fixed at build (LUXEL-E066) and held in the host config: the request's URL, body and headers are never read to make it. A script's request keeps the CSRF header (Sprint 12.3, C15). Residual: one proof less than an event (no token); the effect is limited to ending the session | `s12-3-logout.test.mjs`, `tests/e2e/s12-3-logout.spec.mjs` |
| Script injection | CSP with the hashes of the runtime modules and the import map only; `require-trusted-types-for 'script'; trusted-types 'none'`; the runtime contains no `eval`, `Function`, `innerHTML` or `document.write` | `tests/conformance/capabilities.test.mjs` (H-SPEC), `lint-rules.mjs` |
| A style the page did not ship, or a looser style policy, through the generated link of a page with pending values (ADR-073 amendments 4 and 5) | The host writes one constant `<style>` into a document that holds pending values and allows it by hash: `style-src` of that document has one more source expression, `'sha256-XwKHSYfQXj8Lbffd69grCCt96lDANrvVtGhkSz5WxUo='` in this version (`'sha256-YK0XaWSg8CbdDXBRfPu5U9y9ZJy6KNBU/YTY8Qigp54='` in 0.5.0; one rule was added in 0.6.0, ADR-078), the same for every app, page, session and request. Nothing of the app, the request or the session is in the style or in the link (its address is the route's with the constant mark `?whole`; its text is one of two fixed texts of the framework, chosen by the page's `lang`). No directive is added or removed; `script-src` is unchanged; no `'unsafe-inline'` or `'unsafe-hashes'`. A document without pending values has neither the style nor the hash. What the hash allows: that exact style text in any `<style>` of that document, nothing else | `tests/security/load-parts-host.test.mjs` ("amendment 4": the style is the constant, its hash is in the policy, every other directive equals the whole document's, the whole document does not allow it; hostile query strings, `Referer` and `X-Forwarded-Host` reach neither the link nor the refresh) |
| A style the page did not ship, a looser style policy or a link to another address, through the link every document carries for a runtime that does not start (ADR-078, since 0.6.0) | The host writes two constant `<style>` elements into every document (one of them inside `<noscript>`) and allows each by hash: `style-src` of every document has two more source expressions, `'sha256-XP7QbS844RMRTkzQQFvRvzFYAlwpl5rpjut/9C3rXdg='` and `'sha256-SDTN8jLm2gHZ1hzphvVWxge1lu1Zznt2yyuqBVeCzmU='` in this version (`'sha256-db66oBFkuXnG35EK3xYcNHy5vlwq1iJvNrK4+mIZjZo='` instead of the second on a document with pending values), the same for every app, page, session and request. Nothing of the app, the request or the session is in the styles or in the link: its address is the page's address in the route table, refused when the document is assembled unless it is a fixed path of lower-case segments; its text is one of the two fixed texts of the framework, escaped. No directive is added or removed; `script-src` is unchanged; no `'unsafe-inline'` or `'unsafe-hashes'`; no script was added, inline or as a file. What each hash allows: that exact style text in a `<style>` of the document, nothing else. Residual: an app rule that matches an `[aria-live]` element after a view's element can show or hide the link; it cannot change its address | `tests/security/load-parts-host.test.mjs` ("ADR-078": the exact `style-src` and `script-src` of a document with and without pending values; hostile query strings, `Referer` and `X-Forwarded-Host` reach no link), `tests/conformance/start-again.test.mjs` (every page of the lab and of the starter; the same document for every session), `packages/gateway/test/start-again.test.ts` (the address rule, the escaping) |
| A page of one user served to another by a cache | Filled pages, state and answers are `no-store` with `Vary: Cookie`; only public files are cacheable. Since `0.2.0-beta.2` view manifests are not public files: they are `Cache-Control: private, no-cache` with an ETag (revalidated, `304`), and only runtime modules, templates and public assets keep the immutable cache. After upgrading, purge manifest entries a shared cache stored under an earlier release | `tests/cluster/cache.test.mjs` (SEC-CACHE), `tests/security/manifest-cache.test.mjs` |
| A static page that shows someone's data | Its load has no session (E056 and run-time guard); the page is part of the signed build | `static-review.test.mjs`, `provenance.test.mjs` |
| A public output that spells a server state path, a server-only name or a secret | `luxel build` and `luxel check` read each public output as written and with the escapes of its format decoded (CSS escapes, character references, JSON escapes, percent-encoding), and judge every state path of the contract (`LUXEL-E027`). Coverage is not complete (§6) | `packages/check/test/exposure-forms.test.ts`, `packages/compiler/test/exposure-forms.test.ts` |

### 5.3 Runtime (browser)

The runtime is not a security boundary: whoever controls the browser controls it. It must still not
make an honest page unsafe.

| Threat | Mitigation | Test |
|---|---|---|
| An answer that injects markup | Answers are decoded with the closed grammar and written with `textContent` | differential fuzzing, `mxss.test.mjs` |
| An answer that renames or duplicates an item | An op's state carries no key (fixed in Sprint 11) | fixture `f01-item-op-state-with-key` |
| Loading a module the page did not declare | A closed list of import specifiers; SRI on the manifest; CSP hashes | `tests/conformance/capabilities.test.mjs` |
| Data left in browser storage | No storage API in the packages (decision 9) | `lint-rules.mjs` |

### 5.4 Build, provenance and deployment

| Threat | Mitigation | Test |
|---|---|---|
| A changed, added or removed app or dependency file | A built-in-only bootstrap checks the signature and the full standalone tree by path before loading the gateway. The host then checks served bytes. | `provenance.test.mjs`, `provenance-tree.test.mjs`, `provenance-resolution.test.mjs` |
| An unsafe start environment or writable module resolution paths | Production refuses known unsafe Node and loader settings and uses the service account's actual write permissions to check the release, ancestors and home. | `provenance-resolution.test.mjs` |
| A build signed by an unknown or retired key | Only `LUXEL_PROVENANCE_KEYS` verify; dropping a key stops its builds from starting | `incident.test.mjs` |
| A compromised build already deployed | `luxel revoke <digest>`: every node of it serves 503 within a poll; its tokens fail elsewhere | `provenance.test.mjs` |
| Abuse of one feature of a sound build | `luxel contain` (0.6.0): every node refuses the declared writes, one event or one view from its next poll, checked before the handler and before the event id is claimed; the list belongs to an operator role the host cannot write as (`LUXEL-S066`) | `containment.test.mjs` (security, critical, cluster) |
| A node that cannot read the revocation or containment list (a malformed row counts as a list it cannot read; the table's constraints refuse to save one) | It keeps the last list, reports `controls: stale`, and past `LUXEL_CONTROL_STALE_MAX_MS` refuses declared writes. A host whose containment tables do not exist does not start (`LUXEL-S067`) | `containment.test.mjs` |
| Secrets in the public build | The exposure scan and `process.env` refused in views (E038, E054); the decoded exposure check (`LUXEL-E027`, §5.2) | H-EXPOSURE, `react-mistakes.test.ts`, `exposure-forms.test.ts` |
| A start-up refusal that prints a configured value, a diagnostic's text or a file path | A failed start reports a stable code (`LUXEL-Sxxx`) with parameters from closed sets (`HostStartError.code`, `HostStartError.params`) | `tests/conformance/start-up-codes.test.mjs` |
| Non-reproducible build (cannot be checked by a third party) | `scripts/reproducible-build.mjs`; two environments compared, and since Sprint 12 two platforms (darwin-arm64 and linux-x64) byte for byte | Sprint 11 and 12 reports |

### 5.5 Development server

| Threat | Mitigation | Test |
|---|---|---|
| `luxel dev` exposed or run in production | Refuses `LUXEL_ENV=production`; generates a throwaway key; listens on loopback by default | SEC-S10, red team |
| Compiler errors used for XSS in the dev page | Escaped, under a closed CSP | SEC-S10 |

### 5.6 Dynamic surfaces (agents)

| Threat | Mitigation | Test |
|---|---|---|
| An agent's JSON that injects markup, events outside the contract, unbounded lists, lower data class | Closed grammar and policies before projection; untrusted text only in `data` of diagnostics | `sprint7.test.mjs`, the surface fuzz target |
| A proposed or stored surface selects a contract other than the one named by its configured route | The host checks the binding before registration. Static forms and sign-in views are ineligible in cookie and gateway-jwt mode. Surface events keep the configured contract's authorization, rate limits and input rules. | `rt3b-1-surface-contract.test.mjs` |
| A malformed surface that crashes the checker | Every field type-checked (a numeric `bind` crashed before Sprint 11) | `fuzz-regressions.test.mjs` |

### 5.7 Supply chain

| Threat | Mitigation | Evidence |
|---|---|---|
| A compromised runtime dependency | The runtime has no third-party dependency | `docs/security/dependency-audit.md` |
| Known vulnerabilities | `npm audit`: 0 at every severity (Sprint 12) | same |
| Tampered packages | Lockfiles with integrity for every entry; the provenance's SBOM | same, ADR-048 |
| Secrets in the history | Scanned (gitleaks, trufflehog) | `docs/security/secret-scan.md` |

### 5.8 Identity from a trusted gateway (Sprint 13.5, ADR-065)

Only with `identity.mode: "gateway-jwt"`. The gateway (Envoy Gateway, oauth2-proxy, Cloudflare Access)
signs the person in and forwards a JWT of the identity provider; luxel-host verifies it on every request
that uses a session.

| Threat | Mitigation | Test |
|---|---|---|
| Forged identity headers (`X-User-*`, `X-Actor`, `X-Forwarded-User`…) | Never read; without a token they are logged by family, never by value | `tests/security/s13-5-gateway-id.test.mjs` |
| `alg: none`, HS256 signed with the public key, an algorithm not allowed | An allowed list of asymmetric algorithms; `none`/HS\* refused in the configuration; symmetric keys never loaded | `jwt.test.ts`, SEC-GATEWAY-ID |
| A token signed by another key, an unknown `kid`, a key injected through `jku`/`x5u`/`jwk` | Keys only from the configured JWKS URL, by `kid`, of the type the algorithm needs | `jwt.test.ts`, SEC-GATEWAY-ID |
| A token of another client of the same provider (Keycloak `aud: account`) | `azp` and/or `aud` required by the configuration | SEC-GATEWAY-ID |
| An expired or not-yet-valid token | `exp`, `nbf`, `iat` with a bounded skew; the session closes | SEC-GATEWAY-ID, H-GATEWAY-ID |
| A stolen session cookie, with the thief's own token or with none | The session is bound to the token's subject: another subject's token or no token ends it | SEC-GATEWAY-ID, H-GATEWAY-ID |
| A provider outage or a tampered key set fetch | Cached keys verify only until the original expiry after a failed fetch. Unknown `kid` returns 503 during a failure. A successful refresh removes retired keys immediately. Fetches use HTTPS in production (except the explicitly configured in-cluster HTTP URL), reject redirects and bound the streamed body. Retries use bounded backoff | SEC-GATEWAY-ID, `jwt.test.ts`, `identity-hardening.test.ts`, `rt3b-3-jwks-failure.test.mjs` |
| A provider outage used to end sessions (a malformed token, an algorithm not allowed, two token fields, no token) | With no usable key set the gate returns the generic 503 and touches no session. While cached keys still hold, the usual refusals and session checks apply | `identity-outage.test.ts`, SEC-GATEWAY-ID |
| A cached verification reused after a key rotation under the same `kid`; a key set read in part; a duplicated `kid`; malformed UTF-8 in a token | A cache hit needs the very key that verified; a set over 32 keys refused whole; a `kid` named twice trusted for no key; a fatal UTF-8 decoder | `jwt.test.ts` |
| An event in flight acting after its session ended or its token expired | The session is checked again after the body is read, before dispatch, and inside the event's transaction right before the handler (adapters of `@luxel-framework/server`; a hand-written adapter that skips `sessionLive` keeps a window: GAPS) | SEC-GATEWAY-ID (concurrent), `identity.test.ts`, `server.test.ts` |
| Verification or session opening driven by requests the host refuses anyway | Route (well-formed manifest addresses only), every header-only event refusal, Origin/CSRF header and address bucket before verification; events never open sessions; bounded caches evict in constant time | SEC-GATEWAY-ID |
| Two subjects sharing a binding (lone surrogates); a required claim met by an inherited property; two token header fields | Malformed subjects refused; own properties only; raw header fields counted | `identity-hardening.test.ts`, SEC-GATEWAY-ID |
| A session opened for a request that is refused, or whose delivery is uncertain (PostgreSQL session store) | Every session is opened sealed until its delivery is decided; a sealed session is returned only to the request that opened it, before its deadline; the gate unseals once, after the final read and before the response head, never for a refused request; if the store cannot unseal, the answer is a generic 503 with no cookie and no session is usable on any node (ADR-065 §26) | `tests/security/b3-seal-gate.test.mjs` |
| A token, a claim value, a path or a store's error in a log line or a page | Never logged or written; refusals are generic; a gate failure is logged with a fixed reason only (no path, no exception message); `luxel build` refuses a `jwksUrl` with credentials, a query or a fragment, and writes only known `identity` fields | SEC-GATEWAY-ID, `identity-config.test.ts` |

Not protected: a request that reaches luxel-host directly with a valid token for the client (route all
traffic through the gateway); revocation inside a token's lifetime; the gateway's own session and
sign-out.

## 6. What Luxel does NOT protect

- **Data from whoever controls the browser.** A user (or malware on their machine) can read and send
  everything their own page can. Templates, tokens and the absence of app code are not protection.
- **Weak authentication in the app.** Password storage, the second factor and the account recovery
  belong to the app's handlers and backend. Luxel gives the hooks (`signIn`, `accountLimit:
  'handler'`), not the policy.
- **The app's authorization rules.** Luxel enforces the roles and scopes the app declares. A wrong
  scope function is the app's bug.
- **Enumeration through the app's handler.** The framework cannot make an arbitrary handler answer
  the same way.
- **A compromised host or operator.** Provenance proves what starts. It does not protect a running
  process from whoever controls it.
- **What containment does not reach.** A write admitted before a node applied an entry; reads under
  read-only; a write hidden inside a load or inside an event declared as a read (sign-in is declared
  as a read: read-only does not stop it, containing the sign-in event does); one session or one
  visitor. An isolated node of a revoked build still serves reads and pages. A node's confirmation of
  an entry is its own statement, and the host's role still owns the build revocation table.
- **Denial of service by volume.** The rate limits and bounds keep each request's cost small. A flood
  is the network's and the balancer's problem.
- **The TLS terminator, HSTS, the balancer, backups.**
- **Old browsers without Fetch Metadata** on static forms. They are refused. Use a non-static sign-in.
- **What a hand-written adapter or a custom store does not do.** The framework's guarantees (§4.1) hold
  for its own adapters and stores. A hand-written adapter must authorize, deduplicate and validate
  itself; the framework checks a custom store's declarations, not its behaviour.

### Known limitations of 0.2.0-beta.2

Each one is listed with its mitigation in the
[release notes](../release/notes-0.2.0-beta.2.md#known-limitations). In short:

- App and adapter refusals with free-text messages can reveal request-specific identifiers: use fixed
  refusal messages.
- Sealed sessions rely on the pool destroying a connection released with an error (`node-postgres`
  does); stores without `unseal`, and `0.2.0-alpha.1` hosts, do not seal.
- Version checks: per-scope applied-version rows are never swept; a write that does not move its locked
  row is not detected.
- The exposure check does not cover every encoding or a value split across parts of a file: keep
  server-only names and secrets out of stylesheets, templates and asset names.
- A successful start still prints view-key ids and the port.
- Read routes: the framework limits anonymous page loads and view state reads per client address (a burst of 30,
  then 10 per second) and signed-in loads per session; it does not limit compiled manifests and other build files,
  `404` answers, `/healthz` or the favicon. Add a per-address rate limit in the reverse proxy as well.
- Events keep a 16 KiB body limit, but other POST routes do not refuse an oversized declared body early, and an
  oversized upload is not always closed cleanly (a proxy can report `502`): set the proxy's request-body limit at or
  above the host limit, on every route.

## 7. Assumptions

- TLS terminates in front of luxel-host, and the host is reachable only through it
  (`LUXEL_TRUST_PROXY` lists that proxy's addresses; a request from any other peer keeps its socket address).
- The signing key never reaches a host. View keys are 32+ random bytes from a secret store.
- A clean signing job, container or user account runs Node directly from a separate, trusted
  signing-tools installation. The prepared build and its dependencies are data inputs to signing.
  Code in the signer has access to the key. The signing environment has no `NODE_OPTIONS`,
  `NODE_PATH` or `ESBUILD_BINARY_PATH` from the build and inherits no build-provided `$GITHUB_ENV`
  values. [Production signing checklist](../production.md#1-before-the-first-deploy)
- The host bootstrap, Node, the OS, the verification key and operator-supplied start settings are
  trusted. Verify the standalone release with an external trusted CLI before deploying it and
  keep the real release tree immutable for the service account. Preloads run before the check can
  refuse them. Code with tracing rights over the service or remount privileges can alter execution.
- Signed app code has the privileges of the host. The tree check covers installed dependencies
  by path. Explicit access outside the tree, system libraries used by native addons and child
  process startup are outside the guarantee. The supported platform is Linux.
- PostgreSQL and the other shared stores are reachable only by the hosts.
