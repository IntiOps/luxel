# Upgrading from 0.2.0-alpha.1 to 0.2.0-beta.1

For application developers and operators. This beta fixes how the PostgreSQL session store sweeps provisional
sessions (B4), makes start-up refusals codes (B1) and refuses stale versions on writes (P4). It uses the npm `beta`
dist-tag. See the [release notes](../release/notes-0.2.0-beta.1.md). 0.2.0-beta.1 is a pre-1.0 release: it may
break apps, and each break is listed under "Do these first".

## Do these first (breaking or refused changes)

1. **P4: declare the lock scope of every view that has a write event.** Without it `luxel build` and `luxel check`
   fail with `LUXEL-E067` and `luxel-host` refuses to start with `LUXEL-S048`.
2. **P4: a custom `EventStore` adds `lockScopes`, `lockScope(tx, scope)`, `discardEffects(tx, work)` and
   `appliedVersion(tx, scope, version?)`**, and opens its writes with `BEGIN ISOLATION LEVEL READ COMMITTED`.
   Without one of the four `luxel-host` refuses to start with `LUXEL-S047`. `createMemoryEventStore()` has them.
3. **P4: scripts and tests that post events send the version they last read or were answered.** Any other is
   `409 STATE_CONFLICT`, and every applied write moves the version; a write without one is `400 VALIDATION`.
4. **P4: give every write of a view a `lock`, or none.** In a view that mixes them, a write that does not raise the
   version triggers `LUXEL-S049` at request time and later writes in that view also fail.
5. **P4: the load of a view with a write without `lock` does not write** (the check runs it READ ONLY; loads using
   `SELECT ... FOR UPDATE/SHARE` are refused too), and `ctx.version` in such a write no longer sets the answer's
   version (the view's load does).

## PostgreSQL schema and rolling upgrades

The PostgreSQL session store adds `pending_purge_at bigint` with `ADD COLUMN IF NOT EXISTS` as part of its
schema step. Give the store's database role permission to apply the schema change. Existing rows stay in place.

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
the runtime reloads the state and the person sends again. Every applied write moves the version; in a view whose
writes have no `lock` the framework does it, so a load that returns plain state needs no change. Reads and replays
of an applied event are unchanged.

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
| `VALIDATION` (400, `none`) | an event | the write carries no valid version |
| `LUXEL-E067` | `luxel build`, `luxel check` | a view with a write event declares no valid `lockScope` |
| `LUXEL-S048` | `luxel-host` start | the same, on what the host loaded (`LockScopeError`) |
| `LUXEL-S047` | `luxel-host` start | the event store lacks one of the four (`EventStoreCapabilityError`) |
| `LUXEL-S049` | request time | a write in a view that mixes writes with and without `lock` does not raise the version |

Known limits: GAPS.md.

## Upgrade steps

1. Pin every `@luxel-framework/*` package your app uses to `0.2.0-beta.1`.
2. If you use PostgreSQL, allow the schema step to run and upgrade the hosts or jobs that sweep sessions as
   described above.
3. Run `luxel build`, your app tests, and `luxel-host luxel.config.json --check` before starting the upgraded host.
4. Update any log matching or alert that relied on the text of start-up failures to use the start-up codes.
5. Apply the P4 steps under "Do these first" (lock scope, custom event store, versions sent by scripts).

For mitigations while running this release, see [Known limitations](production.md#known-limitations).
