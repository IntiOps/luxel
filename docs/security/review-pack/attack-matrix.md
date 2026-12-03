# Attack matrix

Every attack the automated suites send, by component, with the file that sends it. The suites run
without the runtime: requests written by hand, as an attacker would send them. The counts are the
number of `test(…)` blocks per file at the Sprint 11 commit. Many blocks send several cases.

| Component | Attack | Expected outcome | Suite |
|---|---|---|---|
| Event endpoint | No session; CSRF missing, wrong or of another session; foreign or missing Origin | 302/401/403, no effect | `tests/security/matrix.test.mjs` (12) |
| Event endpoint | Tampered, expired, foreign view token; another user's session | `TOKEN_INVALID` / `TOKEN_EXPIRED`, no effect | `matrix.test.mjs` |
| Event endpoint | Replay; 20 concurrent requests with one key; replay after logout | One effect | `matrix.test.mjs` |
| Event endpoint | Invalid amounts, insufficient funds, oversized and malformed bodies, rate limit | Refused, no effect | `matrix.test.mjs` |
| Event endpoint | Role × event × resource generated from the contract | Only allowed combinations act | `authz-matrix.test.mjs` (1, generated) |
| Event endpoint | Ids of another scope; unknown ids; context binding (indices, tokens of another view, build or session, rows, versions); limits (payload, rows, pages) | Refused like an unknown id; no effect; linear cost | `sprint7.test.mjs` (9) |
| Event endpoint | Hostile device ids (lab and HTMX baseline) | No change | `device-panel.test.mjs` (3) |
| Event endpoint | The view token absent, foreign, in the URL, duplicated, legacy header; headers reflected or granted; logout without Origin/CSRF; tombstones of another scope | Refused; nothing reflected | `sprint9.test.mjs` (5) |
| Event endpoint | Reads with an event id; reads without session, CSRF, Origin, with tokens of another view or session, another role, another scope; rate limit on reads; repeated reads | Refused / no stored change | `reads.test.mjs` (4) |
| Event endpoint | A read handler that writes (build and run time) | `LUXEL-E055`; "read-only transaction", no row | `reads.test.mjs` |
| Static login | Page served the same to everyone, no cookie, no session | As stated | `sprint10.test.mjs` (8) |
| Static login | Session fixation (planted, made-up, carried ids); enumeration (bytes and time); no Origin or Fetch Metadata; cross-site; a form post; no `Avt`; `text/plain`; expired, other form, other build, other key, reused tokens; per-address and per-account limits; global limit over 3 nodes | Refused / new id / same answer | `sprint10.test.mjs` |
| Static login | A static load that reads the session (build, `luxel check`, run time); lockout with `refuse`, `delay`, `handler`; the replay store full | `LUXEL-E056`, host refuses; mitigations act; fails closed | `static-review.test.mjs` (4) |
| Static login | Browsers: Chromium, Firefox, WebKit send Fetch Metadata; a client without it | Accepted / 403 with a reason | `tests/browsers/static-login.spec.mjs` |
| Pages | Forbidden slot kinds (id, name, style, srcdoc, onclick, href, src, formaction, free data/title/aria, onmouseover, xlink, className) | Build refused | `slots-projector.test.mjs` (7), `tests/security/forbidden-slots/` |
| Pages | Mutation XSS payloads through slots | Text, never markup | `mxss.test.mjs` (1) |
| Pages / caches | Caches that ignore headers; another user's page | No leak through a standard cache; leaked tokens refused | `tests/cluster/cache.test.mjs` |
| Wire | Fuzzed requests and answers against the gateway | Refused or decoded; never a crash | `wire-fuzz.test.mjs` (5) |
| Wire | Three implementations on 12 million generated and mutated inputs | Same verdict and result | `tests/fuzz/diff.mjs`, `fuzz-regressions.test.mjs` (3) |
| Build | A changed, removed, added file; a static page that fills differently; another key; an edited provenance; no provenance | The host does not start | `provenance.test.mjs` (6) |
| Build | A revoked build on 3 nodes; tokens of another build | 503 on every node; `TOKEN_INVALID` | `provenance.test.mjs` |
| Operations | Key rotation; revoking a user's sessions; a revoked build; a dropped signing key | As in incident-response.md | `incident.test.mjs` (3) |
| Development | `luxel dev` reachable from the network; in production; error page escaping | Loopback only; refused; escaped | `dev-exposure.test.mjs` (1), `sprint10.test.mjs` |
| Early send, multi-node, production config | Streamed failures; sessions, idempotency and keys across nodes; unsafe production settings; logs | As in ADR-033, 035, 040 | `sprint8.test.mjs` (4), `tests/cluster/*` |
| Runtime | `eval`, `Function`, HTML sinks, dynamic imports, URLs from data in the shipped modules | None | `tests/conformance/capabilities.test.mjs` |
| Red team (Sprint 11) | A fresh anonymous session per sign-in guess; 50 000 anonymous sessions to evict signed-in ones; holding `delay` from two addresses; `handler` that ignores `throttled`; IPv6 rotation; a dynamic surface from another session; a patched server module under a signed build; DNS rebinding of `luxel dev`; the timing switch in production; Origin with another scheme or a trailing slash; a 304 without `Vary`; a raw session id in the store | Limited per address and per account; anonymous sessions evict only each other; no exclusive wait; `LUXEL-E057`; /64 buckets; 404; the host does not start; 421; refused; refused; per-encoding ETag; a hash | `redteam.test.mjs` (12), `packages/server/test/server.test.ts` |
