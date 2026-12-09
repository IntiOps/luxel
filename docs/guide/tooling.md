# Tooling

Luxel has four command-line tools: `luxel` (build, check, test, dev, and the build provenance commands keygen,
sign, verify and revoke), `luxel-host` (the server),
`create-luxel` (new apps), and the repository script `npm run pack:local`.

All of them exit with 0 on success, 1 on errors, and 2 on a usage error.

## luxel build

```sh
luxel build [--json] [--root <dir>]
```

Compiles the project described by `luxel.config.ts` (in `--root`, default the current directory). For
each view in `src/views/*.view.tsx` it writes the template, the slot map and the manifest, and it
writes the server-only outputs: the event contract, the generated handler types (`.luxel/server.ts`)
and the bundled handlers (`.luxel/events.mjs`). Outputs go to `outDir`.

Diagnostics are printed as text:

```text
src/views/e001-onclick.view.tsx:8:7 - error LUXEL-E001 (no-function-handler): "onClick" on <Action> is a function. …

  8 |       <Action id="pay" event="transfer.submit" onClick={pay}>Pagar</Action>
    |       ^
  suggestion: Logic runs on the server: use <Action event="..."> and handle the event with defineEvent. …
```

With `--json`, for tools and AI agents:

```json
{ "ok": false, "errors": 1, "warnings": 0, "diagnostics": [ { "code": "LUXEL-E001", "severity": "error",
  "file": "src/views/e001-onclick.view.tsx", "line": 8, "column": 7, "rule": "no-function-handler",
  "message": "…", "suggestion": "…" } ], "outputs": {} }
```

`file` is relative to the project, `line` and `column` are 1-based, and codes are stable: a code is never
renumbered or reused. The full list is in the
[diagnostic catalog](../../packages/compiler/DIAGNOSTICS.md).

## luxel check

```sh
luxel check [--json] [--root <dir>] [--out <dir>] [--surface <file.json>]
```

Runs the policies of `luxel.config.ts` (`policies`) over the **built** output: the JavaScript budget,
ASEF = 0, collection and page limits, payload size, allowed events and components, exposure of secrets
and server names, and the data class of public views. It finds the build where `luxel.config.json` is
(the project or `dist/`), or in `--out`. Run `luxel build` first.

- Text output lists each policy with its verdict and a final `luxel check: ok` or `failed`.
- `--json` prints `{ ok, diagnostics, policies, pages }`.
- `--surface <file.json>` also checks a dynamic surface (UI proposed at run time) before projection.

Policies that need a measurement (`initialTransferKiB`, `scalability`) are reported as NOT VERIFIABLE
STATICALLY (`LUXEL-W002`), with a static lower bound where one exists.

The same checks are a library: `checkProject` and `checkSurface` from `@luxel-framework/check`.

The template's `npm run build` is `luxel build && luxel check`.

## luxel test (preview)

```sh
luxel test [files…] [--mutate-bindings [--jobs <n>] [--mutant-timeout <ms>]] [--json] [--root <dir>]
```

Runs the app's screen tests (`tests/**/*.test.mjs`) against the **built** app, without a browser: the
real host on loopback, the runtime's own core, and a page model in place of the DOM. It does not
compile; it refuses a missing build and a build older than a source file. `--mutate-bindings` removes
each bound zone of each compiled view in turn (from the served page and the manifest the page is built
from; nothing is rebuilt) and reports the zones no test would miss, and the zones whose run could not
be evaluated. The runs are one at a time unless `--jobs` says otherwise, and the unchanged suite has to
pass before and after them. It does not run with `LUXEL_ENV=production`. See [Testing screens](testing-screens.md); this
command is Sprint 12.3 work and not frozen.

## Build provenance: keygen, sign, verify, revoke

```sh
luxel keygen [--kid <id>]
luxel sign [--prepare] [--out <dir>]
luxel verify [--out <dir>]
luxel revoke <digest> [--out <dir>]
```

All of them also take `--root <dir>` (the project, default the current directory). `--out` is the build's
directory: where `luxel.config.json` is (the project or `dist/`) when it is left out. See
[Production](production.md#build-and-verify) for the full flow.

- `luxel keygen` prints a new ed25519 key pair as two `NAME=value` lines (with comment lines): `LUXEL_SIGNING_KEY=<kid>:<seed>` (keep it in a
  secret store, never in the repository) and `LUXEL_PROVENANCE_KEYS=<kid>:<public key>` (give it to every host).
  `--kid` names the key: 1 to 16 characters of `A-Z`, `a-z`, `0-9`, `_` and `-` (default `k1`).
- `luxel sign --prepare` runs app code with `LUXEL_SIGNING_KEY` unset and writes unsigned `.luxel/provenance.json`.
- `luxel sign` rechecks the prepared build and signs the assembled standalone app tree with
  `LUXEL_SIGNING_KEY`. It writes the provenance and its signature and prints the build digest.
- `luxel verify` checks the tree and signature with `LUXEL_PROVENANCE_KEYS` without running app code.
  It exits 1 and lists the problems if verification fails.
- `luxel revoke <digest>` adds a build digest (64 hex characters, printed by `luxel sign`) to the revocation list
  that your bindings export as `revocations`. Without one, it fails: with one node, set `LUXEL_REVOKED_BUILDS` on
  the host and restart it.

## luxel dev

```sh
luxel dev [--port <n>] [--host <address>] [--root <dir>]
```

Builds, serves on http://localhost:4321 (or `--port`, or `PORT`), rebuilds on save and reloads the page. It listens on
the loopback address unless `--host` gives another one.

- **Recompiles only what changed.** A view whose inputs, config and contract are unchanged is reused.
  The handlers are bundled again only when their directory changed.
- **Reloads the page** on save of a view, a handler or a CSS file, through one dev-only script that
  listens for a reload signal. There is no hot module replacement.
- **A view or CSS change** reloads the host in place: in-memory sessions survive, you stay signed in.
- **A screen file** (`src/screens/*.screen.tsx`) holds its handlers, so saving one is a server change
  whenever the server bundle comes out different (it does for a change to the view as well).
- **A server change** (bindings, handlers, contract, config) starts a new host process, the only way
  Node loads new code. With the memory session store you stay signed in: under `luxel dev` its sessions
  are also kept in files ([below](#the-development-session-files)). Other in-memory data of your app (the template's contacts) is lost.
- **A failed build is shown on the page**: every diagnostic, HTML-escaped, under its own CSP, until the
  next good build. It is printed in the terminal too.
- Without `LUXEL_VIEW_KEYS`, it uses an ephemeral key for the session (and says so).
- **It refuses to start with `LUXEL_ENV=production`**: it generates a key, injects a script and shows
  source code, none of which belongs in production. Use `luxel build` and `luxel-host` there.

### The development session files

Under `luxel dev`, and only there, the memory session store also keeps each session in a file under
`node_modules/.cache/luxel/dev-sessions-<project>/`, and a new host process starts from those files.
A file is named by a hash of the session id and holds the user, the roles and the two times: never
the id, never the CSRF token. It is written once, when the session is opened (mode 0600), and removed
when the session is signed out, revoked or expires; every operation of the store looks at the
directory first, so a sign-out holds across the old host process and the new one for every request
that starts after it. One limit: a request already being answered when another host signs the
session out may still be answered once. The same holds for a sign-in that one host had started
before another host revoked the user's sessions: it completes, as a session opened after the
revocation. The files
are trusted like your source code: whoever can write there can sign in to your development server as
any user. Do not copy them to another machine and do not commit them. Deleting the directory signs
everyone out. The
store's limits (`maxSessions`) are counted by each host process: while `luxel dev` replaces one host
with another, the two together can briefly hold more sessions than the limit.

`luxel-host` never reads or writes these files: with `LUXEL_DEV_SESSION_FILE` set it does not start,
and outside `LUXEL_ENV=development` the memory store refuses to be created with it. An app
with several memory session stores names them (`createMemorySessionStore({ name: 'admin' })`): each
keeps its own files, and under `luxel dev` a second store without a name is refused. An app with its
own session store (PostgreSQL) is not affected.

Under the hood, `luxel dev` runs the real `luxel-host` in a child process, behind a small proxy that adds
the reload script (and its hash to the page's CSP).

## luxel-host

```sh
luxel-host <config.json> [--check]
```

The server. It reads the build's `luxel.config.json`, loads your bindings and handlers, and serves the
views, the runtime modules and the two gateway routes.

- `--check` validates the config, manifests, assets and runtime, renders every boot page, then exits
  without serving. Production mode and an explicitly supplied provenance key enable the same
  bootstrap checks as a serving start.
- Without `--check`, it listens on `PORT` (default 8080) and needs `LUXEL_VIEW_KEYS`.
- SIGTERM and SIGINT stop it gracefully.

Routes it serves:

| Route | What |
|---|---|
| `GET /<variant>/<view>` | A filled page (or the static page of a static view); a redirect to the view's `path` when it declares one |
| `GET <path>` | The page of the view that declares that `path` ([Routes](concepts.md#routes)) |
| `GET /` | The view whose `path` is `/`, or a redirect to `home` from `luxel.config.ts` |
| any other page address | `404`: pages are answered from the route table only |
| `GET /_luxel/view/<view>` | The view's state for the session (`no-store`); a form token for a static view |
| `POST /_luxel/event` | The single endpoint for business events |
| `POST /_luxel/logout` | Ends the session and clears the cookie: 204 to a script (CSRF header), 303 to the form of `<Logout>` |
| `GET /healthz` | JSON health check with `status` and, in gateway-jwt mode, `jwks`. HTTP 503 while draining or when the clock check keeps the node out of rotation, HTTP 200 otherwise. |

Environment variables are listed in [Production](production.md#environment-variables). Since 0.2.0-beta.1 a start failure prints a
stable code and a few parameters (for example `LUXEL-S011 (config-invalid)`), never a diagnostic's text, a
configured value or a file path: see [Start-up codes](reference/start-up-codes.md).

## npm run pack:local

In the Luxel repository:

```sh
npm run build
npm run pack:local [-- --out <dir>]
```

Packs every framework package, and `create-luxel`, into tarballs in `.packs/` (or `--out`), without
publishing anything. Each package's `file:` dependencies on its siblings are rewritten to their exact
version. Run `npm run build` first: the tarballs carry the built `dist/`. (`npm run build` also builds
the lab in `examples/`; `npx tsc -b && npm run bundle -w @luxel-framework/runtime` builds only the framework.)

Use it to install a build of your own checkout. The published packages are on npm (see [Getting started](getting-started.md)).

## create-luxel

```sh
npm create luxel@beta <directory> [--name <package name>]
node <path-to-luxel>/packages/create-luxel/bin.mjs <directory> --packages <dir> [--name <package name>]
npx --yes --package=<path-to-luxel>/.packs/create-luxel-<version>.tgz create-luxel <directory> --packages <dir> [--name <package name>]
```

Without `--packages`, the `@luxel-framework` packages come from the npm registry, at exactly the version of
`create-luxel`. With it, they come from local tarballs and nothing of `@luxel-framework` is downloaded.

| Option | Meaning |
|---|---|
| `<directory>` | Where to create the app; it must not exist or must be empty |
| `--packages <dir>` | The directory with the tarballs of `npm run pack:local` (or the `LUXEL_PACKAGES` environment variable). Optional: without it the packages come from the npm registry |
| `--name <name>` | The package name (default: from the directory name) |

It copies the template, writes `package.json` with `file:` dependencies on the tarballs of `@luxel-framework/check`,
`cli`, `compiler`, `gateway`, `protocol`, `runtime`, `server` and `ui`, and `overrides` so every
`@luxel-framework/*` package resolves to the same tarball. `@luxel-framework/postgres` is not added; install it from its
tarball when you need it ([Sessions](sessions.md#postgresql-several-nodes-or-restarts-that-keep-sessions)).

The generated app's scripts:

| Script | What it does |
|---|---|
| `npm run dev` | `luxel dev` for local development |
| `npm run build` | `luxel build && luxel check && luxel sign --prepare` (no signing key) |
| `npm start` | Launches the signed build. Use the direct Node command in production. |
| `npm run test:e2e` | Playwright, against `luxel-host` on the build with a fresh key (port `E2E_PORT`, default 4410) |
| `npm run typecheck` | `tsc -p tsconfig.json` |

Set `LUXEL_HOSTS`, `LUXEL_PROVENANCE_KEYS` and `LUXEL_VIEW_KEYS` on the production host before
running `npm start`. See [Production](production.md) for key setup and deployment.
