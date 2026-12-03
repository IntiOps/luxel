# Scenarios B and C — what every implementation shows and does (Sprint 8)

One spec for 01-react-spa, 02-react-astro, 04-vanilla, 05-htmx, their CSS control variants and
03-luxel (Luxel DOM). Data and rules: `examples/shared/server/ledger.mjs` (ADR-032). Visible texts
are exact: the equivalence E2E compares them across implementations.

## Common rules

- **Data:** only through `ledgerOps` (one SQL statement per read, with its version). No
  implementation reads the ledger any other way, and none downloads more than one page of rows.
- **Money:** `formatCents` (`$1,500.00`, `-$77.24`), the same function as Scenario A. **Dates:**
  `formatLedgerDate` (`30/11/2026`). **Counts:** `n.toLocaleString('en-US')` (`10,000`).
- **Status:** `posted` → `Registrado`, `pending` → `Pendiente`.
- **Sessions:** authenticated only (redirect to `/login` like Scenario A). demo (`usr-1001`) and
  demo2 (`usr-1002`) have different ledgers.
- **Latency layer:** the pools come from `createPool` (`store/pg-latency.mjs`); nothing else needed.
- **CSS:** `examples/shared/ledger/ledger.css` (shared), plus the app-template base styles.

## Scenario B — `/dashboard` (Luxel: `/dom/dashboard`)

| Part | Content |
|---|---|
| Title | `<h1>Panel</h1>` |
| Caption (the FVP marker) | `411 movimientos en noviembre de 2026` — `${count} movimiento(s) en noviembre de 2026` (singular when 1) |
| KPIs, in order | `Ingresos del mes` → formatCents(incomeCents); `Gastos del mes` → formatCents(spendCents); `Saldo neto` → formatCents(netCents) |
| Recent | heading `Últimos movimientos`; table header `Fecha` · `Descripción` · `Categoría` · `Monto` · `Estado`; the 5 rows of `recent` |
| Chart | heading `Gastos por categoría`; one bar per spending category, in `SPEND_CATEGORIES` order, each with its category name and formatCents(cents); bar height proportional to `cents / maxCents` (the server sends both; the scale is the chart's) |

**Refresh:** every 5 000 ms the page asks the server whether anything changed (N = 5 s; Luxel reads
it from `luxel.config`). Same data source, same frequency in every implementation.

- Baselines: `GET /api/ledger/dashboard` (JSON; 01, 02, 04) or `GET /htmx/dashboard` (an HTML
  fragment; 05) answer with `ETag: "<version>"` and `Cache-Control: private, no-cache`; a request
  whose `If-None-Match` equals the current ETag gets `304 Not Modified` with no body. The browser's
  HTTP cache sends `If-None-Match` by itself. With a change they send the whole dashboard (JSON or
  fragment).
- Luxel: a hidden refresh action the `poll` module triggers; the server answers with the zones whose
  version is newer than the page's (nothing when nothing changed).

## Scenario C — `/transactions` (Luxel: `/dom/transactions`)

| Part | Content |
|---|---|
| Title | `<h1>Movimientos</h1>` |
| Filters (one form) | text input `q` (label `Buscar`, placeholder `Buscar descripción o comercio`, maxlength 40); select `category` (label `Categoría`): `Todas las categorías` (value `""`) then `CATEGORIES`; select `sort` (label `Orden`): the keys of `SORTS` with `SORT_LABELS`, default `date-desc`; submit button `Aplicar` |
| Summary (the FVP marker) | `10,000 movimientos · página 1 de 200` — `${total} movimiento(s) · página ${page} de ${pages}` |
| Table | header `Fecha` · `Descripción` · `Categoría` · `Monto` · `Estado`; at most 50 rows |
| Pager | buttons `Anterior` and `Siguiente`, disabled on the first and the last page |

**Behaviour:** `Aplicar` → page 1 with the form's q, category and sort. `Anterior` / `Siguiente` →
the previous / next page of the page shown, with the form's CURRENT q, category and sort (the
values in the form when the button is pressed; no implementation keeps "applied" filters anywhere
else). Everything on the server: search, filter,
sort, count and page come from `ledgerOps.transactions` (a page past the end is the last page).

- Baselines: `GET /api/ledger/transactions?q=&category=&sort=&page=` (JSON, `no-store`; 01, 02,
  04) or `GET /htmx/transactions?…` (fragment; 05). Values outside the closed lists fall back to the
  defaults (`normalizeQuery`).
- Luxel: events with bounded inputs (a select's value is one of its options).

## Markers for the bench (examples/bench/phase0.mjs)

| Scenario | FVP regex | interactive |
|---|---|---|
| B | `\d[\d,]* movimientos? en noviembre de 2026` | as in Scenario A for each architecture |
| C | `\d[\d,]* movimientos? · página \d+ de \d+` | as in Scenario A for each architecture |
