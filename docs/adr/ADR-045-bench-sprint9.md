# ADR-045 — Sprint 9 bench: which number decides each criterion (fixed before measuring)

- Status: accepted (Sprint 9, 2026-11-30), before measuring.
- Changes: `examples/bench/h2-bytes.mjs` (C2 operations, request body and event id bytes),
  `examples/bench/defaults.mjs`, the pilot harness (not published) (seed, bench, LOC, run script),
  `examples/bench/sprint9-summary.mjs`, the benchmark scripts (not published).

| Criterion | Number | Series |
|---|---|---|
| H-SESSION-CONTRACT | `tests/sessions/session-store.test.mjs` | suites |
| H-RESTART | `tests/cluster/production.test.mjs` H-RESTART (graceful rolling restart, then key rotation, during traffic) | suites |
| H-PROD-CONFIG | `tests/cluster/production.test.mjs` (refusals, logs, global limit) | suites |
| H-READ-H2 | `h2-bytes.json`, h2: "C2: search", "C2: sort" (and "C2: change page"), Aegis / the lowest of the other implementations in the file (01, 02-css, 04-css, 05-css); SEC-S7, SEC-WIRE and SEC-CACHE suites green | h2-bytes, suites |
| H-TOMBSTONE | `tests/consistency/tombstone.test.mjs` (10 000 refreshes), `tests/e2e/sprint9.spec.mjs` | suites |
| H-DEFAULTS | 4G series, Scenario A, cold FVP p50 and cold interactive from TTFB p50: Aegis DOM (defaults) against 01, 02, 04, 05 ORIGINALS; `defaults.json` headers (a baseline with a listed header Aegis lacks refutes) and configuration count | 4G, defaults |
| H-PILOT | `pilot/pilot.json`, per screen present in both: cold interactive p50 and cold FVP p50 FROM NAVIGATION START (the person's whole wait: Aegis reads the backend before its first byte, Next.js after its scripts), JS bytes p50, frontend CPU ms per page view; Aegis / Next.js | pilot |
| H-NESTING | `tests/conformance/nesting.test.mjs`; the internal pilot's views compiled with this compiler | suites |
| SEC-S9 | `tests/security/sprint9.test.mjs`, the authorization matrix with the corrections view | suites |
| H-MODULE-BUDGETS v3 | `runtime-manifest.json` Brotli sizes | build |
| Regressions | Sprint 8 definitions (`sprint8-summary.mjs` run on the Sprint 9 results → regressions.md) | bytes, 4G, suites |

## H-PILOT setup

Next.js from `main` a commit in the private pilot repository (its production build, standalone, unchanged), Aegis from `a branch in the private pilot repository`
a commit in the private pilot repository (its vendored framework, unchanged), one FastAPI backend built from `a branch in the private pilot repository` (its changes
to `main` are additive; the Next.js frontend uses only the generic REST API), PostgreSQL 16 with a
synthetic seed through the API. Both frontends run on the measurement container's Node (the lab's
Node 26.13.1; their Dockerfiles use Node 22) — the same for both. Agency detail does not exist in
Next.js: NOT MEASURED there. The collection detail of Next.js is the /cobranzas page with its
payment dialog (the payment's only screen); Aegis's is /dom/collection-detail.
