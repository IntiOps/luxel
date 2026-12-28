# Luxel

**Compile once. Project information. Not application code.**

**Luxel is a framework for CWP** (Compiled Web Projection), a model for web applications that is a
category of its own next to SPA and SSR. [What CWP is](#what-cwp-is) defines it in plain words.

**Luxel projects compiled information.** You write views in TSX. They are compiled once, at build
time, into a public template, a slot map and a manifest. Per request, the server fills the
template's holes with escaped text and is the only authority. In the browser, one universal runtime
resumes the page that is already painted, writes the values the server sends and sends your events
back. **The browser computes nothing and decides nothing, and it receives no code of your app**
(ASEF = 0: zero app-specific executable bytes).

> **Status: 0.6.0, a minor release after 0.5.0, with no external security review.**
> `0.6.0` is `0.5.0` with graded containment (an operator refuses part of a running app on every node:
> read-only, one event or one view), a link in every document for a page whose runtime does not start, and one
> fix for a page left open across a deploy; it has source-breaking changes in the types
> ([release notes](docs/release/notes-0.6.0.md)). `0.5.0` is `0.4.1` with a link for the pending zones of a load in parts, reads of different zones that wait
> for each other, `scope` on table headers and the public type `CompleteOrPending`; it has source-breaking
> changes ([release notes](docs/release/notes-0.5.0.md)). `0.4.1` is `0.4.0` with one fix in the types of the
> server package ([release notes](docs/release/notes-0.4.1.md)). `0.4.0` is `0.3.1` with an initial load that may arrive in parts
> ([release notes](docs/release/notes-0.4.0.md)). `0.3.1` is `0.3.0` with a rule of admission for reads answered
> in parts ([release notes](docs/release/notes-0.3.1.md)). `0.3.0` is `0.2.3` with a read's answer in parts
> ([release notes](docs/release/notes-0.3.0.md)). `0.2.3` is
> `0.2.0` with superseding reads (`0.2.2`) and a busy mark and an accessible name for collections
> ([release notes](docs/release/notes-0.2.3.md)). `0.2.0`, the first
> stable release of the line, adds security fixes found by an internal red-team exercise to the code of `0.2.0-beta.2`; see
> Security fixes in the [CHANGELOG](CHANGELOG.md). Luxel has been
> designed, attacked and measured by one small team. No independent security review, no study with
> outside developers and no screen-reader session with people have been done yet. It is not
> "production ready", and it does not claim WCAG or OWASP conformance.
> [What 0.2.0 is, and is not](#what-020-is-and-is-not).

## What CWP is

CWP, Compiled Web Projection, is the name this project gives to the model Luxel implements. The
name is the project's own: it is not an industry standard.

- The interface is **compiled once**, at build time, into a public template.
- Per request, the server **fills only values** into that template.
- The browser runs **one universal runtime** and receives **no application code** (ASEF = 0).

How it differs from SSR: SSR with hydration (how React-style frameworks ship it) also renders on the
server, then sends the application's code to the browser to hydrate it. CWP sends none and does not
hydrate. Server-rendered HTML without hydration also sends no application code; what CWP adds is
that the interface is compiled once into a public, cacheable template, and one universal runtime
applies the server's updates to the page that is already painted. An SPA ships the application to
the browser and renders there.

In the technical documents the architecture keeps its research name, SAVPA (Server-Authoritative
Visual Projection Architecture, the hypothesis the project tests), and its protocol is VSA (Visual
State Atlas).

## Who it is for

- **Business applications**: forms, tables, dashboards, back-office screens, sign-in pages, where the
  rules live on the server anyway and every screen reads and writes server data.
- Teams who want the server to be the single place where values are computed, formatted, authorized
  and versioned, with a strict Content-Security-Policy and no client bundle to audit per app.
- React and Next.js developers: views are TSX, and the compiler explains the React habits that do
  not apply ([typical mistakes](docs/guide/react-mistakes.md)).

## Who it is not for

- Apps that must work offline, or that compute in the browser by nature: editors, games, maps,
  spreadsheets, rich drawing, anything with client-side physics or optimistic local state.
- Apps that need push today: data that changes on the server is polled (no SSE or WebSocket yet).
- Teams that need a mature ecosystem of third-party components: Luxel ships a closed set of
  components (`@luxel-framework/ui`), and authors do not write client JavaScript.
- Anyone who needs protection against whoever controls the browser. Nothing in the browser is a
  security boundary; security is the server's authority.

See [When not to use Luxel](docs/guide/when-not-to-use.md) for alternatives when you need offline
work or browser-side execution.

## Why "the browser decides nothing"

Every total, page, search result, chart scale, date format and version comes from the server. The
reasons are coherence (one implementation of each rule, no drift between client and server),
simplicity (no client state to synchronize, no hydration) and ASEF = 0 (the browser receives the
same audited runtime files for every app). It is **not** a security measure: the server's
authority, its checks and its tokens are the security. The cost is honest: every recalculation, page
change or search is a round trip (about 165 ms on the 4G profile, Sprint 7) <!-- W1-A: round-trip -->. The long version:
[Why the browser should not compute or decide anything](docs/launch/why-the-browser-should-not-decide.md).

## Start

```sh
npm create luxel@0.6.0 my-app
cd my-app
npm install
npm run dev          # http://localhost:4321  (development user: demo / demo-password)
```

You need Node.js 22.12 or later. The app has a static sign-in page, a form validated on the server,
a table paginated on the server, an end-to-end test, and `luxel check` in its build. Then read the
[guide](docs/guide/README.md), starting with [getting started](docs/guide/getting-started.md)
([en español](docs/guide/getting-started.es.md)).

To create a starter from local tarballs, run `npm ci && npm run build && npm run pack:local`, then
`node packages/create-luxel/bin.mjs ../my-app --packages "$PWD/.packs"`.

## Numbers, with their conditions

Every number below is a claim of [`docs/claims.md`](docs/claims.md), where it carries its criterion,
sprint, commit and baseline. Times were measured on one benchmark machine, cold loads on a 4G
network profile with the CPU slowed ×4; numbers from different machines are never compared.

| What | Result | Conditions | Claim |
|---|---|---|---|
| App code in the browser | **0 bytes** (ASEF = 0); every runtime module has the same hash in every app | Compiled views; the runtime build reads no app input | [2](docs/claims.md) |
| Hydration | **None**: the runtime creates, removes and rewrites no node of the server's page at mount | Filled pages (slot projection) | [3](docs/claims.md) |
| Interactive after a cold load, vs Astro | 276 vs 864 ms (Sprint 8); ×0.42 and ×0.46 of the Astro control on the dashboard and /transactions | 4G + CPU ×4, cold. Rule 7: measured before the change of 2026-12-03 to the core module (+61 B); not re-measured <!-- W1-A: interactive-vs-astro --> | [4](docs/claims.md) |
| As each framework ships (Scenario A) | first paint ×0.17–0.58 of the four alternatives; interactive ×0.963 of vanilla's (claimed as a tie), far ahead of Astro and the React SPA; 10/10 items of a common security list (7 headers, 3 cookie flags) vs 7–8/10 | 4G + CPU ×4, cold; originals as they ship; Sprint 11 (the security list: Sprint 10). Rule 7: measured before the change of 2026-12-03 to the core module (+61 B); not re-measured <!-- W1-A: scenario-a-defaults --> | [21](docs/claims.md) |
| A warm update on the wire | 1 173.8 vs 1 176.9 B against the JSON baselines | HTTP/1.1; behind HTTP/2 it costs ×1.07 (361 vs 337 B) | [5](docs/claims.md) |
| Core runtime | 8 144 B Brotli, meeting the 8 144 B budget | Measured on the 0.2.0 build with Brotli quality 11 | [20](docs/claims.md) |
| A real business application (internal pilot) vs its Next.js 16 version | interactive at 0.29–0.35 ×, first paint at 0.22–0.26 ×, 0.06–0.07 × the JavaScript, 0.02–0.07 × the frontend CPU per view | The 9 data screens both have; same backend, database and seed; 4G + CPU ×4, cold (Sprint 12; Sprint 11 gave the same ratios, CPU 0.03–0.10 ×). The CPU figure is a single-user cold page view: it covers no interaction and no concurrent users (not measured, inventory row P17). Rule 7: measured before the change of 2026-12-03 to the core module (+61 B); not re-measured; the JavaScript figures were not re-measured: the core grew by 5 B Brotli (61 B raw), so each sum that includes it grows by that much (arithmetic, not a bench result). The times: measured on pre-release Sprint 12 code, not re-measured on 0.2.0 | [28](docs/claims.md) |
| Attack matrix without the runtime | refused with no effect | Requests sent directly, no client | [8](docs/claims.md) |
| Fuzzing and mutation | 12 000 000 differential inputs, 0 discrepancies; 23.3 CPU-hours of guided fuzzing, 0 crashes; 96 % of the critical modules' mutants killed | Sprint 11 | [34](docs/claims.md), [35](docs/claims.md) |
| First and largest contentful paint vs the baselines | Lab: first contentful paint 264 vs 260 ms against the fastest alternative configured the same way (a tie); internal pilot: largest contentful paint 0.27–0.32 × its Next.js 16 version on the 9 data screens, 0.705 × on the login | Chromium's FCP/LCP, 4G + CPU ×4, cold, 20 runs per target (Sprint 12). Rule 7: measured before the change of 2026-12-03 to the core module (+61 B); not re-measured. Lab first contentful paint: <!-- W1-A: lab-fcp -->. Pilot largest contentful paint: measured on pre-release Sprint 12 code, not re-measured on 0.2.0 | [40](docs/claims.md) |
| Task times, and server-side CPU of one page view | Internal pilot vs its Next.js 16 version: log in to the first screen 0.71 ×, search 0.48 ×; server-side CPU per view (frontend, backend and database) 5–19 % on the data screens, 78 % on the login. Lab: a transfer ties the fastest alternative; a search takes 1.124 × | From navigation start to the frame showing the result; cgroup CPU per container (Sprint 12). The CPU figure is a single-user cold page view: it covers no interaction and no concurrent users (not measured, inventory row P17). Task times: measured before the change of 2026-12-03 to the core module (+61 B); not re-measured (rule 7). Pilot task times and CPU: measured on pre-release Sprint 12 code, not re-measured on 0.2.0. Lab transfer and search: <!-- W1-A: lab-tasks -->. | [41](docs/claims.md), [42](docs/claims.md) |
| Against an optimized Next.js baseline | Luxel downloads 0.07–0.08 × the JavaScript, finishes both tasks in 0.76–0.78 × the time and uses 0.16–0.50 × the server CPU per view; **its largest contentful paint ties** on the two data screens (336 vs 340 ms and 292 vs 300 ms) | Three of the pilot's screens; Next.js 16 with Server Components, no client fetching and inlined CSS (Sprint 12, ADR-055). The paint: Sprint 12.1, with the default inline-CSS limit of 8 KiB Brotli; with the earlier limit of 4 096 B the Next.js app painted both first (348 vs 516 ms and 304 vs 436 ms). The CPU figure is a single-user cold page view: it covers no interaction and no concurrent users (not measured, inventory row P17). Rule 7: measured before the change of 2026-12-03 to the core module (+61 B); not re-measured; the JavaScript figures were not re-measured: the core grew by 5 B Brotli (61 B raw), so each sum that includes it grows by that much (arithmetic, not a bench result). The times: measured on pre-release Sprint 12 and Sprint 12.1 code, not re-measured on 0.2.0 | [43](docs/claims.md) |

What Luxel loses, and what it does not claim, is in the same file: against an optimized Next.js app
its paint on two of the pilot's screens is a tie, not a win (and was a loss before Sprint 12.1's
inline-CSS limit; measured on pre-release Sprint 12.1 code, not re-measured on 0.2.0), a search on
/transactions takes 1.124 × the time of plain JavaScript with inlined CSS <!-- W1-A: lab-search -->
and costs 7 % more bytes than the SPA's GET, a sort behind HTTP/2 costs ×1.03 the
React SPA's bytes, and "paints first" is not a claim. Luxel Visual is an experimental Canvas
renderer. Its lab accessibility profile was refuted and paused.

**What the CPU figures are.** Every "CPU per view" figure above is the cost of a single-user cold
page view. It says nothing about interactions (a search, a page change, a write) or about many
users at once: nothing has been measured with concurrent users (inventory row P17, open).

## What 0.2.0 is, and is not

`0.2.0` is the first stable release of the 0.2.0 line. It adds security fixes found by an internal
red-team exercise to the code of `0.2.0-beta.2`; see Security fixes in the [CHANGELOG](CHANGELOG.md).
The internal red team is not an external review. See the
[release notes](docs/release/notes-0.2.0.md) (npm dist-tags, what changed) and
[Upgrading to 0.2.0](docs/guide/upgrading-0.2.0.md).

The current release is `0.6.0` (2026-12-28), a minor release: the code of `0.5.0` with graded containment
(ADR-075, first delivery: `luxel contain` and `luxel release` refuse and restore every declared write, one
event or one view of a running app on every node, with the new error code `CONTAINED`; a node that cannot read
its control lists stops accepting writes after `LUXEL_CONTROL_STALE_MAX_MS`), a link to its own address in
every document for a page whose runtime does not start (ADR-078; no script, two more source expressions in
`style-src` of every document), and one fix (a page left open across a deploy that changed its view is told
`TOKEN_INVALID`, not `VALIDATION`). `ErrorCode` gains `'CONTAINED'` and `LogEvent` gains two events, two
source-breaking changes, types only, for a `0.5.0` program. The ten runtime module files are byte-identical to
`0.5.0`. `0.5.0` (2026-12-26) is a minor release: the code of `0.4.1` with a link to load the page
again in the pending zones of a load in parts (ADR-073, amendments 4 and 5; one more source expression in
`style-src` for a document with pending values), reads of different zones that wait for each other instead of
superseding (ADR-071, amendment), `scope` on table header cells and the public type `CompleteOrPending`;
`LoadValues<V>` and the `brotli` of a built module are as in `0.3.1` again, two source-breaking changes for a
`0.4.x` program. `0.4.1` (2026-12-25) is a patch release: the code of `0.4.0` with one fix, a screen's
`types.complete` is the settled state again, as in `0.3.1` (types only; the JavaScript of `0.4.0`). `0.4.0`
(2026-12-23) is a minor release: the code of `0.3.1` with one addition, a value of
a page's load may be left pending and asked for by the page itself (ADR-073); a page whose load gives no pending
value gets the document of `0.3.1`. `0.3.1` (2026-12-23) is a patch release: the code of `0.3.0` with one change in the host, a
read answered in parts takes one rate-limit token per pending value from a bucket of its own and is answered
whole when they are missing (ADR-072, amendment); no request is refused because of it. `0.3.0` (2026-12-22) is a
minor release: the code of `0.2.3` with one addition, a read's
answer may arrive in parts (ADR-072); an app that does not use it gets the answers of `0.2.3`. `0.2.3`
(2026-12-21) is a patch release: the code of `0.2.2` with a busy mark for the
collection that sent a read, `<Collection label>` as the accessible name of its list, and tests and a guide for
container size queries. `0.2.2` (2026-12-21) is the code of `0.2.0` with one runtime change, a
newer read supersedes the read in flight and a read does not lock the view (ADR-071). Version `0.2.1` was never
published. Everything this section says about `0.2.0` holds for `0.6.0`. Install it with
`npm create luxel@0.6.0`. See the [0.6.0 release notes](docs/release/notes-0.6.0.md) (containment and its
limits, the source-breaking changes and what to review), the [0.5.0 release notes](docs/release/notes-0.5.0.md)
(the source-breaking changes and what to review), the [0.4.1 release notes](docs/release/notes-0.4.1.md) (the typing regression of
`0.4.0` and what to review), the [0.4.0 release notes](docs/release/notes-0.4.0.md) (what to review in an existing
app and the known limitations of a load in parts), the [0.3.1 release notes](docs/release/notes-0.3.1.md) (what to review in an app that
uses answers in parts), the [0.3.0 release notes](docs/release/notes-0.3.0.md) (what to review in an existing
app, the reverse proxy and the new host settings), the [0.2.3 release notes](docs/release/notes-0.2.3.md) (they say
what to review in an existing app, and that reads must be idempotent since `0.2.2`) and the
[0.2.2 release notes](docs/release/notes-0.2.2.md).

"Stable" means that the release gates of the frozen criteria, as the owner amended them in
[criteria note 9](docs/criteria-12.3-notes.md), are the gates of this release. It does not mean
"production ready", and nothing here claims WCAG or OWASP conformance.

**Not done yet** (moved after `0.2.0` stable by criteria note 9; none of it has happened):

- **No external security review.** No independent party has checked Luxel's security claims or the
  specification. The review pack is ready (`docs/security/review-pack/`).
- **No study with outside developers.** No person outside the project has created, modified, tested
  and deployed a screen with Luxel. H-DX-EXTERNAL is not claimed. The authoring API (screen files,
  [ADR-061](docs/adr/ADR-061-authoring-api.md)) ships as a **DRAFT** and can change.
- **No screen-reader session with people.** The automated screen-reader pass is NOT RUN: there is no
  result of it in this repository. The accessibility evidence for `0.2.0` is limited to the automated
  checks that have been run (`tests/a11y`).

**Internal red team #2:**
<!-- RED-TEAM-2 RESULT -->

**What it still loses or does not do.** Against an optimized Next.js app its paint on two of the
pilot's screens is a tie, a search on /transactions is slower than plain JavaScript, reads cost more
bytes than an SPA's GET, there is no push and no offline work, nothing has been measured with
concurrent users (P17), and the browser is never a security boundary. Most of Phases 2 to 4 of the
criteria moved after `0.2.0` stable (criteria note 9; [roadmap](ROADMAP.md)), including navigation
by cached template and values (P12), push (C1) and `luxel deploy init` / `luxel doctor` (D8). Route
parameters and record links (C3) are still open: a row opens its record by an action. Deploy by hand with the
[production guide](docs/guide/production.md).

- **Shipped phase items.** Beta.1 shipped design tokens and themes (C9) and opt-in CSS-only
  cross-document View Transitions (C10). Beta.2 records browser acceptance results for the tested
  engines.
- **Manifest caching.** Since beta.2, view manifests are served with `Cache-Control: private, no-cache`
  and an ETag. Purge manifest entries stored by releases before beta.2 from shared caches when upgrading.
- **Known limitations** of `0.2.0`: read routes (the framework limits anonymous loads per client
  address and signed-in loads per session; build files, `404` answers, `/healthz` and the favicon are
  not limited, so add a per-address limit in the proxy), request-body handling (set the proxy's body
  limit at or below the host's 16 KiB), the exposure check, hand-written bindings, a few manifest
  revalidations, the View Transitions snapshot check, and manifest delivery signing. See the
  [release notes](docs/release/notes-0.2.0.md#known-limitations) for the full list and mitigations.
- **NOT MEASURED:** the Phase 0 baselines that need an isolated measurement window (P5, P8, P10,
  P12). They moved after `0.2.0` stable with their rows (criteria note 9).
- **Timing figures.** No timing figure was re-measured on `0.2.0` except the lab figures marked for
  today's measurement window. Every other timing figure says the code it was measured on.
- **A baseline painted first with the same CSS treatment** (H-BOOT-ARCH REFUTED): "paints first" is
  not a claim ([claims withdrawn or limited](docs/claims.md)).
- **Current core runtime.** The 0.2.0 core is `luxel-core.c8fc979f4925.js`, 23 066 B raw and 8 144 B Brotli.
  The 0.2.2 core (ADR-071) is `luxel-core.b970e99efe46.js`, 23 452 B raw and 8 263 B Brotli;
  its budget was raised from 8 144 B to 8 264 B for this change (owner decision, 2026-12-21).
  The 0.2.3 core (ADR-071 decision 11) is `luxel-core.55f2bf77b32b.js`, 23 421 B raw and 8 259 B Brotli;
  the budget is unchanged.
  The 0.3.0 core (ADR-072, a read's answer in parts) is `luxel-core.6552548662cb.js`, 23 963 B raw and 8 445 B Brotli;
  its budget is 8 530 B (owner decision, 2026-12-21).
  The 0.3.1 core (a fix: a read that is given up is cancelled in WebKit) is `luxel-core.273520893cdd.js`, 23 964 B raw and 8 433 B Brotli;
  the budget is unchanged.
  The 0.4.0 core is the same file, byte for byte (ADR-073 changes the lazy module late: 650 B raw, 368 B Brotli).
  The 0.4.1 module files are those of 0.4.0, byte for byte (a fix in the types of the server package).
  The 0.5.0 core (ADR-071 amendment: a read of another zone waits for the read in flight) is `luxel-core.915e99a189c8.js`, 23 977 B raw and 8 445 B Brotli;
  the budget is unchanged. The 0.5.0 `late` is 654 B raw and 372 B Brotli (ADR-073 amendment 4).
  The 0.6.0 module files are those of 0.5.0, byte for byte (containment, the link of ADR-078 and the fix are in the host).
- **Historical measurements of the core runtime module change on 2026-12-03** (criteria rule 7).
  `luxel-core.c20fb96ded81.js`,
  23 360 B raw and 8 106 B Brotli, became `luxel-core.3973d6ba74c7.js`, 23 421 B raw and 8 111 B
  Brotli (+61 B raw, +5 B Brotli; the budget of 8 144 B is still met). The other eight module files
  were byte-identical. The npm scope rename of the same day (`@luxel-framework`) changed no source line of the runtime, yet four module files came out with other minified identifier letters and so other hashes: core `luxel-core.69d9c408bdcf.js`, 23 421 B raw (unchanged) and **8 113 B Brotli** (+2 B); forms 206 B raw, 125 B Brotli (+1 B); dynamic 1 789 B raw, 728 B Brotli (+1 B); numeric 289 B raw, 190 B Brotli (unchanged). The other five files are byte-identical, and no module holds the scope or the version. The figures marked "Rule 7" were
  measured with the previous file and are not re-measured: the JavaScript totals are sums over
  modules, so each sum that includes the core grows by 7 B Brotli in all (5 + 2) (arithmetic, not a bench
  result); the timing figures were not re-measured on `0.2.0`, except the lab figures marked for
  today's measurement window.

## What is in this repository

- `packages/`: the framework, published as `@luxel-framework/*` and `create-luxel`
  ([`@luxel-framework/runtime`](packages/runtime), [`@luxel-framework/protocol`](packages/protocol),
  [`@luxel-framework/gateway`](packages/gateway) with `luxel-host`, [`@luxel-framework/server`](packages/server),
  [`@luxel-framework/compiler`](packages/compiler), [`@luxel-framework/ui`](packages/ui), [`@luxel-framework/check`](packages/check),
  [`@luxel-framework/cli`](packages/cli), [`@luxel-framework/postgres`](packages/postgres),
  [`create-luxel`](packages/create-luxel)).
- `docs/spec/vsa-0.9.md`: VSA (Visual State Atlas), the protocol between the server and the runtime,
  with its fixtures in `specs/`.
- `docs/guide/`: the user guide. `docs/security/threat-model.md`: what Luxel protects and what it
  does not. `docs/claims.md`: every claim with its evidence.
- `docs/adr/`, `docs/criteria*.md`, `docs/sprints/`: the decision history: architecture decisions,
  the frozen criteria of each sprint and every sprint's report, including what failed.
- `examples/`: the comparison lab: the same app built with a React SPA, Astro, vanilla JavaScript,
  HTMX and Luxel on one backend, with the measurement system in `examples/bench`.
- `tests/`: conformance, security, sessions, consistency, cluster, end-to-end, tamper and
  accessibility suites.

## Contributing, security, license

- [CONTRIBUTING.md](CONTRIBUTING.md) (Developer Certificate of Origin: sign off your commits),
  [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [ROADMAP.md](ROADMAP.md), [CHANGELOG.md](CHANGELOG.md).
- Report vulnerabilities privately: [SECURITY.md](SECURITY.md).
- Licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE).

History: Aegis was renamed Luxel on 2026-12-01. Historical documents (sprint reports, frozen
criteria, earlier ADRs) keep the name they were written with.
