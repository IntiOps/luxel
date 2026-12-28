# What Luxel can claim, with its evidence

> "The pilot application" below is a real business application (internal pilot). Its figures are
> reported with their conditions; its code, data and measurement harness are not published.

Every claim below names its criterion, sprint and commit, its conditions and the baseline it was
measured against. A claim that is not here is not made. Numbers from different machines are never
compared. Phase 0 and Sprint 4 ran on a Mac. Sprints 5–12 used a separate benchmark machine except
where a row names the Mac. Verdicts are the reports' own.

Luxel is a framework for CWP (Compiled Web Projection); the model is defined once, in plain words,
in the [README](../README.md#what-cwp-is). In this file and in the technical documents the
architecture keeps its research name, SAVPA, and its protocol is VSA.

## The release 0.2.0: what it says about itself

The current release is `0.6.0` (2026-12-28), a minor release: the code of `0.5.0` with graded containment
(ADR-075, first delivery: an operator refuses every declared write, one event or one view of a running app on
every node), a link to its own address in every document for a page whose runtime does not start (ADR-078), and
one fix for a page left open across a deploy, with source-breaking changes in the types
([release notes](release/notes-0.6.0.md)). `0.5.0` (2026-12-26) is a minor release: the code of `0.4.1` with a link to load the page
again in the pending zones of a load in parts (ADR-073, amendments 4 and 5), reads of different zones that wait for
each other instead of superseding (ADR-071, amendment), `scope` on table header cells and the public type
`CompleteOrPending`, with two source-breaking changes ([release notes](release/notes-0.5.0.md)). `0.4.1`
(2026-12-25) is a patch release: the code of `0.4.0` with one fix in the types of the
server package, and the JavaScript of `0.4.0` ([release notes](release/notes-0.4.1.md)). `0.4.0` (2026-12-23) is a
minor release: the code of `0.3.1` with one addition, a value of a
page's load may be left pending and asked for by the page itself (ADR-073;
[release notes](release/notes-0.4.0.md)). `0.3.1` (2026-12-23) is a patch release: the code of `0.3.0` with one change in the host, the
admission of reads answered in parts (ADR-072, amendment; [release notes](release/notes-0.3.1.md)). `0.3.0`
(2026-12-22) is a minor release: the code of `0.2.3` with one addition, a read's answer
may arrive in parts (ADR-072; [release notes](release/notes-0.3.0.md)). `0.2.3` (2026-12-21) is a patch release of the
0.2.0 line: the code of `0.2.0` with
superseding reads (ADR-071, shipped in `0.2.2`; [release notes](release/notes-0.2.2.md)) and, new in `0.2.3`, a busy
mark for the collection that sent a read, `<Collection label>` as the accessible name of its list, and tests and a
guide for container size queries ([release notes](release/notes-0.2.3.md)). Version `0.2.1` was never published. What this
section says about `0.2.0` holds for `0.6.0`. `0.2.0` (2026-12-07) is the first stable release of the 0.2.0 line. It adds security fixes
found by an internal red-team exercise to the code of `0.2.0-beta.2`; see Security fixes in the
[CHANGELOG](../CHANGELOG.md). The internal red team is not an external review. Each timing figure below says the
code it was measured on. The authoring API (ADR-061) is still a
**DRAFT**. Its release gates are those of the frozen criteria as amended by the owner in criteria note 9
(`docs/criteria-12.3-notes.md`), which moved the external review, the outside-developer study, the screen-reader
session with people and most of Phases 2 to 4 after `0.2.0` stable. "Stable" does not mean "production ready".

- **No external security review.** H-EXTERNAL-REVIEW PENDING; moved after `0.2.0` stable (criteria note 9).
- **H-DX-EXTERNAL is not claimed.** No session with a developer outside the project has run; moved after `0.2.0`
  stable (criteria note 9).
- **No screen-reader session with people.** Moved after `0.2.0` stable (criteria note 9). The automated
  screen-reader pass is NOT RUN: no result of it exists in this repository. The accessibility evidence for `0.2.0`
  is limited to the automated checks that have been run.
- **Internal red team #2:** reported in the [README](../README.md#what-020-is-and-is-not) and the
  [release notes](release/notes-0.2.0.md).
- **Shipped capabilities.** Beta.1 shipped design tokens and themes (C9) and opt-in CSS-only
  cross-document View Transitions (C10). Beta.2 records browser acceptance results for the tested
  engines and serves view manifests with `Cache-Control: private, no-cache` and an ETag.
- **Moved to later 0.2.x releases:** B2 refusal codes, state value checks (E2), request-body limit tests (E8),
  exposure-gap triage (E9), the A4 effect boundary. **Moved after `0.2.0` stable by criteria note 9:** the rows it
  lists, D8 (`luxel deploy init`, `luxel doctor`) among them.
- **Release lines:** the `0.1.x` line is frozen (no `0.1.0-beta.3`, no `0.1.0` stable); "0.2.0 stable" means the
  former v0.1 closing criteria, as amended by criteria note 9.
- **Known limitations of this release:** [release notes](release/notes-0.2.0.md#known-limitations).
- **Timing figures:** no timing figure below was re-measured on `0.2.0`, except the lab figures marked for today's
  measurement window. Each timing row says the code it was measured on (the sprints before `0.1.0-beta.1` ran on
  pre-release code).
- **NOT MEASURED:** the Phase 0 baselines that need an isolated window (P5, P8, P10, P12); they moved after
  `0.2.0` stable with their rows (criteria note 9).
- **Nothing has been measured with concurrent users** (inventory row P17, open). Every "CPU per view" figure in this file (claims 26, 27, 28, 41 and 43) is a single-user cold page view; it does not cover interactions (a search, a page change, a write) or concurrency.

### Criteria rule 7: the core runtime module changed on 2026-12-03

Historical record for `0.1.0-beta.2`.

`0.1.0-beta.2` changes no runtime module file: built from the release tree, the nine files have the
same names, bytes and hashes as in `0.1.0-beta.1`; the runtime manifest differs only in its `protocol`
field, which carries the version. No claim below rests on a change in `0.1.0-beta.2`.

Of the nine runtime module files, one changed in Sprint 12.3: the core. `luxel-core.c20fb96ded81.js`
(23 360 B raw, 8 106 B Brotli) became `luxel-core.3973d6ba74c7.js` (23 421 B raw, 8 111 B Brotli):
+61 B raw, +5 B Brotli, measured with the method of `packages/runtime/build.mjs` (Brotli quality 11).
The budget of 8 144 B is still met. The cause is `<Logout>` (the DOM renderer leaves the
sign-out form to the browser). The other eight module files were byte-identical. The npm scope rename of the same day (`@luxel-framework`) changed no source line of the runtime, yet four module files came out with other minified identifier letters and so other hashes: core `luxel-core.69d9c408bdcf.js`, 23 421 B raw (unchanged) and **8 113 B Brotli** (+2 B); forms 206 B raw, 125 B Brotli (+1 B); dynamic 1 789 B raw, 728 B Brotli (+1 B); numeric 289 B raw, 190 B Brotli (unchanged). The other five files are byte-identical, and no module holds the scope or the version.

The 0.2.0 core is `luxel-core.c8fc979f4925.js`, 23 066 B raw and 8 144 B Brotli.

The 0.2.2 core is `luxel-core.b970e99efe46.js`, 23 452 B raw and 8 263 B Brotli:
+386 B raw, +119 B Brotli, measured with the same method on Node.js 26.13.1. The cause is ADR-071 (a newer read
supersedes the read in flight). This is over the budget of 8 144 B that the criteria files state: the owner raised
the core budget to 8 264 B for this change (2026-12-21, ADR-071 decision 10) and accepted that the core is now above
8 KiB (8 192 B), the limit H-RUNTIME-MODULES states. The other eight module files are
byte-identical to 0.2.0. No timing figure was re-measured with this file.

The 0.2.3 core is `luxel-core.55f2bf77b32b.js`, 23 421 B raw and 8 259 B Brotli:
−31 B raw, −4 B Brotli against the file above, same method. The cause is ADR-071 decision 11 (the collection that
sent a read is busy and is not disabled). The core budget is unchanged (8 264 B). Three other modules changed with
it: collection, 1 665 B raw and 747 B Brotli (it was 726 B; budget 2 048 B); the experimental Canvas module,
19 144 B raw and 6 639 B Brotli (it was 6 641 B); the semantic bridge, 3 499 B raw and 1 428 B Brotli (it was
1 391 B). The other five module files are byte-identical. No timing figure was re-measured with these files.

The 0.3.0 core is `luxel-core.6552548662cb.js`, 23 963 B raw and 8 445 B Brotli:
+542 B raw, +186 B Brotli against the 0.2.3 file, same method. The cause is ADR-072 (a read's answer may
arrive in parts). The core budget is 8 530 B (owner decision, 2026-12-21; it was 8 264 B). Two other modules
changed with it: collection, 1 696 B raw and 756 B Brotli (it was 747 B; budget 2 048 B); and a new lazy
module, late, 553 B raw and 320 B Brotli (budget 2 048 B), fetched only by a page that receives an answer in
parts. (In `0.4.0` and `0.4.1`: late is 650 B raw and 368 B Brotli, ADR-073; the core is the 0.3.1
file, below.) The other seven module files are byte-identical. No timing figure of this table was re-measured with
these files.

The 0.3.1 core is `luxel-core.273520893cdd.js`, 23 964 B raw and 8 433 B Brotli:
+1 B raw, -12 B Brotli against the 0.3.0 file, same method. The cause is a fix in the transport: the signal
given to a request is held until the request ends, so that a read that is given up, or that passes its
timeout, is cancelled in WebKit too ([ADR-071](adr/ADR-071-reads-supersede.md)). The other nine module files
are byte-identical to 0.3.0. No timing figure of this table was re-measured with this file.

The 0.5.0 core is `luxel-core.915e99a189c8.js`, 23 977 B raw and 8 445 B Brotli:
+13 B raw, +12 B Brotli against the 0.3.1 file, same method. The cause is a rule in the context: a read sent
by another zone than the read in flight waits for it and is no longer lost
([ADR-071](adr/ADR-071-reads-supersede.md), amendment 0.5.0). The module late changed too, for another
reason: 654 B raw and 372 B Brotli (it was 650 B and 368 B; ADR-073 amendment 4). The other eight module files
are byte-identical to 0.4.1, and no budget changed. No timing figure of this table was re-measured with this file.

The ten module files of 0.6.0 are byte-identical to 0.5.0: graded containment
([ADR-075](adr/ADR-075-graded-containment.md)), the link every document carries for a runtime that does not
start ([ADR-078](adr/ADR-078-start-again-link.md)) and the fix of this release are in the host. Every document
is larger (the link and two constant styles); no timing figure of this table was re-measured with those documents.

Claim 20 records the core sizes. A row marked
"Rule 7" in its conditions was measured with the previous core file:

- **JavaScript totals** (claims 26, 28 and 43): sums over modules, measured by the bench with the
  previous core file; not re-measured. The core grew by 7 B Brotli in all (5 B and 61 B raw for `<Logout>`, 2 B
  with the scope rename), and forms and dynamic by 1 B each, so each sum grows by the modules it
  includes. That is arithmetic on the measured module size, not a
  bench result.
- **Timing figures** (claims 4, 16, 21, 26, 28, 30, 40, 42 and 43, and the round trip of about
  165 ms under "What Luxel does NOT do"): measured before the change of 2026-12-03 to the core
  module (+61 B); not re-measured on `0.2.0`, except the lab figures marked for today's measurement
  window.

## Claims

| # | Claim | Evidence (criterion, sprint, commit) | Conditions | Against |
|---|---|---|---|---|
| 1 | One functional contract (manifest, events, state) serves every renderer; renderer differences live only in optional capabilities | H-PROTO VERIFIED (Phase 0), H-PROTO 0.4 VERIFIED (S4) | Scenarios A and D-mini with DOM and both experimental Luxel Visual (Canvas) lab profiles | — (a property of the protocol) |
| 2 | No app-specific executable code reaches the browser (ASEF = 0); every runtime module has the same hash in every app | H-RUNTIME-SHARING VERIFIED (P0), H-RUNTIME-MODULES VERIFIED (S6), regression every sprint | Compiled views; the runtime build reads no app input. H-RUNTIME-MODULES also limits what a compiled DOM view downloads to 8 KiB Brotli: the core met that through 0.2.0 (8 144 B) and is about 8 KiB since 0.2.2 (8 263 B, limit 8 264 B, accepted by the owner on 2026-12-21, ADR-071). Read with 8 KiB, that part of the criterion is not met by 0.2.2; the claim itself (no app code, same hashes) does not depend on it | — |
| 3 | The runtime resumes the server's page without hydrating: it creates, removes and rewrites no node of it at mount | H-RESUME VERIFIED (S5), regression S6–S8 (S8: holds on one node and across 3 nodes) | Filled pages (slot projection) | — |
| 4 | Luxel DOM is interactive much earlier than Astro after a cold load (no hydration) | H-INTERACTIVE VERIFIED (S5), v2 VERIFIED (S6, S7) S8: 276 vs 864 ms;; Astro control: Sprint 7 report §1; Scenarios B and C: H-INTERACTIVE-B-C VERIFIED (S8): ×0.42 (dashboard) and ×0.46 (/transactions) of the Astro control; at 100 ms of data latency, Scenario A 332 vs 785 ms | 4G + CPU ×4, cold, the benchmark machine. Rule 7: measured before the change of 2026-12-03 to the core module (+61 B); not re-measured <!-- W1-A: interactive-vs-astro (claim 4) --> | 02-react-astro and its CSS control |
| 5 | A warm update in Scenario A costs no more bytes than the JSON baselines (on HTTP/1.1); it costs less than HTMX | H-WIRE-A VERIFIED (S6–S8); limited in S9 (1 183 vs 1 177 B); **H-WIRE-A v2 VERIFIED (S10, `0d0746d`): 1 173.8 vs 1 176.9 B** with the view token's header named `Avt` (VSA 0.8.1) | Wire 0.8.1, HTTP/1.1. Behind HTTP/2 the second transfer costs 361 vs 337 B (×1.07, informative) | 01, 02, 04 (JSON); 05 (HTMX) |
| 6 | In D-mini an update costs fewer bytes than HTMX | H-WIRE-D VERIFIED (S6, S7) S8: 1 237 vs 1 625 B | warm, HTTP/1.1 | 05-htmx |
| 7 | A valid transfer's answer is at least 10 % smaller than HTMX's | H-DELTA-REL v2 VERIFIED (S4) | Same API header policy; Mac | 05-htmx |
| 8 | Without the runtime, the gateway refuses the whole attack matrix with no effect | H-SEC-EQ VERIFIED (P0) and every sprint's security suite since (S8: 90/90, plus H-MULTI and SEC-CACHE) | Requests sent directly, no client | — |
| 9 | No unauthorized role × event × resource combination produces an effect or leaks data | H-AUTHZ-MATRIX VERIFIED (S7) (S8 regression: holds) | Matrix generated from the compiled contract | — |
| 10 | No displayed value is computed in the browser | H-NO-CLIENT-COMPUTE VERIFIED (S7); Sprint 8 dashboard and /transactions H-DASH and the /transactions E2E with answers blocked (S8) | DOM modules shipped; E2E with answers blocked | — |
| 11 | Views read their state in one consistent snapshot, without more database round trips than Astro | H-SNAPSHOT VERIFIED (S7) | 10 000 reads with an active writer | 02-react-astro |
| 12 | The compiler is deterministic and its errors are useful (file:line:column, code, suggestion) | H-COMPILE-DET, H-COMPILE-ERR VERIFIED (S5) | — | — |
| 13 | The build and `luxel check` detect the seeded exposures and policy violations | H-EXPOSURE, H-POLICY-GEN VERIFIED (S6) | Only the seeded kinds | — |
| 14 | A view can be built in several languages from catalogs without touching the runtime | H-I18N-BASE VERIFIED (S7) | Bases only (one language per page) | — |
| 15 | A dashboard whose data changes on the server is refreshed with fewer bytes than every baseline when something changed: only the values whose data is newer travel | H-DASH VERIFIED (S8, `97b4dae`): 1 302 vs 1 477 B (×0.88) | Polling every 5 s; one spending movement booked; HTTP/1.1, bytes-only series | 01, 02, 04, 05 and their control variants (all with ETag/304) |
| 16 | A page whose CSS is above 4 096 B paints as fast as one whose CSS fits, with no layout shift, when the part its first paint needs fits in 4 096 B | H-CSS-CRITICAL VERIFIED (S8): guide 212, agencies 219 vs cobranza 214 ms; CLS 0; Sprint 12 regression: 213, 210, 212 ms; Sprint 12.1 regression: 213, 214, 213 ms | 4G + CPU ×4, cold. When the first-paint part is larger, the whole stylesheet is linked and the paint waits for it (LUXEL-W003; Sprint 12, GAPS.md). Since Sprint 12.1 the limit below which a stylesheet is inlined whole is a setting, 8 KiB Brotli by default (ADR-059); 4 096 B is the limit these three pages were measured with. Rule 7: measured before the change of 2026-12-03 to the core module (+61 B); not re-measured. measured on pre-release Sprint 8, Sprint 12 and Sprint 12.1 code, not re-measured on 0.2.0 | Luxel's own views |
| 17 | Early send is **optional, per view, and off by default** (Gate 2; ADR-041). When a view turns it on, it changes no security header and sends nothing private before the data, and a failure after the first byte shows a generic state with no detail (status 200, logged); off, a failure answers 500 | H-STREAM-SAFE VERIFIED (S8); default off and per-view: `tests/security/sprint9.test.mjs` (S9) | `views.<id>.stream: true` in luxel.config | Luxel without early send |
| 18 | luxel-host runs on several nodes without sticky sessions: sessions, CSRF tokens, view tokens, idempotency and dynamic surfaces work on any node; a dead node does not duplicate an effect | H-MULTI VERIFIED (S8): E2E across 3 nodes, 20 parallel → 1 charge, node killed → no duplicate, key rotation and revocation | Sessions in PostgreSQL, Caddy round-robin; Sprint 9: the session store is a framework contract (ADR-039) and the rate limit can be global (ADR-040) | — |
| 19 | A standard shared cache never serves one user's page, state or answer to another; public files are cached | SEC-CACHE VERIFIED (S8) | A cache that honours Cache-Control or Vary; one that ignores every standard header leaks pages (recorded), and the leaked tokens are still refused | — |
| 20 | The core runtime did not grow while scenarios B and C, critical CSS and polling were added (Sprints 8–12). In Sprint 12.3 it grew by 5 B Brotli (61 B raw) for `<Logout>`: after it and the npm scope rename of the same day (+2 B Brotli, same raw size, no source change) it was 8 113 B Brotli. The 0.2.0 core is 8 144 B Brotli, meeting the 8 144 B budget | H-MODULE-BUDGETS v2 VERIFIED (S8): 8 143 B; `poll` 106 B, `styles` 70 B; v3 VERIFIED (S9): 8 139 B with VSA 0.8; Sprint 11: **8 106 B** after the rename and VSA 0.9 (reads without an event id), no check removed (refusal reasons are not shipped; ADR-037); Sprint 12: 8 106 B, every module's hash unchanged (H-MODULE-BUDGETS v6 VERIFIED); Sprint 12.3 (2026-12-03, `<Logout>`): `luxel-core.c20fb96ded81.js` (23 360 B raw, 8 106 B Brotli) became `luxel-core.3973d6ba74c7.js` (23 421 B raw, **8 111 B Brotli**): +61 B raw, +5 B Brotli, ≤ 8 144; the other eight module files are byte-identical | The literal v5 rule "modules ≤ 2 KiB" is refuted by the experimental Canvas module (6 643 B, unchanged in size since Sprint 5). Sprint 12.3's sizes: measured on `main`. Both builds were measured with `packages/runtime/build.mjs` (Brotli quality 11) | — |
| 21 | **Best case by default:** as each framework ships, Luxel paints first in Scenario A and has every security header of a common list, while the alternatives needed extra files, lines and tools to tie in Sprints 7–8. **Its interactivity ties vanilla's** (Sprint 9 ahead by 6 ms, Sprint 10 behind by 4 ms) and is far ahead of Astro and the SPA | H-DEFAULTS VERIFIED (S9, `2c3fb3b`); Sprint 10 regression (`0d0746d`): FVP 209.8 ms vs 365–1 210 ms, headers 10/10 vs 7–8/10 (the list: 7 headers and 3 cookie flags), **interactive 275.0 vs vanilla 270.8 ms (×1.016, the regression is REFUTED on this item)**, vs HTMX 300.7, Astro 859.9, SPA 1 082.4; Sprint 11 (`61cf0fc`): every item VERIFIED, interactive ×0.963 of vanilla's, FVP ×0.17–0.58 of the four; Sprint 12 (`8af4b2d`, 20 runs): every item VERIFIED, interactive ×0.990 of vanilla's, FVP ×0.17–0.58 | <!-- W1-A: scenario-a-defaults (claim 21) --> 4G + CPU ×4, cold, Scenario A; originals as they ship. Rule 7: measured before the change of 2026-12-03 to the core module (+61 B); not re-measured | 01, 02, 04, 05 originals |
| 22 | Sessions follow one contract with three adapters (memory, PostgreSQL, delegated to the app's backend); no store keeps a session id or a CSRF token | H-SESSION-CONTRACT VERIFIED (S9) | `tests/sessions` | — |
| 23 | A rolling restart and a key rotation close no session and fail no valid event | H-RESTART VERIFIED (S9): 192 events, 0 failed | Shared store, stable keys, a drain delay longer than the balancer's health check (docs/production.md) | — |
| 24 | In production luxel-host does not start unsafe, logs no token or cookie, and its rate limit is global across nodes | H-PROD-CONFIG VERIFIED (S9) | `LUXEL_ENV=production`; a shared limiter | — |
| 25 | Annulments and corrections reach pages held at older versions exactly | H-TOMBSTONE VERIFIED (S9): 10 000 refreshes, 0 mismatches, with a concurrent writer | Versioned rows; a scope's writes commit in version order (ADR-043 §3) | — |
| 26 | On the pilot application's screens that read data, the pilot application on Luxel is interactive at 0.26–0.31 × and paints at 0.12 × the time of the pilot application on Next.js, downloads 0.05–0.06 × its JavaScript and uses 0.06–0.13 × its frontend CPU per page view | H-PILOT (S9, `36e72bf`): agency list and collection detail; the criterion is REFUTED by the login page's CPU (below) | 4G + CPU ×4, cold; same backend and database; Next.js main a commit in the private pilot repository, Luxel a branch in the private pilot repository a commit in the private pilot repository. The CPU figure is a single-user cold page view: it covers no interaction and no concurrent users (not measured, inventory row P17). Rule 7: measured before the change of 2026-12-03 to the core module (+61 B); not re-measured; the JavaScript figures are sums over modules measured by the bench with the previous core file and are not re-measured: the core grew by 5 B Brotli (61 B raw), so each sum that includes the core grows by that much (arithmetic on the measured module size, not a bench result). Times: measured on pre-release Sprint 9 code, not re-measured on 0.2.0 | The pilot application on Next.js 16 |
| 27 | A public page with no user data (a login) is served as one static page for everyone: no session and no cookie before the login succeeds, cacheable as public, at less server CPU per view than Next.js's prerendered login | H-PUBLIC-STATIC and SEC-S10 VERIFIED (S10, `0d0746d`): 1.2 vs 1.5 ms per view (Sprint 12 regression: frontend 0.85 vs 1.37 ms, ×0.62, 20 batches of 5 views; frontend + backend + database 1.70 vs 2.17 ms); no session or Set-Cookie before success; Origin, Fetch Metadata, `Avt`, a single-use form token and a login limit per address and per account (global over 3 nodes) | `views.<id>.static`; the internal pilot (a commit in the private pilot repository) with this sprint's framework (ADR-046, ADR-047). The CPU figure is a single-user cold page view: it covers no interaction and no concurrent users (not measured, inventory row P17). CPU times: measured on pre-release Sprint 10 and Sprint 12 code, not re-measured on 0.2.0 | The pilot application's Next.js login (a commit in the private pilot repository) |
| 28 | The pilot application on Luxel beats the pilot application on Next.js on every screen both have: interactive at 0.29–0.35 ×, first paint at 0.21–0.52 ×, 0.06–0.07 × its JavaScript and 0.02–0.84 × its frontend CPU per view | H-PILOT v2 VERIFIED (S10, `0d0746d`): 10 comparable screens fixed before measuring; Sprint 11 regression VERIFIED (`61cf0fc`): on the 9 data screens interactive 0.29–0.35 ×, first paint 0.22–0.26 ×, JavaScript 0.06–0.07 ×, CPU 0.03–0.10 ×; Sprint 12 regression VERIFIED (`b6e75ef` probes, 21 samples per target; frontend CPU from cgroups at `e4c8854`): interactive 0.29–0.35 ×, first paint 0.22–0.26 ×, JavaScript 0.06–0.07 ×, CPU 0.02–0.07 × on the 9 data screens; login 0.36 ×, 0.53 ×, 0.06 ×, 0.62 × | 4G + CPU ×4, cold, from navigation start; same backend, database and seed; Next.js a commit in the private pilot repository, Luxel a commit in the private pilot repository with this sprint's framework and its login static; "home" is loosely comparable (ADR-047). Sprint 11: the pilot copy renamed with `--keep /aegis-api/v1` and its bindings minting an id for reads (VSA 0.9 sends none). The CPU figure is a single-user cold page view: it covers no interaction and no concurrent users (not measured, inventory row P17). Rule 7: measured before the change of 2026-12-03 to the core module (+61 B); not re-measured; the JavaScript figures are sums over modules measured by the bench with the previous core file and are not re-measured: the core grew by 5 B Brotli (61 B raw), so each sum that includes the core grows by that much (arithmetic on the measured module size, not a bench result). Times: measured on pre-release Sprint 12 code, not re-measured on 0.2.0 | The pilot application on Next.js 16 |
| 29 | An app made by create-luxel builds, passes luxel check and its E2E, sends the 10 items of the security list and publishes no app code, with the documented commands and no edit | H-CREATE VERIFIED (S10) | Tarballs from `npm run pack:local` (not on npm yet) | — |
| 30 | The development cycle is fast: from saving a view, a handler or the CSS to the reloaded page in under 0.5 s (p95), a full build under 1 s, on the lab and on the pilot application's 22-view pilot; compiler errors are shown on the page, escaped | H-DEV-RELOAD VERIFIED (S10): p95 ≤ 360 ms, builds ≤ 606 ms; Sprint 12 regression (20 reloads of each kind): lab p95 ≤ 282 ms, builds ≤ 443 ms; pilot p95 ≤ 464 ms, builds ≤ 716 ms (slower than in Sprints 10–11, where the pilot stayed under 0.4 s); SEC-S10 (escaped errors, no luxel dev in production) | `luxel dev`; the benchmark machine. Rule 7: measured before the change of 2026-12-03 to the core module (+61 B); not re-measured. Times: measured on pre-release Sprint 12 code, not re-measured on 0.2.0 | — |
| 31 | The typical mistakes of a React developer are explained by the compiler: 26 habits, each with a code, file:line:column, why Luxel does not do it and what to write instead | H-ERRORS VERIFIED (S10) | The corpus in `packages/compiler/test/react` | — |
| 32 | What luxel-host serves is what was built and signed: two clean builds in two identical environments are identical byte for byte, the build manifest is signed (ed25519, with an SBOM), the host does not start when any file or static page is changed, missing or added, the browser receives exactly the hashes the manifest names, and a revoked build's view and form tokens are refused on every node | H-PROVENANCE VERIFIED (S11, `61cf0fc`): two fresh containers, 397 files, digest `00ed0e4b…` (the Mac differs only in gzip sizes inside `runtime-manifest.json`); revocation on 3 nodes | `LUXEL_ENV=production` with `LUXEL_PROVENANCE_KEYS`; since Sprint 12 the installed production dependencies are hashed file by file too (S12-6), and the build is identical across platforms (claim 46) | — |
| 33 | VSA 0.9 is specified (formal grammar, page state machine, security considerations) and every MUST has at least one fixture or test; the shipped runtime evaluates no code | H-SPEC VERIFIED (S11): `docs/spec/vsa-0.9.md`, 53 requirements, `specs/fixtures/must-matrix.json`, the capabilities test | No external review yet (H-EXTERNAL-REVIEW PENDING) | — |
| 34 | The three implementations of the protocol (a reference written from the spec, the gateway's decoders and the shipped runtime's) agree on every input tried, and coverage-guided fuzzing found no failure | SEC-FUZZ-DIFF VERIFIED (S11, `61cf0fc`): 12 000 000 inputs, 0 discrepancies; Jazzer.js on the projector, the token verifiers and the dynamic-surface compiler, 3 × 8 processes for 1 h: 23.3 CPU-hours, 469 M executions, 0 crashes; Sprint 12 (`34d2bdc`, this Mac): the differential part again, 12 000 000 inputs, 0 discrepancies | Generated, fixture and mutated inputs; the benchmark machine (Sprint 12: Mac); the guided fuzzing was not repeated in Sprint 12 | — |
| 35 | The security tests catch changes to the critical code: 96 % of the mutants of the critical modules are killed, and every surviving mutant in a check is killed by a test or proved equivalent | H-MUTATION VERIFIED (S11): 4 045 / 4 211 (Stryker 10.1.1; tokens, support, gateway, provenance, server authorization, protocol, projector, session store); survivors analysed one by one | Compiled JavaScript mutated; two static-form checks duplicate earlier ones and cannot be reached (report §5) | — |
| 36 | A separate attacker with the threat model left no high or critical hole open | H-REDTEAM VERIFIED (S11): 14 findings (3 medium, 6 low, 5 informative), 12 fixed with regression tests | One 31-minute exercise on the local lab and the template; the two findings left open, RT-6 and RT-13, were closed in Sprint 12 (SEC-S12); the fixes were not attacked again | — |
| 37 | Reads are separate from writes without opening a hole: a read that writes does not build and has no effect at run time; reads keep authorization, scopes, limits and context; repeating a read has no effect | SEC-READ VERIFIED (S11, ADR-050) | VSA 0.9; no GET route (ADR-051); LUXEL-E055 reads the handler's own text only (GAPS.md) | — |
| 38 | The static login keeps no hole after review: its load cannot reach a session, user, scope or role; the browser policy is documented and checked; the account lock-out has a mitigation; the nonce store's limits are tested | SEC-STATIC-REVIEW VERIFIED (S11, ADR-049): LUXEL-E056, `accountLimit` refuse/delay/handler, the replay guard fails closed | Chromium, Firefox and WebKit checked; old browsers without Fetch Metadata get a 403 that says why | — |
| 39 | The supply chain is controlled: the runtime and luxel-host have no third-party run-time dependency, `npm audit` reports nothing, an SBOM is published, and the history and tree were scanned for secrets and internal references | H-SUPPLY VERIFIED (S11): `docs/security/` (dependency audit, SBOM, secret scan, internal references), `SECURITY.md` | As checked in Sprint 12, before any publication (claim 48); the packages have been on npm since `0.1.0-beta.1` (2026-12-03, with provenance); Sprint 12: `npm audit` 0 at every severity in both workspaces | — |
| 40 | **Browser paint metrics:** in the lab, Luxel DOM's first contentful paint ties the fastest alternative configured the same way; on the internal pilot's 9 data screens, its largest contentful paint is 0.27–0.32 × that of the pilot's Next.js 16 version | H-PAINT-REAL (S12, `e4c8854`): Scenario A FCP 264 vs 260 ms (04-vanilla-css, ×1.015, a tie by rule 3); pilot LCP 472–516 vs 1 616–1 892 ms. The criterion is REFUTED by the pilot's login (296 vs 420 ms, ×0.705 against a limit of 0.5). Sprint 12.1 (`b68538a`), lab half again: FCP 260 vs 256 ms (05-htmx-css, ×1.016, a tie). In the same sprint's regression series the older first-paint measure (FVP, H-BOOT-ARCH) was ×1.033 against 05-htmx-css, over the tie limit: the tie claimed here is the FCP one | Chromium 159, 4G + CPU ×4, cold, `PerformanceObserver` FCP/LCP, 20 runs per target, p50 with a 95 % bootstrap interval (ADR-057). Rule 7: measured before the change of 2026-12-03 to the core module (+61 B); not re-measured. Lab first contentful paint: <!-- W1-A: lab-fcp (claim 40) -->. Pilot largest contentful paint: measured on pre-release Sprint 12 code, not re-measured on 0.2.0 | 02-react-astro-css, 04-vanilla-css, 05-htmx-css; the pilot's Next.js (a commit in the private pilot repository) |
| 41 | **The whole system costs less:** a page view of the internal pilot on Luxel costs 5–19 % of the server-side CPU (frontend, backend and database together) of its Next.js 16 version on the 9 data screens, 78 % on the login | H-TOTAL-COST VERIFIED (S12, `e4c8854`): 7.77–10.07 vs 44.68–169.07 ms per view; login 1.70 vs 2.17 ms | cgroup CPU of each container, 100 views in 20 batches per screen, median of the batches; same backend, database and seed; the browser's CPU is not counted. The CPU figure is a single-user cold page view: it covers no interaction and no concurrent users (not measured, inventory row P17). CPU times: measured on pre-release Sprint 12 code, not re-measured on 0.2.0 | The pilot's Next.js (a commit in the private pilot repository) |
| 42 | **Tasks on the pilot finish sooner:** logging in to the first screen with data takes 0.71 × the time, and searching the agencies 0.48 ×, of the pilot's Next.js 16 version | H-TASK, pilot half VERIFIED (S12, `e4c8854`): 1 764.8 vs 2 502.4 ms and 1 063.7 vs 2 224.7 ms. The criterion is REFUTED by a lab task: a search on /transactions takes ×1.124 the time of vanilla with its CSS inlined (limited, below) | From navigation start to the first filmstrip frame showing the result, 20 runs; each app lands on its own first screen (ADR-057). Rule 7: measured before the change of 2026-12-03 to the core module (+61 B); not re-measured. Pilot task times: measured on pre-release Sprint 12 code, not re-measured on 0.2.0. Lab search on /transactions: <!-- W1-A: lab-tasks (claim 42) --> | The pilot's Next.js (a commit in the private pilot repository) |
| 43 | **Against a Next.js 16 app optimized by hand** (Server Components, no client fetching, inlined CSS), on three of the pilot's screens Luxel downloads 0.07–0.08 × the JavaScript, finishes both tasks in 0.76–0.78 × the time and uses 0.16–0.50 × the server-side CPU per view; its largest contentful paint ties on the two data screens since Sprint 12.1 | H-NEXT-RSC (S12, `e4c8854`): JS 9 950–11 612 vs 138 184–142 991 B; tasks 1 764.8 vs 2 329.7 and 1 648.0 vs 2 115.3 ms; CPU 1.70 vs 10.68, 9.34 vs 20.19, 8.48 vs 17.12 ms. The criterion was **REFUTED** in Sprint 12 by the largest contentful paint (516 vs 348 ms and 436 vs 304 ms, with a 4 096 B inline-CSS limit). H-NEXT-RSC-LCP (S12.1, window 6, `5d5860d`): with the default limit of 8 KiB Brotli (ADR-059), 336 vs 340 ms on the agencies list and 292 vs 300 ms on an agency: a tie (±3 %), not a win. The JavaScript, task and CPU figures are Sprint 12's and were not measured again with the new limit | As claims 40–42; the baseline and why it is fair: ADR-055 (asymmetries in its favour reported, not corrected). The CPU figure is a single-user cold page view: it covers no interaction and no concurrent users (not measured, inventory row P17). Rule 7: measured before the change of 2026-12-03 to the core module (+61 B); not re-measured; the JavaScript figures are sums over modules measured by the bench with the previous core file and are not re-measured: the core grew by 5 B Brotli (61 B raw), so each sum that includes the core grows by that much (arithmetic on the measured module size, not a bench result). Times: measured on pre-release Sprint 12 and Sprint 12.1 code, not re-measured on 0.2.0 | the pilot's Next.js baseline (not published) |
| 44 | **Compiled markup is checked by parsing, not by patterns:** every template, item part and number-list child is parsed and checked against allowlists at build, in `luxel check` and at host start; the browsers build the same tree for everything it accepts | SEC-MARKUP VERIFIED (S12, ADR-054): the regular expressions removed; the corpus (S11-8, mXSS, public vectors) refused; 1 000 000 differential inputs, 382 227 accepted, 0 discrepancies in Chromium 159, Firefox 159 and WebKit 27.2 (`34d2bdc`, this Mac) | Not in the runtime (core unchanged); found and fixed on the way: S12-8 (a Chromium character-reference difference), S12-9 | — |
| 45 | **Sprint 12 security changes:** page and state loads take load-limit tokens, text inputs are normalized, luxel-host answers only the names in `LUXEL_HOSTS` in production, view loads declare a policy, reading a read's event id fails clearly at run time, and installed dependencies are hashed in the signed provenance | SEC-S12 VERIFIED (S12, ADR-056): S12-1 … S12-6, each with tests (`tests/security/s12-debt.test.mjs`, the 3-node RT-6 test) | Security suite 347/347 on the benchmark machine. In `0.2.0`, anonymous page and state loads are limited per client address and signed-in loads per session; build files, `404` answers, `/healthz` and the favicon are not limited. See the [proxy guidance](guide/production.md#read-route-rate-limits) for a per-address limit at the proxy as well. | — |
| 46 | **The build is reproducible across platforms:** the same commit built on macOS arm64 and in a Linux x86_64 container gives the same files byte for byte, the runtime manifest included | H-REPRO-CROSS VERIFIED (S12, `3658d7b`): 401 files, digest `f1c2f462…` | Node v26.13.1 on both; `scripts/reproducible-build.mjs` | — |
| 47 | **The documentation site is a Luxel app:** static public views built from the guide, with the security headers of H-DEFAULTS, no app JavaScript (ASEF = 0) and its accessibility tests green | H-DOCS-SITE VERIFIED (S12) | `site/`; since Sprint 12.1 it navigates with links (`<Link>`, ADR-058): H-LINK VERIFIED (S12.1), with JavaScript disabled a link moves to its page and a crawler that runs no JavaScript reaches all 22 pages. At Sprint 12 navigation was by server actions | — |
| 48 | **v0.1 was ready to publish (Sprint 12, before any publication; `0.1.0-beta.1` was published on 2026-12-03):** the exported tree has no real secret and no internal reference, the license and community files are present, every package packs at 0.1.0 with its metadata, an app made from the tarballs passes H-CREATE, and the CI and release workflows were checked locally | H-RELEASE-READY VERIFIED (S12): `docs/release/export-scan.md`, `docs/release/ci-local-check.md` | npm trusted publishing and keyless Sigstore cannot be checked without publishing; the e2e job was not run under act. The first public release is the beta 0.1.0-beta.1 (owner, 2026-12-03): the export, the scans and the pack are run again on its tree (`docs/release-checklist.md`); that run is not part of this row | — |

## Claims withdrawn or limited

| Claim | Status | Why |
|---|---|---|
| "Luxel paints before Astro" | **Only with Astro's default configuration** (H-BOOT v3, S6–S7: 0.56–0.60 × Astro as it ships) | With the same CSS treatment the HTMX control painted first (H-BOOT-ARCH REFUTED, S7). Sprint 8: with the same CSS treatment, security headers and early flush, Luxel ties the best baseline: H-STREAM REFUTED (277.4 vs 276.5 ms at 100 ms of data latency; 207 vs 203 ms at 0). "Paints first" is not a claim. Times: measured on pre-release Sprint 6 to Sprint 8 code, not re-measured on 0.2.0 |
| "Luxel's answers are tiny" (under 50 B) | Withdrawn | H-DELTA-ABS REFUTED (P0) |
| "Filling slots costs a fraction of an SSR" | Limited to "about half of Astro's SSR time" | H-SLOT-COST REFUTED (S5, ×0.507 against ×0.25). Times: measured on pre-release Sprint 5 code, not re-measured on 0.2.0 |
| Accessibility and tamper protection for experimental Luxel Visual (Canvas) | Withdrawn | H-CANVAS-A11Y and H-TAMPER L1 were refuted for the lab's paused `accessible` profile (P0). H-TAMPER L2 limits the findings for the `pure` profile (P0). |
| "Sending the compiled template early makes Luxel paint first" | Withdrawn | H-STREAM REFUTED (S8). The template cannot go out before the data without moving the page; what goes out early, a baseline's flush also sends |
| "Every operation costs fewer bytes than the baselines" | Limited to updates of a shown page (A, D-mini, B) | H-TRANSACTIONS REFUTED (S8): a search or a sort on /transactions costs 7 % more than the SPA's GET (the read event's security context) |
| "A warm update in Scenario A costs no more than the JSON baselines" (claim 5) | Restored in Sprint 10 (H-WIRE-A v2: 1 173.8 vs 1 176.9 B on HTTP/1.1) | Limited in Sprint 9 (1 183 vs 1 177 B); the shorter header name (`Avt`, ADR-046) paid for it |
| "With the context in headers, reads behind HTTP/2 cost no more than the best alternative" | Limited to search and page change (×0.93, ×0.92 from the second request, Sprint 11) | H-READ-H2 REFUTED (S9): a sort costs ×1.03; the event id (24 B) stays in the body. Sprint 11 removed it from reads (VSA 0.9): **H-READ-H2 v2 REFUTED**, the sort still costs ×1.03 (1 294 vs 1 256 B) |
| "the pilot application on Luxel beats the pilot application on Next.js on every common screen" | Claimed since Sprint 10 (claim 28) | H-PILOT REFUTED (S9) by the login's CPU (4.8 vs 1.8 ms); with the login as a static public view, 1.2 vs 1.5 ms (H-PILOT v2 VERIFIED, S10). CPU times: measured on pre-release Sprint 9 and Sprint 10 code, not re-measured on 0.2.0 |
| "Luxel is interactive before every alternative as it ships" (claim 21) | Limited: ties vanilla | Sprint 10 regression: 275.0 vs 270.8 ms against vanilla's deferred script (×1.016). <!-- W1-A: scenario-a-defaults (claim 21) --> |
| "Luxel paints first against a well-built Next.js app" | Not claimed | H-NEXT-RSC REFUTED (S12): the optimized RSC baseline painted the agencies list at 348 vs 516 ms and an agency at 304 vs 436 ms (LCP) when the pilot's data views linked a stylesheet above the 4 096 B limit. With Sprint 12.1's default limit (8 KiB Brotli) the two screens tie: 336 vs 340 ms and 292 vs 300 ms (H-NEXT-RSC-LCP, tie ±3 %). A tie, so still not "first". The login ties (296 vs 304 ms). Times: measured on pre-release Sprint 12 and Sprint 12.1 code, not re-measured on 0.2.0 |
| "On the pilot, Luxel paints in half the time of Next.js on every screen" | Limited to the 9 data screens (×0.27–0.32, claim 40) | H-PAINT-REAL REFUTED (S12) by the login: 296 vs 420 ms (×0.705). Times: measured on pre-release Sprint 12 code, not re-measured on 0.2.0 |
| "Every task finishes at least as fast as the best alternative" | Not claimed; a transfer ties (×1.030), a search on /transactions takes ×1.124 of vanilla with its CSS inlined | H-TASK REFUTED (S12): the page accepts its first input about 70 ms later (it loads its runtime first) and the answer arrives 16 ms later. <!-- W1-A: lab-tasks (claim 42) --> |
| "Every runtime module is at most 2 KiB" | Not claimed | H-MODULE-BUDGETS v5 read literally is REFUTED by the experimental Canvas module (6 641 B in 0.2.0, Luxel Visual, ADR-017); the core is 8 106 B (≤ 8 144) and every module new or grown is ≤ 2 KiB (Sprint 12). The 0.2.0 core is 8 144 B Brotli (claim 20) |
| "An external review found Luxel secure" | Not claimed (H-EXTERNAL-REVIEW PENDING) | The review pack is ready (`docs/security/review-pack/`). `0.2.0` ships with **no external security review**; the owner moved the review after `0.2.0` stable (criteria note 9). |
| "A React developer can build a Luxel view alone with the documentation" | Not claimed (H-DX-EXTERNAL PENDING) | Only an agent proxy so far (H-DX-AGENT VERIFIED, S10). No session with a developer outside the project has run; the owner moved the study after `0.2.0` stable (criteria note 9). The authoring API's ADR-061 remains a **DRAFT** in `0.2.0`. |

## What Luxel does NOT do

- **It does not protect data from whoever controls the browser.** Authorization runs on the server.
  Experimental Luxel Visual (Canvas) provides no browser-side security boundary (H-TAMPER L2).
- **It does not compute in the browser.** Totals, pages, searches, chart scales, formats and versions
  are the server's (by design). The cost: every recalculation, page or search is a round trip
  (about 165 ms on the 4G profile, Sprint 7 <!-- W1-A: round-trip -->), and every read event carries its security context.
- **Early send is off by default** (ADR-041): with a slow data read the first paint waits for the data (+33 ms at 30 ms of latency, Sprint 9; measured on pre-release Sprint 9 code, not re-measured on 0.2.0); a view can turn it on.
- **It has not been measured under concurrent load.** The server-side CPU figures are single-user
  cold page views; requests per second, latency under load and the saturation point are NOT
  MEASURED (inventory row P17).
- **It does not push.** Data that changes on the server is polled (Scenario B); no SSE or WebSocket
  (GAPS.md).
- **It does not keep data in browser storage** (decision 9): no 304 revalidation from the browser
  cache for user data, unlike the baselines' dashboards (ADR-032).
- **It does not hydrate, and does not run components per request** (decision 14).
- **It is not "production ready", WCAG or OWASP conformant:** nothing here proves it (CLAUDE.md).
- **The experimental Luxel Visual (Canvas) accessibility profile is paused** (Gate 1). A screen-reader
  session with people was never run, and no automated screen-reader pass has run (NOT RUN).
