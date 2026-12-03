# Migrating from Aegis to Luxel

The framework was renamed on 2026-12-01 (Sprint 11). This page lists every name that changed, for
an app built on the old name. The internal pilot is the first such app.

Nothing changed except the names. Luxel does **not** accept the old names: there is no compatibility
layer, so an app moves in one step. VSA keeps its name and its version numbers, and the view token's
header `Avt` keeps its name.

## The rule

Every name changed in the same way, with case kept: `AEGIS` → `LUXEL`, `Aegis` → `Luxel`,
`aegis` → `luxel`. Both words have five letters, so no file, header or attribute changed length.
`scripts/rename-to-luxel.mjs <dir>` applies the rule to a copy of an app (it skips
`node_modules`, `.git` and build outputs). The measurement uses it on its copy of the internal pilot.
Read the diff before you commit it: the rule renames every occurrence of the word, your app's own
included.

## Names

| What | Before | After |
|---|---|---|
| Packages | `@aegis/protocol`, `@aegis/runtime`, `@aegis/compiler`, `@aegis/check`, `@aegis/server`, `@aegis/ui`, `@aegis/gateway`, `@aegis/cli`, `@aegis/postgres` | `@luxel/protocol`, `@luxel/runtime`, `@luxel/compiler`, `@luxel/check`, `@luxel/server`, `@luxel/ui`, `@luxel/gateway`, `@luxel/cli`, `@luxel/postgres` (what `scripts/rename-to-luxel.mjs` writes). Second step, 2026-12-03: the npm scope became `@luxel-framework`, so the packages are `@luxel-framework/protocol`, `@luxel-framework/runtime`, `@luxel-framework/compiler`, `@luxel-framework/check`, `@luxel-framework/server`, `@luxel-framework/ui`, `@luxel-framework/gateway`, `@luxel-framework/cli`, `@luxel-framework/postgres` (`scripts/rename-scope.mjs`, in this repository) |
| App generator | `create-aegis` (`npx create-aegis my-app`) | `create-luxel` (`npx create-luxel my-app`) |
| CLI | `aegis build`, `aegis check`, `aegis dev` | `luxel build`, `luxel check`, `luxel dev` |
| Host | `aegis-host` | `luxel-host` |
| Configuration | `aegis.config.ts`, the built `aegis.config.json` | `luxel.config.ts`, `luxel.config.json` |
| Build directory | `.aegis/` | `.luxel/` |
| Environment | `AEGIS_ENV`, `AEGIS_NODES`, `AEGIS_VIEW_KEYS`, `AEGIS_VIEW_TOKEN_TTL_MS`, `AEGIS_TRUST_PROXY`, `AEGIS_STREAM`, `AEGIS_GATEWAY_LOG`, `AEGIS_ACCESS_LOG`, `AEGIS_SERVER_TIMING`, `AEGIS_SHUTDOWN_DELAY_MS`, `AEGIS_SHUTDOWN_GRACE_MS`, `AEGIS_BOOT_PRELOAD`, `AEGIS_CSS`, `AEGIS_ERRORS_REPORT`, `AEGIS_PACKAGES`, `AEGIS_PG_SCHEMA` (and every other `AEGIS_*`) | `LUXEL_ENV`, `LUXEL_NODES`, `LUXEL_VIEW_KEYS`, `LUXEL_VIEW_TOKEN_TTL_MS`, `LUXEL_TRUST_PROXY`, `LUXEL_STREAM`, `LUXEL_GATEWAY_LOG`, `LUXEL_ACCESS_LOG`, `LUXEL_SERVER_TIMING`, `LUXEL_SHUTDOWN_DELAY_MS`, `LUXEL_SHUTDOWN_GRACE_MS`, `LUXEL_BOOT_PRELOAD`, `LUXEL_CSS`, `LUXEL_ERRORS_REPORT`, `LUXEL_PACKAGES`, `LUXEL_PG_SCHEMA` (and every other `LUXEL_*`) |
| Endpoints | `/_aegis/event`, `/_aegis/view/<id>`, `/_aegis/logout`, `/_aegis/m/…`, `/_aegis/r/…`, `/_aegis/a/…`, `/_aegis/dev` | `/_luxel/event`, `/_luxel/view/<id>`, `/_luxel/logout`, `/_luxel/m/…`, `/_luxel/r/…`, `/_luxel/a/…`, `/_luxel/dev` |
| Session cookie | `__Host-aegis…` | `__Host-luxel…` |
| The state answer's CSRF header | `X-Aegis-CSRF` | `X-Luxel-CSRF` |
| Page attributes | `data-aegis-context`, `-view`, `-manifest`, `-manifest-integrity`, `-renderer`, `-profile`, `-gateway`, `-route`, `-timeout-ms`, `-phase`, `-css`, `-poll` | `data-luxel-context`, `-view`, `-manifest`, `-manifest-integrity`, `-renderer`, `-profile`, `-gateway`, `-route`, `-timeout-ms`, `-phase`, `-css`, `-poll` |
| Resume block | `<script type="application/json" id="aegis-resume">` | `id="luxel-resume"` |
| Runtime files and import specifiers | `aegis-core.<hash>.js`, `aegis-collection…`, … ; `aegis:canvas`, `aegis:collection`, … | `luxel-core.<hash>.js`, `luxel-collection…`, … ; `luxel:canvas`, `luxel:collection`, … |
| Static page placeholder token | `aegis-static-page` | `luxel-static-page` |
| Log events | `aegis.request`, `aegis.start`, `aegis.shutdown`, `aegis.logout`, `aegis.failure`, `aegis.page.stream`, … | `luxel.request`, `luxel.start`, `luxel.shutdown`, `luxel.logout`, `luxel.failure`, `luxel.page.stream`, … |
| User-timing marks | `aegis:<context>:<phase>` | `luxel:<context>:<phase>` |
| Diagnostics | `AEGIS-E001` … `AEGIS-E054` | `LUXEL-E001` … `LUXEL-E054` (same numbers, same meaning) |
| PostgreSQL tables (`@luxel-framework/postgres`) | `aegis_session`, `aegis_replay`, `aegis_rate_bucket`, `aegis_login_bucket` | `luxel_session`, `luxel_replay`, `luxel_rate_bucket`, `luxel_login_bucket` |
| Lint marker | `aegis-lint: raf-on-demand` | `luxel-lint: raf-on-demand` |

## What a deployment must know

- **Sessions.** The PostgreSQL store now uses new table names. A deploy of the renamed app starts
  with empty tables, so everyone signs in once. The old tables are not read and not dropped: drop
  them yourself when you no longer need them. A delegated store (the pilot application: FastAPI) is not affected.
- **Cookies.** The cookie's name changed, so the browser's old cookie is ignored. It expires on its
  own.
- **Open pages.** A page loaded before the deploy calls `/_aegis/…`, which no longer exists. Its
  next event fails and the person reloads the page. Deploy outside working hours, or accept one
  reload.
- **Environment.** Rename every `AEGIS_*` variable in the secret store and in the service
  definitions. `luxel-host` does not read the old names: with `LUXEL_ENV=production` and only
  `AEGIS_VIEW_KEYS` set, it refuses to start (missing `LUXEL_VIEW_KEYS`), which is the safe failure.
- **Names your app does not own.** The script renames every occurrence, including names that
  belong to another system: a backend route such as `/aegis-api/v1`, a database, a branch. Keep each
  one with `--keep <literal>` (for example `node scripts/rename-to-luxel.mjs ./frontend --keep
  /aegis-api/v1`), then read the diff before you deploy. The Sprint 11 measurement of the internal pilot
  ran the rename without it the first time: the bindings called `/luxel/v1/…`, the pilot application's backend
  answered 404, and every sign-in failed.
- **Content Security Policy.** The runtime files have new names and hashes. The host writes them
  into each page's CSP, so nothing changes by hand, unless a proxy in front rewrites the CSP.

## Upgrading from VSA 0.8 to 0.9 (reads without an event id)

- An event whose policy has `effect: 'read'` is sent without an event id (ADR-050). Its handler gets
  no `ctx.eventId`; a hand-written adapter's `handleEvent` gets no `event.eventId`.
- The build refuses a read handler that reads `ctx.eventId` (LUXEL-E055). Any other code that reads it
  for a read — a helper, a bindings module — throws `LUXEL-E055: … is a read, and a read has no event
  id` at run time (Sprint 12): the request fails with a logged 500 instead of passing `undefined` on.
- If a read forwards an id to another service, make one: `'eventId' in event ? event.eventId :
  crypto.randomUUID()`. Writes keep their id; it is their idempotency key.

## The pilot application

The pilot application's repository is not changed by this project (read-only). For the pilot application, the move is:

1. In `frontend/`: run the rule over the sources (`scripts/rename-to-luxel.mjs frontend`), then
   rename `vendor/aegis` to `vendor/luxel` (the rule does it in the copy) and refresh the vendored
   packages from a Luxel build.
2. Rename the deployment's `AEGIS_*` variables and any `PILOT_AEGIS_*` variable the app defines.
3. Rebuild and run its smoke E2E.

The measurement of this sprint does exactly steps 1 and 3 on a `git archive` copy of the pilot
(the pilot harness (not published)), never in the pilot application's repository.
