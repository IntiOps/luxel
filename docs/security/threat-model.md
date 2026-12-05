# Luxel threat model

Status: Sprint 11 (2026-12-01), for VSA 0.9.0 and the packages at the Sprint 11 commit. Written for
the external review (`docs/security/review-pack/`) and the red team (Sprint 11 report). Each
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
| View keys (`LUXEL_VIEW_KEYS`) | Host environment | Mint view and form tokens |
| Signing key (`LUXEL_SIGNING_KEY`) | Build pipeline only | A build signed with it is accepted by production hosts |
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
2. **luxel-host ↔ app handlers.** The gateway decodes and authorizes before a handler runs, and
   handlers return state paths, never HTML. Handler code is trusted app code.
3. **luxel-host ↔ stores** (sessions, rate limits, replay guard, revocations, the app's database).
   The stores are trusted and shared between nodes. Keys are hashes.
4. **Build pipeline ↔ hosts.** The build is signed (ed25519). A production host refuses any file that
   differs from the signed provenance (ADR-048).
5. **Agent ↔ luxel check.** A dynamic surface is untrusted JSON; only what passes the grammar and the
   policies is projected.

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
| Stale writes | State version compared under lock in the write's transaction | `matrix.test.mjs` |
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
| A page of one user served to another by a cache | Filled pages, state and answers are `no-store` with `Vary: Cookie`; only public files are cacheable | `tests/cluster/cache.test.mjs` (SEC-CACHE) |
| A static page that shows someone's data | Its load has no session (E056 and run-time guard); the page is part of the signed build | `static-review.test.mjs`, `provenance.test.mjs` |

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
| A changed, added or removed file on a host | Production checks the signed provenance before loading anything of the build, then every served byte | `provenance.test.mjs`, `tests/e2e/provenance.spec.mjs` |
| A changed file among the installed dependencies (luxel-host's own included) | The provenance hashes every file of the production dependencies; a changed, added or missing one stops the host (Sprint 12, S12-6) | `s12-debt.test.mjs` |
| A build signed by an unknown or retired key | Only `LUXEL_PROVENANCE_KEYS` verify; dropping a key stops its builds from starting | `incident.test.mjs` |
| A compromised build already deployed | `luxel revoke <digest>`: every node of it serves 503 within a poll; its tokens fail elsewhere | `provenance.test.mjs` |
| Secrets in the public build | The exposure scan and `process.env` refused in views (E038, E054) | H-EXPOSURE, `react-mistakes.test.ts` |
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
| A provider outage or a tampered key set fetch | Fail closed: from a failed fetch until one works, every token is denied (503), cached ones included; https in production; redirects not followed; the body bounded as it streams; a bounded refresh on an unknown `kid` | SEC-GATEWAY-ID, `jwt.test.ts`, `identity-hardening.test.ts` |
| A provider outage used to end sessions (a malformed token, an algorithm not allowed, two token fields, no token) | During an outage nothing is judged: the same generic 503, no session touched | `identity-outage.test.ts`, SEC-GATEWAY-ID |
| A cached verification reused after a key rotation under the same `kid`; a key set read in part; a duplicated `kid`; malformed UTF-8 in a token | A cache hit needs the very key that verified; a set over 32 keys refused whole; a `kid` named twice trusted for no key; a fatal UTF-8 decoder | `jwt.test.ts` |
| An event in flight acting after its session ended or its token expired | The session is checked again after the body is read, before dispatch, and inside the event's transaction right before the handler (adapters of `@luxel-framework/server`; a hand-written adapter that skips `sessionLive` keeps a window: GAPS) | SEC-GATEWAY-ID (concurrent), `identity.test.ts`, `server.test.ts` |
| Verification or session opening driven by requests the host refuses anyway | Route (well-formed manifest addresses only), every header-only event refusal, Origin/CSRF header and address bucket before verification; events never open sessions; bounded caches evict in constant time | SEC-GATEWAY-ID |
| Two subjects sharing a binding (lone surrogates); a required claim met by an inherited property; two token header fields | Malformed subjects refused; own properties only; raw header fields counted | `identity-hardening.test.ts`, SEC-GATEWAY-ID |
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
- **Denial of service by volume.** The rate limits and bounds keep each request's cost small. A flood
  is the network's and the balancer's problem.
- **The TLS terminator, HSTS, the balancer, backups.**
- **Old browsers without Fetch Metadata** on static forms. They are refused. Use a non-static sign-in.

## 7. Assumptions

- TLS terminates in front of luxel-host, and the host is reachable only through it
  (`LUXEL_TRUST_PROXY` lists that proxy's addresses; a request from any other peer keeps its socket address).
- The signing key never reaches a host. View keys are 32+ random bytes from a secret store.
- The app's handlers, bindings and their own modules are trusted code, deployed with the build. The
  handlers bundle, the bindings and the app's own server modules are covered by the provenance
  (RT-8); since Sprint 12 the installed production dependencies are hashed file by file too (S12-6).
- PostgreSQL and the other shared stores are reachable only by the hosts.
