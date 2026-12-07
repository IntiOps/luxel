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
| `binding` | An export of the bindings module: `sessionStore`, `rateLimiter`, `loadRateLimiter`, `publicRateLimiter`, `replayGuard`, `revocations`, `identityPrincipal`, `resolveSession`, `startSession`, `views` |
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
- **Provenance** (`LUXEL-S060` to `LUXEL-S063`): run `npx luxel verify` with the same `LUXEL_PROVENANCE_KEYS`. It
  verifies the signature, build files and installed dependencies before importing bindings to check served files.
  The diagnostic names the files that differ at the failed step.
- **Bindings and handlers** (`LUXEL-S030` to `LUXEL-S055`): a module that throws on import can be imported alone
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

Parameters: `binding`; `store` for `sessionStore`. With `LUXEL_NODES` above 1 in production, that export is
missing or not shared. Fix: export a shared one (`@luxel-framework/postgres`).

### LUXEL-S005 (view-keys-invalid)

No parameters. `LUXEL_VIEW_KEYS` is unset, an entry has no `kid:` or an id not allowed, a secret is under 32 bytes,
or an id repeats. Fix: `LUXEL_VIEW_KEYS=kid:base64secret[,…]`, 32 random bytes or more each. No key id is printed:
without `kid:` the secret would look like one.

### LUXEL-S006 (dev-session-file-set)

No parameters. `LUXEL_DEV_SESSION_FILE` belongs to `luxel dev`. Fix: unset it.

## The configuration file

### LUXEL-S010 (config-unreadable)

Parameters: `reason`: `unreadable`, `not-json`. Fix: pass the `luxel.config.json` the build wrote.

### LUXEL-S011 (config-invalid)

No parameters. The configuration breaks a rule of its grammar (an unknown field, a missing or invalid one, a view
id, `logout`, `identity`). The host's `readHostConfig` function reports the specific problem.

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

## Provenance and revocation

### LUXEL-S060 (provenance-signature)

No parameters. The build has no signed provenance, its signature does not verify with `LUXEL_PROVENANCE_KEYS`, or
the provenance is not in its format. Fix: `luxel sign`.

### LUXEL-S061 (provenance-build-files)

Parameters: `count`. Build files changed, missing or added since `luxel sign`.

### LUXEL-S062 (provenance-dependencies)

Parameters: `count`. Installed dependency files differ from the signed list.

### LUXEL-S063 (provenance-served-files)

Parameters: `count`. Files the host would serve differ from the signed hashes.

### LUXEL-S064 (build-revoked)

No parameters. This build's digest is in the revocation list.

## Anything else

### LUXEL-S070 (listen-failed)

Parameters: `reason`: `address-in-use`, `access`, `bad-port`, `other`. Fix: free the port or choose another `PORT`.

### LUXEL-S099 (start-failed)

Parameters: `cause` when the failure carried a framework code; `ref`. A failure no other code describes.

## Raised at request time

### Request-time LUXEL-S049 (version-not-advanced)

In a non-static view that mixes writes with and without `lock`, each write must raise the version returned by the load.
If the version stayed the same or fell after the handler, the framework throws inside the write transaction.
The store rolls back the write and its event ID claim. A load version at or below a previously applied version
is also refused before the handler.
See the [beta.1 upgrade guide](../upgrading-0.2.0-beta.1.md).
