# Luxel benchmark examples

The same mock banking app (login, dashboard, transactions, transfer) built on different
frontend architectures, to compare bundle size, load time and security against Luxel.

| # | Example | Architecture (v2) | Public URL (demo only) |
|---|---|---|---|
| 01 | [`01-react-spa`](01-react-spa) | React SPA: one bundle, History API router, data from a JSON API | — |
| 02 | [`02-react-astro`](02-react-astro) | Astro SSR: pages rendered per request behind a session check, React only in islands | — |
| 03 | `03-react-luxel` | Luxel (to be built) | — |

Demo login: `demo` / `luxel-demo`. Benchmark results: [`results.md`](results.md).

## v2: both baselines built the way they would be built for production

v1 kept the token in `localStorage` and generated the data in the browser. Those were flaws in
the implementation, not in the architecture, so v2 fixes them in both examples. This makes them
fair baselines for Luxel.

**Security (both examples)**

- **Session cookie:** the session lives on the server. The browser only holds a
  `__Host-luxel_session` cookie that is HttpOnly, Secure, `SameSite=Strict` and expires (8 h, or
  30 min while still anonymous).
- **Nothing readable from JS:** no token in `localStorage` or `sessionStorage`, and nothing
  readable from `document.cookie`.
- **Origin + CSRF:** every request that changes something (login, logout, transfer, as JSON or as
  an HTML form) needs a same-origin `Origin` header and the session's CSRF token. Logging in
  rotates the session id.
- **Guards before any data:**
  - SPA: protected routes answer 302 to `/login` before the shell is sent;
  - SPA API: answers 401;
  - Astro: its middleware checks the session before rendering, and answers 302 with an empty
    body.
- **No caching of user data:** every response with user data is `Cache-Control: private, no-store`.
- **No data in any bundle:** the data generator is server-only (`shared/server/data.mjs`).
- **Server-side limits:** transfers are validated against the balance held in the session.

**Astro, used the way Astro is meant to be used**

| Page | Islands | JavaScript on the page |
|---|---|---|
| `/login` | none | HTML form (POST `/login`) and a small inline script for the loading state |
| `/` | none | dashboard and session bar are server HTML; logout is a form |
| `/transactions-v1` | `TransactionsView` | kept as in v1 (it was `/transactions` until Sprint 8), the documented worst case: 2,000 rows rendered on the server **and** hydrated (they travel as HTML and as island props) |
| `/transactions-static` | `TransactionsDomFilters` | the same table as static HTML; only the filter bar is an island, and it filters and sorts the existing rows |
| `/transfer` | `TransferView` | client-side validation, loading state, result in place |
| `/dashboard` | `LedgerDashboardLive` | Scenario B ([`shared/ledger/SPEC.md`](shared/ledger/SPEC.md)): server-rendered from one ledger read; the island polls `GET /api/ledger/dashboard` every 5 s (ETag / 304) |
| `/transactions` | `LedgerTransactionsLive` | Scenario C: one page of 50 rendered on the server; the island asks `GET /api/ledger/transactions` for Aplicar and the pager |

Pages without islands load **no React/ReactDOM chunk**. Only the 1.2 kB benchmark-metrics script
remains. Login and logout work with JavaScript disabled.

## What is shared, and why

Only the architecture should differ, so everything else is shared:

- **[`shared/app-template`](shared/app-template)**: the React views, styles, types and labels.
  There is no user data here.
- **[`shared/server`](shared/server)**: the one production server, with no dependencies. It:
  - serves static files precompressed (brotli 11 and gzip 9);
  - compresses per-request HTML and JSON at CDN-like levels (brotli 4 and gzip 6);
  - marks hashed assets immutable;
  - holds the session store (`session.mjs`) and the API plus form handlers (`api.mjs`), the same
    code for both examples;
  - hands page requests to Astro's handler (Node adapter, middleware mode) for example 02;
  - sets no CSP: each example will declare its own.

API (shared): `GET /api/session`, `POST /api/login`, `POST /api/logout`, `GET /api/dashboard`,
`GET /api/transactions`, `GET /api/accounts`, `POST /api/transfer`, `GET /api/ledger/dashboard`,
`GET /api/ledger/transactions` (Scenarios B and C), and the `POST /login` and
`POST /logout` HTML forms.

## Run locally

```sh
npm install                       # once, from examples/ (npm workspace)
npm run build                     # builds both examples

npm run serve -w 01-react-spa                # :8080, the production server
PORT=8081 npm run serve -w 02-react-astro
npm run dev -w 01-react-spa                  # dev servers, with the same API
```

## Security tests

```sh
npm run build && npm run test:security
```

[`tests/security.test.mjs`](tests/security.test.mjs) runs against the production server and the
real build output, using `node:test` and headless Chrome. It checks both examples:

- without a cookie, `/`, `/transactions` and `/transfer` answer 302 with an empty body, and the
  API answers 401 with no user data;
- the cookie flags;
- `private, no-store` on every response with user data;
- after logout (API and HTML form), the old cookie no longer works;
- POSTs with another Origin, no Origin, or a missing or wrong CSRF token are rejected;
- transfers are validated on the server;
- `localStorage`, `sessionStorage` and `document.cookie` are empty after a real login in the
  browser.

For Astro it also checks:

- no React chunk on pages without islands, in the build's import graph and in the Network log,
  with a control page that must load React;
- logout works with JavaScript disabled;
- login works with JavaScript disabled.

## Benchmark protocol

```sh
./bench/extract-v1.sh            # v1 builds from the registry images → .bench-v1/ (once)

PORT=9101 node .bench-v1/01-react-spa/server/server.mjs .bench-v1/01-react-spa/dist &
PORT=9102 node .bench-v1/02-react-astro/server/server.mjs .bench-v1/02-react-astro/dist &
PORT=9201 npm run serve -w 01-react-spa &
PORT=9202 npm run serve -w 02-react-astro &

T="--url v1-spa=http://localhost:9101 --url v1-astro=http://localhost:9102 --url v2-spa=http://localhost:9201 --url v2-astro=http://localhost:9202"
node bench/bench.mjs $T --runs 10 --json results-local.json              # main series
node bench/bench.mjs $T --runs 5 --throttle 4g --json results-4g.json    # secondary series
node bench/report.mjs results-local.json results-4g.json > results.md
```

- **Series:**
  - main: the local servers on one machine, with no network (this is the comparison);
  - secondary: Lighthouse's slow-4G preset (150 ms RTT, 1.6 Mbps, CPU ×4);
  - the public URLs are for the demo only.
- **Scenarios:**
  - **cold:** a fresh browser context with an empty cache and a new connection; the session
    cookie is set before the visit;
  - **warm:** the same page loaded again in that context.
- **Fairness:** runs are interleaved across targets, with one discarded warm-up per target and
  page.
- **Statistics:** p50 and p95, nearest rank.
- **Metrics:**
  - TTFB, FCP, LCP and time to interactive;
  - paint and TTI measured from TTFB;
  - HTML, JS, CSS and API kB, transfer and decoded;
  - request count.
- **Missing pages:** a page a target doesn't have is reported as NOT MEASURED. Each page has a
  marker element, so a server that falls back to another page doesn't count.
- **Login:** v2 targets log in through the real API (Origin + CSRF) and get the HttpOnly cookie
  through CDP. v1 targets get v1's `localStorage` token injected.

