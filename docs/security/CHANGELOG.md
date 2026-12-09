# Security changelog

Every defect found, its root cause and the test that keeps it from coming back. Newest first.

## Unreleased

| Id | What | Root cause | Fix | Test |
|---|---|---|---|---|
| Production provenance | The signed inventory could miss files reachable at runtime. | The build and dependency lists described selected inputs. | Sign the full standalone release and check the signed tree, startup environment and service writability before loading the gateway. | `tests/security/provenance-resolution.test.mjs`, `tests/security/provenance-tree.test.mjs` |
| K6 | Cross-site embeds and speculative navigations could consume another client's shared address budget. | Requests could reach the address limiter before being refused. Speculative requests can carry the same Fetch Metadata as top-level navigations. | In both identity modes, luxel-host refuses cross-site embeds and requests marked as prefetches before charging the budget. Health checks and build files are exempt. | `tests/security/k6-crosssite-budget.test.mjs` |

## 0.2.0-beta.1 gate (2026-12-05)

### Found and fixed

| Id | What | Root cause | Fix | Test |
|---|---|---|---|---|
| D2 (blind review round 3; found before any release) | View Transitions (C10, new in this release). A `transitionName` written with CSS escapes that decode to a server state path (`demo\.heading` on a view that binds `demo.heading`) was published in the transition stylesheet, and the build and `luxel check` both passed. The same held for an authored stylesheet in 0.2.0-alpha.1 (`content:"demo\2e heading"`, a class selector `.demo\.heading`): present there, found here. | Both exposure checks read a public output only as written, and a reader of the file decodes it: the scan looked for the path in the serialized text. (S12.3-D5-2, known and open, described the same for HTML and JSON escapes.) | One function gives every form of a public file a client can receive: as written, then with the escapes of its format decoded, outermost first (CSS escapes, character references, JSON escapes, percent-encoding; `publicForms`, `findExposuresIn` in `packages/check/src/exposure.ts`). The build's `LUXEL-E027` check and `luxel check`'s exposure policy both scan every public output through it, with every detector. The build also judges every state path of the contract, as `luxel check` does (before: only the paths a zone binds). Not read, as before: base64, a value split over several nodes or tokens, non-ASCII named references, names the host writes from `luxel.config.json` (GAPS.md). | `packages/compiler/test/exposure-forms.test.ts`, `packages/check/test/exposure-forms.test.ts`, `tests/conformance/view-transitions.test.mjs` ("luxel check reads the transition stylesheet with its escapes decoded") |
| B3 (blind review rounds 1 to 3) | Gateway identity with PostgreSQL. The response gate judged the delivery cutoff only after its final session read came back, so a read that stalled held the sign-in response past the cutoff. Blind review of the fix then found that a refused sign-in could leave a session that other nodes still accepted, when the close of that session did not reach the database within its bound; and that a faster close could be acknowledged before an event transaction that had already checked the session. No session id is delivered in any of these cases (the refusal carries no cookie) | The session became an ordinary one at its confirmation, before the response was decided; only a later write could take that back, and a write can be late or lost | The final read is bounded by the cutoff (checkout, every statement, its transaction). A session opened for a request is sealed until the response that delivers it is decided: no other reader is given it and it ends by itself at the deadline; it is unsealed after the last read and before the head, never for a refused request. The close waits for an event transaction that locked the session, as before (ADR-065 §13, §21, §26). Not covered: GAPS, "B3 fix round 3" | `tests/security/b3-final-read-cutoff.test.mjs`, `tests/sessions/pg-final-read-cutoff.test.mjs` |
| PENTEST-1 P4 | Reported by the owner's frontend pentest of a development deployment: a write event accepted an old stateVersion. Reproduced on `claude/beta1` (25c52a04): the create-luxel template's add and remove at a stale version answered 200 and changed the contacts; with PostgreSQL, two concurrent writes at one version both committed. Present in 0.2.0-alpha.1 for every write without `lock`. Found by the blind reviews of the fix: two users writing one shared row at one version both passed; so did two writes at a version the view's load kept, a write on data read before another write moved the version, and a `lock` write at a version a write without `lock` had used; a refused write's check left what its load wrote, then a sequence value | VSA M-RW-2 was implemented only for events that declared `lock`; then the lock scope was implied; then nothing moved the version a write is compared with | ADR-068: every write is compared with the current version in its transaction, before its handler, under the lock scope its view declares (`lockScope: 'view' \| 'user'`, required), and every applied write moves the version. `STATE_CONFLICT`, `VALIDATION`, `LUXEL-E067`, `LUXEL-S047` to `LUXEL-S049`. Limits in GAPS.md | `tests/security/p4-*.test.mjs` |

## Sprint 12.6 (2026-12-05)

### Found and fixed in this sprint

| Id | What | Root cause | Fix | Test |
|---|---|---|---|---|
| S12.6-E1 | `LUXEL_TRUST_PROXY=1` trusted every peer: a client that reached the host without passing the proxy chose the address the rate limits (A8) key on with a forged `X-Forwarded-For`, a fresh budget per request; behind several proxies the last entry was a proxy's, so every client shared one bucket | One switch for "the peer is a proxy", with no list of which peers are | `LUXEL_TRUST_PROXY` lists the trusted hops (addresses or CIDRs; default none, no trust-all: `1`, a CIDR wider than /8 (IPv4) or /16 (IPv6), entries that together cover more than a /6 (IPv4) or /14 (IPv6) and malformed lists refuse to start). Only a listed peer's `X-Forwarded-For` is read, from the right, past the listed hops; a malformed entry stops at the last listed hop | `tests/security/s12-6-trust-proxy.test.mjs` |

## Sprint 13.5 (2026-12-03)

### Found and fixed in this sprint

| Id | What | Root cause | Fix | Test |
|---|---|---|---|---|
| S13.5-A8 | Reported by a black-box audit of an app in production (owner decisions 2026-12-03a): 150 state loads without a session in 1.2 s, all `401`, none `429`. Reproduced on `main` (ADR-066): 50 such loads from one address, `401` × 50; the address budget not shared between state loads, events and pages; and every refusal answered before the session lookup (another method, a cross-site read, an unknown `/_luxel/` path, a query string on the event route) or an anonymous session on a view that is not public answered a burst with no bucket at all. Present in 0.1.0-beta.1 and 0.1.0-beta.2 | The state load answered `401` before any limiter (its load bucket is per session); the event path took the address bucket only after its method and URL checks; pages took their own address bucket (`l:a:`) | Every request without a session spends a token of its address's bucket (the event limiter, key `a:<address>`, no session id) before any answer, on the state load, the event and sign-out routes, an unknown `/_luxel/` path and pages (which keep their `l:a:` token too); an anonymous session takes its load bucket before its `401`; surface pages and surface manifests take a load token. The guide says what one shared bucket behind a proxy means | `tests/security/s13-5-anon-limit.test.mjs` |
| S13.5-A8r | Blind review of A8 (Codex): luxel-host's page answers that read no session (another method `405`, route redirects `302`/`308`) spent no token; a failing limiter on an in-memory surface manifest left the request unanswered (unhandled rejection); malformed event and sign-out requests did a session lookup before their refusal, also after the budget was spent; the memory limiters had no bound on buckets | The A8 fix covered the gateway's routes and the host's page loads, not the host's own early answers; the in-memory manifest chain had no rejection handler; the bucket was moved before the method checks, after the lookup | The host's 405 takes the address's token, route redirects a token of their own bucket per address (`takeAddress`; the shared bucket conflicts with a protected assertion, ADR-066); the manifest chain answers 500 on failure; malformed requests take the address's token and are refused without a lookup; default memory limiters keep at most 100 000 buckets (`maxKeys`) | `tests/security/s13-5-anon-limit.test.mjs` (5–10) |
| S13.5-A8b | Second blind review of A8 (Codex): a limiter or session resolver that threw synchronously on a page's `405`, a route redirect or an in-memory surface manifest escaped the host (an uncaught exception, no answer); a well-formed request without a session over the address budget still caused one session lookup each | The call was evaluated before the promise chain caught anything; the lookup came before the address token | Those calls are made inside the chain (`500`); a request without a `Cookie` header takes its address token before the lookup (a cookie that matches no session still costs one lookup: GAPS) | `tests/security/s13-5-anon-limit.test.mjs` (tests 10–14) |

## Sprint 12.3 (2026-12-03)

### Open in `0.1.0-beta.1` and `0.1.0-beta.2`: found, fixed on a branch, not in these releases

Found by the blind reviews of D5 + D6 (limits and template errors explained in development). The fixes are
on the branch of that change, which is not merged (moved to `0.1.0-beta.2` by criteria note 5, then to
`0.1.0-beta.3` by criteria note 6); their full rows, with root cause, fix and test, arrive with it.
`0.1.0-beta.2` changes no package code, so all nine are still open in it. They are weaknesses of
`luxel check`'s exposure policy (what the check can miss or print), not of the host or the gateway. **Until
then, do not rely on `luxel check` alone to prove that a build's public output holds no secret.** Not checked
one by one against these releases' code: treat each as present.

| Id | What `luxel check` (or `luxel dev`) does in these releases |
|---|---|
| S12.3-D5-1 | The exposure scan does not read every public output: a surface's page shell and files the configuration does not name are skipped, and the policy still reads as passed |
| S12.3-D5-2 | The scan reads outputs only as written: a value the compiler's writers encode (HTML or JSON escapes) is not seen |
| S12.3-D5-3 | An exposure list written with the wrong shape (`secretEnv: 'NAME'` for `['NAME']`) is accepted and finds nothing |
| S12.3-D5-4 | An exposure finding names the file it was found in, and that path can hold the match itself |
| S12.3-D5-5 | `luxel check --json` prints names (a variant's key) that a declared detector matches |
| S12.3-D5-6 | With an invalid pattern in `policies.exposure`, the check reports an error and still prints `pass` for the exposure policy |
| S12.3-D5-7 | A flagged name inside a diagnostic's sentence is printed when the declared pattern is anchored (`^name$`) |
| S12.3-D5-8 | A declared pattern anchored to a whole value does not match it inside a JSON, HTML or CSS output (the scan tests the file as one text) |
| S12.3-D5-9 | A code frame printed with a diagnostic shows the source line as it is in the file |

### Found and fixed in this sprint

| Id | What | Root cause | Fix | Test |
|---|---|---|---|---|
| S12.3-C5-1 | Found by the blind review of the route table (C5): a `path` built from `process.env` in `luxel.config.ts` was written into the host configuration and into every link to that view. Establishing the facts showed the same for every configuration value that reaches a public output (`titleSuffix`, `messages`, `home`…), for the contract, and for a `process.env` read at the TOP of a view file (LUXEL-E054 trapped the view function only). Not released: found before 0.1.0 | The loader imported these modules in the build's process with no trap; the traps of `guard.ts` were installed only around the call of a view function | `packages/compiler/src/load.ts` evaluates every build-time module synchronously under the traps and takes the configuration and the contract by value before lifting them (plain data only, each property read once; a function, a class instance or any object with a prototype of its own is refused by name, LUXEL-E024; a Proxy is read through once and not kept; the first version kept class instances, found by the second blind review): the environment, the clock, randomness and the network are located diagnostics (LUXEL-E054, E026, E052). A guard against mistakes, not a sandbox: this code can still read files or `process.argv` (ADR-061, "C5: the route table", point 11) | `tests/security/s12-3-route-table.test.mjs` (section 6), `packages/compiler/test/build-time-traps.test.ts` |
| S12.3-C5-2 | Found by the third blind review of C5: a composite page with the id of a view (`pages.about` next to the view `about`) silently replaced the view in the host configuration; with the route table, the view's declared path then led to the page. Older than the route table (the replacement happened before Sprint 12.3 too). Not released | The build wrote views and pages into one object, the page last, with no check that the ids differ | The build refuses it before the route table is computed: LUXEL-E024 at both declarations. A built `luxel.config.json` cannot express it (`views` is one object) | `tests/conformance/routes.test.mjs` ("a composite page and a view cannot share an id") |

## Sprint 12 (2026-12-02)

| Id | What | Root cause | Fix | Test |
|---|---|---|---|---|
| S12-1 (RT-6) | Page and state loads took no rate-limit token: 200 state loads and 200 filled pages of one session in 0.4 s | Only events took a token | Every page and state load takes a token of a load bucket, per session (`l:s:<binding>`) or per address (`l:a:<group>`); luxel-host uses its configured limiter, so loads are global when it is shared; 429 with Retry-After | `tests/security/s12-debt.test.mjs`; 3 nodes: `tests/cluster/production.test.mjs` |
| S12-2 | luxel-host answered any `Host` (DNS rebinding and Host-based cache poisoning were left to the proxy in front) | No allowlist | `LUXEL_HOSTS`, required in production; any other Host gets 421 before anything runs (`/healthz` excepted) | `tests/security/s12-debt.test.mjs` |
| S12-3 (LUXEL-E055) | Code outside a read handler (a helper, hand-written bindings) could read a read's event id and get `undefined` (the internal pilot sent it to its backend) | The build check reads the handler's own text only | Reading `eventId` in a read's context or in a hand-written adapter's event throws `LUXEL-E055: … is a read, and a read has no event id`; `'eventId' in x` stays false | `tests/security/s12-debt.test.mjs` |
| S12-4 (RT-13) | Text inputs accepted zero-width characters: two payees or account names could look identical, and a hidden character opened another per-account login bucket | The plain-text grammar refuses controls and bidi characters only | `views.<id>.normalize` per input (`NFKC`, `NFC` or `none`): zero-width and control characters removed, then Unicode normalization, applied by the gateway before the sign-in limits and before any adapter; a view's `identity` input is NFKC by default | `tests/security/s12-debt.test.mjs` |
| S12-5 | A view's load (defineLoad) had no role policy: any signed-in session could load any private view (a red-team observation in Sprint 11, not reproduced as a leak: the lab's loads filter by scope) | Only events declared a policy | Every view of the contract declares `load: allow([...])` or `load: publicLoad()`; missing or contradicting the route is `LUXEL-E058`; the roles are checked before the load (403 for state and pages, `viewState` throws) | `tests/security/s12-debt.test.mjs` |
| S12-6 | The provenance hashed the app's build and its own server modules, not the installed dependencies: a changed file under `node_modules` (luxel-host's own code included) started under a valid signature | The SBOM listed packages and their lockfile integrity; nothing hashed the files actually installed | `luxel sign` records every file of the production dependency closure (`<name>@<version>/<path>` → sha256); luxel-host re-hashes it at start in production and refuses a changed, added or missing file; `luxel verify` too | `tests/security/s12-debt.test.mjs` |

### SEC-MARKUP: the structural markup check (ADR-054)

| # | Defect | Root cause | Fix | Regression test |
|---|---|---|---|---|
| S12-7 | The forbidden-markup checks of compiled templates, item parts and number-list children (projector `FORBIDDEN`, slot-map grammar `FORBIDDEN_MARKUP`) were lists of regular expressions over the source text; S11-8 showed what they miss (handlers after "/", schemes hidden by references or whitespace), and any such list misses what the tokenizer sees differently (case, unquoted values, comments, raw-text elements, foreign content, error recovery) | Pattern matching instead of parsing | Replaced, regular expressions removed (no fallback): `@luxel/check/markup` parses with parse5 8.1.1 (pinned) and walks the tree against allowlists of elements, attributes and values (what the compiler writes; no URL attribute, `style`, handler or foreign element beyond `svg`/`g`/`rect`), requires literal markup (no parse error, comment or CDATA; nothing implied, ignored, moved or closed by the parser) and unambiguous character references, and checks every hole by filling it with escaped hostile data (the tree must keep its shape). Runs in `luxel build` (LUXEL-E022), `luxel check` (LUXEL-E022) and luxel-host at start-up (`compileProjection`, which also cross-checks its split points against the parsed tree and fills the whole page with samples and hostile data). The slot-map grammar keeps the rest. Not in the runtime: core unchanged (8 106 B Brotli) | `tests/security/markup-structural.test.mjs` (S11-8, mXSS and public corpus in every position; the same values as data; real templates accepted; the dependency boundary), `tests/security/markup-diff.test.mjs` |
| S12-8 | Found by the new differential fuzzer before release: Chromium 159 decodes `&amp` followed by a letter inside an attribute value (`&ampacute;` → `&acute;`), which the specification, parse5, Firefox and WebKit keep as written; a check that trusts one parser validates a value the browser does not build | Legacy character references without ";" depend on the table and on the context | Only numeric references and `&amp;` `&lt;` `&gt;` `&quot;` `&apos;` `&nbsp;` (each with its ";") are accepted; the compiler writes only the first four | `markup-structural.test.mjs` ("character references…"); `tests/fuzz/markup-diff.mjs`: 1 000 000 inputs, 381 281 accepted, 0 discrepancies in Chromium, Firefox and WebKit |
| S12-9 | Found by the existing suites under the new check: `<Collection as="tbody">` outside `<Stack as="table">` compiled to `<main><tbody …>`; browsers ignore that start tag, so the projector's rows would be written into an element that does not exist | The compiler did not require HTML's nesting for table parts | `luxel build` refuses it (LUXEL-E022, with a suggestion to wrap it in `<Stack as="table">`) | The `control` view of `tests/security/forbidden-slots` (its assertion, in `sprint7.test.mjs`, needs a separate adaptation: Sprint 12 report) |

## Sprint 11 (2026-12-01)

### Found by the red team (H-REDTEAM)

A separate agent attacked the local lab and a copy of the template for 31 minutes, from its own
worktree, with no write access to `tests/` or `packages/`. It found 14 issues: 3 medium, 6 low,
5 informative; none high or critical. 54 attacks held (Sprint 11 report). The fixes and the
regression tests were written by the main agent, in a separate commit. Reproductions are summarised
here; the full report lists the scripts and their outputs.

| # | Severity | Defect and reproduction | Root cause | Fix | Regression test |
|---|---|---|---|---|---|
| RT-1 | medium | A non-static sign-in view (the documented alternative for old browsers) had no sign-in limit: a fresh anonymous session per guess gave about 2 200 guesses/s from one address; the 1 000th guess, the right password, signed in | The general limiter is keyed per session, sessions are free, and the per-address and per-account limits applied only to static forms | Events from anonymous sessions on public views take an address bucket (`anonymousRateLimiter`: 30, then 1/s) and, when the view names `identity`, the account bucket with its `accountLimit`. A public view whose handler signs in without `identity` warns (LUXEL-W004) | `tests/security/redteam.test.mjs` RT-1 |
| RT-2 | medium | 50 050 anonymous `GET /_luxel/view/login` in 1.6 s signed out every user of a memory-session host | One FIFO capacity for anonymous and signed-in sessions; starting a session cost nothing | Anonymous sessions have their own cap (`maxAnonymousSessions`, half of `maxSessions`) and only evict each other; anonymous sessions started per address are limited (`sessionStartLimiter`: 600, then 10/s; the page answers 429) | RT-2 |
| RT-3 | low | `accountLimit: 'delay'`: an attacker with two addresses kept the account's single waiting slot; the victim got 429 fourteen times in 45 s | One exclusive waiting attempt per account, first come first served | No exclusive slot: every attempt within 6 s of the account's next slot waits for it and goes on; the per-address limit bounds each address | RT-3 |
| RT-4 | low | `accountLimit: 'handler'` with a handler that ignores `ctx.throttled`: 27 wrong guesses, then the right password signed in; `luxel check` said ok | Nothing checked that the handler reads `throttled` | `luxel build` and `luxel check` refuse it (LUXEL-E057) | RT-4 |
| RT-5 | low | Each IPv6 address had its own sign-in bucket: a /64 gives unlimited fresh buckets (partly reproduced: three loopback addresses, three buckets) | The bucket key was the full socket address | Rate-limit keys group IPv6 by /64 and treat IPv4-mapped addresses as IPv4 (`addressGroup`) | RT-5 |
| RT-6 | low | 200 state loads and 200 filled pages of one session in 0.4 s, unlimited; the same query as an event was limited | Only events take a token | **Not fixed** (GAPS.md): pages and state loads are reads behind the session; a cost limit for them is Sprint 12 work | — |
| RT-7 | low | A dynamic surface produced for one session answered state and events to another signed-in session (its manifest already said 404) | Dynamic views lived in the global view map; only the manifest checked the owner; owners were raw session ids | The gateway asks the host (`mayUse`) before the state or an event of a dynamic view; owners are kept as session hashes | RT-7 |
| RT-8 | medium | A signed production build with `server/users.mjs` patched to accept any password started, reported the signed digest and let `mallory` sign in | Provenance hashed the build outputs only; the bindings and the app's own modules stayed outside it | `luxel sign` records the bindings and every own module they import (from the bundler's metafile) in the manifest's `server` field; luxel-host refuses to start when one differs, is missing or was added | RT-8 |
| RT-9 | low | `luxel dev` and luxel-host answered any `Host` (DNS rebinding could read dev pages and the dev error page) | No Host check | `luxel dev` answers 421 to a Host that is not a loopback name or its `--host`; luxel-host is meant to run behind a proxy that checks Host (documented) | RT-9 |
| RT-10 | info | `LUXEL_SERVER_TIMING=1` was accepted in production (an unauthenticated timing endpoint) | Missing from the production checks | Production refuses it | RT-10 |
| RT-11 | info | `isSameOrigin` accepted an `https:` Origin on http and a trailing slash | It compared the host only | Origin must be exactly a serialized origin, and its scheme the request's: https on TLS, else the last `X-Forwarded-Proto`, else http on loopback names and https elsewhere | RT-11 |
| RT-12 | info | The lab assistant answered 500 to `?ask=__proto__` | A prototype lookup in the lab app | `Object.hasOwn` (lab code) | RT-12 |
| RT-13 | info | Zero-width characters were accepted in text inputs (a payee could look like another) | The plain-text grammar refuses bidi controls only | **Not fixed** (GAPS.md): refusing them changes the protocol grammar; an app-level option is Sprint 12 work | — |
| RT-14 | info | A static page's 304 had no `Vary: Accept-Encoding`, and the Brotli and identity bytes shared one strong ETag | One ETag per file | One ETag per encoding; the 304 carries `Vary` | RT-14 |

### Found by fuzzing and while building

| # | Defect | Root cause | Fix | Regression test |
|---|---|---|---|---|
| S11-1 | An item op whose state carried its own key (`k`) was accepted: the browser would rename the item and could duplicate a key (differential fuzzing) | The op state decoder reused the item decoder | The decoder refuses `k` in an op's state | fixture `specs/fixtures/f01` |
| S11-2 | A message reference with an 11th argument was accepted when the template wrote `{10}` as text; the argument was dropped silently (differential fuzzing) | No bound on the argument count | Arguments past `{9}` are refused | fixture `f02` |
| S11-3 | `luxel check` threw a TypeError on an untrusted surface whose `bind` was a number (Jazzer.js) | `zoneIdOf` called `.split` without a type check | Reported like any other invalid field | `tests/fuzz/regressions/surface-bind-not-string.bin`, `tests/security/fuzz-regressions.test.mjs` |
| S11-4 | `luxel dev` listened on every interface: a development server (generated key, injected script, source in its error page) was reachable from the network | `listen(port)` without an address | It listens on 127.0.0.1; `--host` opts in | `tests/security/dev-exposure.test.mjs` |
| S11-5 | The memory replay guard evicted its oldest nonce when full: an evicted form token could be used again before it expired | FIFO eviction | When full of unexpired entries it refuses new claims (fails closed) | `tests/security/static-review.test.mjs` |
| S11-6 | A static view's load received a session object (empty) and could read it | `STATIC_SESSION` was passed to the load | No `session` in its context (type, LUXEL-E056, run-time throw) | `static-review.test.mjs` |
| S11-7 | The server adapter accepted a row with fewer or more cells than its columns, a key outside the grammar or a repeated key; a short row reached the handler with `undefined` cells, which skipped their scope check (found by mutation testing). Not reachable through luxel-host: the gateway's decoder refuses those rows first | The adapter trusted the decoder's row shape | The adapter checks the shape itself (exactly one key and one cell per column, a unique item key) | `tests/security/critical/policies.test.mjs` (refusals are exact) |
| S11-8 | The forbidden-markup checks of page templates (projector) and of slot-map markup (protocol, used by the host and `luxel check`) missed a handler attribute after "/" (`<svg/onload=…>`, `<img src="x"/onerror=…>`) and a `javascript:` scheme split by whitespace or hidden by character references (`java&#x09;script:`, `javascript&colon;`); the projector also took a non-string item key (`RegExp.test` turned `undefined` into "undefined"). Found while killing mutants. Defence in depth: compiled templates never contain these, and provenance refuses changed build files | The patterns required whitespace before `on…` and a literal `javascript:` | `[\s/]on[a-z]+\s*=`, a whitespace-tolerant `javascript:`, any character reference other than the four the compiler writes, and a string check before the key grammar. No core byte | `tests/security/critical/projector.test.mjs` (the bypasses, in the template, item parts, number-list children and slot maps) |

## Sprint 10 (2026-11-30)

Found while building Sprint 10, before the measurement of record; none reached a deployment.

| # | Defect | Root cause | Fix | Regression test |
|---|---|---|---|---|
| S10-1 | A `fetch()` written in a view ran during `aegis build`: a network request from the build machine, and an unhandled rejection that crashed the compiler | Views run in Node at build time with every global available | While a view and its helpers run, `fetch`, `XMLHttpRequest`, `WebSocket` and `EventSource` throw; the build reports AEGIS-E052 at the call and runs nothing else | `packages/compiler/test/react-mistakes.test.ts` (r06, and "a fetch in a view never reaches the network") |
| S10-2 | `process.env.X` in a view was written into the PUBLIC compiled template; `aegis check` (E038) catches only the values of the variables it is told about | Same as S10-1 | `process.env` throws while a view runs: AEGIS-E054 | `react-mistakes.test.ts` (r25) |
| S10-3 | `aegis dev` started with `AEGIS_ENV=production` (it generates a key, injects a script, shows source code) | No check | `aegis dev` refuses it (exit 1) | `tests/security/sprint10.test.mjs` |
| S10-4 | The handlers and the bindings of an app held two copies of the app's own `server/*.mjs` modules: the scope function (object authorization) read different data from the handlers. It failed closed in the case found (a valid id refused), but the two could disagree either way | The events bundle inlined the app's `.mjs` modules; the bindings imported the originals | The app's own JavaScript modules stay imports in the bundle: one instance | The create-aegis E2E (row action) and SEC-S10 |

New protections, not defects (ADR-046): static public views open no session before login; their
form needs Origin and Fetch Metadata, the `Avt` header and a single-use form token; login rate limit
per address and per account. The 0.8.0 header `X-Aegis-View` is refused.

## Sprint 8 (2026-11-30)

Found while building Sprint 8, before the measurement of record; none reached a deployment.

| # | Defect | Root cause | Fix | Regression test |
|---|---|---|---|---|
| S8-1 | Behind a shared cache that ignores `Cache-Control` but honours `Vary`, `GET /_aegis/view/<id>` (a view's state, its view token and the session's CSRF header) was served from one session to another | The state answer relied only on `no-store`; filled pages also carry `Vary: Cookie`, the state did not | The state answer carries `Vary: Cookie` | `tests/cluster/cache.test.mjs` (the `ignore-cache-control` cache: nothing of A reaches B) |
| S8-2 | Several nodes reaching a fresh schema at once failed some first requests (`duplicate key … pg_type_typname_nsp_index`); a streamed page then ended with the generic error state | Each node migrates lazily on its first request; PostgreSQL refuses concurrent `CREATE … IF NOT EXISTS` of one type | The event store migrates under an advisory lock (the ledger and the PostgreSQL sessions already did) | `examples/bench/cluster-cost.mjs` counts a page only when it was completed (0 failed); `tests/cluster/*` |

Informative, not a defect (SEC-CACHE): a cache configured to ignore `Cache-Control`, `Vary` and
`Set-Cookie` serves one user's filled pages and state to another; no header can stop a cache that
ignores all of them. What still holds: the leaked CSRF token is refused for another session (403)
and the leaked view token too (TOKEN_INVALID); logging in through such a cache fails. Recorded in
`tests/cluster/.results/cache.json`.

Baseline change (reported apart, ADR-030): the CSS control variants now send
`Cross-Origin-Opener-Policy: same-origin`, the header Aegis pages send.

## Sprint 7 (2026-11-30)

Found while building Sprint 7, all before the measurement of record; none reached a deployment.

| # | Defect | Root cause | Fix | Regression test |
|---|---|---|---|---|
| S7-1 | An event that claimed a state version **higher** than the resource's was accepted (a client could skip the conflict check by inflating its version) | The first Sprint 7 version check compared "the locked version is not newer than the one seen" for every view; that is right only for a page whose version is the highest of several rows | Equality by default; `compare: 'not-newer'` only where declared, and then a claimed version above the highest one ever issued is a conflict (the lock returns it) | `tests/security/matrix.test.mjs` "stateVersion mismatch with a valid token" (unchanged, it caught it); `tests/security/sprint7.test.mjs` context binding, "a version no resource ever had" |
| S7-2 | The gateway answered FORBIDDEN, UNAUTHENTICATED and NOT_FOUND refusals of the framework with HTTP 400 | Its map from code to status knew only four codes | The map covers them (403, 401, 404) | `tests/security/sprint7.test.mjs` (scope and role cases), `authz-matrix.test.mjs` |
| S7-3 | Every agency toggle or flag failed with a server error (500) | The lock read the shared sequence in a `SELECT … FOR UPDATE`; PostgreSQL cannot lock a sequence | The sequence's last value in a scalar subquery | `tests/security/sprint7.test.mjs` context binding (the conflict cases), E2E `H-FORMS agencies` |
| S7-4 | A search with no results answered 500 | The summary used the plural `found.<category>` with one argument; Spanish selects "other" for zero, whose template takes three | "No results" is its own message, not a plural variant | `tests/security/authz-matrix.test.mjs` (every allowed combination must not be a 5xx), E2E `H-FORMS agencies` ("zzz") |
| S7-5 | A double click on an action could have sent a second event | The first version of the Sprint 7 queue (intents that arrive while an event is in flight) queued every intent | Only a row's change waits; any other intent while busy is dropped, as before | `packages/runtime/test` "a double submit while busy sends one event" (unchanged, it caught it) |
| S7-6 | Untrusted text from an agent's surface was written into diagnostic messages (prompt injection into an agent reading them; terminal control characters) | Diagnostics interpolated the surface's keys, types, binds, event names and ids | Such content travels only in `data`, escaped; secrets found by the exposure scan are not repeated at all | `tests/security/sprint7.test.mjs` "diagnostics for agents" |
| S7-7 | An id of another scope was distinguishable from an id that does not exist | The first scope check answered FORBIDDEN for another scope and VALIDATION for an unknown id | Both answer VALIDATION with the same generic message (a missing role is FORBIDDEN) | `tests/security/sprint7.test.mjs` "ids of another scope", `device-panel.test.mjs` (unchanged) |

Baseline finding (not fixed, reported): 02-react-astro's login page never shows its busy label; its
inline script assigns `button.innerHTML`, which the page's own Trusted Types policy blocks (found by
the Step 1 work, ADR-023). A functional defect, not a weakness: the CSP did its job.
