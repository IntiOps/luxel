# Sprint 1 (Phase 0) — Report: inventory, protocol and gateway

Date: 2026-11-29. Scope: the Sprint 1 brief, tasks 1–9. Out of scope, and not started: the Aegis
runtime, renderers, `examples/03-aegis`, the compiler, k6 and Kubernetes.

## Summary

| Task | State |
|---|---|
| 1. Inventory | Done: `docs/sprints/sprint-1-inventory.md` |
| 2. Framework workspace + ADR-001 | Done |
| 3. Shared PostgreSQL storage + ADR-002 | Done |
| 4. `docs/criteria.md` | **BLOCKED**: proposal v0.2.1 not available; file marked NOT FROZEN |
| 5. `packages/protocol` + fixtures | Done (20 valid, 42 invalid) |
| 6. `specs/VSA-0001-core.md` | Done (draft) |
| 7. `packages/gateway` | Done (CSP uses a hash supplied by configuration: there is no runtime yet) |
| 8. Scenario A in 01, 02, 04, 05 | Done |
| 9. Security matrix | Done: 60 tests, 55 distinct attacks, 5 implementations, all green |

## Blockers and open decisions

1. **The criteria aren't frozen.** `CLAUDE.md` names `docs/criteria.md` as frozen, but the v0.2.1
   hypothesis table isn't in the repository, and `CLAUDE.md` doesn't include it. I didn't
   rebuild it. `criteria.md` lists only the hypotheses the brief marked as Phase 0, and its
   freeze date is NOT SET. **H-SEC-EQ has no frozen definition**, so its verdict below uses an
   explicit provisional criterion.
2. **Scenario A as a separate page.** 01 and 02 already had `/transfer` inside the app shell,
   with the labels "Destinatario o concepto" and "Monto a transferir (USD)". I added
   `/secure-transfer`, a standalone page using the brief's exact labels ("Transferencia Segura",
   "Saldo disponible", "Destinatario", "Monto", "Autorizar Pago"). `/transfer` stays as it was,
   so the bench doesn't change. If Scenario A should replace `/transfer` instead, that is a
   decision for you.
3. **The cluster runs older code.** The v2 images (`react-*-v2`, an internal deployment change not yet merged)
   predate ADR-002. Deploying today's code needs PostgreSQL in the cluster and `pg` in the
   runtime image. That's out of scope (Kubernetes).

## What was done

### Framework workspace (ADR-001)

- **Workspace:**
  - `Aegis/package.json` with `workspaces: ["packages/*"]`;
  - a strict `tsconfig.base.json` (`strict`, `exactOptionalPropertyTypes`,
    `noUncheckedIndexedAccess`, `noPropertyAccessFromIndexSignature`, …) with project
    references;
  - Biome plus `scripts/lint-rules.mjs`, which enforces CLAUDE.md decisions 8, 9 and 10 and keeps
    the protocol free of `node:` imports;
  - `docker-compose.yml` with PostgreSQL 17 on `127.0.0.1:54329`.
- **Scripts:** `build`, `test`, `test:unit`, `test:security`, `lint`, `db:up`, `db:down`.
- **Isolation found and fixed:** Vite and Astro discovered `Aegis/tsconfig.json` from inside
  `examples/` (including from `examples/node_modules`) and broke the lab's build.
  `examples/tsconfig.json` now ends that lookup, and the root tsconfig must stay solution-only.

### Shared storage (ADR-002)

- **Modules:**
  - `examples/shared/server/business.mjs`: the rules, a parser from decimal to cents without
    floats, and the service;
  - `store/postgres.mjs`: one transaction holding the idempotency key, `FOR UPDATE`, the
    `stateVersion` check, balance, debit, movement and stored result;
  - `store/memory.mjs`: tests only (`AEGIS_STORE=memory` + `NODE_ENV=test`).
- **`api.mjs`** sends `POST /api/transfer` through the service, requires `Idempotency-Key`,
  answers 413, 409, 429 and 503 where they apply, and reads the balance from the store.
- **Sessions:** a second demo user (`demo2`), `SessionUser.id`, and `AEGIS_SESSION_TTL_MS`.

### `packages/protocol` (zero dependencies)

- **Contents:**
  - types for StaticManifest (`requires`, `optional`, `trustDomain`, `dataClass`), DynamicState,
    Delta, EventRequest, EventResponse and ErrorResponse (13 codes, 4 recovery modes);
  - runtime validators: closed grammar, no HTML, URLs limited to `/path` or `https:`,
    forbidden keys, integer money, cross-field rules (`toVersion = fromVersion + 1`,
    `stateVersion = delta.toVersion`, the recovery each code requires, no duplicate zones or
    events, actions pointing to declared events);
  - semver, ranges, protocol compatibility and capability negotiation.
- **Platform-neutral:** no Node APIs, `TextEncoder` instead of `Buffer`.
- **Fixtures:** `specs/fixtures/valid/` (20) and `invalid/` (42), JSON wrapped as
  `{description, message}`.
- **A TypeScript 7 bug found:** it emits ` ` / ` ` escapes inside a regex literal as
  raw characters, which breaks the literal. Those expressions are built with `new RegExp` from
  escaped strings, with a comment explaining why.

### `packages/gateway` (`node:http`)

- **Routes:** `GET /_aegis/view/<viewId>` (DynamicState, `no-store, private`, `Vary: Cookie`) and
  `POST /_aegis/event`, the single business endpoint.
- **Checks, in order:**
  1. rate limit (30 burst, 10/s per session);
  2. Origin;
  3. Content-Type;
  4. size (16 KiB);
  5. session;
  6. CSRF;
  7. closed grammar;
  8. protocol version;
  9. view;
  10. viewToken (HMAC-SHA256, `kid`, rotation, view, session binding, expiry, version);
  11. the adapter, with idempotency and `stateVersion` in the same transaction.
- **Outgoing messages** are validated against the protocol before they are sent.
- **Headers:**
  - CSP: `script-src '<single runtime hash>'; require-trusted-types-for 'script'; trusted-types 'none'`,
    plus `default-src 'none'` and `frame-ancestors 'none'`;
  - `nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`;
  - COOP and CORP.
- **Logs:** structured JSON, with tokens redacted (a 6-character prefix plus the length).
- **Business logic:** none in the gateway. The `transfer` adapter
  (`examples/shared/server/vsa/transfer-view.mjs`) calls the same `business.mjs` as the
  baselines.

### Scenario A ("Transferencia Segura", $1,500.00)

| Implementation | Route | Architecture |
|---|---|---|
| 01-react-spa | `/secure-transfer` | SPA route, data from `/api/accounts`, JSON POST |
| 02-react-astro | `/secure-transfer` | SSR with the balance from the store, a `SecureTransferView` island |
| 04-vanilla | `/secure-transfer` (+ `/login`) | static HTML from the shared renderer, vanilla JS (DOM built with `textContent` only) |
| 05-htmx | `/secure-transfer` (+ `/login`) | SSR per request; `hx-post` swaps the card returned by `/htmx/transfer` |

- **One markup source:** `examples/shared/scenario-a/render.mjs` renders it for 04 and 05, and
  mirrors React's `SecureTransferView`.
- **Shared client logic:** `transferClient.ts` holds the logic for `/transfer` and Scenario A,
  and takes the amount with string arithmetic.
- **No floats:** `formatCents` is now integer-only in `format.ts` and `render.mjs`, with
  identical output (12 values compared against Intl).
- **Shared server:** directory index (`/x` → `/x/index.html`) and an optional routes module
  (used by 04 and 05). Neither changes the behavior of 01 or 02.

## Tests run (real results)

| Command | Result |
|---|---|
| `npm run db:up && npm run build && npm test` (root) | **exit 0** |
| `npm run test:unit` | **15/15**: protocol (7) + gateway (6) + fixtures (2 tests: 20 valid accepted, 42 invalid rejected) |
| `npm run test:security` | **60/60** (3 consecutive runs green after the fix below) |
| `npm run lint` | Biome clean + `lint-rules: 5 rules, no problems` |
| `examples`: `node --test tests/` | **24/24** (the v2 tests, now against PostgreSQL) |
| Scenario A in headless Chrome, 01/02/04/05 (manual script, not part of `npm test`) | see below |

**Scenario A in the browser** (login, $1,500.00, error and success, reload):

- **Same behavior in all four:**
  - the balance goes from $1,500.00 to $1,249.50 and **persists after a reload**;
  - the processing state ("Autorizando…", button disabled) and the error and success messages
    are the same;
  - the console is clean.
- **The DOM is identical** (normalized tree) between 01, 02 and 04.
- **05-htmx differs in two documented ways:**
  - the button has two spans (idle and busy), which CSS toggles while the request is in flight.
    The alternative, `hx-on`, requires dynamic code (`eval`). It looks the same;
  - htmx 2.0.11 writes `htmx-current-path-for-history` (the path, not data) to `sessionStorage`
    unconditionally on startup, even with `historyEnabled: false`. I didn't patch the library.

**Matrix failure fixed during the sprint:** the matrix failed intermittently with `INTERNAL`.
The cause, confirmed in the Postgres log, was "sorry, too many clients already": 10 processes ×
a pool of 20 against `max_connections=100`. Fix: `max_connections=400` in compose, plus a pool
configurable with `AEGIS_PG_POOL` (8 in the matrix). No test was disabled or relaxed.

## Attack matrix and H-SEC-EQ

Direct HTTP requests with no client, one PostgreSQL schema per implementation, charges counted
in the database. Each implementation faces:

- no session: data endpoints return 302/401 and no data;
- CSRF: missing, wrong, foreign Origin, no Origin;
- tampered token (CSRF and cookie; for the gateway also the viewToken's payload, signature,
  `kid` and version);
- expired session (TTL 1.5 s) and expired viewToken;
- another user's session (CSRF token and viewToken belonging to `demo2`);
- replay (identical, same key with a different amount, stale `stateVersion`, after logout);
- invalid amounts (negative, 0, decimals, strings, 1e20, above the maximum);
- empty recipient;
- insufficient funds;
- **20 concurrent requests with the same key**;
- oversized body;
- malformed messages (not JSON, array, wrong content type; for the gateway also unknown field,
  HTML in text, extra payload field, incompatible version);
- rate limiting.

| Implementation | Attacks recorded | Failed | 20 concurrent (same key) | 60-request burst | **H-SEC-EQ (provisional)** |
|---|---|---|---|---|---|
| 01-react-spa | 33 | 0 | **1 charge**, 20×200 | 30×429 | **PASS** |
| 02-react-astro | 33 | 0 | **1 charge**, 20×200 | 30×429 | **PASS** |
| 04-vanilla | 32 | 0 | **1 charge**, 20×200 | 30×429 | **PASS** |
| 05-htmx | 33 | 0 | **1 charge**, 20×200 | 30×429 | **PASS** |
| aegis-gateway | 40 | 0 | **1 charge**, 20×200 | 30×429 | **PASS** |

Source: `tests/security/.results/matrix.json` (run 2026-11-29T10:29:38Z, 171 records).

**The verdict is provisional** (criterion in `docs/criteria.md`). With no frozen H-SEC-EQ
definition, **the comparison against a threshold is NOT MEASURED.**

**Differences the matrix doesn't evaluate, given here without a verdict:**

- The gateway sends CSP (single hash plus Trusted Types), `Permissions-Policy`, COOP and CORP.
  The baselines send only `nosniff`, `Referrer-Policy` and `X-Frame-Options`, and **no CSP**.
  That is a missing control in the baselines, not proof that Aegis is better. Per `CLAUDE.md`,
  it should be fixed in the baselines before any comparison that depends on it. **Not fixed in
  this sprint.**
- The gateway adds the viewToken: a version check bound to the session, with an expiry. The
  baselines have no equivalent. Their protection against stale state is idempotency, not
  versions.

## Baseline bugs found and fixed (reported separately, never as an Aegis advantage)

1. **Double charge under concurrency** in the shared `POST /api/transfer`: balance checked
   before the delay, debit after it, no idempotency and no transaction. Fixed with ADR-002.
   Before: N charges. After: 1.
2. **Oversized body** answered 400 instead of 413. Fixed.
3. **No rate limiting** on the baselines' transfer, while the gateway has one. Added, with the
   same parameters.
4. **Floats in money:** the client converted the amount with `Number(x) * 100`, and display
   formatting divided by 100. Both are now integer arithmetic.
5. **05-htmx:** `hx-disabled-elt` only disabled the first input. Fixed.

## Measurements

- **Bench of 01 and 02** (local, 5 runs, PostgreSQL up), to check that nothing broke:
  - every page measured, with `/transactions-static` NOT MEASURED on the SPA, as before;
  - cold TTI p50 in line with the previous series: Astro `/` 36 ms (before 35), SPA `/` 62 ms
    (before 64), SPA `/transactions` 157 ms (before 165);
  - SPA JS went from 63.1 to 63.5 kB (+0.4 kB: the Scenario A route and the idempotency code);
  - Astro `/transfer` went from 10 to 11 requests (a new shared chunk).

  This is a sanity check, not a new official series.
- **Bench of Scenario A, 04, 05 and the gateway: NOT MEASURED.** It isn't part of this sprint,
  and the bench doesn't include those pages or those implementations yet.

## Pending

- **Freeze `docs/criteria.md`** with the v0.2.1 table: blocking for any verdict.
- **CSP in the baselines**, so the security headers are equivalent.
- **Benchmark:** add `/secure-transfer` and 04 and 05 to `examples/bench` (the page markers are
  in place).
- **Deployment:** PostgreSQL plus `pg` in the images, and new tags, when deployment is in scope.
- **VSA-0001:** manifest transport and hash, multiple contexts, more delta operations,
  `trustDomain` and `dataClass` semantics.

## Risks

- **No frozen criteria:** every comparison until then is provisional.
- **One process only:** sessions and rate-limit buckets are in memory, so measurements with
  several replicas aren't valid without moving them.
- **The CSP is untested in a browser.** The gateway serves only JSON and the runtime doesn't
  exist, so its effect is NOT TESTED.
- **Test topology:** the matrix depends on the local Postgres's connection limit. Recreating the
  database with fewer than about 200 connections brings the intermittent `INTERNAL` back.
- **Reproducibility:** `Aegis/` isn't a git repository, so there's no change history.

## Files

- **New, framework:**
  - `package.json`, `tsconfig.base.json`, `tsconfig.json`, `biome.json`, `docker-compose.yml`,
    `.env.example`, `.gitignore`;
  - `packages/protocol/{package.json,tsconfig.json,src/{index,messages,grammar,validate,version}.ts,test/protocol.test.ts}`;
  - `packages/gateway/{package.json,tsconfig.json,src/{index,gateway,support,view-token}.ts,test/gateway-units.test.ts}`;
  - `specs/VSA-0001-core.md`, `specs/fixtures/{valid,invalid}/*.json`;
  - `scripts/{fixtures.test.mjs,lint-rules.mjs}`;
  - `tests/security/{matrix.test.mjs,hosts/gateway-host.mjs}`;
  - `docs/{criteria.md,adr/ADR-001-repo-layout.md,adr/ADR-002-shared-storage.md,sprints/sprint-1-inventory.md,sprints/sprint-1-report.md}`.
- **New, lab:**
  - `examples/tsconfig.json`;
  - `examples/shared/server/{business.mjs,business.d.mts,rate-limit.mjs,store/{postgres.mjs,memory.mjs,store.d.mts},vsa/transfer-view.mjs}`;
  - `examples/shared/scenario-a/render.mjs`;
  - `examples/shared/app-template/src/{transferClient.ts,views/{SecureTransferView,TransferNotice}.tsx}`;
  - `examples/02-react-astro/src/pages/secure-transfer.astro`;
  - `examples/04-vanilla/{package.json,build.mjs,routes.mjs,src/app.js}`;
  - `examples/05-htmx/{package.json,build.mjs,server/routes.mjs}`.
- **Modified, lab:**
  - `examples/package.json` (workspaces 04 and 05, `pg`);
  - `examples/shared/server/{api.mjs,session.mjs,session.d.mts,server.mjs}`;
  - `examples/shared/app-template/src/{types.ts,format.ts,styles.css,views/TransferView.tsx}`;
  - `examples/01-react-spa/src/App.tsx`;
  - `examples/02-react-astro/{astro.config.ts,src/pages/index.astro,src/pages/transfer.astro}`;
  - `examples/tests/security.test.mjs` (PostgreSQL, `Idempotency-Key`).
- **Untouched:** `examples/.bench-v1/` and the bench results files of the previous sprint.

Stopping here as `CLAUDE.md` requires. Sprint 2 waits for human approval.
