# APPROVED by the owner (2026-12-03) — architecture additions A–F, with the owner's answers and adjustments

Prepared 2026-12-03 from the owner's instructions. Nothing here is in the repository yet. No code.
`docs/criteria-12.3.md` is FROZEN (2026-12-02, `acfe0c1`), so the changes are written as **Note 4** in
`docs/criteria-12.3-notes.md`. The note adds and replaces rows; it lowers no target. Every target below is equal
to or stricter than the row it replaces.

The owner approved this text with the answers and adjustments recorded in the last section ("Owner's answers"),
which are already applied below. Where the earlier draft proposed something the owner changed, the owner's
version is the one written here.

---

## Part 1 — `docs/criteria-12.3-notes.md`, new Note 4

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
| Criterion | (a) Bytes on the wire of a second-page navigation (warm template cache): baseline in Phase 0 → **≤ ×0.20** of the same navigation without the module (P12's target was ×0.30), measured in **Chromium, Firefox and WebKit** on the benchmark machine (reported as "WebKit", never "Safari"); on the owner's
Mac, real Safari is checked for function and bytes only, no timings. (b) If the template's hash differs from the one the server announces, or the cached bytes do not hash to it, the page does a full load (tests). (c) Markup fuzzing: 0 discrepancies between the server-filled page and the browser-filled page, ≥ 1 000 000 inputs in each engine (same scale as claim 44). (d) SEC: the template cache holds only public, immutable, hashed files, never a response with user data (test); values keep the escaping and slot grammar of today's updates (protected tests unchanged). (e) Module ≤ 2 KiB Brotli. (f) With JavaScript disabled, every navigation is a full server-filled page (E2E). |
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

---

## Part 2 — `docs/sprints/12.3-falencias.md`, changes

- **Performance, P12 row:** Status → "Mechanism replaced by note 4 (A): cached template + values; dictionaries
  deferred after v0.1."
- **Performance, P5 row:** Status → "Extended by note 4 (B): earlier intent for reads; anticipated answers' CPU cost."
- **Capabilities, C1 row:** Status → "Made concrete by note 4 (C): signal-only stream, LISTEN/NOTIFY, polling backoff."
- **Capabilities, C17 row:** Status → "Back in scope by note 4 (A)."
- **Production and operations, new row O10:** "The framework's own database work per request is not inventoried;
  every request of a multi-node deployment goes to PostgreSQL several times" | Evidence: not measured | Source:
  owner, 2026-12-03 | Status: Open (note 4, D).
- **Performance, new row P17:** "Nothing has been measured with many concurrent users; the CPU-per-view figure is a
  single-user cold page view" | Evidence: not measured | Source: owner, 2026-12-03 | Status: Open (note 4, E).

---

## Part 3 — Phases and estimate

| Phase | Change | Growth (machine time, extrapolated) |
|---|---|---|
| 0 | + baselines: second-page bytes in 3 engines, input-to-result for reads, framework query inventory, load-test harness | + 0.5–1 day |
| 1 (preview) | none, except P17 (d) text correction if approved | ~0 |
| 2 | none | 0 |
| 3 | + A (module, hash/integrity, 3-engine fuzzing) + C17 + P8 second page + B + C (LISTEN/NOTIFY, HTTP/2 only, reconnect) + E (load test, poll and push) | + 2–3 days (the largest) |
| 4 | + D (inventory fixes, UNLOGGED counters, store ADR; leases only if shown necessary) | + 0.5–1 day |
| 5 | red team covers three more surfaces (S5: ≥ 4 h → about 6 h) | + a few hours |

**Total after the preview:** before this note about 3–5 days of continuous machine work for Phases 2–5; with it
about **6–9 days**, plus what depends on the owner (external review, outside developers, isolated windows).
This is an extrapolation from today's pace, not a plan.

---

## Owner's answers (2026-12-03), applied above

1. Note 4 in `docs/criteria-12.3-notes.md`; the frozen file is not touched.
2. P8's second-page part returns with A, with its original target.
3. Server results are labelled "WebKit", not "Safari". On the owner's Mac: real Safari for function and bytes only, no timings.
4. The rate limiter stays exact as today. Leases only if the Phase 0 inventory and P17 show the limiter is the
   bottleneck; then an ADR and claim 45 rewritten before anything is touched.
5. The P17 (d) text correction goes into the 0.1.0 preview now.
- UNLOGGED only for rate-limit counters; single-use tokens stay in normal tables in v0.1.
- B: sent on press, applied on release; a scroll gesture applies nothing; press duration declared; also published with 0 ms.
- C: push only behind HTTP/2, no coordination between tabs; HTTP/1.1 uses polling with pause and backoff.
  (The orchestrator agrees: tab coordination with Web Locks + BroadcastChannel would add an estimated
  0.5–1 KiB Brotli to the module, a leader election and its failure cases, for a problem HTTP/2 already solves.)
- A: claim 3 bounded to the first load; two fillers documented, the differential fuzzing as the guarantee.
