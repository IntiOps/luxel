# Upgrading from 0.2.0-alpha.1 to 0.2.0-beta.1

For application developers and operators. This beta fixes how the PostgreSQL session store sweeps provisional
sessions (B4), makes start-up refusals codes (B1), refuses stale versions on writes (P4), seals sessions until
delivery (B3) and keeps design tokens and themes in the extracted CSS (C9). It uses the npm `beta` dist-tag. See the [release notes](../release/notes-0.2.0-beta.1.md).
0.2.0-beta.1 is a pre-1.0 release: it may break apps, and each break is listed under "Do these first".

## Do these first (breaking or refused changes)

1. **P4: declare the lock scope of every view that has a write event.** Without it `luxel build` and `luxel check`
   fail with `LUXEL-E067` and `luxel-host` refuses to start with `LUXEL-S048`.
2. **P4: a custom `EventStore` adds `lockScopes`, `lockScope(tx, scope)`, `discardEffects(tx, work)` and
   `appliedVersion(tx, scope, version?)`**, and opens its writes with `BEGIN ISOLATION LEVEL READ COMMITTED`.
   Without one of the four `luxel-host` refuses to start with `LUXEL-S047`. `createMemoryEventStore()` has them.
3. **P4: scripts and tests that post events send the version they last read or were answered.** Any other is
   `409 STATE_CONFLICT`. On a non-static view where no write has a `lock`, or where some writes have one and some
   do not, every applied write advances the version. Where every write has a `lock`, the version is the app's
   locked rows' version, so whether a write advances it depends on the application. A write without a valid
   version is `400 VALIDATION`.
4. **P4: check the store's rollback support for non-static views with both kinds of writes.** A store for a
   non-static view that mixes writes with and without `lock` must roll back when the write callback throws and
   declare `rollsBackOnThrow: true`. Otherwise, `luxel-host` refuses to start with `LUXEL-S047`. Forward this
   declaration if you wrap the store and preserve its rollback behavior. If a write in such a view returns
   changes and fails to advance the loaded version, `LUXEL-S049` rolls back the write, frees its event ID, and
   leaves the previous version available to later writes. Before the handler runs, a load version at or below a
   previously applied version is refused (see the
   [start-up code reference](reference/start-up-codes.md#request-time-a measurement container)). For `createMemoryEventStore({ snapshot })` in tests, supply a
   `snapshot` callback that captures the app's mutable state and returns a function that restores it. The store
   captures this state before a write and restores it if the write throws.
5. **P4: the version check runs the view's load READ ONLY with the lab's PostgreSQL store.** A load that writes,
   takes a sequence value, or locks rows with `SELECT ... FOR UPDATE` or `SELECT ... FOR SHARE` fails the write.
   PostgreSQL exempts temporary tables from its READ ONLY check and permits advancing temporary sequences.
   This applies to each write checked against the load, including those on mixed and static views. For those writes,
   the load sets the answer's version and the framework ignores `ctx.version`.

## PostgreSQL schema and rolling upgrades

The PostgreSQL session store adds `pending_purge_at bigint` and `sealed_until bigint` with
`ADD COLUMN IF NOT EXISTS` as part of its schema step. Give the store's database role permission to apply the schema
change. Existing rows stay in place.

On a beta.1 host, `purgeExpired()` uses `pending_purge_at` while the session is provisional and unconfirmed.
The value is the opener's delivery cutoff plus twice its clock margin. The opener itself confirms only before
the original cutoff. An alpha.1 row with an `unused_until` mark falls back to that mark. A provisional row with
neither a purge deadline nor an unused mark falls back to its original cutoff. Ordinary expiration still applies.

During a rolling upgrade, alpha.1 sweepers continue to use the original cutoff even for rows written by beta.1.
An alpha.1 sweep can still remove a provisional row before its opener can confirm it, causing a sign-in refusal.
For the B4 guarantee, upgrade every host or scheduled worker that runs `purgeExpired()` to beta.1. Pause alpha.1
sweep jobs during the rollout and resume the schedule on upgraded hosts. Keep the same
`LUXEL_OPEN_CLOCK_MARGIN_MS` across the fleet and run the sweep on a host whose clock is within that margin of
PostgreSQL's clock. See [Production](production.md).

## B3: sessions are sealed until delivery

With gateway identity and the PostgreSQL session store, `luxel-host` opens every session for a request sealed until
its delivery is decided. A sealed session is returned only to the request that opened it, before its deadline. The
final read of a sealed session writes nothing and is bounded by the delivery cutoff (`LUXEL_OPEN_DELIVERY_MS`). The
gate unseals once, after the final read passed and before the response head, never for a refused request. If the store
cannot unseal, the answer is the generic 503 with no cookie and no session is usable on any node. If the unseal's
answer is lost or late at the cutoff, the response is still sent (availability; the session may stay sealed and ends
at its deadline). One extra store round trip per delivered sign-in (gateway identity + PostgreSQL).

### What changes for operators

Allow the schema step (it adds `sealed_until` and `pending_purge_at`). During a rolling upgrade, alpha.1 hosts sharing
the table do not know the seal: upgrade every host. The pool must destroy a connection released with an error
(node-postgres does; use it). A refusal by the last credential check after a successful unseal relies on the bounded
abandon. Stores without `unseal` and alpha.1 hosts do not seal.

### What changes for custom SessionStore authors

A custom `SessionStore` may implement the optional `unseal(id, { timeoutMs })` method. Stores without it (such as the
memory store and `luxel dev`) do not seal. The framework passes `OpenOptions.sealed` when opening, `GatewayOptions.unsealSession`
at the gateway level, and the identity option `sealOpens` (luxel-host sets them from the same store).

## Start-up refusals are codes

A failed start (`luxel-host`, `luxel-host --check`, `startHost`, `luxel dev`) now prints a stable code such as
`LUXEL-S011 (config-invalid)` with parameters from closed sets and a pointer to the
[start-up codes](reference/start-up-codes.md). It no longer prints the diagnostic's text, a configured value or a file
path. If a script or alert matched the old start-up text, match the code instead (`HostStartError.code` in code). Run
`luxel check` or `luxel verify` for the detail; `luxel verify` now checks the signature, files and dependencies before it
imports a build's bindings.

## P4: every write is compared with the current version under an explicit lock scope (ADR-068)

From this release every write (an event without `effect: 'read'`) is compared with the current version in its
transaction, before its handler, under the lock scope its view declares: with `lock`, the locked resources' version;
without it, the view's own load. Any other version is `STATE_CONFLICT` (409, recovery `refresh`): nothing changes,
the runtime reloads the state and the person sends again. On a non-static view where no write has a `lock`, or where
some writes have one and some do not, every applied write advances the version. Where every write has a `lock`, the
version is the app's locked rows' version, so whether a write advances it depends on the application.
If none of that view's writes has a `lock`, the framework moves the version and a load that returns plain state
needs no change. A write that would advance a view's version past `Number.MAX_SAFE_INTEGER` is refused with
`VALIDATION` (400), and loads keep working. Reads and replays of an applied event are unchanged.

### How an app declares its lock scope

Add `lockScope` to every view that has a write event, next to `load` and `events` (`lockScope: 'user'` in
`server/contract.ts`, or `s.define({ lockScope: 'user', … })` in a screen; the create-luxel template has it):
`'user'` when the view shows the signed-in user's own state, `'view'` when its users share it (every write of the
view then runs one after another). When unsure, `'view'`: it serializes more, never less.

A view with only reads needs none. An event's own `lock` keeps working, inside the scope. A static view is held as
`'view'` whatever it declares; its writes at the page version are all applied in turn. A static form whose
event changes nothing (a sign-in) declares `effect: 'read'`, as the template's does.

### A custom event store

[The server guide](server.md), "The EventStore contract": the four members of step 2 and the isolation rule.

### Codes

| Code | Where | Meaning |
|---|---|---|
| `STATE_CONFLICT` (409, `refresh`) | an event | the write's version is not the current one |
| `VALIDATION` (400, `none`) | an event | the write carries no valid version, or the framework would have to advance the view's version past `Number.MAX_SAFE_INTEGER` |
| `LUXEL-E067` | `luxel build`, `luxel check` | a view with a write event declares no valid `lockScope` |
| `LUXEL-S048` | `luxel-host` start | the same, on what the host loaded (`LockScopeError`) |
| `LUXEL-S047` | `luxel-host` start | the event store lacks a lock-scope capability or the store for a non-static view that mixes writes with and without `lock` does not declare `rollsBackOnThrow: true` (`EventStoreCapabilityError`) |
| `LUXEL-S049` | request time | a write in a non-static view that mixes writes with and without `lock` rolls back if the handler leaves the loaded version unchanged or lower |

Known limits: GAPS.md.

## C9: design tokens and themes (no action needed)

The CSS extractor keeps the custom properties (design tokens) a page reads: it keeps the selectors the page can use,
follows their `var()` references across all the page's stylesheets, and keeps `@media (prefers-color-scheme)`,
`@supports` and `@layer` overrides, `light-dark()` and `color-scheme`. No action is needed. A stylesheet with more
than 64 nested group rules is refused at build with `LUXEL-E000` (syntax). See
[Theming a view](../perf/theming.md).

## C10: View Transitions (opt-in), and the exposure check reads escapes

`transitions: true` in `luxel.config.ts` and `transitionName` on a `View`, `Stack` or `Row` compile CSS-only
cross-document View Transitions ([Views](views.md#view-transitions-opt-in)). Nothing changes for an app that does
not set the flag. No pending feedback is compiled, and browser acceptance is NOT TESTED (GAPS.md).

The exposure check of `luxel build` (`LUXEL-E027`) and of `luxel check` now reads each public output as written
and with the escapes of its format decoded (CSS escapes, character references, JSON escapes, percent-encoding).
The build also judges every state path of the contract, as `luxel check` already did, not only the paths a zone
binds. Action needed only if a build that passed now fails with `LUXEL-E027`: a public output holds a server state
path, a server-only name or a secret spelled with escapes (the message ends in "written with …"; for example
`content:"account\2e balance"` in a stylesheet), or repeats a state path that no zone binds. Rename the text.

## Upgrade steps

1. Pin every `@luxel-framework/*` package your app uses to `0.2.0-beta.1`.
2. If you use PostgreSQL, allow the schema step to run (it adds `sealed_until` and `pending_purge_at`) and upgrade
   the hosts or jobs that sweep sessions as described above.
3. Run `luxel build`, your app tests, and `luxel-host luxel.config.json --check` before starting the upgraded host.
4. Update any log matching or alert that relied on the text of start-up failures to use the start-up codes.
5. Apply the P4 steps under "Do these first" (lock scope, custom event store, versions sent by scripts).
6. If you use gateway identity with the PostgreSQL session store, upgrade every host (alpha.1 hosts do not know the
   seal); a custom `SessionStore` may implement `unseal` to participate in sealing.

For mitigations while running this release, see [Known limitations](production.md#known-limitations).
