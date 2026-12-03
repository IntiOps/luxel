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

> **Status: beta (0.1.0-beta.2), no external security review.** Luxel has been designed, attacked
> and measured by one small team. No independent security review and no study with outside
> developers have been done yet. It is not "production ready", and it does not claim WCAG or OWASP
> conformance. [What this beta is, and is not](#what-this-beta-is-and-is-not).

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

## Why "the browser decides nothing"

Every total, page, search result, chart scale, date format and version comes from the server. The
reasons are coherence (one implementation of each rule, no drift between client and server),
simplicity (no client state to synchronize, no hydration) and ASEF = 0 (the browser receives the
same audited runtime files for every app). It is **not** a security measure: the server's
authority, its checks and its tokens are the security. The cost is honest: every recalculation, page
change or search is a round trip (about 165 ms on the 4G profile, Sprint 7). The long version:
[Why the browser should not compute or decide anything](docs/launch/why-the-browser-should-not-decide.md).

## Start

```sh
npm create luxel@beta my-app
cd my-app
npm install
npm run dev          # http://localhost:4321  (development user: demo / demo-password)
```

You need Node.js 22.12 or later. The app has a static sign-in page, a form validated on the server,
a table paginated on the server, an end-to-end test, and `luxel check` in its build. Then read the
[guide](docs/guide/README.md), starting with [getting started](docs/guide/getting-started.md)
([en español](docs/guide/getting-started.es.md)).

Until the packages are on npm, pack them from this repository: `npm ci && npm run build && npm run
pack:local`, then `node packages/create-luxel/bin.mjs ../my-app --packages "$PWD/.packs"`.

## Numbers, with their conditions

Every number below is a claim of [`docs/claims.md`](docs/claims.md), where it carries its criterion,
sprint, commit and baseline. Times were measured on one benchmark machine, cold loads on a 4G
network profile with the CPU slowed ×4; numbers from different machines are never compared.

| What | Result | Conditions | Claim |
|---|---|---|---|
| App code in the browser | **0 bytes** (ASEF = 0); every runtime module has the same hash in every app | Compiled views; the runtime build reads no app input | [2](docs/claims.md) |
| Hydration | **None**: the runtime creates, removes and rewrites no node of the server's page at mount | Filled pages (slot projection) | [3](docs/claims.md) |
| Interactive after a cold load, vs Astro | 276 vs 864 ms (Sprint 8); ×0.42 and ×0.46 of the Astro control on the dashboard and /transactions | 4G + CPU ×4, cold. Rule 7: measured before the change of 2026-12-03 to the core module (+61 B); not re-measured | [4](docs/claims.md) |
| As each framework ships (Scenario A) | first paint ×0.17–0.58 of the four alternatives; interactive ×0.963 of vanilla's (claimed as a tie), far ahead of Astro and the React SPA; 10/10 items of a common security list (7 headers, 3 cookie flags) vs 7–8/10 | 4G + CPU ×4, cold; originals as they ship; Sprint 11 (the security list: Sprint 10). Rule 7: measured before the change of 2026-12-03 to the core module (+61 B); not re-measured | [21](docs/claims.md) |
| A warm update on the wire | 1 173.8 vs 1 176.9 B against the JSON baselines | HTTP/1.1; behind HTTP/2 it costs ×1.07 (361 vs 337 B) | [5](docs/claims.md) |
| Core runtime | 8 113 B Brotli, within the 8 144 B budget (8 106 B before 2026-12-03) | After VSA 0.9, no check removed. Sprint 12.3: +5 B Brotli, +61 B raw for `<Logout>`, then +2 B Brotli when the npm scope rename changed the minified identifier letters (same raw size) | [20](docs/claims.md) |
| A real business application (internal pilot) vs its Next.js 16 version | interactive at 0.29–0.35 ×, first paint at 0.22–0.26 ×, 0.06–0.07 × the JavaScript, 0.02–0.07 × the frontend CPU per view | The 9 data screens both have; same backend, database and seed; 4G + CPU ×4, cold (Sprint 12; Sprint 11 gave the same ratios, CPU 0.03–0.10 ×). The CPU figure is a single-user cold page view: it covers no interaction and no concurrent users (not measured, inventory row P17). Rule 7: measured before the change of 2026-12-03 to the core module (+61 B); not re-measured; the JavaScript figures were not re-measured: the core grew by 5 B Brotli (61 B raw), so each sum that includes it grows by that much (arithmetic, not a bench result) | [28](docs/claims.md) |
| Attack matrix without the runtime | refused with no effect | Requests sent directly, no client | [8](docs/claims.md) |
| Fuzzing and mutation | 12 000 000 differential inputs, 0 discrepancies; 23.3 CPU-hours of guided fuzzing, 0 crashes; 96 % of the critical modules' mutants killed | Sprint 11 | [34](docs/claims.md), [35](docs/claims.md) |
| First and largest contentful paint vs the baselines | Lab: first contentful paint 264 vs 260 ms against the fastest alternative configured the same way (a tie); internal pilot: largest contentful paint 0.27–0.32 × its Next.js 16 version on the 9 data screens, 0.705 × on the login | Chromium's FCP/LCP, 4G + CPU ×4, cold, 20 runs per target (Sprint 12). Rule 7: measured before the change of 2026-12-03 to the core module (+61 B); not re-measured | [40](docs/claims.md) |
| Task times, and server-side CPU of one page view | Internal pilot vs its Next.js 16 version: log in to the first screen 0.71 ×, search 0.48 ×; server-side CPU per view (frontend, backend and database) 5–19 % on the data screens, 78 % on the login. Lab: a transfer ties the fastest alternative; a search takes 1.124 × | From navigation start to the frame showing the result; cgroup CPU per container (Sprint 12). The CPU figure is a single-user cold page view: it covers no interaction and no concurrent users (not measured, inventory row P17). Task times: measured before the change of 2026-12-03 to the core module (+61 B); not re-measured (rule 7) | [41](docs/claims.md), [42](docs/claims.md) |
| Against an optimized Next.js baseline | Luxel downloads 0.07–0.08 × the JavaScript, finishes both tasks in 0.76–0.78 × the time and uses 0.16–0.50 × the server CPU per view; **its largest contentful paint ties** on the two data screens (336 vs 340 ms and 292 vs 300 ms) | Three of the pilot's screens; Next.js 16 with Server Components, no client fetching and inlined CSS (Sprint 12, ADR-055). The paint: Sprint 12.1, with the default inline-CSS limit of 8 KiB Brotli; with the earlier limit of 4 096 B the Next.js app painted both first (348 vs 516 ms and 304 vs 436 ms). The CPU figure is a single-user cold page view: it covers no interaction and no concurrent users (not measured, inventory row P17). Rule 7: measured before the change of 2026-12-03 to the core module (+61 B); not re-measured; the JavaScript figures were not re-measured: the core grew by 5 B Brotli (61 B raw), so each sum that includes it grows by that much (arithmetic, not a bench result) | [43](docs/claims.md) |

What Luxel loses, and what it does not claim, is in the same file: against an optimized Next.js app
its paint on two of the pilot's screens is a tie, not a win (and was a loss before Sprint 12.1's
inline-CSS limit), a search on /transactions takes 1.124 × the time of plain JavaScript
with inlined CSS and costs 7 % more bytes than the SPA's GET, a sort behind HTTP/2 costs ×1.03 the
React SPA's bytes, "paints first" is not a claim, and the Canvas profile for accessibility was
refuted and paused.

**What the CPU figures are.** Every "CPU per view" figure above is the cost of a single-user cold
page view. It says nothing about interactions (a search, a page change, a write) or about many
users at once: nothing has been measured with concurrent users (inventory row P17, open).

## What this beta is, and is not

The current release is a beta, `0.1.0-beta.2`. Its packages are the code of the first public release,
`0.1.0-beta.1`, with a new version number and no change of behaviour; beta.2 fixes one test, one page of
the comparison lab, the development CI and texts ([changelog](CHANGELOG.md)). It says this about itself:

- **No external security review.** The review is a release gate that is not done; the review pack
  is ready (`docs/security/review-pack/`).
- **H-DX-EXTERNAL is not claimed.** No session with a developer outside the project has run. The
  authoring API (screen files, [ADR-061](docs/adr/ADR-061-authoring-api.md)) ships as a **DRAFT**
  and can change.
- **Open, moved by the owner on 2026-12-03** to later betas or 0.2
  ([criteria notes 2 to 6](docs/criteria-12.3-notes.md)); none of it is done:
  - the rest of the v0.1 plan's Phases 2 to 5 ([roadmap](ROADMAP.md)): compiled documents and
    platform components, performance and transport, the rest of deployment and tooling, trust and
    release;
  - route parameters and record links (C3): a row still opens its record by an action;
  - navigation by cached template and values (P12, with C17 and the second-page part of P8),
    earlier intent for reads (P5), push by signal (C1), the framework's own database work (O10)
    and the load test with concurrent users (P17). Of P17, only the text correction about the CPU
    figures is in this beta;
  - deployment tooling (D8): `luxel deploy init` and `luxel doctor` are not in this beta; they
    arrive in a later beta. Deploy by hand with the [production guide](docs/guide/production.md);
  - limits explained at the point of failure and the position of an error in a template (D5, D6),
    and a table column per chart (C13): built, not merged, moved to a later beta.
- **Known gaps in `luxel check`'s exposure policy** (nine, found by the reviews of Sprint 12.3, fixed
  on a branch that is not merged; still open in `0.1.0-beta.2`, as in `0.1.0-beta.1`): the check can
  miss a secret in some public outputs and can print a name its own policy matches
  ([security changelog](docs/security/CHANGELOG.md)). Do not rely on it alone.
- **NOT MEASURED:** the Phase 0 baselines that need an isolated measurement window (P5, P8, P10,
  P12). No window has been opened.
- **A baseline painted first with the same CSS treatment** (H-BOOT-ARCH REFUTED): "paints first" is
  not a claim ([claims withdrawn or limited](docs/claims.md)).
- **The core runtime module changed on 2026-12-03** (criteria rule 7; `0.1.0-beta.2` changes no
  module file: same names, bytes and hashes as `0.1.0-beta.1`): `luxel-core.c20fb96ded81.js`,
  23 360 B raw and 8 106 B Brotli, became `luxel-core.3973d6ba74c7.js`, 23 421 B raw and 8 111 B
  Brotli (+61 B raw, +5 B Brotli; the budget of 8 144 B is still met). The other eight module files
  were byte-identical. The npm scope rename of the same day (`@luxel-framework`) changed no source line of the runtime, yet four module files came out with other minified identifier letters and so other hashes: core `luxel-core.69d9c408bdcf.js`, 23 421 B raw (unchanged) and **8 113 B Brotli** (+2 B); forms 206 B raw, 125 B Brotli (+1 B); dynamic 1 789 B raw, 728 B Brotli (+1 B); numeric 289 B raw, 190 B Brotli (unchanged). The other five files are byte-identical, and no module holds the scope or the version. The core's size above is the final one. The figures marked "Rule 7" were
  measured with the previous file and are not re-measured: the JavaScript totals are sums over
  modules, so each sum that includes the core grows by 7 B Brotli in all (5 + 2) (arithmetic, not a bench
  result); the timing figures need an isolated measurement window that has not been opened.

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
