# ADR-068 — Every write is compared with the current version under an explicit lock scope (stale stateVersion refused)

- Status: **PROPOSED** (0.2.0-beta.1 gate item PENTEST-1 P4). Decisions 9 to 14 are the owner's decision (c)
  (2026-12-05 21:55) and replace 3, 4, 6 and 8 (git history); 16 to 18 fix the first blind review of (c), 19 to 21
  the second, 22 to 26 the fourth.
- Packages: `@luxel-framework/server`, `compiler` and `check` (`lockScope`, rule `LUXEL-E067`), the create-luxel
  template, and the lab: its contract and its PostgreSQL store for Luxel handlers
  (`examples/shared/server/vsa/event-store.mjs`, which only 03-luxel loads; recorded here as the laboratory rules ask).
- No runtime module, protocol, wire or manifest change: `STATE_CONFLICT` with recovery `refresh` already exists (VSA
  0.9 §7, M-RW-2), and the runtime already reloads the view's state when it gets one.

## Context

The owner's frontend pentest on a development deployment: "Luxel accepts an old stateVersion. Harmless for reads; for
write events it must be rejected (optimistic concurrency, coded error, no state change)." VSA 0.9 M-RW-2 asks that a
write compare "the version the person saw with the current version under lock, in the same transaction"; the reference
implementation did so only for a write that declared `lock`. Any other accepted any version (the template's `add` and
`remove`, the lab's `guideSubmit`).

## Decision

1. **Which events.** A write is an event whose policy does not declare `effect: 'read'`, as before.
2. **With `lock`**: unchanged (`compare: 'equal'` or `'not-newer'`).
5. **The version after a write compared with the view's load**: that load's, read again in the same transaction
   after the handler (decision 25; the load C14 made for an insert is reused).
7. **Idempotency**: unchanged. A replay of an applied event runs no work and gets its stored answer.

### The owner's decision (c): an explicit lock scope

The first design (one implied lock per view and user) failed its blind review: two users writing one shared row at
version 5 took different locks and both passed. The owner chose "the most secure architecture": every write is
checked under an EXPLICIT lock scope; without a scope or a version it is refused, fail closed, with a clear code.

9. **Every write is checked**, in its transaction, after the scope lock and before the handler: with `lock`, against
   the locked resources' version; without it, against the view's own load, any other version being `STATE_CONFLICT`
   (409, recovery `refresh`, the current version in `v`; stored under the event id). No exemption: a static view is
   compared too, and so is a session the view's load policy excludes. Reads are unchanged.
10. **The scope is declared per view, in the contract**: `lockScope: 'view' | 'user'` (in a screen,
    `s.define({ lockScope })`): what the view's stateVersion represents, the signed-in user's (or the anonymous
    session's) own state, or state its users share. Required for every view with a write event; no default. An
    event's own `lock` runs **inside** the scope.
11. **Atomicity.** The store lists the scopes it can hold (`EventStore.lockScopes`), and the framework calls
    `store.lockScope(tx, key)` in the write's transaction: `{ kind: 'view', viewId }` or
    `{ kind: 'user', viewId, userId }` (`viewId` is the contract view: a translated view or a surface shares its
    lock). A static view's state and version are everyone's (ADR-046): its key is the view's, whatever kind it
    declares. The lab store takes a transaction advisory lock; `createMemoryEventStore` runs one write at a time.
12. **A missing or invalid version** (not a non-negative safe integer) is `VALIDATION` (400) before anything is
    claimed or run, in the adapter as in the gateway's decoder.
13. **Refused at build, check and start, and inside the write.** `luxel build` and `luxel check`: `LUXEL-E067`
    (`write-without-lock-scope`) for a view with a write event and no valid `lockScope`. `createAdapterFactory`
    (luxel-host does not start): `LockScopeError`, `LUXEL-S048`, for the same; `EventStoreCapabilityError`,
    `LUXEL-S047`, for a store that cannot hold the scope (decision 20). Both again inside every write's transaction.
14. **Codes.** `STATE_CONFLICT`, `VALIDATION`, `LUXEL-E067`, `LUXEL-S047`, `LUXEL-S048`, `LUXEL-S049` (decision 23).
    The `LUXEL-S…` codes are in the gateway's log allowlist. The [code reference](../guide/reference/start-up-codes.md)
    lists `LUXEL-S047` and `LUXEL-S048` as start-up refusals and `LUXEL-S049` under request-time errors.
    See the [beta.1 upgrade guide](../guide/upgrading-0.2.0-beta.1.md) for breaking changes.
16. **Exactly the version seen** (review: two users at a FUTURE version 6 of a shared row at 5 both passed). Without
    `lock`, a version not EQUAL to the load's is `STATE_CONFLICT`. `'not-newer'` keeps its range, safe only because a
    write moves the locked row above every issued version (ADR-024); the framework cannot prove that.
17. **READ COMMITTED, chosen and checked** (review: a connection defaulting to REPEATABLE READ fixed the snapshot at the
    claim, before the lock). The lab store opens writes with `BEGIN ISOLATION LEVEL READ COMMITTED`, and its
    `lockScope` refuses any other level. Contract: after `lockScope`, the write reads what was committed before.
18. **The check's effects are discarded** (review: a refused write committed what its load wrote). The check's load
    runs through `store.discardEffects(tx, work)` (the lab: a SAVEPOINT always rolled back to, READ ONLY since
    decision 26). Not a rollback of the write: the refusal is still stored.
19. **Every applied write moves the version** (second review, blocker: under the view-wide lock two writes at one
    version both passed when the load's version stayed fixed; a plain-state load is version 0). The store keeps,
    per lock scope, the version its last write was applied at. `appliedVersion(tx, scope)` reads it. The framework
    records it with `appliedVersion(tx, scope, version)` in the write's transaction after the handler returns
    changes and the write passes its version checks.
    In a view none of whose writes declares `lock`, the framework moves the version. Each load uses the higher of
    its own version and the recorded version's successor. The successor is capped at `Number.MAX_SAFE_INTEGER`.
    When a write applies, another sent at the same version gets `STATE_CONFLICT` at the moved version. The view
    remains loadable at the maximum, including when the store already recorded that version. A write at the maximum
    returns `VALIDATION` (400, recovery `none`) before the handler runs. With `lock` on every write the version is
    the app's rows' (decision 2); with `lock` on some, decision 23.
20. **`discardEffects` and `appliedVersion` are required** (major: a transactional store with a scope and no
    `discardEffects` started, and a stale 409 committed the check's load). A store that holds a scope without either
    is `LUXEL-S047` at creation and inside the write, `capability` naming it. Both loads run for a write's version
    (the check, the answer's) go through `discardEffects`.
21. **A version load after the handler has a fallback when the framework sets the version.** If the load used
    for the answer throws, the answer carries the version the framework moved to or, for a static view, the
    version it checked. A C14 load failure still refuses the write. A mixed view requires a successful load
    after the handler to verify the advance (decision 23).
22. **The version first, then the data** (fourth review, blocker: the load read its data, then `appliedVersion`; a
    write committing in between gave old data under the new version, and the next write passed). Every load (the
    page, the state read, the check, the answer) reads the recorded version BEFORE the app's load runs (its data
    and own version are one statement or snapshot, Sprint 7), so it is never newer than the data. New data under
    an old version is only a `STATE_CONFLICT` and a reload.
23. **A non-static view with writes with and without `lock`.** The app controls the view's version. After the
    event's `lock` where declared, the write must match the view's loaded version. If that version is at or below
    the last applied version, the framework throws `LUXEL-S049` before the handler runs. After the handler returns
    changes, the framework loads the version again in the
    same transaction under the same scope lock. If the version is at or below the one loaded before the handler,
    the framework throws `VersionNotAdvancedError` (`LUXEL-S049`) inside the store's write callback. The store rolls
    back the write, including the event ID claim and application state, so a later write can still use that
    version. A mixed view requires an event store that declares `rollsBackOnThrow: true`. The adapter refuses
    startup and writes with `LUXEL-S047` when that declaration is missing. Wrappers that preserve rollback must
    pass on the declaration. PostgreSQL rolls back the transaction. The memory store declares this capability
    when given `snapshot`, a callback that captures the app's mutable state and returns a function that restores
    it. The store restores the snapshot before releasing a failed write's queue slot and also snapshots and
    restores around each version load. If the version rose, the framework records the version loaded before the
    handler and returns the new version in the answer.
24. **A static view's version is not moved** (major: a write on a signed static form raised it, the page filled at
    the next start was not the build's, and production refused to start). A static page is the same for everyone
    (ADR-046): no write changes what it shows, so none is stale against it. Its writes are compared with its load
    and run one at a time (the view's lock), but record nothing: all those sent at its version are applied.
25. **The answer carries the version the next write is compared with** (major: after `ctx.version(9)` the answer
    said 9, and the next write was refused). After a write compared with the view's load it is that load's, read
    again after the handler; `ctx.version` is not used. With `lock` on every write, as before.
26. **The check's load runs READ ONLY** (major: a savepoint's rollback gives back no sequence value). The lab's
    `discardEffects` makes its savepoint READ ONLY. A load that writes, takes a sequence value, or locks rows
    with `SELECT ... FOR UPDATE` or `SELECT ... FOR SHARE` fails the write with a server error and rolls back
    the transaction. This applies to every write checked against the view's load, including mixed and static
    views. A view whose load needs these operations can give every write a `lock` to skip the check load.
    PostgreSQL exempts temporary tables from its READ ONLY check and permits advancing temporary sequences.
    It also allows session-level advisory locks and cannot undo those locks, sequence advances, or effects
    outside the database.

## Consequences

- Every write takes its view's scope lock and, when compared with its view's load, runs that load twice in its
  transaction (the check, and the answer's unless C14 made one), and reads and writes the scope's applied version.
  Every load of a view whose writes have no `lock` reads that version too. `'view'` serializes every write of the
  view, for all its users. NOT MEASURED.
- A view whose version depends on what the page shows (a page of rows, a search) can refuse a write without `lock`
  after a read moved the page: its writes declare `lock` with `'not-newer'`.

## Limits

GAPS.md, the row "PENTEST-1 P4, known limits".
