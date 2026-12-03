# Criteria — Sprint 12.3: fix Luxel's known shortcomings before v0.1

Status: **FROZEN** on 2026-12-02 after the owner's approval, at commit `acfe0c1` (the text as approved). Not edited after this line; a criterion is never lowered (a target not reached is reported as not reached).

Inventory (the rows referred to by ID): `docs/sprints/12.3-falencias.md`.

## Rules

1. **Identity.** A shortcoming may be a DESIGN LIMIT only if fixing it breaks ASEF = 0 (no app code in the browser),
   the absence of hydration, or the server's authority (the browser computes and decides nothing). A design limit
   still gets a mitigation and a diagnostic that warns the developer in time.
2. **Measurement conditions** (every timing criterion, unless the row says otherwise): the benchmark machine, isolated
   (Sprint 12 rule 7: isolation recorded and restored, nothing else running, no heavy job generating resources
   meanwhile), Chromium, 4G profile (150 ms, 1.6 Mbit/s down) + CPU × 4, cold loads, at least 20 runs per target,
   p50 with its 95 % bootstrap interval, tie rule ±3 % (ADR-057). Bytes: the bytes-only series, HTTP/1.1 and behind
   Caddy with TLS and HTTP/2 where the row says so. Same baselines and commits as the source claim.
3. **No regression of a published claim.** No change may worsen a figure in `docs/claims.md`. If a phase's
   measurement shows one, work stops and the owner is told before anything else.
4. **Each phase closes with its measurements** and updates `docs/claims.md` with the result, also when the target
   was not reached (the claim is then limited or not made).
5. **Protected tests** (Sprint 12 rule 6): assertions of `tests/security` and `docs/criteria*` are not modified; an
   adaptation goes in a separate commit under "Changes to security tests". New tests, yes.
6. **The authoring API is stable before anything is built on it** (phase order below): the CRUD generator and the
   agent tools start only after Phase 1 closes with its ADR.
7. **A claim whose object changes is measured again or withdrawn** (owner, 2026-12-02). Every figure of
   `docs/claims.md` whose object this sprint changes (the protocol and VSA specification, the runtime, the compiler's
   output, the fuzzed decoders, the mutated critical modules) is re-measured on the final tree of the phase that
   changed it (differential fuzzing at the claim's scale, mutation testing of the changed critical modules, the
   spec's MUST matrix, the timing and byte series), or withdrawn from `docs/claims.md` with the reason.

## Decisions per shortcoming

Columns: **Cause** (one sentence) · **Decision** (FIX, MITIGATE, DESIGN LIMIT) · **Improvement** · **Criterion**
(current → target, conditions; "baseline in Phase 0" when no figure exists yet) · **Depends on**.

### Performance

| ID | Cause | Decision | Improvement | Criterion | Depends on |
|---|---|---|---|---|---|
| P1 | First-paint CSS above the 4 096-raw-byte inline limit was linked and blocked the paint | FIX (done in 12.1, to confirm) | ADR-059: 8 KiB counted compressed | LCP Luxel ÷ optimized Next.js, agencies and agency detail: 1.48 and 1.43 (S12) → ≤ 1.00 (tie allowed); window 6 gave 0.99 and 0.97; window 7 confirms | — |
| P2 | The page accepts input only after its runtime loads and mounts (12.6 KB on /transactions) | FIX | Compiled actions and fields work before mount as native form submissions (the server answers; no app code); the runtime's modules announced early (`modulepreload`, 103 Early Hints) | Search task on /transactions ÷ 04-vanilla-css: ×1.124 → ≤ 1.03; an input made before mount is never lost (E2E) | security tests for pre-mount submissions |
| P3 | Each read carries its security context in the body (≈ 140 B more than a GET) | FIX | **Compact token encoding only** (owner, 2026-12-02: no GET reads in v0.1; reads stay POST with every SEC-READ property) | Search and sort on /transactions ÷ the SPA's GET: ×1.07 → ≤ 1.00, HTTP/1.1 and HTTP/2; if the compact token alone does not reach it, reported as not reached | P4, O7 |
| P4 | Per-request values are not indexable by HPACK; the write event id travels whole | FIX | A per-page value the server issues once (indexable header) and a short per-request value the server hands out in each answer (the browser counts nothing) | Behind HTTP/2: warm update 361 vs 337 B (×1.07) → ≤ ×1.00; sort 1 294 vs 1 256 B (×1.03) → ≤ ×1.00 | P3, O7 |
| P5 | The server is the only authority, so a recalculation is a request | DESIGN LIMIT (server authority) + MITIGATE | (a) every action shows a compiled pending state in the frame of the input; (b) optional cross-document View Transitions (CSS only); (c) **anticipated answers, off by default** (a view opts in): the server may attach to an answer the signed, versioned answer of a likely next read (next page); the runtime applies it on that event only if its version is current, without computing anything; (d) diagnostic: `luxel dev` shows each interaction's round trips and warns when one needs more than one sequential request | Visual feedback after an input: baseline in Phase 0 → ≤ 16 ms (one frame); next page with an anticipated answer: ≈ 165 ms + server time → ≤ 50 ms; the **server CPU per interaction with anticipated answers on and off** (cgroup CPU of frontend, backend and database, as claim 41) is measured and reported, and the default stays off; SEC: an anticipated answer for another user, scope, version or event is never applied (tests) | Phase 1 API, P4 |
| P6 | Both logins are small static pages; the floor is network round trips | MITIGATE | P1, Early Hints for the runtime and font, glyph subsetting of the static text | Login LCP ÷ the pilot's Next.js login: ×0.705 → ≤ ×0.60; if the network floor prevents it, the report shows the breakdown and the target is reported as not reached | P1 |
| P7 | The runtime mounts in about the time of vanilla's deferred script | MITIGATE | P2 (input accepted before mount) | Scenario A interactive ÷ vanilla, as each ships: ×0.990 → ≤ ×0.90, with **one definition of "interactive" applied to Luxel and to every alternative** (the first moment an input made on the page produces its effect, measured by the same harness from navigation start); if a common definition cannot be applied to an alternative, the claim against it is not made | P2 |
| P8 | With identical CSS and flush, a cold first paint is bounded by the network and the HTML | MITIGATE | Cold first paint kept at parity; the second-page part moves after v0.1 with P12 | Cold first paint against the best alternative configured the same way: tie (no worse than ×1.03); second-page navigation paint ≤ ×0.85 of the best alternative: **deferred with P12** | P12 |
| P9 | The projector's fill work per page | FIX | Fill functions precompiled per template; profile-guided | Fill time ÷ Astro's SSR, same pages: ×0.507 → ≤ ×0.35 (10 000 fills, the benchmark machine) | — |
| P10 | The answer's envelope (version, ops, ids) dominates small updates | MITIGATE | Compact envelope; answers covered by P12's dictionary | Body of a one-slot warm update: baseline in Phase 0 → ≤ 50 B on the wire | P12 |
| P11 | Early send is off by default because the status is fixed with the first byte | MITIGATE | C21 (status marker after the first byte), then `luxel dev` measures each view's load and recommends `stream: true` above 20 ms | First-paint penalty with a 30 ms data read: +33 ms → ≤ +5 ms when the recommendation is followed; the diagnostic flags 100 % of views above the threshold | C21 |
| P12 | Each navigation sends its whole page; the template the pages share is not reused | FIX | **Compression Dictionary Transport** (`Use-As-Dictionary`, dcb/dcz): the app's compiled, public, hashed templates serve as the dictionary; a progressive enhancement (others get the normal encoding) | HTML bytes of a second-page navigation in Chromium: baseline in Phase 0 → ≤ ×0.30 of the same page without dictionary; SEC: a dictionary is only a public static file, never a response with user data or secrets (BREACH-class test) | — |
| P13 | Unknown; the pilot's reload got slower between Sprints 11 and 12 | FIX | Profile `luxel dev`; incremental checks | Pilot reload p95: 464 ms → ≤ 400 ms; full build: 716 ms → ≤ 600 ms (20 reloads of each kind) | — |
| P14 | The Canvas renderer is larger than the module budget | MITIGATE | Canvas is not part of v0.1's supported surface (C24): labelled experimental, used by no template | Modules a DOM app can load: all ≤ 2 KiB except the core (≤ 8 144 B); canvas 6 643 B stays out of every DOM page (test) | C24 |
| P15 | The core drops a click while an event is in flight | FIX | A one-slot queue for reads in the transport (the latest intent is sent next; the server decides the answer) | A refresh pressed during an event: dropped → applied after it (E2E); core ≤ 8 144 B | — |
| P16 | User data is never kept in browser storage (decision 9) | MITIGATE | Idle polls answer "no change" in the fewest bytes; C1 removes idle polling | Idle poll behind HTTP/2: ~340 B → ≤ 150 B; with push (C1): no request per idle interval | C1 |

### Capabilities

| ID | Cause | Decision | Improvement | Criterion | Depends on |
|---|---|---|---|---|---|
| C1 | Decision 11: request/response only | FIX (ADR-060, accepted in direction by the owner) | ADR-060: an optional `push` module reading a stream in the Server-Sent Events format over `POST /_luxel/stream` (no GET, no `EventSource`); the same versioned answers as a poll; authorization per stream and per answer; change channels declared per view, across nodes through the shared store; polling stays the fallback; the core does not grow | A server change visible: up to 5 s (polling) → ≤ 1 s p95; idle cost per minute behind HTTP/2: ~4 KB of polls → ≤ 0.5 KB; module ≤ 2 KiB; SEC: a stream for another user or scope is refused, a revoked session's stream closes (tests) | — |
| C2 | No link component | FIX (done in 12.1) | `<Link to>` (ADR-058) | Verified (H-LINK); claim 47 updated (K3) | K3 |
| C3 | Views have no route parameters | FIX | Typed route parameters, checked by the view's policy and scope function like event parameters | Opening a pilot record: an `<Action>` that writes a selection → a link, 0 writes to read a record; SEC: a parameter outside the scope or outside its grammar is refused (tests) | C5 |
| C4 | The compiler owns the body, not the document | FIX | Compiled `<head>`: title, description, canonical, hreflang, Open Graph, favicon, from config or the view, static text only (catalogs for translations) | Website export patches for the head: 1 → 0; `luxel check` validates canonical and hreflang | C5 |
| C5 | Pages are `/<variant>/<view>` | FIX | A route table in luxel.config, fixed at build; links and the host follow it | Website export route mapping: 1 → 0; SEC: an unknown path is a 404, routes cannot collide (check) | — |
| C6 | `<Link>` reaches only the app's own views (ADR-058) | FIX | `<ExternalLink href>`: a literal https URL whose host is in an allowlist in luxel.config; `rel="noopener noreferrer"` written by the compiler; checked at build, in `luxel check` and at host start | Website interstitial views: 26 → 0; SEC: `javascript:`, `data:`, other hosts, userinfo, IDN look-alikes, a URL from data → refused (tests) | — |
| C7 | No media component | FIX | `<Image>` / `<Video>`: project files only, hashed and immutable; `alt`, width and height required; AVIF/WebP sources and `srcset` generated at build; CSP `img-src`/`media-src 'self'` | Website media outside Luxel's checks: 2 (CSS backgrounds, injected video) → 0; CLS ≤ 0.02 on pages with images | C5 |
| C8 | Static text is a protocol zone with the data grammar | FIX | `<Prose src>`: Markdown compiled at build to static allowlisted markup (p, h2–h4 with anchors, lists, code, emphasis, links), outside the zone count; `<Code>` escapes its text; the data grammar unchanged | Website: documents split into parts → 0; "‹" substitutions → 0; h3–h4 and anchors present; SEC: the prose output passes the structural check and the markup differential fuzzing (0 discrepancies) | C6 |
| C9 | The CSS extractor keeps only rules a view uses and drops `:root` and unread custom properties | FIX | Keep custom properties read by any kept rule of the page (any stylesheet, `@media`, `@supports`); `light-dark()`, `@layer` supported; a theming guide | Regression tests (tokens on `:root`, in dark mode, across stylesheets); the website's `html` workaround removed | — |
| C10 | No platform-backed interactive components | FIX | `<Dialog>`, `<Menu>`, `<Popover>` compiled to `popover`/`<dialog>` + Invoker Commands (`commandfor`/`command`); page transitions as opt-in CSS | Open and close with JavaScript disabled; core 8 106 B unchanged; axe 0 violations; keyboard: focus moves in and back (E2E) | C9 |
| C11 | `@luxel/ui` is closed | DESIGN LIMIT for client-side components (they would break ASEF = 0) + MITIGATE | A compile-time extension path: components composed from primitives with typed props, packaged and reused; C10's platform-backed primitives; the compiler's React-mistakes diagnostics extended to client UI libraries | A third-party component package used in the demo without touching the runtime, ASEF = 0, `luxel check` 0/0; importing a client UI library → a diagnostic with the alternative | Phase 1 API |
| C12 | Only Chart and Bar | FIX | Line, area and sparkline from a new slot type "list of numbers" with a strict grammar; the server computes the points and scale | Available with values as text; the structural check accepts their markup; module growth ≤ 2 KiB | — |
| C13 | The template sets the height only | FIX | A fixed transform written in the template | Columns grow from the bottom with no author CSS | — |
| C14 | `pageSize` is one policy for every collection | FIX | A per-collection exemption declared in the contract (`maxItems` still bounds it) | A 12-month list without workaround; the policy check still refuses unbounded lists | Phase 1 API |
| C15 | Logout is an action that calls `signOut` | FIX | `<Logout>` compiled to a same-origin form | Works without JavaScript; SEC: CSRF and origin checks (tests) | — |
| C16 | Row selects take options only from the filled template | FIX | Options as a zone the rows reference | Options change after a server event (E2E) | — |
| C17 | The dynamic module builds plain items only | FIX | A row-template grammar in render.dom (DOM only; Canvas stays out, C24) | Rows in a dynamic surface (E2E); markup fuzzing 0 discrepancies | — |
| C18 | One language per page, chosen at build | FIX | Several languages per app, a language switch (C6/C5 links), `dir="rtl"` | A view served in two languages by choice; RTL layout test | C5 |
| C19 | Errors answered before the view is known use the host's language | FIX | A per-language error catalog | Every pre-view error in the request's language (tests) | C18 |
| C20 | Offline and browser-computing apps need client logic | DESIGN LIMIT (ASEF = 0 and server authority) + MITIGATE | "When not to use Luxel" in the guide and create-luxel's output; the compiler's diagnostics name the limit when code tries client logic | The guide section and the create-luxel notice exist; React-mistakes corpus covers client state attempts (100 %) | — |
| C21 | Early send fixes the status with the first byte | FIX | A `Server-Timing` marker (or trailer) monitors can read on a failure after the first byte | Present on 100 % of such failures (tests) | — |
| C22 | Versions are exact only if a scope's writes commit in order | FIX | The framework's write path takes the per-scope lock (or a per-scope counter) | 10 000 refreshes with concurrent writers and no app lock: 0 missed rows | — |
| C23 | Static views share the sign-in limit | FIX | A per-view limit setting with a safe default for non-form static views | Docs site and website without loosening `publicRateLimiter` globally; sign-in limits unchanged (SEC tests) | — |
| C24 | Canvas accessibility refuted (Phase 0); profile paused | MITIGATE | Canvas labelled experimental and kept out of v0.1's supported surface, templates and claims | No v0.1 document presents Canvas as accessible or protected; create-luxel never uses it | — |

### Developer experience

| ID | Cause | Decision | Improvement | Criterion | Depends on |
|---|---|---|---|---|---|
| D1 | View, contract, events and bindings are separate artifacts written by hand | FIX | One screen file (`*.screen.tsx`: view, load, events); the compiler splits server and template and **generates** the contract and its types | (a) Adding a filter to the demo's orders screen touches **one file** and **declares nothing twice** (no field, path, event or type written in two places), checked on the diff; today: 5 files (view, contract, events, bindings, config), 442 lines, the contract repeated by hand. (b) **Compiling a screen executes no side effect of server modules**, and **a secret imported in the screen file appears in no compiled artifact** (template, manifest, slot map, runtime files, static pages, source maps): test with a server module whose top level writes a file and a marker secret, both checked absent after `luxel build` and `luxel check` | — |
| D2 | The handler context's generic types do not follow the state paths | FIX | Handler types derived from the generated contract | Type escapes (`as never`, `as unknown as`, `any`, `@ts-ignore`, `@ts-expect-error` outside type tests) in the demo and the template: 8 → 0, **helpers included** (a lint rule fails the build on any escape); **negative type tests**: a wrong path, a value of the wrong type, an unknown event, a missing field and a handler returning another view's state each fail `tsc --strict` (`@ts-expect-error` cases in a type-test suite) | D1 |
| D3 | Bindings are path strings | FIX | Typed state accessors in the view (it runs at build), producing the paths | String paths in the demo view: 14 → 0; renaming a state field with the editor's rename updates every binding (test) | D1 |
| D4 | UI behaviour is only testable through a browser | FIX | `luxel test`: send events to a screen, assert slot values and messages, no browser (the UI state is server data); the test reads the **compiled** view, so it sees what the page shows | The demo's behaviours (search, page, validation, create) covered; **removing a binding from the view makes the screen test fail** (mutation of the view: each bound zone removed in turn, 100 % detected); parity with the E2E on the same cases. Time: **≤ 1 s for running the suite**, measured after `luxel build` (compilation not included, reported separately) and with the in-memory stores and the demo's in-memory data (no database; the same suite against PostgreSQL is reported, not targeted) | D1 |
| D5 | Limits are enforced, not explained, and late | FIX | Every limit (protocol `LIMITS`, CSS budget, `pageSize`, rate limits) reported with code, location and a fix, in `luxel dev` as you type, not only at build | 100 % of the limits listed have a diagnostic with a suggestion (corpus test) | — |
| D6 | Item templates are evaluated with placeholders, without source positions | FIX | Source maps of the bundled view | 100 % of the item-template corpus points at the exact line and column | D1 |
| D7 | Typing gaps | FIX | `disabled` in item types, checked `ctx.plural` keys, `Session.displayName` | Type tests | D2 |
| D8 | Production needs keys, signed builds and settings with no guide | FIX | `luxel deploy init` (Dockerfile, keys, secret list) and `luxel doctor` (checks a production environment before start and says what to fix) | ≥ 10 seeded misconfigurations, each detected with its fix; an outsider deploys the demo from the commands' output alone (exit gate) | Phase 1 API |
| D9 | Not published | FIX (owner's gates) | npm organization, trusted publishing, tag (release checklist) | `npm create luxel@latest` works from the registry | everything else |
| D10 | The template omits the multi-node packages | FIX | `create-luxel --postgres` | An app made with it passes H-CREATE on 3 nodes | D9 |
| D11 | Every list/search/page/edit screen is hand-written | FIX | `luxel add screen <name> --from postgres:<table> \| --from <TS type>`: plain, editable code | Generated screen passes `luxel check`, its screen tests and E2E with no edit; an outsider goes from `npm create luxel` to a working CRUD screen in ≤ 15 min | Phase 1 API (frozen), D4 |
| D12 | Agents are not given the framework's context | FIX | Generated `AGENTS.md` / `llms.txt` per project; a development MCP (`luxel dev --mcp`: views, contract, check, diagnostics with fixes, the rendered DOM); `luxel check --json` with applicable fixes | The tools exist and are tested (the generated guide matches the project; the MCP answers views, contract, check and diagnostics). **Deferred after v0.1:** a suite of ≥ 10 coding tasks, the same agent and model on Luxel, Next.js and HTMX: Luxel's first-try success ≥ the best alternative's; reported whatever the result | Phase 1 API (frozen), D5 |
| D13 | Memory sessions end with the dev host process | FIX | A file-backed session store in development | A session survives a handler edit (E2E) | — |
| D14 | The rename script cannot tell owned names from foreign ones | MITIGATE | A dry run that lists names it would rename outside the framework's namespaces | The pilot renamed with 0 foreign renames without `--keep` (test) | — |
| D15 | Package READMEs duplicate the guide | FIX | READMEs point at the guide; a test that every component and helper is in the guide | Test green | — |
| D16 | Timing assertions in security tests depend on machine load | FIX | Timing checks measured with enough samples and relative bounds, or run serially in isolation (rule 5: assertions unchanged; adaptations in their own commit) | 20 consecutive security-suite runs on a loaded Mac: 0 flaky failures | — |

### Production and operations

| ID | Cause | Decision | Improvement | Criterion | Depends on |
|---|---|---|---|---|---|
| O1 | HSTS belongs to the TLS terminator | FIX | A host option to send HSTS when luxel-host terminates TLS; `luxel doctor` warns when nobody sends it | Option tested; doctor flags a deployment without HSTS | D8 |
| O2 | Static forms require Fetch Metadata (no session CSRF token) | MITIGATE | The non-static sign-in documented and tested as the fallback | E2E without Fetch Metadata headers signs in through the fallback | — |
| O3 | Per-account limits can be spent by anyone | MITIGATE (since S11) | `accountLimit` refuse/delay/handler, documented | Existing tests stay green | — |
| O4 | A load is app code | FIX | `luxel check`: a static page may hold no zone bound to user state; its load receives no session (LUXEL-E056) | 100 % of the seeded violations detected | — |
| O5 | Benches read states faster than the default limit | FIX | The test client waits on 429 for loads; the lab returns to the default | Lab and authorization matrix pass at the default limits | — |
| O6 | Core byte budget (ADR-026) | MITIGATE | The gateway enforces the list and the recovery pairing (documented) | Existing tests stay green | — |
| O7 | The write event id cannot be indexed by HPACK | FIX | Part of P4 | As P4 | P4 |
| O8 | The delegated session store needs endpoints in the app's backend | MITIGATE | A conformance kit for the five endpoints | The kit runs against a reference backend | — |
| O9 | A baseline reads in two statements | FIX | Fixed in the sprint that re-measures 05-htmx | 05's D-mini reads one snapshot | — |

### Security and trust

| ID | Cause | Decision | Improvement | Criterion | Depends on |
|---|---|---|---|---|---|
| S1 | The review is the owner's to commission | MITIGATE | The owner commissions it; until its report, README and claims say "no external review"; an internal red team on every new surface of this sprint | Commissioned (owner) or stated as pending; 0 high or critical internal findings open | S5 |
| S2 | Conformance needs an audit Luxel has not had | MITIGATE | axe on every page of the lab, the template and the website; keyboard E2E; one screen-reader session with people on DOM views; an OWASP ASVS level-1 mapping published as a self-assessment (not conformance) | axe 0 violations; session report; the mapping document; no conformance claim | — |
| S3 | No outside developer has used Luxel | FIX | The exit-gate session (docs/dx-external protocol) | At least one outsider (target 3–5) creates, modifies, tests and deploys a screen without help | Phases 1–4 |
| S4 | The spec was not reviewed outside | MITIGATE | In the review pack (S1) | As S1 | S1 |
| S5 | One 31-minute red-team exercise | FIX | A second exercise on the fixes and on every new surface of this sprint | ≥ 4 hours; 0 high or critical findings open at the close | Phases 1–4 |
| S6 | A Luxel-aware adapter can read and write what its page can | DESIGN LIMIT (protection would need the browser to be trusted, contrary to the server's authority) + MITIGATE | Documented; Canvas out of v0.1 (C24) | The guide and the threat model say it | C24 |
| S7 | Whoever controls the browser controls their page | DESIGN LIMIT (same) + MITIGATE | Documented; security is the server's checks | Threat model §6 unchanged | — |
| S8 | App authentication and authorization, a compromised host, volume DoS and TLS are outside the framework | DESIGN LIMIT (they are the app's or the platform's) + MITIGATE | `luxel doctor` and the production guide list them; LUXEL-E058 (a load without a role policy) stays an error | Doctor's checklist covers each | D8 |

### Documentation and consistency

| ID | Cause | Decision | Improvement | Criterion | Depends on |
|---|---|---|---|---|---|
| K1 | A README row was written from the baseline's point of view | FIX | Rewrite the row (Luxel's LCP against the baseline's, who paints first, after 12.1's result) | K5's test passes | K5 |
| K2 | The export's rewrite rules leave placeholders | FIX | Export rules fixed; the scanner refuses "⟨" placeholders in exported docs | 0 placeholders in the export | — |
| K3 | Claim 47 predates `<Link>` | FIX | Updated with 12.1's report | — | — |
| K4 | ROADMAP.md predates the owner's plan | FIX | Rewritten from the owner's roadmap | — | — |
| K5 | README numbers are copied by hand | FIX | A test that every number in README's table appears in the claim it cites | Test green in CI | — |
| K6 | Placeholders left for Sprint 12 numbers | FIX | Replaced by measured claims or removed (release gate 9) | 0 `⟨S12` in README and `docs/launch/` | — |

## Phases

The authoring API is stable (Phase 1, with its ADR) before anything is built on it (Phases 2 and 4).

| Phase | Content | Closes with |
|---|---|---|
| **0 — Truth and baselines** | Close Sprint 12.1 (window 7, suites, report): P1 and C2 confirmed. Fix K1, K2, K3, K4, K5, K6. Measure the baselines this plan lacks: P5 feedback time, P8 second-page paint, P10 answer body, P12 navigation bytes, D1–D3 counts. | Baselines recorded; claims and README consistent (K5) |
| **1 — Authoring API** | D1, D2, D3, D4, D5, D6, D7, D13, C3, C5, C14, C15 | The demo and the template rewritten on it; D1–D4 criteria measured; **a session with one person outside the project** (docs/dx-external protocol: write a screen, add a filter, test it) **before** the ADR "authoring API 0.1" is frozen, its findings fixed or recorded in the ADR; then the ADR is frozen |
| **2 — The compiled document and platform components** | C4, C6, C7, C8, C9, C10, C11, C13, C16, C21 | **The website rebuilt with Luxel alone: 0 export patches**; ASEF = 0; axe 0; markup fuzzing 0 discrepancies |
| **3 — Performance and transport** | P2, P3, P4 + O7, P5, P6, P7, P8 (cold part), P11, P13, P15, P16, C1 (ADR-060) | An isolated measurement window; every criterion reported; no published figure worse (rule 3) |
| **4 — Production and tooling** (on the frozen API) | D8, D10, D11, D12 (tools), D14, D15, D16, O1, O2, O4, O5, C22, C23 | Doctor and deploy tested; generator and agent tools measured (D11, D12) |
| **5 — Trust and release** | S2, S3, S5, S1 and S4 (owner), C20, C24, P14, S6, S7, S8 documented, O3, O6, D9 | The exit gate below |

## Deferred after v0.1 (owner, 2026-12-02)

Moved, not lowered: their criteria above stay as written and apply when they are done. They stay open in the
inventory with this reason.

| ID | What moves | Why |
|---|---|---|
| C17 | Rows in dynamic surfaces | Does not affect a first screen or the exit gate |
| C18, C19 | Several languages per app, RTL, pre-view errors per language | One language per page works; a large change of its own |
| P9 | Slot-fill cost against Astro's SSR | Server time is already 5–19 % of the pilot's Next.js (claim 41) |
| P10 | One-slot answer body ≤ 50 B | Depends on P12 |
| P12 (and P8's second-page part) | Compression Dictionary Transport | New transport with its own security analysis; partial browser support |
| C12 | Line, area and sparkline charts | Column and bar charts cover the pilot and the demo |
| D12 (comparison) | The coding-agent comparison against Next.js and HTMX | The tools ship in v0.1; the comparison needs its own protocol |
| O8 | Conformance kit for the delegated session store | The pilot's backend, not the framework |
| O9 | 05-htmx's two-statement read | A baseline, fixed when 05 is measured again |

## Exit gate for v0.1

- Every row of the inventory is FIXED, MITIGATED with its figure, a DESIGN LIMIT with its reason, its
  mitigation and its diagnostic, or deferred by the owner (the table above).
- A person outside the project creates, modifies, tests and deploys a screen without the owner's help (S3).
- README and `docs/claims.md` show the new results, including what Luxel still loses.

## If it does not fit the deadline

No criterion is lowered. Phases or rows are moved after v0.1 instead, with the reason, and the inventory keeps them
as open (to be decided with the owner when the schedule is known).
