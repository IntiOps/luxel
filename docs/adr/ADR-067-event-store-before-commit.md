# ADR-067 — The event store calls the caller's last check immediately before COMMIT

- Status: **PROPOSED** (Sprint 13.5, item S1, blind review S1q finding 3; ADR-065 §22).
- Packages: `@luxel-framework/server` (the `EventStore` contract, the memory store); `examples/shared/server/vsa/event-store.mjs`
  (the lab's PostgreSQL store for Luxel handlers). This is a change in `examples/shared/`, so it is recorded here, as the
  laboratory rules require.
- No runtime module, protocol, manifest or wire change.

## Context

Under `identity.mode: "gateway-jwt"`, the framework checks the event's session inside the event's transaction. Until
S1p, that check was the work's last step. The lab's store then still awaited two statements before the commit: the
UPDATE that stores the idempotency result, and the COMMIT. A revocation could complete between the check and the
commit. That window is wider than the owner's "one store call" boundary (ADR-065 §13).

## Decision

1. `EventStore.write(scope, work, options?)` takes an optional `options.beforeCommit(tx)`. A store that declares
   `callsBeforeCommit: true` calls it with the write's own transaction, after every write of its own (the stored
   result included) and immediately before COMMIT, with nothing awaited between the hook and the COMMIT. If the hook
   throws, the store rolls back and the error goes on. A replay or a mismatch commits nothing and calls no hook.
2. `@luxel-framework/server` passes its last session check as `beforeCommit` when the store declares the hook, and
   only when the event has a session check (gateway identity). Otherwise nothing is passed and nothing changes. A
   declaring store that commits without calling the hook fails the event (500, nothing of the answer leaves). The
   framework cannot undo that commit; this is recorded.
3. S1r (ADR-065 §23): under gateway identity a store that does not declare the hook is refused. luxel-host refuses
   such a `bindings.eventStore` at start. `@luxel-framework/server` refuses a write event that carries a session check
   on such a store before anything runs (a read event commits nothing and is unaffected). Without gateway identity
   any store works as before. Stores shipped in `packages/`: `createMemoryEventStore` declares the hook;
   `@luxel-framework/postgres` ships no event store.
4. The memory store and the lab's PostgreSQL store declare the hook and call it. The lab store calls
   `await options.beforeCommit(client)` between the UPDATE of the result and the COMMIT.

## Effect on the other implementations

None. The baselines (01 React SPA, 02 Astro, 04 Vanilla, 05 HTMX) do not use `vsa/event-store.mjs`. Its only caller is
the Luxel adapter factory, which passes the hook only under gateway identity. The lab app does not run under gateway
identity, so 03-luxel's behaviour and its statement count per event are unchanged. No benchmark was re-run for this
change; nothing measured depends on it.

## Tests

- `packages/server/test/server.test.ts`, appended (S1q), with a fake store:
  - the order begin, check, stored, check, COMMIT;
  - a revocation at the commit check rolls back and stores nothing;
  - a declaring store that never calls the hook gives 500;
  - a store without the hook keeps the old order.
- `tests/sessions/pg-identity-key.test.mjs`, appended (S1q), real PostgreSQL:
  - the lab store's hook sees the stored result on the event's client;
  - a throw rolls back the business write and the key;
  - a revocation started inside the hook waits for the COMMIT.

  It runs only where a PostgreSQL is available (NOT RUN in the S1 worktree).
