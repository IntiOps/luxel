# Gate 2 — evidence

- **What this is:** every frozen criterion since Phase 0 with its current verdict, what the refuted
  ones imply, and per asset a proposal (GO / GO with conditions / NO-GO) with its argument.
- **What this is not:** the decision. The project owner decides in `docs/gate-2-decision.md`; this
  document does not write or presume it.
- **Sources:** `docs/criteria*.md` (frozen tables), `docs/phase0-report.md`, `docs/gate-1-decision.md`,
  `docs/sprints/sprint-{1..8}-report.md`. Machines differ: Phase 0 and Sprint 4 on the Mac, Sprints
  5–8 on the benchmark machine; numbers of different machines are never compared.
- **Verdict words** are the reports' own. "Current" is the last verdict issued for that criterion or
  its successor; nothing here re-judges an old verdict.

**Sprint 8 in one paragraph.** With the same CSS treatment, the same security headers and the
same early flush, Aegis DOM paints the first screen as fast as the best baseline, not faster
(H-STREAM REFUTED by 0.3 %; Scenario A at latency 0: 207 vs 203 ms). It becomes interactive in less
than half of Astro's time in every scenario (no hydration), sends fewer bytes than every baseline when
a dashboard changes (×0.88), and keeps its security properties across 3 nodes and behind a shared
cache. It sends 7 % more bytes than the best baseline for a search or a sort (the security context of
every read event). Every regression holds.

## 1. Every criterion and its current verdict

### Phase 0 (`docs/criteria.md`)

| ID | Hypothesis | Verdict (Phase 0) | Later status | Asset |
|---|---|---|---|---|
| H-PROTO | One functional contract for every renderer | VERIFIED (one manifest per view for DOM, Visual and Pure; no renderer branch in the gateway) | H-PROTO 0.4 VERIFIED (S4) | VSA |
| H-RUNTIME-SHARING | Two apps, one runtime hash, 0 app bytes | VERIFIED | Per module, H-RUNTIME-MODULES VERIFIED (S6); same hash per module in every app since | Runtime |
| H-AMORTIZATION | A break-even in bytes per session against HTMX | NOT VERIFIED for Phase 0 (A); D-mini NOT MEASURED; global verdict pending B and C | v2 PARTIALLY VERIFIED (S4); H-WIRE-A and H-WIRE-D VERIFIED (S6, S7); B and C: Sprint 8: a dashboard refresh after a change ×0.88 the best baseline (H-DASH VERIFIED); a /transactions search or sort ×1.07 (H-TRANSACTIONS REFUTED); a page change ×0.99 | VSA |
| H-DELTA-ABS | A balance change < 50 B of payload (informative) | REFUTED (340 B ops, 81 B the balance op) | Not re-measured as a criterion | VSA |
| H-DELTA-REL | Aegis's transfer answer smaller than HTMX's | REFUTED (+24.2 %) | v2 VERIFIED, −22.2 % (S4, same API header policy for all) | VSA |
| H-CANVAS-A11Y | Aegis Visual usable in its declared profile | Accessible REFUTED; Pure PARTIALLY VERIFIED (physical touch NOT TESTED) | F1 fixed (S4); Accessible paused since Gate 1; no new verdict | Aegis Visual |
| H-TAMPER L1 | Visual raises the cost of generic tampering | Accessible REFUTED; Pure VERIFIED (L1 only) | Not re-issued; tamper suite passes (43/43, S6–S7) | Aegis Visual |
| H-TAMPER L2 | (informative) the advantage disappears with an Aegis-aware adapter | as expected: it disappears | — | — |
| H-SEC-EQ | Without the runtime, gateway and baselines refuse the whole attack matrix | VERIFIED (60/60, 0 charges) | Re-checked every sprint: SEC-SLOTS (S5), SEC-WIRE (S6), SEC-S7 (S7), Sprint 8 security suite 90/90 on the benchmark machine, plus H-MULTI and SEC-CACHE (8/8) | Gateway |
| H-MULTICONTEXT (smoke) | Two contexts on one page do not contaminate | no verdict; smoke passed | Full version planned by Gate 1 for S8, not frozen | Runtime |
| IDLE, hover (conformance) | No idle animation frames; no request per hover | pass | In every regression row since | Runtime |
| Runtime budget (experimental) | per-module Brotli budgets | transport and Canvas over | Replaced by H-RUNTIME-MODULES (S6), H-MODULE-BUDGETS (S7), v2 (S8) | Runtime |

### Sprint 4 (`docs/criteria-phase1a.md`)

| ID | Verdict | Numbers | Later status |
|---|---|---|---|
| H-DELTA-REL v2 | VERIFIED | 748 B vs 961 B (−22.2 %) | final |
| H-AMORTIZATION v2 | PARTIALLY VERIFIED | A: d̄ 1 699 < f̄ 1 884 B; D-mini: d̄ 1 770 ≥ f̄ 1 640 B | D-mini reversed by H-WIRE-D (S6) |
| H-BOOT | REFUTED | 497 vs 366 ms (×1.36) | v2 (S5), v3 (S6), H-BOOT-ARCH (S7) |
| H-PROTO 0.4 | VERIFIED | 1 collection, 2 events | — |
| H-SEC-EQ (regression), F6, F1, Pure-keyboard | VERIFIED | matrix 60/60; F6 0 px; F1 fixed; 30/30 devices by keyboard | — |

### Sprint 5 (`docs/criteria-phase1b.md`)

| ID | Verdict | Numbers | Later status |
|---|---|---|---|
| H-BOOT v2 | PARTIALLY VERIFIED | 396 vs 363 ms (×1.09) | v3 (S6) |
| H-INTERACTIVE | VERIFIED | 357 vs 870 ms | v2 (S6) |
| H-RESUME | VERIFIED | 0 nodes created/removed/rewritten; CLS 0 | regression every sprint since S8: holds (E2E on one node and on 3 nodes) |
| H-SLOT-COST | REFUTED | 1.68 vs 3.31 ms (×0.507, limit 0.25) | not re-issued; informative since (S7: 2.003 vs 3.276 ms) |
| H-NO-DUP | VERIFIED | — | regression since |
| SEC-SLOTS | VERIFIED | projector fuzz 7/7; suite 70/70 | — |
| H-COMPILE-EQ | REFUTED by the letter (two E2E assertions adapted for the resume block) | semantic comparison passes | conformance passes since, no new verdict |
| H-COMPILE-DET | VERIFIED | two builds byte-identical | conformance since |
| H-COMPILE-ERR | VERIFIED | 31 erroneous views, each located with code and suggestion | — |

### Sprint 6 (`docs/criteria-phase1c.md`)

| ID | Verdict | Numbers | Later status |
|---|---|---|---|
| H-BOOT v3 | VERIFIED | 210 vs 374 ms (×0.56) | S7 regression 0.60; qualified by H-BOOT-ARCH: it measures Astro's default; S8: 0.56 (207 vs 367 ms) |
| H-INTERACTIVE v2 | VERIFIED | 274 vs 873 ms | S7 279 vs 877 ms; S8: 276 vs 864 ms |
| H-RUNTIME-MODULES | VERIFIED | core 8 168 B (≤ 8 192) | H-MODULE-BUDGETS (S7), v2 (S8) |
| H-WIRE-A | VERIFIED | 1 171 vs 1 177 B (JSON), HTMX 1 869 B | S7 regression VERIFIED; S8: 1 171 vs 1 177 B |
| H-WIRE-D | VERIFIED | d̄ 1 237 vs f̄ 1 625 B | S7 regression VERIFIED; S8: 1 237 vs 1 625 B |
| H-DYN-MODULE, H-DEFINE-TYPES, H-EXPOSURE, H-POLICY-GEN, SEC-WIRE | VERIFIED | 0 B dynamic on compiled views; 15 handler errors; 27/27 leaks; 26/26 surfaces refused; suite 75/75 | — |

### Sprint 7 (`docs/criteria-phase1d.md`)

| ID | Verdict | Numbers | Later status |
|---|---|---|---|
| H-BOOT-ARCH | REFUTED | 219 ms vs HTMX control 181 ms (×1.21) | Sprint 8 Step 1 explains the 38 ms (§2) |
| H-SNAPSHOT, H-NO-CLIENT-COMPUTE, H-FORMS, H-MODULE-BUDGETS, SEC-S7, H-AUTHZ-MATRIX, H-I18N-BASE | VERIFIED | 0 mixed of 10 000; 0 arithmetic sites; double submit → 1 guide; core 8 144 B; mXSS 0 in 3 engines; 84 combinations, 0 failures; E049 on a missing translation | regression rows of Sprint 8 all hold in Sprint 8 (suites green on the benchmark machine) |

### Sprint 8 (`docs/criteria-phase1e.md`)

| ID | Verdict | Numbers |
|---|---|---|
| H-STREAM | **REFUTED** | Scenario A, 100 ms data latency: Aegis 277.4 vs HTMX control 276.5 ms (×1.003); 30 ms: 229.7 vs 225.5 ms (×1.02) |
| H-STREAM-SAFE | VERIFIED | same headers and CSP; public early part; generic error state after the first byte; nothing without a session; CLS 0 in every Aegis DOM load |
| H-CSS-CRITICAL | VERIFIED | guide 212, agencies 219 vs cobranza 214 ms; CLS 0 |
| H-DASH | VERIFIED | refresh after a change 1 302 vs 1 477 B (×0.88); no client computation |
| H-TRANSACTIONS | **REFUTED** | page ×0.99, search ×1.07, sort ×1.07 bytes against the SPA; cold FVP @30 ms ×1.03 |
| H-INTERACTIVE-B-C | VERIFIED | ×0.42 (dashboard), ×0.46 (transactions) of the Astro control |
| H-MULTI | VERIFIED | E2E across 3 nodes 76 + 65; 20 parallel → 1 charge; node killed → no duplicate; rotation and revocation on every node |
| SEC-CACHE | VERIFIED | nothing of A reaches B; data never stored; public files cached |
| H-MODULE-BUDGETS v2 | VERIFIED | core 8 143 B; poll 106 B, styles 70 B |
| Regression | VERIFIED | H-BOOT v3 0.56; H-INTERACTIVE v2 276 vs 864 ms; H-WIRE-A 1 171 vs 1 177 B; H-WIRE-D 1 237 vs 1 625 B; suites green |

## 2. The refuted criteria and what they imply

| Criterion | What it means for Aegis |
|---|---|
| H-DELTA-REL (P0) | The first wire envelope was heavy. Rebuilt (0.4, 0.6); v2 VERIFIED with equal header policies. Lesson: compare with the same header policy. |
| H-DELTA-ABS (P0, informative) | "Under 50 B" was never met; it mixed two quantities. No claim about absolute delta size. |
| H-CANVAS-A11Y Accessible, H-TAMPER L1 Accessible (P0) | Aegis Visual Accessible is not fit for consumer services in its current state and resists nothing an L1 script cannot do. Paused. Canvas never protects data from whoever controls the browser. |
| H-BOOT (S4) | A runtime-rendered page waits for the runtime. Slot projection (S5) answered it. |
| H-SLOT-COST (S5) | Filling slots is about half an SSR, not a quarter: the rest is per-request work every server shares (session, query, compression). No claim of "a tenth of an SSR". |
| H-COMPILE-EQ (S5, by the letter) | The compiler's output differs from hand-written pages in the documented resume block; behaviour equal. |
| H-BOOT-ARCH (S7) | Aegis's first-paint lead over Astro was mostly CSS (Astro's default links its CSS). With the same CSS treatment, HTMX painted first. Sprint 8: most of the remaining gap was a security header Aegis sends and the controls did not (COOP), on a fresh tab. Sprint 8 Step 1: the 38 ms were COOP (≈ 35 ms, on a fresh tab only) and ~120 incompressible bytes; with COOP on the controls Scenario A paints at 207 ms vs 203 (HTMX control) and 212 (Astro control). |
| H-STREAM (S8) | The compiled template cannot go out before the data without moving the page (CLS); what can go out early (head, critical CSS) a baseline's flush sends too. With equal treatment, first paint is a tie (×1.003). No claim of a first-paint lead over a baseline with the same CSS, headers and flush. |
| H-TRANSACTIONS (S8) | Every Aegis read is an event with its security context (≈ 140 B per request) where a baseline reads with a GET; answers are equal or smaller. Reads with small answers cost up to 7 % more bytes. A safe GET read path is a design question against decision 11 (GAPS.md). |

## 3. Per asset: proposal for the owner

Each proposal weighs the verdicts above; none is the decision.

### Aegis DOM — **GO with conditions**

- **For:** interactive without hydration in every scenario (×0.42–0.46 of Astro's control in B and C;
  276 vs 864 ms in A); fewer bytes per update than the JSON baselines in A (H-WIRE-A) and than HTMX in
  D-mini (H-WIRE-D), and than every baseline for a dashboard change (×0.88); CLS 0 in every load; no
  computation in the browser; one-statement consistent reads; the security matrix, the authorization
  matrix, mXSS in 3 engines, 3 nodes without sticky sessions and a shared cache all pass.
- **Against:** first paint is a tie with the best baseline under equal treatment (H-BOOT-ARCH and
  H-STREAM refuted); reads with small answers cost up to 7 % more bytes (H-TRANSACTIONS), ×1.14 behind
  HTTP/2, where header compression removes the baselines' overhead but not Aegis's view token and event
  id in the body; polling only (no push); a recalculation is a round trip.
- **Scale (informative):** 3 nodes served 2.4× the pages per second of one node in Scenario A and 1.8×
  for the dashboard and /transactions, at concurrency 50, with 0 failed pages (one shared PostgreSQL).
- **Conditions proposed:** claim only what `docs/claims.md` lists (no "paints first" except against
  Astro's default); decide the read-path question (a GET for side-effect-free reads, or accept the
  cost); keep the "no client computation" rule; anything about production readiness needs its own
  evidence (not claimed).

### Aegis Visual Pure (Canvas) — **NO-GO for Phase 2 investment** (code kept, research only)

- **For:** the same contract as DOM (H-PROTO); generic L1 scripts cannot read it (H-TAMPER L1, Pure);
  keyboard and emulated touch work (S4).
- **Against:** cold FVP 4G 719 ms against 207 ms for Aegis DOM in Scenario A (Sprint 8); CLS 0.037
  (A) and 0.135 (D-mini) in Sprint 8; an Aegis-aware adapter reads everything (L2), so the tamper
  resistance protects nothing; no rows, selects or charts (GAPS.md); Accessible paused since Gate 1;
  physical touch never tested.
- **What would change it:** a use case where "no DOM text" matters more than speed and accessibility,
  stated by the owner.

### Modular runtime — **GO**

- Same hash per module in every app (H-RUNTIME-SHARING, H-RUNTIME-MODULES); no app code (ASEF 0);
  each page downloads only what it uses; the core did not grow in Sprint 7 or 8 (8 143 B) while
  scenarios B and C, critical CSS and polling were added as modules (106 B and 70 B).
- **Condition:** the core has 1 B of budget; ADR-037 forbids buying room by removing browser checks.

### VSA protocol — **GO with conditions**

- Contract common to every renderer (H-PROTO, 0.4); answers smaller than HTMX's (H-DELTA-REL v2); per
  update ≤ JSON baselines (H-WIRE-A) and < HTMX (H-WIRE-D, H-DASH); 0.7.1 adds "nothing changed".
- **Conditions:** the per-read security context (H-TRANSACTIONS); deletions in versioned views need
  tombstones (append-only today); push is not in the protocol.

### Compiler — **GO with conditions**

- Deterministic (H-COMPILE-DET); useful errors (31 cases, H-COMPILE-ERR); typed handlers (15 cases,
  H-DEFINE-TYPES); per-view CSS, critical CSS and custom-property pruning; i18n bases (E049).
- **Against / conditions:** H-COMPILE-EQ refuted by the letter (documented resume block); the
  manifest's nesting limit (12) was hit twice in Sprint 8 by ordinary layouts (a table inside a panel
  inside a grid) — to revisit; equivalence is checked against hand-written pages only for Sprint 5's
  views.

### aegis check — **GO with conditions**

- 27/27 seeded exposures (H-EXPOSURE), 26/26 non-conforming surfaces refused (H-POLICY-GEN),
  policies verifiable statically or reported as NOT VERIFIABLE STATICALLY.
- **Condition:** it detects the kinds it was seeded with; unknown leak shapes are not covered.

### Not decided by any criterion (for the owner's agenda)

- Hypotheses planned for Phase 1 but never frozen: H-VISUAL-CONSISTENCY, H-HTML-IN-CANVAS, the full
  H-MULTICONTEXT (only a smoke test exists), H-SCALE.
- Phase 2 (`docs/criteria.md`): H-MULTICLIENT, H-COMPOSITION, H-CAPABILITY-PROFILES, H-FEDERATION.
- Global H-AMORTIZATION: B and C now measured (above); the Phase 0 formulation (a break-even curve
  against HTMX) was not re-run as such.
