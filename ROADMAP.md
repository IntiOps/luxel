# Roadmap

The first public release is a beta, `0.1.0-beta.1`, with the scope of [criteria note 2](docs/criteria-12.3-notes.md) as changed by note 5 (the authoring API of Phase 1 and the release preparation; the deploy and doctor commands pulled forward from Phase 4 did not clear review and were moved). The 0.1.x line is frozen: `0.1.0-beta.1` and `0.1.0-beta.2` stay in the table below as released, and there will be no `0.1.0-beta.3` and no `0.1.0` stable, so from now on there is one release line, `0.2.0`. The `0.2.0-beta.2` prerelease moves the npm `beta` dist-tag to `0.2.0-beta.2`. The `latest` tag stays at `0.1.0-beta.1` and `alpha` stays at `0.2.0-alpha.1`. Install the beta with `npm create luxel@beta`. Every item follows the model's rules. The browser computes and decides nothing, receives no app code (ASEF = 0), and requires no hydration. The server is the only authority. Each item gets frozen criteria and a measurement before Luxel makes a claim about it.

| Beta | What it carries |
|---|---|
| `0.1.0-beta.1` (published, 2026-12-03) | The first public release (criteria notes 2 and 5). |
| `0.1.0-beta.2` | The packages of beta.1 with a new version number and no change of behaviour, and fixes outside them: the rate-limit end-to-end test made independent of timing (K7), the lab's device-panel card anchored to the top (K8, [ADR-062](docs/adr/ADR-062-device-panel-top-anchored.md)), the development repository's CI and texts. No framework row changes state (criteria note 6). |
| `0.2.0-beta.1` (published, 2026-12-06) | `0.2.0-alpha.1` plus B4, the PostgreSQL provisional-session sweep that waits for the opener's delivery cutoff plus twice its clock margin; B1 core, a failed start prints a stable code with parameters from closed sets and never a diagnostic's text, a configured value or a file path; B3 (security), with gateway identity and the PostgreSQL session store every session is opened sealed until its delivery is decided, so the final read is bounded by the delivery cutoff; C9, design tokens and themes: the CSS keeps the custom properties a page reads, with light and dark themes; C10, opt-in CSS-only cross-document View Transitions; the exposure check (security), `luxel build` and `luxel check` read each public output as written and with the escapes of its format decoded and judge every state path of the contract; and P4 (breaking, security), framework-enforced refusal of stale write events with an explicit lock scope per view. [Release notes](docs/release/notes-0.2.0-beta.1.md) |
| `0.2.0-beta.2` (2026-12-07) | `0.2.0-beta.1` plus manifest caching (security): luxel-host serves every view manifest with `Cache-Control: private, no-cache` and its ETag, and answers a matching revalidation with `304` (runtime modules, templates and public assets keep the immutable cache; purge manifest entries a shared cache stored under an earlier release); browser acceptance of the opt-in View Transitions (C10), measured with Chromium 159 and WebKit 27.2 (the transition runs), Firefox 159 (no support, the page loads normally) and reduced motion (no transition), other browser versions NOT TESTED; and docs: the rollback requirement and `LUXEL-S049` apply only to non-static views that mix writes with and without `lock`, and the threat model is updated. Known limitations added: read-route rate limiting (the beta.2 text said read routes were not rate limited by the framework; corrected on 2026-12-07: anonymous loads and state reads are limited per client address, signed-in loads per session, and build files, `404` answers, `/healthz` and the favicon are not limited), request-body limits outside events, a few manifest revalidations answered in full, and the View Transitions snapshot check. [Release notes](docs/release/notes-0.2.0-beta.2.md) |

Known limitations of `0.2.0-beta.1`, with their impact and mitigation: app and adapter refusals (B2) carry free-text messages that can reveal request-specific identifiers, so use fixed refusal messages without request data; B3 limits: the pool must destroy a connection released with an error (node-postgres does; use it), if a driver drops a queued ROLLBACK on timeout and the pool ignores release(error) a connection that held an uncommitted unseal could be reused, a refusal by the last credential check after a successful unseal relies on the bounded abandon, and stores without `unseal` and `0.2.0-alpha.1` hosts do not seal. P4 limits: the per-scope applied-version rows are never swept and grow with sessions on `user`-scope views; with `lock`, a write that does not move its locked row is not detected; the framework cannot verify a custom store's contract. Framework-built adapters exported through `bindings.views` are checked like hand-written ones, which costs one extra load per event (no security impact). B1 limits: a successful start still prints view-key ids and the port. C9 limits: animations inside nested CSS rules can lose their `@keyframes` and the tokens those keyframes read, an animation name supplied through a custom property can lose its keyframes, and unread custom properties can survive inside nested rules (a few extra bytes); declare animations and their keyframes at the top level with literal names. C10 limits: no pending feedback is compiled, and browser acceptance is NOT TESTED. Exposure check limits: some encodings (for example base64), values split across several parts of a file, some character references, decoding steps applied in an order a reader would not use, and names the host writes from its configuration at request time are not covered; keep server-only names and secrets out of stylesheets, templates and asset names, and review public output. A decoding follow-up is planned for a later 0.2.0 beta. Added in `0.2.0-beta.2`: read-route rate limiting (corrected on 2026-12-07: the framework limits anonymous page loads and view state reads per client address and signed-in loads per session, and does not limit build files, `404` answers, `/healthz` or the favicon; add a per-address limit in the reverse proxy as well); events keep the 16 KiB body limit but other POST routes do not refuse an oversized declared body early and an oversized upload is not always drained or closed in a proxy-friendly way, so set a request-body limit in the reverse proxy at or below the host limit (16 KiB by default; see the production guide), so the proxy refuses first with a clean `413` (a host-side fix is planned for a later 0.2.x release); a few valid conditional requests for surface manifests are answered in full instead of `304` (performance only); and the View Transitions acceptance test shows that a transition runs with the named element, not that both pages contribute its snapshot.

`luxel deploy init` and `luxel doctor` (D8) are deferred after `0.2.0` stable ([criteria note 9](docs/criteria-12.3-notes.md)). Until then, deployment is by hand with the [production guide](docs/guide/production.md).

Betas ship in small, frequent releases. Each beta includes its documentation and an updated roadmap.
Each `0.2.0-beta.N` is a step toward `0.2.0` stable, which ships when its release gates pass.

## Patch releases of the 0.2.0 line

`0.2.0` stable was released on 2026-12-07: the code of `0.2.0-beta.2` with security fixes found by an internal red-team exercise. Patch releases since then change behaviour only where their entry says so, and none claims an external security review. The [CHANGELOG](CHANGELOG.md) has the full list.

| Release | What it carries |
|---|---|
| `0.2.2` (released, 2026-12-21) | `0.2.0` with one runtime change ([ADR-071](docs/adr/ADR-071-reads-supersede.md)): a newer read supersedes the read in flight, and a read does not lock the view. Writes are unchanged. The core budget grew to 8 264 B Brotli by the owner's decision. No authoring, manifest, protocol or server change. The version number before it was never published. |
| `0.2.3` (released, 2026-12-21) | Four small items approved by the owner on 2026-12-21, none with a new concept, authoring property or protocol change: (1) container size queries, proven by compiler tests and a browser test and described in the [views guide](docs/guide/views.md#container-queries); (2) `<Collection label>` written as the accessible name of the list; (3) the collection that sent a read is marked busy without being disabled (ADR-071 decision 11); (4) documentation fixes, with a [recipe for a slow part of a view](docs/guide/polling.md#recipe-a-slow-part-of-a-view-today) using what exists. |

Not in a patch, and with no date: a press made while a write is pending (criterion P15), an ordering guard for a state read that arrives after a newer event, the poll mark on Luxel Visual, and container style queries. Each needs a design the owner has not approved yet; none is promised here.

Values that arrive after the first answer left that list: a read's answer may arrive in parts ([ADR-072](docs/adr/ADR-072-answer-in-parts.md)) since the minor release of 2026-12-22 that follows `0.2.3` (see the [CHANGELOG](CHANGELOG.md)).

## 0.2.0-beta.3 and later

Fixes to shipped code and the following work are planned for later `0.2.0` betas.

- **Host-enforced policies (A4).** The host enforces load and event authorization regardless of the bindings module. It also enforces idempotency by event id and parameter-key validation against the collection.
- **Refusal and start-up codes.** Give app and adapter refusals fixed codes (B2) that omit request-specific identifiers. Add finer start-up codes and parameters (B1).
- **State value checks (E2), the request body limit (E8), and event store follow-ups.** Add state value checks, reproduce and test request body limit behavior, and complete the event store follow-ups.
- **Exposure-gap triage (E9).** Triage the remaining gaps and follow up on exposure check decoding.
- **Diagnostics (D5 and D6).** Explain limits where they fail and report the position of template errors, each after it clears blind review (criteria note 6).
- **`luxel audit`.** Add the command as the regression check for host enforcement and the request body limit.

## Before 0.2.0 stable

The [frozen 0.2.0 criteria](docs/criteria-12.3.md) define six phases. Each phase closes with measurements. Published claims affected by a change are measured again or withdrawn with a reason. A regression in a published figure stops work for the owner's review. The table lists the frozen content of each phase. [Criteria note 9](docs/criteria-12.3-notes.md) moves most of Phases 2-4 after `0.2.0` stable (see "Deferred after 0.2.0 stable").

| Phase | Planned work and close |
|---|---|
| **0 — Claims and baselines** | Close Sprint 12.1 by confirming first-paint CSS and `<Link>`. Fix documentation and claim inconsistencies, and record missing performance and authoring baselines. |
| **1 — Authoring API** | Generate contracts and types from screen files. Add typed bindings, tests against compiled screens, better diagnostics, and file-backed development sessions. Add typed routes, bounded collection exemptions, and native-form logout. Migrate the demo and template. An outside developer writes, modifies, and tests a screen before the authoring API ADR is frozen. Fix or record the findings in the ADR. |
| **2 — Compiled documents and platform components** | Add compiled metadata, checked external links, project media, Markdown prose, CSS token extraction, native UI primitives, and compile-time UI extensions. Fix chart column direction, support updatable row choices, and expose failures after streaming starts. Rebuild the website with Luxel alone and zero export patches. Check ASEF, accessibility, and markup. |
| **3 — Performance and transport** | Add pre-mount submissions, Early Hints, compact POST reads and HTTP/2 request metadata, pending states, CSS View Transitions, opt-in anticipated answers, and push. Measure login, interactivity, cold paint, streaming, reloads, queued reads, and idle polling in an isolated window. Report every criterion and check published figures for regressions. |
| **4 — Deployment and tooling** | On the frozen API, add deploy and doctor commands, a PostgreSQL starter, a CRUD screen generator, project guidance, a development MCP, and machine-readable checks. Improve rename previews, package documentation, security test reliability, and host safeguards. Verify deployment and tooling. |
| **5 — Trust and release** | Run accessibility checks and a second internal red-team exercise. Keep Canvas experimental and outside the supported preview. Document design limits and safeguards, address the review gates, and verify that the starter works from the package registry. |

| Item | Planned behavior | What it must not do |
|---|---|---|
| **Progressive enhancement (P2)** | Compiled fields and actions submit native same-origin forms before the runtime mounts. The server handles submissions, and pre-mount input is preserved. | Move application logic to the browser or weaken CSRF and Origin checks. |
| **Early Hints (P2, P6)** | Announce public runtime modules early using `modulepreload` and HTTP 103 Early Hints. Hint the font for sign-in pages. | Hint private resources or change the final response's security headers. |
| **View Transitions (P5, C10)** | Offer opt-in, CSS-only cross-document transitions. Actions also get compiled pending feedback in the input frame. | Compute per-app layout or animation values in the browser or ship app code. |
| **Push (C1, ADR-060)** | An optional module reads Server-Sent Events over POST. Views declare change channels, and the server authorizes every stream and answer. Push carries the same versioned answers as polling, which remains the fallback. | Use GET or `EventSource`, grow the core, serve another user's or scope's stream, or keep a revoked session's stream open. |

### Review and exit gates

- The internal red-team exercise closes with zero unresolved high or critical findings.
- The external security review and the exit study with an outside developer are not done yet. The owner moved both after `0.2.0` stable ([criteria note 9](docs/criteria-12.3-notes.md)), and `0.2.0` stable does not claim either (see "Deferred after 0.2.0 stable").
- The screen-reader check for `0.2.0` stable is an automated pass, reported as automated. A session with people is not done yet and moves after stable (criteria note 9).
- Every inventory row is fixed, mitigated with a measured result, documented as a design limit with its reason, mitigation and diagnostic, or deferred by the owner. The README and claims report the new results, including where Luxel falls short. [Inventory](docs/sprints/12.3-falencias.md) · [README](README.md) · [Claims](docs/claims.md)

## Deferred after 0.2.0 stable

The deferred items retain their frozen criteria. [Deferral table](docs/criteria-12.3.md)

| Item | Scope |
|---|---|
| **Languages and RTL (C18, C19)** | Several languages per app, a language switch, right-to-left layouts, and localized pre-view errors. |
| **Slot-fill performance (P9)** | Precompiled fill functions measured against Astro SSR. |
| **Compact updates (P10)** | A one-slot response body of at most 50 bytes on the wire, tied to dictionary transport. It stays deferred with it. |
| **Dictionary transport (the earlier P12 mechanism)** | Compression Dictionary Transport using public, hashed compiled templates. Replaced as P12's mechanism by navigation with a cached template and values (criteria note 4). |
| **More charts (C12)** | Line, area, and sparkline charts. The server computes the points and scale, and values are available as text. |
| **Coding-agent comparison (D12)** | Compare first-try coding-task success against Next.js and HTMX. Development tools are in the 0.2.0 plan. |
| **Delegated sessions (O8)** | A verification kit for the five delegated session endpoints. |
| **HTMX baseline (O9)** | Change the two-statement read to use one snapshot when the baseline is measured again. |
| **External security review (S1, S4)** | Not done yet. The owner commissions an external security review of the framework and VSA 0.9. Its status stays explicit while the report is pending, and its findings take priority over new features. Until then, README and the claims say "no external security review". [External review pack](docs/security/review-pack/) |
| **Outside-developer exit study (S3)** | Not done yet. At least one outside developer uses the documentation to create, modify, test and deploy a screen without the owner's help. The target is three to five participants. [Outside-developer study protocol](docs/dx-external/) |
| **Screen-reader session with people (S2, part)** | Not done yet. For `0.2.0` stable, the screen-reader check is an automated pass. |
| **Rows moved by criteria note 9** | Every row listed in [criteria note 9](docs/criteria-12.3-notes.md) moves, with its frozen criterion, its reason and its mitigation. These are the rest of Phase 2 (C4, C6, C7, C8, C10's components, C11, C16, C21), Phase 3 with the note-4 items (P2-P8, P11-P13, P15-P17, O7, O10, C1, C17), and from Phase 4 D8, D10, D11, the D12 tools, D14, O5 and C23. They stay open in the [inventory](docs/sprints/12.3-falencias.md). |

The owner also queued end-to-end theming after 0.2.0 stable, with a guide and example covering shared tokens, light and dark themes, and restyling through class props. A generated stylesheet will be tried and the result reported. The CSS extractor fix and theming guide are already in the 0.2.0 criteria under C9. The owner's theming and chart work gets separately frozen criteria before measurement. [Owner's additions](docs/sprints/sprint-13-14-progress.md)

## Criteria phases (not package versions)

The frozen criteria label these phases `v0.2` and `v0.3`. Work on both is paused until `0.2.0` stable. [Frozen phase criteria](docs/criteria-phase3a.md)

| Criteria phase | Planned work | What it must not do |
|---|---|---|
| **v0.2** | Agents operate the app through a generated MCP with the same authorization as the UI, idempotent calls, revocable agent tokens, and human confirmation where declared. Verifiable receipts bind what the server sent to the event. Audit output is checked against authorization and MCP exposure. | Apply unauthorized calls, accept tampered receipts, or bypass required confirmation. |
| **v0.3** | Server-side OIDC sign-in with authorization code flow and PKCE, refresh rotation, and logout across nodes. Passkey registration and sign-in use server-side verification. | Expose OIDC tokens in the browser, browser storage, page output, or logs, or ship app code for passkeys. |

Two open items also belong to these criteria phases (owner decision 2026-12-03, criteria note 4, F).

- A Redis adapter for sessions, limits, tokens and signals, on the store interface fixed by an ADR in 0.2.0 (O10).
- Fill at the CDN edge: a worker joins the cached template with the values from the origin. The worker runs on the server side; the origin stays the authority; filled responses stay private (`no-store`, `Vary: Cookie`).

The items of criteria note 4 (owner, 2026-12-03) are not in the betas `0.1.0-beta.1` and `0.1.0-beta.2`. They are rows of the 0.2.0 criteria, open and moved by the owner after it:

| Item | Planned behavior | What it must not do |
|---|---|---|
| **Navigation by cached template and values (P12, C17, part of P8; criteria note 4)** | From the second navigation on, an optional module reuses the public, hashed compiled template and the server sends only the values of its holes. The first load still arrives filled by the server and works without JavaScript. Rows in dynamic surfaces (C17) and the second-page paint target (P8) come with it. | Compute or decide anything in the browser, cache a response with user data, or skip the full load when the template's hash does not match. |
| **Earlier intent for reads (P5; note 4)** | A read-only action is sent on press and its answer applied on release. | Send a write early, or apply an answer after a scroll or a cancelled press. |
| **Push by signal (C1; note 4)** | The stream carries only "there is a new version of this scope"; the browser answers with its normal, authorized read. Only behind HTTP/2; polling pauses in a hidden tab and backs off otherwise. | Carry user data on the stream or deliver a signal for a scope the stream was not authorized for. |
| **Framework database work and concurrent load (O10, P17; note 4)** | Inventory and reduce the framework's own queries per request; a load test with concurrent users, with polling and with push, published with its conditions. | Weaken the exact rate limit, instant revocation or the replay guard. |

Order of work after the beta for these items (owner, 2026-12-03):

1. Measure first: the load test with polling (P17) and the inventory of the framework's own queries per request type (O10), with their baselines. The results go to the owner and may reorder the rest. The load test measures the cost of PostgreSQL `NOTIFY` under write load before push is built on it.
2. Navigation by cached template and values (P12, with C17 and the second-page part of P8).
3. Push by signal, only behind HTTP/2 (C1), then the load test again with push.
4. A read sent on press and applied on release (P5).
5. The rest of the database work (O10) where the inventory shows it matters, then the remaining phases.

## Not planned yet

| Item | Direction | What it must not do |
|---|---|---|
| **Vue adapter** | Author views in Vue single-file-component syntax and compile to the same templates, slot maps, and manifests as TSX. This direction has no criteria. | Run Vue in the browser or hydrate. |
