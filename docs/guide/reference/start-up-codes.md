# Start-up codes

When luxel-host cannot run your app safely it does not start. Since 0.2.0-beta.1 it prints a stable code, the
code's fixed name, a few parameters and a pointer to this page, and nothing else:

```text
luxel-host: not starting: LUXEL-S002 (env-required-in-production) var=LUXEL_HOSTS; see docs/guide/reference/start-up-codes.md
```

`luxel-host --check` and `luxel dev` print the same; several problems are separated by `;`. `startHost` rejects
with a `HostStartError` carrying that `code`, `params` and message, whatever failed below it.

## Why there is no message

A diagnostic can quote a value of the environment, of the configuration or of a build file (a key, a URL, a path,
a view or surface id), and deployment logs keep it. So a start-up refusal prints only words of closed sets the
framework knows, and counts. A value outside its set is omitted, whatever it looks like:

| Parameter | Value |
|---|---|
| `var` | One of luxel-host's environment variables (`LUXEL_ENV`, `LUXEL_HOSTS`, …) |
| `binding` | An export of the bindings module: `sessionStore`, `rateLimiter`, `loadRateLimiter`, `publicRateLimiter`, `anonymousRateLimiter`, `sessionStartLimiter`, `surfaceStore`, `replayGuard`, `revocations`, `containment`, `eventStore`, `identityPrincipal`, `resolveSession`, `startSession`, `views` |
| `module` | A framework runtime module: `core`, `collection`, `forms`, `numeric`, `canvas`, `bridge`, `dynamic`, `poll`, `styles` (any other key of a runtime manifest is omitted) |
| `store` | A session store's kind: `memory`, `postgres`, `delegated`, `bindings`, or `custom` for any other |
| `operation` | `resolveLocked` |
| `reason` | One of the fixed words listed under the code |
| `source` | Where streaming is asked for under gateway identity: `app`, `view`, `env` (`LUXEL_STREAM=1`), or several joined by `-` (`app-env`) |
| `kind` | A route problem: `shape`, `parameter`, `path`, `reserved`, `collision`, `unknown-view`, `variants`, `home` |
| `cause` | A framework code: one the failure carried (`LUXEL-E029`, …) or the `luxel check` code of a route problem (`LUXEL-E024`, `LUXEL-E064`, `LUXEL-E065`) |
| `count` | How many problems of that kind were found |
| `ref` | A random reference (`e-` and 16 hex characters) |

No view, variant or surface id, file name, path, field name or value is printed.

## Finding the details

- **Configuration and build** (`LUXEL-S010` to `LUXEL-S022`): run `npx luxel check` in the build directory for
  build diagnostics. For configuration grammar errors, see `LUXEL-S011` below. Unless a fix is given below,
  rebuild with `luxel build`.
- **Overlapping Canvas activation areas** (`LUXEL-E077`). Build and check refuse a layout for the experimental
  Canvas renderer in a view with a `target: 'subject'` write if two activation areas overlap. Move or resize the action slots or
  collection grids so all action slots and every action collection cell up to `maxItems` are disjoint.
- **Provenance** (`LUXEL-S060` to `LUXEL-S063`): run `npx luxel verify` with the same `LUXEL_PROVENANCE_KEYS`. It
  verifies the signature, build files and installed dependencies before importing bindings to check served files.
  The diagnostic names the files that differ at the failed step.
- **Bindings and handlers** (`LUXEL-S030` to `LUXEL-S057`): a module that throws on import can be imported alone
  (`node -e "import('./server/bindings.mjs')"`); `luxel build` checks the handlers against the compiled contract.

## The environment

### LUXEL-S001 (env-invalid)

Parameters: `var`. The variable's value breaks its rule; see [Production](../production.md) for each variable.

### LUXEL-S002 (env-required-in-production)

Parameters: `var` (`LUXEL_VIEW_KEYS`, `LUXEL_HOSTS` or `LUXEL_PROVENANCE_KEYS`). Required with
`LUXEL_ENV=production`. Fix: set it (keys from your secret store).

### LUXEL-S003 (env-not-for-production)

Parameters: `var` (`LUXEL_STREAM` or `LUXEL_SERVER_TIMING`). A measurement switch is set in production. Fix: unset
it; early send is configured per view (`views.<id>.stream`).

### LUXEL-S004 (nodes-need-shared-binding)

Parameters `binding` and, for `sessionStore`, `store`. With `LUXEL_NODES` above 1 in production, the named
binding must declare `shared: true` and use the same backend on every node.

| Binding | When required |
|---|---|
| `sessionStore`, `rateLimiter`, `revocations` | Always |
| `loadRateLimiter`, `containment` | When bound |
| `replayGuard` | With static views |
| `publicRateLimiter` | With static views or public sign-in views that name an `identity` |
| `anonymousRateLimiter`, `sessionStartLimiter` | With public non-static views or public dynamic surfaces, or when the binding is supplied |
| `surfaceStore` | With dynamic surfaces or when bound |
| `eventStore` | When bound |

`@luxel-framework/postgres` supplies shared session, rate-limiter, replay and revocation implementations.
Provide a shared backend for your [event store](../server.md#the-eventstore-contract) and surface store.
Hand-written adapters that supply no `eventStore` own their persistence.

### LUXEL-S005 (view-keys-invalid)

No parameters. `LUXEL_VIEW_KEYS` is unset, an entry has no `kid:` or an id not allowed, a secret is under 32 bytes,
or an id repeats. Fix: `LUXEL_VIEW_KEYS=kid:base64secret[,…]`, 32 random bytes or more each. No key id is printed:
without `kid:` the secret would look like one.

### LUXEL-S006 (dev-session-file-set)

No parameters. `LUXEL_DEV_SESSION_FILE` belongs to `luxel dev`. Fix: unset it.

### LUXEL-S007 (signing-key-in-host-env)

No parameters. Unset `LUXEL_SIGNING_KEY` before starting luxel-host. Give the signing key only to
the isolated signing step described in [Production](../production.md#build-and-verify).

## The configuration file

### LUXEL-S010 (config-unreadable)

Parameters: `reason`: `unreadable`, `not-json`. Fix: pass the `luxel.config.json` the build wrote.

### LUXEL-S011 (config-invalid)

No parameters. The configuration breaks a rule of its grammar (an unknown field, a missing or invalid one, a view
id, `logout`, `identity`). For `identity.mode` set to `gateway-jwt`, `jwksMinRefreshSeconds` must be less than or equal
to `jwksCacheSeconds`. The host's `readHostConfig` function reports the specific problem.

### LUXEL-S018 (routes-invalid)

Parameters: `cause` (the `luxel check` code of the first problem), `kind`, `count`. The route table has a problem;
`npx luxel check` reports the same problem with the same code.

## The support matrix

### LUXEL-M001 (streamed-pages-need-stage-S1-B)

Parameters: `source`. `identity.mode "gateway-jwt"` with streamed pages; see the [support matrix](../support-matrix.md).

### LUXEL-M002 (session-backend-needs-stage-S1-C)

Parameters: `store`. Under `identity.mode "gateway-jwt"`, a session store no bundled factory made; see the
[support matrix](../support-matrix.md).

## The build's files

### LUXEL-S020 (runtime-invalid)

No parameters. The runtime manifest has no module `core` or no layout. Fix: rebuild `@luxel-framework/runtime`.

### LUXEL-S021 (runtime-module-changed)

Parameters: `module`, only when the changed module is one of the framework's. A runtime module file does not match
the integrity of its manifest. Fix: reinstall or rebuild `@luxel-framework/runtime`.

### LUXEL-S022 (build-invalid)

No parameters. A file of the build cannot be read or is not what the build writes (an asset, a manifest, a page, a
slot template or map, a link, a renderer or capability the runtime does not provide). `npx luxel check` names it.

## The bindings, handlers and views

### LUXEL-S030 (bindings-invalid)

With `binding=views`, the bindings' `views` export must be an iterable array of view adapters. Omit the export
when the bindings supply no adapters. Without parameters, the bindings or events module failed to load, or the
handlers do not fit the compiled contract.

### LUXEL-S034 (view-undeclared)

No parameters. The bindings expose a view the configuration does not declare.

### LUXEL-S035 (view-public-mismatch)

No parameters. The configuration and an adapter disagree on whether a view is public.

### LUXEL-S036 (variant-template-missing)

No parameters. A slots variant serves a view that has no compiled slot template. Fix: rebuild.

### LUXEL-S037 (surface-binding-missing)

No parameters. A surface of the configuration has no `surfaces.<id>` export in the bindings.

### LUXEL-S038 (surface-contract-missing)

No parameters. A surface's contract view has no `defineEvent`/`defineLoad` handlers.

### LUXEL-S039 (session-resolver-missing)

No parameters. The bindings export neither `resolveSession` nor `sessionStore`.

### LUXEL-S040 (logout-needs-session-store)

No parameters. The app has a `<Logout>` (configuration `logout`) and the bindings no `sessionStore`.

### LUXEL-S041 (static-view-not-public)

No parameters. A static view must be public.

### LUXEL-S042 (static-view-no-adapter)

No parameters. A static view has no adapter in the bindings.

### LUXEL-S043 (static-page-failed)

No parameters. A static view's load, filled once at start, threw or returned a state that is invalid or over its
declared bounds.

### LUXEL-S047 (event-store-no-lock-scope)

No parameters. The event store lacks a capability required by a view's writes. Use a bundled store or implement
`lockScope(tx, scope)`, list the required scope in `lockScopes`, and implement `discardEffects(tx, work)` and
`appliedVersion(tx, scope, version?)`. A store for a non-static view that mixes writes with and without `lock`
must also guarantee rollback when its write callback throws and declare `rollsBackOnThrow: true`. See the
[EventStore contract](../server.md#the-eventstore-contract).

### LUXEL-S048 (write-without-lock-scope)

No parameters. A view with a write event has no valid `lockScope`. Declare `lockScope: 'user'` for each user's own
state or `lockScope: 'view'` for shared state in the view's contract or screen, then rebuild with `luxel build`.

## Gateway identity

### LUXEL-S050 (identity-event-store-no-before-commit)

No parameters. `bindings.eventStore` must declare `callsBeforeCommit: true` and call `options.beforeCommit(tx)` as
its last statement before COMMIT (ADR-067).

### LUXEL-S051 (identity-needs-binding)

Parameters: `binding` (`sessionStore` or `identityPrincipal`). Required under `identity.mode "gateway-jwt"`.

### LUXEL-S052 (identity-forbidden-binding)

Parameters: `binding` (`resolveSession` or `startSession`). The host resolves every session from the verified token.

### LUXEL-S053 (identity-adapter-unchecked)

Parameters: `count`. Hand-written view adapters must declare `checksSessionInTransaction: true` and ask
`event.sessionLive()` inside the transaction that commits the event.

### LUXEL-S054 (identity-store-operation-missing)

Parameters: `operation`, `store`. `bindings.sessionsInEventTransaction` with a session store that cannot read a
session inside the event's transaction.

### LUXEL-S055 (identity-setup-failed)

No parameters. The session store cannot serve this mode (no revocation counter, abandon or confirm).

### LUXEL-S057 (identity-event-store-no-rollback)

No parameters. In production under `identity.mode "gateway-jwt"`, `bindings.eventStore` must declare
`rollsBackOnThrow: true` and roll back the handler's writes and the event ID claim when `work` or
`options.beforeCommit(tx)` throws: the last session check before COMMIT can fail after the handler wrote. Bind a
transactional store (PostgreSQL); `createMemoryEventStore()` declares it only with a `snapshot` function.

## Dynamic surfaces

### LUXEL-S056 (surface-contract-sign-in)

No parameters. A dynamic surface names a static view, a view with `identity`, or a view with an
event handler that can sign in or whose sign-in behavior cannot be determined.
Set `surfaces.<id>.contract` to a non-static view without `identity` whose handlers return known
non-sign-in results. For indirect calls, use inline handlers with explicit context calls, then rebuild.
`luxel check` reports the same configuration error as `LUXEL-E068`.

## Provenance and revocation

### LUXEL-S060 (provenance-signature)

No parameters. The build has no signed provenance, its signature does not verify with `LUXEL_PROVENANCE_KEYS`, or
the manifest uses an unsupported provenance format. Prepare and sign the build again as described in [Production](../production.md#build-and-verify).

### LUXEL-S061 (provenance-build-files)

Reports `count` for changed, missing or added app entries outside installed dependencies. A tree or
resolution rule failure reports one of the following `reason` values.

| Reason | Meaning |
| --- | --- |
| `ancestor` | An ancestor of the real app directory has `package.json` or a `node_modules` directory. |
| `entry-type` | The tree could not be read, or contains an unsupported entry such as a socket, FIFO or device. |
| `git` | A `.git` file or directory is present anywhere in the app tree. Deploy an assembled release without Git metadata. The bootstrap enforces this on every deployed start, including `off (forced)`. |
| `symlink` | A symlink does not resolve safely inside the app, or reaches a signature path. |
| `filename` | A file name or link target does not round trip through UTF-8. |
| `pnp` | The app contains Yarn Plug'n'Play loader files. |
| `writable-tree` | The service can write to an app entry or directory. |
| `writable-resolution-path` | The service can write to an app ancestor or `HOME`. |
| `global-resolution` | `NODE_PATH` or a global Node resolution directory is in use. |


### LUXEL-S062 (provenance-dependencies)

Parameters: `count`. An installed entry changed, is missing, or was added. Each `node_modules` tree is compared by path, including nested installs and caches.

### LUXEL-S063 (provenance-served-files)

Parameters: `count`. Files the host would serve differ from the signed hashes.

### LUXEL-S064 (build-revoked)

No parameters. This build's digest is in the revocation list.

### LUXEL-S065 (provenance-start-environment)

Reports a fixed `reason`. Level selection runs before the gateway loads, including for `luxel-host --check`.
The remaining environment checks apply when strict provenance verification runs.

| Reason | Meaning |
| --- | --- |
| `exec-argv` | The Node command line has an unsafe startup option. |
| `node-options` | `NODE_OPTIONS` has an unsafe startup option. |
| `node-environment` | A Node, OpenSSL or dynamic loader environment setting is refused. |
| `npm-node-options` | The environment sets npm's `node-options` configuration. |
| `npmrc` | An npm configuration file sets `node-options` or cannot be read safely. |
| `provenance-level` | `LUXEL_PROVENANCE_LEVEL` is set to a value other than `strict` or `off`, or `off` was selected with `NODE_ENV=production` or `LUXEL_ENV=production` without `LUXEL_PROVENANCE_FORCE_OFF=1`. |
| `sigusr1` | This Node version supports `--disable-sigusr1`; pass it to the direct start command. |

## Anything else

### LUXEL-S066 (containment-writable)

No parameters. With `LUXEL_ENV=production` the bindings export a `containment` list and the role
the host connects with can write it, or the list cannot say whether it can. The containment tables
belong to an operator role: create them with `luxel contain --init` under that role and grant the
host's role `SELECT` on the list and `SELECT, INSERT, UPDATE` on the confirmations table only (the
command prints both statements). Outside production the host starts and logs
`luxel.control.list` with reason `list-writable`.

### LUXEL-S067 (containment-tables-missing-run-luxel-contain-init)

No parameters. The bindings export a `containment` list whose tables do not exist. In any
environment. Fix: create them once, under an operator role (never the host's), with

```sh
DATABASE_URL=<operator> npx luxel contain --init --host-role <host_role>
```

and run the two `GRANT` statements it prints. The host never creates these tables: a host that
owned them could release itself (`LUXEL-S066`). The name of the code is the command, because a
failed start prints the code and its name and nothing else.

### LUXEL-S070 (listen-failed)

Parameters: `reason`: `address-in-use`, `access`, `bad-port`, `other`. Fix: free the port or choose another `PORT`.

### LUXEL-S099 (start-failed)

Parameters: `cause` when the failure carried a framework code; `ref`. A failure no other code describes.

## Raised at request time

### Text replaced: LUXEL-W005 (`text-replaced`)

A factory-built adapter, or the gateway for a composed refusal, replaced a whole text or composed message
with U+FFFD because it contained markup-like text, disallowed controls or exceeded the applicable length
limit. The `luxel.text.replaced` warning carries the code and the request ID when there is a request, one
line per replaced string. Static page loads at startup have no request ID.

### LUXEL-E070 (invalid-option-key) and LUXEL-E071 (invalid-item-key)

A select option key or a collection item key failed the item-key grammar
(`^[a-z0-9][a-z0-9_-]{0,31}$`). A factory-built adapter refuses an invalid key in an event answer before
commit. When rollback is guaranteed, the event answers `500 INTERNAL` with recovery `none`.

### Request-time LUXEL-S049 (version-not-advanced)

In a non-static view that mixes writes with and without `lock`, each write must raise the version returned by the load.
If the version stayed the same or fell after the handler, the framework throws inside the write transaction.
The store rolls back the write and its event ID claim. A load version at or below a previously applied version
is also refused before the handler.
See the [beta.1 upgrade guide](../upgrading-0.2.0-beta.1.md).
