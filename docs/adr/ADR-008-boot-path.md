# ADR-008 — Boot path: preload the runtime, the manifest and the state

- Status: accepted (Sprint 4, 2026-11-29).
- Changes `aegis-host` (optional `preload`, on in `examples/03-aegis`) and the runtime's state
  request (default cache mode).
- Update (Sprint 5): the option "inline the first state into the boot page", left here to a
  person, was decided by `docs/decisions/2026-11-29-slot-projection.md` in the form of slot
  projection (CLAUDE.md decision 14, ADR-011). The DOM variant's page now carries the filled
  slots and is private (`no-store`, `Vary: Cookie`); the preloads of this ADR remain for the
  runtime, the manifest and the slot map.

## Context

Phase 0 measured Aegis as the slowest to paint. In the 4G series, Aegis DOM had a cold FVP of
657 ms against Astro's 372 ms. The cause was the chain of the boot page:

1. the boot page (document);
2. the runtime script;
3. once it has run: the manifest and the state, in parallel;
4. the render.

Each step costs at least a round trip.

## Measurement of each step

`examples/bench/boot-path.mjs` measures the steps of the chain. The figures are p50 of 5 runs
plus a warm-up, with 4G + CPU ×4, on commit `9917266` with a clean tree. They come from the
browser's own timing entries, in ms since navigation start
(`examples/bench/results/sprint4/boot-path.json`).

| Step (Aegis DOM, `/dom/secure-transfer`) | Sequential (Phase 0 path) | With preload |
|---|---|---|
| Document TTFB / end | 151 / 157 | 151 / 157 |
| Runtime: request start → end | 200 → 451 | 198 → 472 |
| Manifest: request start → end | **468** → 637 | **198** → 400 |
| State: request start → end | **468** → 630 | **198** → 379 |
| `mounted` (runtime mark) | 647 | **501** |
| FCP | 688 | **552** |
| State requests made | 1 | 1 (the preload is consumed) |

Aegis Visual, the same way: `mounted` goes from 821 to 679 ms, and FCP from 688 to 568 ms.

- **What changes:** with the preloads, the manifest and the state no longer wait for the
  runtime. They travel in parallel with it, which saves about 146 ms to `mounted` for Aegis DOM.
- **What now dominates:** the runtime download itself (198 → 472 ms). That is one round trip
  plus 15 KiB of Brotli at 1.6 Mbps.

## Decision

- **The boot page declares:**
  - `<link rel="preload" as="script" integrity>` for the runtime;
  - `<link rel="preload" as="fetch" crossorigin="anonymous">` for each manifest and for each
    view's state (`/_aegis/view/<viewId>`).
- **The runtime fetches the state with the default cache mode** instead of `no-store`, so the
  preload can be consumed. The response is still `Cache-Control: no-store`: nothing is stored
  in the HTTP cache. A preload is single-use.
- **The constraint holds:** the boot page carries no user data and stays cacheable as before
  (`no-cache`, the same for everyone). The state is a separate, `no-store` response.
- **CSP:** no violation was recorded with the preloads (E2E, CSP test of the 03 variants), and
  there were no "preloaded but not used" warnings in the runs.

## Alternatives considered

| Option | Evaluated | Result / decision |
|---|---|---|
| Sequential (Phase 0) | measured | `mounted` 647 ms (DOM) |
| **Preload runtime, manifest and state** | **measured** | `mounted` 501 ms. **Kept** |
| `modulepreload` | not applicable | the runtime is a classic IIFE script, not a module |
| 103 Early Hints | **NOT MEASURED** | the lab serves HTTP/1.1, and Chromium documents Early Hints support for HTTP/2 and later only (documented behavior, not verified in this lab). Measuring it needs an HTTP/2 front end, which is out of scope (Docker/Kubernetes) |
| Inline the runtime into the boot page | not done | it would take one request out, but the runtime would stop being one cached file shared by every page and app (H-RUNTIME-SHARING, ASEF) |
| Inline the first state into the boot page | **not done; pending a human decision** | it would take the state request out of the chain, but the boot page would then carry user data and could no longer be a public, shared, cacheable resource. The sprint brief reserves this decision for a person |

## Consequences

- **The critical path is now the runtime download.** Making Aegis's cold boot faster still
  requires either a smaller runtime (the DOM-only build is measured as informative), or one of
  the two inlining options above, which this ADR leaves to a person.
- **H-BOOT:** the verdict is in the Sprint 4 report, measured by the common bench (cold FVP,
  4G series), not by this script.
