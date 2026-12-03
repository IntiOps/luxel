# ADR-037 — Core policy: no more browser checks removed for bytes; new capabilities in modules

- Status: accepted (Sprint 8, 2026-11-30; brief, Step 0.4).

## Decision

1. **No browser check is removed to gain bytes.** Sprint 7 (ADR-026 §4) made room in the core by
   dropping re-checks the host already pins (the protocol version of the SRI-pinned manifest, the
   error-code list, the code/recovery pairing). That stops here.
2. **Every new capability goes to a module** the page loads only when its manifest (or the host's
   page decision) needs it. Sprint 8: `poll` (Scenario B refresh, ≈ 100 B) and `styles` (the rest of
   a page's CSS, ≈ 70 B).
3. **If the core had to grow, the work stops and is documented**; the budget does not change
   (H-MODULE-BUDGETS v2: core ≤ 8 144 B).
4. A protocol change made for a feature may change the core's bytes either way; it is recorded as a
   protocol change. Sprint 8's only one (VSA 0.7.1, an answer with no op) made the core 1 B smaller.

## Result

Core 8 143 B Brotli (budget 8 144 B), file `aegis-core.937b0d1d161b.js`; `poll` and `styles` are new
modules; collection, forms, numeric unchanged.
