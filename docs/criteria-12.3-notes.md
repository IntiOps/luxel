# Criteria — Sprint 12.3: dated notes

`docs/criteria-12.3.md` is frozen and is not edited. This file holds the owner's dated readings of its text.
A note changes no row and lowers no target; it says how a row's words are read when the row is measured, and
the report that uses a note names it.

## Note 1 — 2026-12-03 — D1 (b): "compiled artifact"

- **Row (unchanged):** "a secret imported in the screen file appears in no compiled artifact (template,
  manifest, slot map, runtime files, static pages, source maps)".
- **Reading (owner, 2026-12-03, `docs/sprints/12.3-owner-decisions-2026-12-03.md`, point 2):** "compiled
  artifact" is read as **"an artifact that is served or public"**. D1 (b) is measured on that reading.
- **Why it was asked** (`docs/sprints/12.3-disagreements.md`, entry 4): a handler's imports are real in the
  app's server bundle, so the literals of a local TypeScript server module are in `.luxel/events.mjs`, a file
  the build writes and luxel-host loads and never serves. By the letter, that file is a compiled artifact.
- **What the note does not cover:** the first half of the row (compiling a screen executes no side effect of
  server modules) is measured as written. A served or public file that held the secret would refute the row
  under this reading as under the letter.
- **How the verdict is reported:** with this note named beside it, and with the fact stated: the server bundle
  holds the server module's text.

## Note 2 — 2026-12-03 — Release scope: Luxel 0.1.0 preview after Phase 1 + D8

- **Decision (owner, 2026-12-03, `docs/sprints/12.3-owner-decisions-2026-12-03b.md`, point 5).** A first public
  version, **0.1.0 preview**, is prepared before the full Sprint 12.3. It is taken under the frozen file's own
  section "If it does not fit the deadline": rows are moved, none is lowered.
- **In the preview:** Phase 1 (D1–D7, D13, C5, C14, C15), **D8 pulled forward from Phase 4** (`luxel deploy init`
  and `luxel doctor`), and what `docs/release-checklist.md` needs (export, scans, suites, changelog, claims and
  README in line with the measured numbers).
- **C3:** in the preview only if the owner approves the ADR-058 point 4 amendment in time
  (`docs/sprints/12.3-proposals/c3-route-parameters-synthesis.md`); otherwise it moves after the preview.
- **Moved after the preview (to 0.2), open in the inventory with this decision as the reason:** the rest of
  Phase 2 (C4, C6, C7, C8, C9, C10, C11, C16, C21), Phase 3 (P2, P3, P4 + O7, P5, P6, P7, P8 cold part, P11,
  P13, P15, P16, C1), Phase 4 (D10, D11, D12 tools, D14, D16, O1, O2, O4, O5, C22, C23) and Phase 5 (S2, S3, S5,
  S1 and S4, C20, C24, P14, S6, S7, S8, O3, O6, D9). Their criteria stay as written and apply when they are done.
  Already done and not moved: D15 (merged). C13 (Phase 2) is being built now and enters the preview if it
  passes its review and suites; otherwise it moves with its phase.
- **The exit gate of the frozen file is not met by the preview and is not claimed.** Specifically:
  - gate "external review": not done. README and `docs/claims.md` say "no external security review";
  - the outsider session and H-DX-EXTERNAL: if no session has run by the release, ADR-061 ships as DRAFT and
    H-DX-EXTERNAL is "not claimed". Row S3 stays open;
  - D8's second half ("an outsider deploys the demo from the commands' output alone") is part of that exit
    gate and stays open until such a session; D8's first half (≥ 10 seeded misconfigurations, each detected
    with its fix) is measured for the preview.
- **What this note does not change:** no row's text, target or verdict. A row moved to 0.2 is reported as
  "open, moved by the owner on 2026-12-03", never as done or as not applicable. The Phase 0 baselines that
  need an isolated window (P5, P8, P10, P12) stay NOT MEASURED until the owner opens a window.

## Note 3 — 2026-12-03 — C3: the amendment is approved; C3 is built after the preview

- **Decision (owner, 2026-12-03, `docs/sprints/12.3-owner-decisions-2026-12-03c.md`, point 8).** The owner
  approves the amendment of ADR-058 point 4 and the two security-checklist lines as written in
  `docs/sprints/12.3-proposals/c3-route-parameters-synthesis.md` §4. **C3 is not built for the 0.1.0 preview:**
  it moves to 0.2, under the same rule as note 2 (moved, not lowered; open in the inventory with this decision
  as the reason).
- **In the preview** a row still opens its record by an action that writes a selection. Row C3 is reported as
  "open, moved by the owner on 2026-12-03", not as met and not as refuted.
- **The amendment takes effect with the C3 change and its tests,** not before: until then ADR-058 point 4 and
  the checklist lines stand as written, and nothing in the tree may use the exception.

## Note 4 — 2026-12-03 — Architecture additions A–F (owner)

- **Decision (owner, 2026-12-03).** Rows P12, P5 and C1 are amended, C17 returns to scope, and two new rows
  (O10, P17) are added. The roadmap gets two 0.2 items. Every amended row keeps or tightens its target.
- **Invariants (owner's rule, applies to every item):** none of these may break ASEF = 0, the absence of
  hydration or the server's authority. If an item needs that, it stops and goes back to the owner.
- **Security:** each new surface (values navigation, signal stream, any stateless token) gets its own security
  tests before merge and is in scope of the Phase 5 red team (S5).
- **Release scope:** none of these is in the 0.1.0 preview (note 2), except the text correction of P17 (d).

### A. P12 replaced: navigation by cached template + values

| | |
|---|---|
| Cause (unchanged) | Each navigation sends its whole page; the template the pages share is not reused |
| Decision | FIX |
| Improvement (replaces Compression Dictionary Transport) | From the second navigation on, the browser reuses the compiled template (public, immutable, identified by its hash) and the server sends only the values of its holes. The first load still arrives filled by the server and still works without JavaScript. In an optional runtime module; the core does not grow. The browser only writes values with the existing slot writers: it computes and decides nothing. ASEF = 0 and no hydration are kept. |
| Criterion | (a) Bytes on the wire of a second-page navigation (warm template cache): baseline in Phase 0 → **≤ ×0.20** of the same navigation without the module (P12's target was ×0.30), measured in **Chromium, Firefox and WebKit** on the benchmark machine (reported as "WebKit", never "Safari"); on the owner's Mac, real Safari is checked for function and bytes only, no timings. (b) If the template's hash differs from the one the server announces, or the cached bytes do not hash to it, the page does a full load (tests). (c) Markup fuzzing: 0 discrepancies between the server-filled page and the browser-filled page, ≥ 1 000 000 inputs in each engine (same scale as claim 44). (d) SEC: the template cache holds only public, immutable, hashed files, never a response with user data (test); values keep the escaping and slot grammar of today's updates (protected tests unchanged). (e) Module ≤ 2 KiB Brotli. (f) With JavaScript disabled, every navigation is a full server-filled page (E2E). |
| Depends on | C17 (rows in dynamic surfaces) |

- **C17 returns to scope** (removed from "Deferred after v0.1"): a navigation by values into a page with a
  dynamic surface needs its row template. Its row and criterion are unchanged.
- **Compression dictionaries** (the old P12 mechanism) move to "Deferred after v0.1". **P10** stays deferred (its
  ≤ 50 B target depended on the dictionary for answers).
- **P8, second-page part** was deferred "with P12": it **returns with A**, with its original target (second-page
  navigation paint ≤ ×0.85 of the best alternative).
- **Claim 3 is bounded to the first load.** Its object ("the runtime resumes the server's page without hydrating:
  it creates, removes and rewrites no node of it at mount") stays true for a first load filled by the server. A
  navigation by values builds the page from the cached template in the browser, so claim 3's text says "on a first
  load" (rule 7). The documentation states that there are **two fillers** (the server's projector and the module's
  browser filler) and that the **differential markup fuzzing** of criterion (c) is what guarantees they agree.
- **Invariant check:** passes. Filling holes in a cached template is the same operation as applying an update
  today (writing server values into compiled slots); no logic or decision moves to the browser.

### B. P5 extended: round-trip latency

Added to P5's improvement (its existing (a)–(d) and criterion stay):

- **(e) Earlier intent for read-only actions:** a read is **sent on press** (`pointerdown`; `keydown` of Enter/Space
  for keyboard activation) and its answer is **applied on release** (the activation). **Never for writes** (actions
  that carry an event id). A scroll or pan gesture, a cancelled press (`pointercancel`, pointer leaves) or no
  activation applies nothing: the answer is discarded. A read has no side
  effects by contract (ADR-050), so a discarded read costs server work only; it counts against the rate limit.
- **(c) Anticipated answers** stay off by default; add: **their server CPU cost is measured** per opted-in view
  and reported next to the latency they save.
- **Criterion added:** time from input to result, profile 4G + CPU × 4, for read actions activated by pointer:
  baseline in Phase 0 → **≤ ×0.80 of the baseline** (proposed; confirmed or tightened once the baseline exists).
  The **press duration used in the measurement is declared**, and the result is **also published with a 0 ms
  press** (where sending early gains nothing).
  Click, keyboard and assistive-technology activation keep working (E2E).
- **Invariant check:** passes.

### C. C1 made concrete: push by signal

C1's row, ADR-060 and its criteria stay; the mechanism is fixed as follows:

- SSE-format stream as an optional module (already `POST /_luxel/stream`, no `EventSource`). The stream carries
  **only a signal: "there is a new version of this scope"**. The browser answers with its normal read; all
  authorization stays in the read. **No user data on the stream.** Scopes a stream may receive signals for are
  authorized when it opens and re-checked when the session changes.
- The server detects a change with PostgreSQL `LISTEN/NOTIFY` sent in the same transaction as each write (so a
  signal exists only after commit), one listening connection per node. On a single node without PostgreSQL, an
  in-process emitter does the same. When a node's listening connection drops and reconnects, every stream on that
  node gets one resync signal (signals sent while it was down are not lost as reads).
- Meanwhile, and as the fallback without SSE: polling **pauses while the tab is hidden** and **backs off while
  nothing changes** (proposed: 5 s → 60 s cap; resets on any change or input).
- **Push only behind HTTP/2.** No coordination between tabs. The server announces the stream only when the
  request came over HTTP/2 (or the deployment declares that its edge speaks HTTP/2); behind HTTP/1.1 the runtime
  uses polling with the pause and backoff above. On HTTP/2 each tab's stream is one more stream on the same
  connection, so tabs do not exhaust the browser's connection limit.
- **Criteria added to C1's:** (a) a signal for a scope the stream was not authorized for is never delivered (test,
  including after a role change); (b) a revoked session's stream closes (already in C1); (c) 10 tabs of the same
  app behind HTTP/2, all other requests still served, in the three engines; behind HTTP/1.1 no stream is opened
  and polling runs (test); (d) the listener reconnection test above.
- **Note:** across nodes, push needs PostgreSQL (or the Redis adapter of 0.2); it uses the store interface of D.
- **Invariant check:** passes.

### D. New row O10: the framework's own database work

| | |
|---|---|
| Cause | The framework's own queries per request (sessions, limits, tokens, events) are not inventoried, and every request of a multi-node deployment goes to PostgreSQL several times. Not measured. |
| Decision | MITIGATE |
| Improvement | (a) Inventory, in Phase 0: queries of the framework per request type (load, read, write, poll). (b) The rate limiter **stays exact, as today** (see note on leases below). (c) **UNLOGGED tables for rate-limit counters only**; single-use tokens stay in normal tables in v0.1. (d) Stateless signed tokens only where no security property is lost (see below). (e) An ADR that fixes the store interface (sessions, limits, tokens, signals), so the 0.2 Redis adapter needs no rewrite. |
| Criterion | Framework queries per read: baseline in Phase 0 → **≤ 1** (proposed; the session lookup). The session and rate-limit security tests stay green **with their assertions unchanged** (rule 5). |

**Limiter leases (not done unless shown necessary).** A per-node counter flushed periodically would break the
global limit across nodes (claim 45, RT-6). Leasing slices of k tokens per node is considered **only if** the
Phase 0 inventory and P17 show the limiter is the bottleneck; in that case an ADR and a rewritten claim 45 come
**before** any change.

**UNLOGGED and single-use tokens.** An UNLOGGED table is emptied after a database crash. Acceptable for
rate-limit counters (they reset); not for the replay guard (a spent token could be spent again). Single-use
tokens stay in normal tables in v0.1.

**Stateless tokens.** Sessions cannot be stateless without losing instant revocation (the
server's authority over sign-out and revocation): **not done**. Single-use tokens need state by definition:
**not done**. View and form tokens are already signed. So D (d) is expected to remove few or no queries; the
Phase 0 inventory says exactly which, and anything not done is explained there.

### E. New row P17: behaviour under concurrent load

| | |
|---|---|
| Cause | Nothing has been measured with many users. Every interaction is a request (P5), and data changes are polled (C1). |
| Decision | MEASURE (+ fix what the measurement shows) |
| Improvement | A load test with concurrent users who interact (search, pagination, write) and users connected at rest, using the real protocol client (tokens, CSRF, versions). Run with polling and with push. |
| Criterion | Published for both modes: requests per second, p50 and p95 latency, server CPU and framework queries per interaction, and the saturation point. Conditions recorded (the load generator's cores and machine). (d) **Text correction:** every text that presents the "CPU per view" figure as if it covered interactions or concurrency is corrected (it is a single-user cold page view). |

**(d) goes into the 0.1.0 preview now** (README, `docs/claims.md`, launch texts; no code). The rest of E is Phase 3.

### F. ROADMAP.md, under "v0.2 and v0.3" (written, not done)

- A Redis adapter for sessions, limits, tokens and signals, on the store interface of D (e).
- Fill at the CDN edge: a worker joins the cached template with the values from the origin. The worker runs on
  the server side; the origin stays the authority; filled responses stay private (`no-store`, `Vary: Cookie`).

- **Source of this note:** `docs/sprints/12.3-owner-decisions-2026-12-03f.md` (point 11) and the approved text
  `docs/sprints/12.3-proposals/architecture-note4-approved.md` (Part 1, copied here; its last section records the
  owner's answers). `docs/criteria-12.3.md` is not edited.
- **Estimate (Part 3 of the approved text, an extrapolation, not a plan):** Phase 0 + 0.5–1 day; Phase 3
  + 2–3 days; Phase 4 + 0.5–1 day; Phase 5 + a few hours.

## Note 5 — 2026-12-03 — The beta `0.1.0-beta.1` ships without D8, D5 + D6 and C13

- **Decision (owner, 2026-12-03, `docs/sprints/12.3-owner-decisions-2026-12-03i.md`, `…-03j.md` and
  `…-03k.md`, point 18).** Same rule as note 2: rows are moved, none is lowered, and a moved row is reported as
  "open, moved by the owner on 2026-12-03", never as done or as not applicable.
- **D8** (`luxel deploy init`, `luxel doctor`, with `luxel deploy bundle` and `luxel deploy keys`): built on
  `claude/d8-deploy-doctor`; ten blind reviews, each with a blocker (secrets and redaction in `deploy init` and
  `doctor` themselves). The owner did not overrule the reviewer and chose to ship the beta without it: "a
  deployment tool that can leak a secret is worse than none in a beta". It moves to `0.1.0-beta.2` with the
  review rounds it needs. This replaces note 2's "D8 pulled forward … in the preview". Both halves of the row
  are open: the corpus of seeded misconfigurations (measured on the branch only: not claimed) and the
  outsider's deployment. README, the getting-started guide and `docs/claims.md` say deployment is by hand
  with `docs/guide/production.md`.
- **D5 and D6** (limits explained at the point of failure; the exact position of a template error): built on
  `claude/d5-d6-diagnostics`; ten blind reviews, each with a blocker (a name the exposure policy matches
  reaching a diagnostic). Moved to `0.1.0-beta.2`. Nine faults found on the way (S12.3-D5-1 to D5-9 on the branch; those in code that exists on `main`: holes in `luxel check`'s exposure scan and in what `luxel dev` prints) are
  fixed on the branch only and are **open in the beta**; they are listed in the sprint report.
- **C13** (a table column per chart): built on `claude/c13-c14`, held for the lab conflict. Moved to
  `0.1.0-beta.2`. C14, built with it, is merged.
- **In the beta from Phase 1:** D1–D4 as built (screen files, `luxel test`, the template rewritten; D1–D3 are
  measured on the template and NOT MEASURED on the demo as their rows are written), D7, D13, D15, C5, C14, C15.

## Note 6 — 2026-12-03 — `0.1.0-beta.2` ships without D8 and without D5 + D6

- **Decision (owner, 2026-12-03, `docs/sprints/12.4-owner-decisions-2026-12-03b.md`, points 1 and 3).** Same rule
  as notes 2 and 5: rows are moved, none is lowered, and a moved row is reported as "open, moved by the owner on
  2026-12-03", never as done or as not applicable.
- **D8**, reduced for Sprint 12.4 to `luxel deploy init` and `luxel doctor` (`claude/d8-init-doctor`; the full
  branch `claude/d8-deploy-doctor` is kept): blocked after the two review rounds the owner allowed in 12.4
  (`out/D8k`, `out/D8l`), both on the class of note 5 (a secret reaching the commands' output, generated files or
  the image). Moved to `0.1.0-beta.3`, once it clears blind review. Deployment stays by hand with
  `docs/guide/production.md`. Both halves of the row are open.
- **D5 and D6** (`claude/d5-d6-diagnostics`, kept): rebased on the renamed tree, sixteen blind reviews in all
  (ten in 12.3, six in 12.4); the owner made review 16 the last for 12.4, and it blocked (a CSS string whose
  written value an anchored pattern matches was judged only after comment removal; two majors). Its container
  suites were clean on every head measured in 12.4. Moved to `0.1.0-beta.3`. The nine faults of note 5
  (S12.3-D5-1 to D5-9) and those found in 12.4 (S12.4-D5-1 to D5-14, S12.4-D6-1 and D6-2) are fixed on the branch
  only: the ones in code that exists on `main` stay **open in `0.1.0-beta.2`**, as in beta.1.
- **In `0.1.0-beta.2`:** K7 (the rate-limit E2E test made independent of timing) and K8 (the lab's device-panel
  card anchored to the top, ADR-062), both test or lab changes; no framework row changes state.

## Note 7 — 2026-12-03 — `0.2.0-beta.1` ships without D5 + D6

- **Decision.** Applied under the owner's standing instruction of 2026-12-03, second set
  (`docs/sprints/13.5-owner-decisions-2026-12-03b.md`, table row "A1 still blocks after its two review rounds"):
  defer it to `0.2.0-beta.2` with a criteria note, and keep the branch. Same rule as notes 2, 5 and 6: no row is
  lowered, and a moved row is reported as "open, moved under the owner's standing instruction on 2026-12-03",
  never as done or as not applicable.
- **D5 and D6** (`claude/d5-d6-diagnostics`, kept at `7cad6f0`): Sprint 13.5 item A1, two review rounds (17 and
  18; eighteen in all), both blocked.
  - Review 18 blocked on the exposure scan: CSS escape decoding applied HTML's windows-1252 remapping, which can
    let a policy-matched value through. Two majors: limit diagnostics that can point at an unrelated property,
    and a throwing non-enumerable getter losing its location. The tests part has two majors.
  - Moved to `0.2.0-beta.2`.
  - The faults of notes 5 and 6 and those found in 13.5 (S13.5-D5-1 to D5-3) are fixed on the branch only. The
    ones in code that exists on `main` stay **open in `0.2.0-beta.1`**, as in the earlier betas.

## Note 8 — 2026-12-03 — `0.2.0-beta.1` would ship without D8

- **Decision.** Applied under the owner's standing instruction of 2026-12-03, second set
  (`docs/sprints/13.5-owner-decisions-2026-12-03b.md`, table row "A7 (D8) does not fit or does not clear review
  in two rounds"): defer it with a criteria note. Same rule as notes 2, 5, 6 and 7: no row is lowered, and a moved
  row is reported as "open, moved under the owner's standing instruction on 2026-12-03", never as done or as not
  applicable.
- **D8** (Sprint 13.5 item A7): the plan starts A7 once A1–A6, S1 and A8 are merged. In Sprint 13.5:
  - S1 could not be finished;
  - A4 and A8 met conflicts with protected tests that are open for the owner;
  - A5 did not clear review;
  - A1 was deferred (note 7).

  A7 did not fit and was not started. The branches `claude/d8-init-doctor` and `claude/d8-deploy-doctor` are
  kept unchanged. Moved to `0.2.0-beta.2`. Deployment stays by hand with `docs/guide/production.md`, and both
  halves of the row are open.

## Note 9 — 2026-12-07 — deferrals for 0.2.0 stable (owner decision)

- **Decision (owner, 2026-12-07, 09:35Z).** For the first clean `0.2.0` stable release, the owner moves the rows
  below after `0.2.0` stable. This applies the frozen file's section "If it does not fit the deadline"
  (`docs/criteria-12.3.md:182-185`): "No criterion is lowered. Phases or rows are moved after v0.1 instead, with
  the reason, and the inventory keeps them as open". "v0.1" is read as `0.2.0` stable (`CHANGELOG.md`,
  `docs/claims.md`). The same rule applies as in notes 2, 3, 5, 6, 7 and 8: no row is lowered, and each row keeps
  its text, criterion and target. A moved row is reported as "open, moved by the owner on 2026-12-07 (note 9)",
  never as done or as not applicable. It stays open in `docs/sprints/12.3-falencias.md` with this note as its
  reason.
- **The phase closes move with their rows:**
  - the Phase 2 close (the website rebuilt with Luxel alone, 0 export patches, axe 0, markup fuzzing);
  - the Phase 3 close (the isolated measurement window);
  - the Phase 4 close (doctor, deploy, generator and agent tools);
  - the Phase 0 baselines used only by these rows (P5, P8, P10, P12 and the note-4 baselines).
- **Target:** after `0.2.0` stable. No version is set: the version is **to be set by the owner** for every row
  below. For the note-4 rows, the owner's order of work of 2026-12-03 (`ROADMAP.md`, "Order of work after the beta
  for these items") still applies: P17 and O10 are measured first, then P12 with C17 and P8, then C1, then P5,
  then the rest of O10.

### Rows moved after 0.2.0 stable

| Row | Reason (it does not fit the stable date) | Mitigation until it is done |
|---|---|---|
| C4 compiled `<head>` | not built; part of the Phase 2 website rebuild | none in the framework; an app writes its head outside Luxel's output |
| C6 `<ExternalLink>` | not built; needs its own security tests | `<Link>` reaches only the app's own views (`docs/adr/ADR-058-links.md`), so the compiler emits no unchecked external URL |
| C7 `<Image>` / `<Video>` | not built | none; media added outside Luxel is outside its checks |
| C8 `<Prose>` | not built; needs markup fuzzing | the data grammar stays unchanged; text-zone limits in `docs/sprints/12.3-falencias.md` (C8) |
| C10 dialogs, menus, popovers | partial, moved whole. Shipped: opt-in CSS View Transitions (`CHANGELOG.md`, `0.2.0-beta.1` and `0.2.0-beta.2`), kept as evidence of that part. `<Dialog>`, `<Menu>` and `<Popover>` are not built; axe and keyboard E2E not run | none for the components |
| C11 compile-time UI extensions | not built; builds on the authoring API, whose ADR is a draft | client components are a design limit (row C11); `README.md` "Who it is not for" |
| C16 updatable row choices | not built | zone-level selects take new options |
| C21 failure marker after the first byte | not built | early send is off by default and a view opts in (`docs/adr/ADR-041-early-send-opt-in.md`) |
| P2 progressive enhancement + Early Hints | not built; needs security tests for submissions made before mount, and a measurement window | the first paint does not depend on the runtime |
| P3 compact read token | not built; needs a measurement window | none; the figure stays published as refuted |
| P4 HPACK-indexable values, **with O7** (the write event id) | not built; needs a measurement window | none; the figures stay published as refuted |
| P5 pending state, anticipated answers, diagnostic, earlier intent | partial, moved whole. Shipped: (b) the opt-in View Transitions, kept as evidence of that part. (a) is not built ("No pending feedback is compiled", `CHANGELOG.md`); (c) to (e) are not built; the baseline is NOT MEASURED | server authority is a design limit (row P5) |
| P6 login LCP | not built; needs a measurement window | none; the figure stays published |
| P7 one definition of "interactive" | depends on P2 | none; the published tie stands |
| P8 cold-paint parity, cold part and second-page part | needs a measurement window; the second-page part depends on P12 | none; the published refutations stand |
| P11 stream recommendation | depends on C21 | early send is opt-in (`docs/adr/ADR-041-early-send-opt-in.md`) |
| P12 navigation by cached template + values (note 4 A) | not built; needs fuzzing at scale in three engines | none; each navigation is a full server-filled page |
| C17 rows in dynamic surfaces | moves with P12 (note 4 A) | none |
| P13 dev reload and build time | NOT MEASURED; not worked on | none |
| P15 one-slot read queue | not built | none |
| P16 idle poll bytes | depends on C1 | `docs/guide/polling.md` |
| C1 push by signal (ADR-060, note 4 C) | not built; ADR-060 is accepted in direction only | polling stays the mechanism (`docs/guide/polling.md`) |
| P17 behaviour under concurrent load (note 4 E) | partial, moved whole. Shipped: the text correction (d) (`README.md`), kept as evidence of that part. The load test with polling and with push has not been run | (d): no text presents the CPU-per-view figure as covering concurrency |
| O10 the framework's own database work (note 4 D) | not inventoried or reduced | none; no claim is made about it |
| D8 `luxel deploy init` / `luxel doctor` | not merged after the review rounds of notes 5, 6 and 8 (a secret could reach the commands' output). This replaces the "no target release" wording of `ROADMAP.md` with "after 0.2.0 stable". **Both halves move**, including "an outsider deploys the demo from the commands' output alone" | deployment by hand with `docs/guide/production.md` |
| D10 `create-luxel --postgres` | not built | shared stores in `docs/guide/production.md` |
| D11 CRUD generator | rule 6: starts only after Phase 1 closes with its ADR | screen files; `docs/guide/screens.md` |
| D12 agent tools | rule 6, as D11. The comparison half was already deferred (`docs/criteria-12.3.md`, "Deferred after v0.1") | `docs/guide/tooling.md` |
| D14 rename dry run | not built | the rename script's `--keep` |
| O5 lab at the default limits | not done | none. The lab and the authorization matrix keep running at a looser load limit than the default |
| C23 per-view limit for static views | not built | **Condition:** the production or sessions guide warns that loosening `publicRateLimiter` also loosens sign-in throttling. That limiter is shared by static views' events and sign-in (`docs/guide/sessions.md`). The deferral is complete only once that warning is in the guide |

### The external review and the exit study move after 0.2.0 stable

- **External security review: S1 (the review) and S4.** NOT DONE: no review of the framework and VSA 0.9 has
  been commissioned or reported. The review pack is ready (`docs/security/review-pack/`).
  - It moves after `0.2.0` stable, open. S4 ("As S1") moves with it.
  - S1's other half, "0 high or critical internal findings open", **stays for stable**. It is met only through
    the internal red team #2 (S5: at least 4 hours, 0 high or critical findings open at the close).
  - **What users lose:** no independent party has checked Luxel's security claims or the specification.
  - **Mitigation:** the internal red team #2 with 0 open high or critical findings. README and `docs/claims.md`
    keep saying "no external security review". The threat model and the security guide
    (`docs/security/threat-model.md`, `docs/guide/security.md`) state what Luxel does and does not protect.
- **Outside-developer exit study: S3, and the ROADMAP's exit-study bullet.** NOT DONE: no person outside the
  project has created, modified, tested and deployed a screen with Luxel.
  - It moves after `0.2.0` stable, open, with its target (at least one participant; three to five as the goal)
    and its protocol (`docs/dx-external/`).
  - **The exit gate's second bullet is not met by `0.2.0` stable and is not claimed.** H-DX-EXTERNAL stays
    "not claimed".
  - **What users lose:** no evidence that someone new to Luxel can use it from the documentation alone.
  - **Mitigation:** the documentation (`docs/guide/getting-started.md`, `docs/guide/production.md`) and the
    published study protocol.

### S2: automated screen-reader pass for stable; a session with people moves

- For `0.2.0` stable, S2's "session report" is the report of an **automated** screen-reader pass. It is reported as
  automated, never as a session with people.
- The **screen-reader session with people** on DOM views, named in S2's improvement, is NOT DONE and moves after
  `0.2.0` stable, open.
- The rest of S2 stays for stable as written: axe 0 violations, keyboard E2E, the OWASP ASVS level-1 mapping
  published as a self-assessment, and no conformance claim.

- **What this note does not change:** no row's text, target or verdict. The rows deferred on 2026-12-02 and by
  note 4 stay deferred. Every other open row stays in scope for `0.2.0` stable.
- **Source:** the owner's decision of 2026-12-07 (09:35Z) on the draft list of deferral candidates.
  `docs/criteria-12.3.md` is not edited.
