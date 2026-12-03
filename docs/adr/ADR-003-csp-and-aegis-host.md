# ADR-003 — CSP in every baseline, and how 03-aegis is served

- Status: accepted (Sprint 2, 2026-11-29)
- Changes to `examples/shared` that apply to every implementation (`CLAUDE.md`: a change to
  shared/ is recorded in an ADR).

## 1. A CSP for every baseline

The Sprint 1 report left this open: the gateway sent a CSP with Trusted Types and the baselines
sent none. That is an implementation gap in the baselines, so it is fixed before any comparison.
Each architecture gets the strictest policy it can keep:

| Implementation | Policy | Trusted Types |
|---|---|---|
| 01-react-spa | header (`shared/server/server.mjs`, static mode) | yes |
| 04-vanilla | the same header | yes |
| 02-react-astro | Astro `security.csp` `<meta>` (script and style hashes), plus a header with `frame-ancestors`, `base-uri`, `object-src`, `form-action` | yes |
| 05-htmx | header set by `05-htmx/server/routes.mjs` | **no**: htmx swaps HTML strings into the page, so it cannot run with `require-trusted-types-for 'script'`. This is an architectural limit of HTMX, reported as such. |
| 03-aegis | gateway header: `script-src` with the single runtime hash, `require-trusted-types-for 'script'`, `trusted-types 'none'` (decision 13) | yes |

Every policy also has:
- `default-src 'none'` and `object-src 'none'`;
- `script-src` limited to `'self'`, or to hashes;
- `style-src 'self'`, with no `'unsafe-inline'`;
- `connect-src 'self'`, `img-src 'self'`, `base-uri 'none'`, `form-action 'self'`,
  `frame-ancestors 'none'`.

To make that possible:
- **Shared template:** `CategoryBars` draws its bars as SVG geometry (`width` attribute) instead
  of `style="width:…"`. With the stricter `style-src`, an inline style in SSR HTML is blocked.
- **05-htmx:** it disables `includeIndicatorStyles`, because htmx would inject a `<style>`.
- **05-htmx network errors:** it gains `static/network-errors.js`. Without it htmx shows nothing
  on a network error, while every other implementation tells the user (same message,
  `textContent`).
- **Shared headers:** `Permissions-Policy` is added to the shared base headers.

Checked:
- 15 pages of 01, 02, 04 and 05, plus Scenario A in the E2E suite, show 0 violations;
- the examples' 24 tests still pass.

## 2. How 03-aegis is served: `aegis-host`

`examples/03-aegis` holds only:
- manifests;
- SVG templates;
- boot pages with three placeholders;
- `aegis.config.json`.

`@aegis/gateway` ships `aegis-host`, which reads that config and:
- **checks the app at startup:** the manifests are validated with `@aegis/protocol`, and the
  host refuses to start if one is invalid (`aegis-host --check` is the example's `build`);
- **serves every public resource under its content hash, `immutable`:**
  - `/_aegis/r/aegis-runtime.<hash>.js`;
  - `/_aegis/m/<viewId>.<hash>.json` (manifests, with their `asset:` references rewritten to
    hashed URLs);
  - `/_aegis/a/<name>.<hash>.<ext>` (SVG, CSS; `.js` and `.html` are not accepted as assets);
- **fills the boot pages** with the stylesheet, a `[data-aegis-context]` element and
  `<script src=… integrity="sha256-…">`. The same hash goes in the CSP's `script-src`; Chrome
  accepts a hash for an external script that carries `integrity`. Pages are `no-cache` and the
  same for every user;
- **guards pages:** a protected page without a session redirects to the login page, and an
  authenticated user on a public view goes to its `whenAuthenticated` view;
- **mounts the gateway** with the bindings the config points to
  (`examples/shared/server/vsa/bindings.mjs`).

Nothing private is in a public resource. The per-user state, and the CSRF token in its
`X-Aegis-CSRF` header, arrive only through `GET /_aegis/view/<viewId>` (`no-store`).

## 3. Shared backend changes for Aegis (no new rules)

- **`session.mjs`:** gains `getSessionById(id)`.
- **`vsa/login-view.mjs`:** a public view that uses the same `authenticate()` and the same
  session rotation as the baselines' `POST /login`.
- **`vsa/transfer-view.mjs`:**
  - the view is now `secure-transfer`, matching Scenario A's URL;
  - it takes `amount` as the text the user typed and converts it with
    `business.parseAmountToCents`, so the browser never does money arithmetic;
  - it waits the same simulated latency as the baselines (`TRANSFER_LATENCY_MS`);
  - on success it clears both inputs from the server, as the baselines do.
- **`styles.css`:** gains `--aegis-*` aliases for the Canvas renderer, plus centering for visual
  contexts. The runtime reads only `--aegis-*` names, never this stylesheet's own tokens.

## Consequences

- `@aegis/gateway` and `@aegis/runtime` depend on `@aegis/protocol` through
  `file:../protocol`. That way `examples/03-aegis` can install them with `file:` without a
  registry (ADR-001).
- Deploying 03 needs PostgreSQL and `AEGIS_VIEW_KEYS` in the environment, which is out of scope.
