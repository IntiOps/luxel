# Sprint 1 — Inventory of `examples/` (before any framework code)

Date: 2026-11-29. Read-only review of `examples/` as it stands on disk. No file under `examples/`
was changed to write this.

## Status: 01 and 02 are on v2 locally, not yet in the cluster

| Check | 01-react-spa | 02-react-astro |
|---|---|---|
| Session in an HttpOnly cookie (no token in storage) | yes | yes |
| Session bar with no React island | n/a (SPA) | yes: `SessionBar.astro`, HTML form |
| Authorization before rendering | server 302 on protected routes, API 401 | Astro middleware, 302 with empty body |
| Security tests (`npm run test:security`) | 24/24 pass on both, last run 2026-11-29 | |
| Deployed | **v1** in the cluster | **v1** in the cluster |

**Blocker (outside code):** the public URLs still serve v1 until
an internal deployment change is merged. The v2 images
(`react-spa-v2`, `react-astro-v2`) are in a private registry. This doesn't block local work.

## `examples/shared`

### `shared/server` — the business backend (plain Node, no dependencies)

| File | What it holds |
|---|---|
| `server.mjs` | Production server, one per container. **SPA mode** (`dist/index.html`): static files plus a session guard. **Astro SSR mode** (`dist/server/entry.mjs`): static files from `dist/client`, pages go to Astro's handler (Node adapter, middleware mode). Static files precompressed (br 11, gzip 9); dynamic HTML/JSON compressed on the fly (br 4, gzip 6). Base headers: `nosniff`, `Referrer-Policy`, `X-Frame-Options: DENY`. **No CSP.** `/healthz`. |
| `api.mjs` | All auth and data endpoints (see the API table below), plus the `POST /login` and `POST /logout` forms. Origin check (`isSameOrigin`), CSRF check, JSON and form body parsing with a 10 kB limit, simulated latency (`LOGIN_LATENCY_MS` 350, `TRANSFER_LATENCY_MS` 400). |
| `session.mjs` | Session store. |
| `data.mjs` | Deterministic data generator (seed 20261130, reference date 2026-11-30 UTC). 2,000 transactions, 3 accounts, dashboard aggregates. Server-only. |
| `*.d.mts` | Types for TypeScript consumers. |

API:

| Endpoint | Auth | Notes |
|---|---|---|
| `GET /api/session` | creates an anonymous session if none | `{authenticated, user, csrfToken}` |
| `POST /api/login` | Origin + CSRF + JSON | rotates the session id |
| `POST /api/logout` | Origin + CSRF | 204, clears the cookie |
| `GET /api/dashboard`, `/api/transactions`, `/api/accounts` | session | 401 without one |
| `POST /api/transfer` | Origin + CSRF + JSON + session | see the business rules below |
| `POST /login`, `POST /logout` | Origin + `_csrf` field | HTML forms, 303 |

**Session** (`session.mjs`):
- **Cookie:** `__Host-aegis_session`, HttpOnly, Secure, SameSite=Strict, `Max-Age`.
- **Lifetime:** anonymous sessions last 30 min, authenticated ones 8 h. Login rotates the id.
- **CSRF:** a synchronizer token per session, compared in constant time.
- **Store:** an in-memory `Map` on `globalThis`, so Astro's bundle and the host server share it.
  No persistence, capped at 50,000 sessions, swept every minute.
- **Credentials:** a single hard-coded demo user (`demo` / `aegis-demo`, display name
  "Valeria Quispe").

**Business rules for the transfer** (`POST /api/transfer`):
- **Valid request:** `recipient` is a string of 1–80 characters (trimmed), and `amountCents` is a
  positive safe integer.
- **Errors:** 422 if the amount is above the balance, 400 if the body is invalid, 401 without a
  session, 403 on a bad Origin or CSRF token.
- **On success:** `session.checkingBalanceCents -= amountCents`, and the response is
  `{transactionId, amountCents, newBalanceCents}`.

**Storage:**
- **Everything is in memory.** The checking balance lives in the session (starts at 150,000
  cents, $1,500.00, per session).
- **Transfers are not recorded** as movements; the 2,000 movements are generated and read-only.
- **No idempotency key.**
- **No transaction or lock, and there is a real race.** The balance check
  (`amountCents > checkingBalanceCents`) runs *before* the simulated 400 ms delay, and the debit
  runs *after* it. N concurrent requests therefore all pass the check against the same balance,
  and every one of them is applied: duplicates become multiple charges, and the balance can go
  negative. There is no duplicate detection either. This will fail the sprint's "20 concurrent
  requests with the same key → 1 charge" criterion.

→ Input for task 3 (shared PostgreSQL adapter).

### `shared/app-template` — the React UI (types and labels only, no user data)

- **Components:**
  - `AppShell`: sidebar and top bar, optional `onNavigate` for SPA navigation.
  - `SessionBar`: an HTML form; the SPA intercepts it.
  - `charts`: hand-drawn SVG (monthly bars, category bars, heatmap).
- **Views:**
  - `LoginView`: a form posting to `/login`; the SPA uses `onLogin`.
  - `DashboardView`: pure render.
  - `TransactionsView`: 2,000 rows with search, category and sort in React.
  - `TransactionsTable` and `TransactionsFiltersBar`: presentational.
  - `TransactionsDomFilters`: an island that filters server-rendered rows.
  - `TransferView`: client-side validation, loading state, `fetch` with `credentials` and
    `X-CSRF-Token`.
- **Other modules:** `types.ts`, `catalog.ts` (labels), `format.ts` (Intl, UTC), `routes.ts`,
  `metrics.ts` (framework-free `markInteractive` → `window.__AEGIS_BENCH__`),
  `useBenchmarkReport.ts`, `styles.css` (light and dark).

## Pages and authentication per example

| Path | 01-react-spa | 02-react-astro |
|---|---|---|
| `/login` | React route; `POST /api/login` (JSON + CSRF from `/api/session`) | SSR HTML form → `POST /login`; works without JS |
| `/` | React, fetches `/api/dashboard` | SSR, no islands, 0 kB of React |
| `/transactions` | React, fetches `/api/transactions` | SSR plus a hydrated island with 2,000 rows (documented worst case) |
| `/transactions-static` | — (redirects to `/`) | SSR table, only the filters are an island |
| `/transfer` | React, fetches `/api/accounts`, `POST /api/transfer` | SSR plus a `TransferView` island |
| Unauthenticated | the server answers 302 to `/login` before the shell; the API answers 401 | the middleware answers 302 to `/login` with an empty body |

**Scenario A (task 8):** both already have a transfer page at `/transfer`, but its copy doesn't
match the sprint's wording:

| Element | Current page | Sprint wording | Match |
|---|---|---|---|
| Balance | "Saldo disponible · Cuenta corriente", $1,500.00 | balance $1,500.00 | yes |
| Recipient field | "Destinatario o concepto" | "Destinatario" | no |
| Amount field | "Monto a transferir (USD)" | "Monto" | close |
| Button | "Autorizar Pago" | "Autorizar Pago" | yes |
| States | hover, focus-visible, disabled, processing (spinner, "Autorizando…"), error and success notices | same set | yes |

The page sits inside the app shell (sidebar and session bar). Whether Scenario A wants it alone,
or reuses `/transfer` as it is, is open.

## `examples/bench`

- **`bench.mjs`:** drives headless Chrome over CDP, with no dependencies. Command:
  `node bench/bench.mjs --url name=origin … [--runs N≥5] [--throttle none|4g] [--pages …] [--json out]`.
  - Scenarios: **cold** (a fresh context with the session cookie set) and **warm** (a second load
    in that context). Interleaved runs, one discarded warm-up per target and page.
  - Login: v2 targets log in through `/api/session` and `/api/login`; v1 targets get the
    `localStorage` token injected.
  - Metrics: TTFB, FCP, LCP, TTI (from `window.__AEGIS_BENCH__`), paint and TTI from TTFB,
    HTML/JS/CSS/API kB (transfer and decoded), request count.
  - Output: p50 and p95 (nearest rank), with NOT MEASURED when the page's marker element is
    missing.
- **`report.mjs`:** builds the markdown summary (`results.md`) from the result JSON files.
- **`cdp.mjs`:** a shared CDP client: `launchChrome`, `openPage`, `loginOverHttp`.
- **`extract-v1.sh`:** pulls the v1 builds out of the registry images into `.bench-v1/`.
- **Results (2026-11-29):** `results-local.json` (10 runs), `results-4g.json` (5 runs), `results.md`.

## Workspace, Dockerfile, `.bench-v1`

- **`examples/package.json`:** an npm workspace over `shared/app-template`, `01-react-spa` and
  `02-react-astro`. Scripts: `build`, `test:security`, `bench`, `bench:report`. TypeScript 7,
  React 19.3, Vite 8, Astro 7 with `@astrojs/node` 11.
- **`Dockerfile`:** one file, `ARG EXAMPLE`, `node:24-alpine`, `npm ci` across the workspace. The
  runtime image contains only `shared/server` and the example's `dist`; the Astro server bundle
  is self-contained (`vite.ssr.noExternal`, build only). The `COPY` of each workspace
  `package.json` is listed by hand, so new examples must be added there.
- **`.bench-v1/`:** v1 builds (`dist`, plus a `server/` with `transfer-api.mjs`) extracted from
  `react-spa-v1` and `react-astro-v1`, for benchmarking v1 locally. Ignored by git.
- **`tests/security.test.mjs`:** the v2 acceptance tests for 01 and 02 (24).

## Notes for the following tasks

- **Postgres:** `psql`, `pg_ctl` and `postgres` are installed (Homebrew), and so is Docker. A
  `db:up` can use either.
- **Root of `Aegis/`:** not a git repository. `.gitignore` covers `node_modules`, `dist`,
  `.astro`, `*.tsbuildinfo` and `.bench-v1`.
- **`Aegis/CLAUDE.md` is empty (0 bytes).** The v0.2.1 proposal (hypothesis table, decisions 8
  and 13) is not in the repository: **blocker** for `docs/criteria.md`, the protocol grammar and
  the gateway CSP.
