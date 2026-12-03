# ADR-047 — Sprint 10 bench: which number decides each criterion (fixed before measuring)

- Status: accepted (Sprint 10, 2026-11-30), before measuring.
- Changes: `examples/bench/h2-bytes.mjs` ("A2": Scenario A's second transfer), `examples/bench/dev-reload.mjs`
  (new), `examples/bench/create-aegis-check.mjs` (new), the pilot harness (not published) (`--set v2`),
  the pilot harness (not published) and `prepare-pilot-s10.mjs` (new),
  the benchmark scripts (not published) (new), `examples/bench/sprint10-summary.mjs` (new).
  A change in `bench/` applies to every implementation; none of these changes what is measured for
  the baselines (h2-bytes measures A2 for all of them).

| Criterion | Number | Series |
|---|---|---|
| H-WIRE-A v2 | `phase0-bytes.json` (bytes-only, HTTP/1.1): Scenario A transfer, Aegis DOM against the lowest of the JSON baselines (01, 02, 04), as Sprint 8 defined it (`sprint8-summary.mjs`). HTTP/2 (informative): `h2-bytes.json` "A2: a valid transfer", h2, Aegis against the lowest of 01, 02-css, 04-css | bytes, timing |
| H-PUBLIC-STATIC | `pilot/pilot.json` `cpu.login`: Aegis ms per view ÷ Next.js ms per view (100 warm views each, /proc); `tests/security/sprint10.test.mjs` H-PUBLIC-STATIC (no Set-Cookie and no session before success, `Cache-Control: public, no-cache`, the same bytes for everyone); every SEC-S10 test green | pilot, suites |
| SEC-S10 | `tests/security/sprint10.test.mjs` (8 tests) | suites |
| H-CREATE | `create-aegis-check.json`: every documented step exits 0; `aegis check` 0 errors; E2E green; 10/10 of the H-DEFAULTS list (7 headers + 3 cookie flags) on the signed-in page and the session cookie; the `asef` policy passes; no file of the app changed by anything but npm and the build | create |
| H-DEV-RELOAD | `dev-reload-lab.json` and `dev-reload-pilot.json`: `reload.view`, `reload.handler`, `reload.css` p95 (20 saves each, from just before the write to the reloaded page's load event with its context mounted); `coldBuild.maxMs` (5 fresh processes, outputs removed first) | dev |
| H-ERRORS | `packages/compiler/test/react-mistakes.test.ts` (corpus `packages/compiler/test/react`) | suites (unit) |
| H-DX-AGENT | The agent's report (stalls, documentation gaps, diagnostics that helped, whether it read packages/), and its three views verified by me: `npm run build` (aegis check) and their E2E green | agent |
| H-DX-EXTERNAL | `docs/dx-external/` protocol; the session is the owner's; PENDING if not run in this sprint | — |
| H-PILOT v2 | `pilot/pilot.json` (`--set v2`), per comparable screen: cold interactive p50 and cold FVP p50 FROM NAVIGATION START, JS bytes p50, frontend CPU ms per view; Aegis ÷ Next.js; refuted by interactive > 0.8, FVP > 1.0, JS > 0.25 or CPU > 1.0 on any comparable screen | pilot |
| H-MODULE-BUDGETS v4 | `packages/runtime/dist/runtime-manifest.json`: core Brotli ≤ 8 144 B; any module new or grown ≤ 2 KiB Brotli | build |
| Regression | Sprint 8/9 definitions (`sprint9-summary.mjs` logic, applied by `sprint10-summary.mjs` to the Sprint 10 results); every suite | bytes, 4G, suites |

## H-PILOT v2 setup (fixed before the series)

- **Next.js:** `main` a commit in the private pilot repository, its production build (standalone), unchanged — the same as Sprint 9.
- **Aegis:** the pilot's latest commit, `origin/main` **a commit in the private pilot repository** (merge of `a branch in the private pilot repository`,
  the pilot pinned to Aegis Sprint 8), with two changes to the measured copy only
  (`prepare-pilot-s10.mjs`, recorded in `pilot/pilot-patch.json`): its vendored framework replaced by
  this sprint's packages, and `login: { public: true, static: true, identity: 'username' }` (it had
  `whenAuthenticated: 'dashboard'`, which a static view cannot have: AEGIS-E051). The pilot's own
  login adapter needs no change: it never used the anonymous session it received.
- One FastAPI backend built from a commit in the private pilot repository (its own Dockerfile), PostgreSQL 16, the Sprint 9 synthetic
  seed (1 product, 60 agencies, 40 guides → liquidations → pending collections). Both frontends on the
  measurement container's Node.
- **Comparable screens** — every screen present in both versions at the start of the series:

  | Screen | Next.js | Aegis | Marker (data shown) |
  |---|---|---|---|
  | login | `/login` | `/dom/login` (static) | the password input |
  | home | `/` (a menu, no data) | `/dom/dashboard` (KPIs) | Next.js: its menu text; Aegis: "Balance to collect" — **loosely comparable**: the landing page of each, with different content |
  | agencies | `/agencias` | `/dom/agencies` | "Agencia Sintética" |
  | collections | `/cobranzas` | `/dom/collections` | "Agencia Sintética" |
  | products | `/productos` | `/dom/products` | "Diario Sintético" |
  | guides | `/guias` | `/dom/guides` | "G000040" |
  | guide creation | `/guias/nueva` | `/dom/guide-form` | Next.js: the agency search input; Aegis: the agency options (server data) |
  | liquidations | `/liquidaciones` | `/dom/liquidations` | Next.js "Ver guía #40"; Aegis "G000040" |
  | inventory | `/inventario` | `/dom/inventory` | "Diario Sintético" |
  | users | `/usuarios` | `/dom/users` | "benchadmin" |

  Agency detail exists only in Aegis (informative, NOT MEASURED for Next.js). Sprint 9's "collection
  detail" mapping (Aegis detail vs. the Next.js list with its payment dialog) is replaced by the true
  pair, the collections list on both sides. Reports, liquidation per agency and Next.js detail routes
  (`/guias/[id]`, `/inventario/[id]`, `/liquidaciones/[id]`) have no Aegis screen at a commit in the private pilot repository.
- Operations (informative): agency search and next page; the payment is NOT MEASURED in v2 (it moved
  to its own form view in the pilot).

## H-DEV-RELOAD setup

- Lab: `examples/03-aegis`, page `/dom/login`; view `src/views/login.view.tsx` (its text
  "Inicia sesión"); handler `server/events.ts`; CSS `../shared/app-template/src/styles.css`.
- Pilot: the H-PILOT v2 copy, page `/dom/login`; view `src/views/login.view.tsx` (a fixed text of
  the page); handler `server/bindings.mjs` (the pilot's handlers live there); CSS `src/styles.css`.
- Measured in the measurement container on the benchmark machine, alone.
