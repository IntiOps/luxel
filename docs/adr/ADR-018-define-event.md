# ADR-018 — defineEvent and defineLoad: typed handlers by state path, guarantees in the framework

- Status: accepted (Sprint 6, 2026-11-29).
- Changes:
  - new package `@aegis/server` (`packages/server`): leaf types, `eventRef`/`viewRef`,
    `defineEvent`, `defineLoad`, the `Changes` builder, the `EventStore` contract,
    `createMemoryEventStore` (unit tests only), `createViewAdapters`, `createAdapterFactory`
    (with `surface()` for dynamic surfaces);
  - `packages/compiler/src/server-types.ts`: generates `.aegis/server.ts` (types and refs from
    the contract) and bundles the app's handlers into `.aegis/events.mjs`;
  - `packages/gateway/src/host.ts` (`loadViews`): adapters from the definitions;
  - `examples/03-aegis/server/events.ts`: the Scenario A and D-mini handlers, migrated;
  - `examples/shared/server/vsa/event-store.mjs`: the lab's PostgreSQL `EventStore`;
  - tests: `packages/server/test/server.test.ts` (9),
    `tests/conformance/define-types.test.mjs` and `tests/types/define-event/handlers.ts`
    (15 erroneous handlers).

## Context

Until Sprint 5 an Aegis view's server side was a hand-written adapter. It parsed the payload,
handled idempotency and the version check, called the store and built zone operations by zone
id. The brief asks for handlers that:

- receive typed inputs generated from the contract;
- return changes by state path;
- leave idempotency, the transaction, version control and authorization to the framework.

Unknown routes, types or events must be TypeScript errors.

## Decision

1. **Types from the contract.** `aegis build` writes `.aegis/server.ts`. For each view it holds:
   - its state paths with a leaf type (`MoneyLeaf`, `TextLeaf`, `CollectionLeaf<key, field>`);
   - its messages with their argument tuples;
   - its events with their inputs and whether they take an item key.

   It also exports `events.<name>` and `views.<name>` refs. A handler for an event that is not
   in the contract cannot be written: the ref does not exist.
2. **Handlers return changes, not operations.**

   ```ts
   export const transferSubmit = defineEvent(events.transferSubmit, async ({ recipient, amount }, ctx) => {
     …
     return ctx.set('account.balance', debit.balanceCents).success('paymentAuthorized', …args);
   });
   ```

   - `ctx.set(path, value)`, `ctx.item(path, key, fields)` and `ctx.navigate(view)` chain.
   - `ctx.success(key, ...args)` attaches a message by key.
   - `ctx.reject(code, message)` refuses (`VALIDATION`, `INSUFFICIENT_FUNDS`, `FORBIDDEN`,
     `NOT_FOUND`).
   - `ctx.message(key, ...args)` builds a text value from a template.
   - Path, value type, item fields, message key and argument count are all checked by
     TypeScript.
3. **The framework translates.** `createViewAdapters` maps each changed path to the zone that
   binds it:
   - money is formatted by the app's `formatMoney` (amounts stay integer cents);
   - a success message goes to the action's status zone; with no success message, that status
     zone is cleared;
   - the result is the 0.5 internal ops, which the gateway encodes by slot index or path
     (ADR-016).

   A path bound by no zone of the view is not sent: `stateFor` skips it. That is how a surface
   that shows fewer zones reuses the same handlers.
4. **Guarantees in the framework, storage in the app.** The `EventStore` contract:
   - `read(scope, work)`: the view's version, then `work`. The state read must not be older
     than the version (ADR-021 changed the lab's implementation from a snapshot transaction to
     version-first reads).
   - `write(scope, work)`, in one transaction:
     1. claim `(user, eventId)` with the request hash: a duplicate gets the stored result; the
        same id with another request gets `IDEMPOTENCY_MISMATCH`;
     2. lock the view's version and return `STATE_CONFLICT` if it differs;
     3. run the handler on the transaction;
     4. move the version by one on success;
     5. store the result;
     6. commit.

     Refusals are stored like answers, so a replayed refusal does not run again.

   Authorization, before any of this:
   - an anonymous session is `UNAUTHENTICATED`;
   - an event not in the view is `VALIDATION`;
   - a param on an event that takes none (or the reverse) is `VALIDATION`;
   - an optional `authorize(ctx)` hook returning false is `FORBIDDEN`.
5. **The lab's store is the baselines' store.** `createPgEventStore` uses the same tables and
   statements as every implementation (ADR-002, ADR-019): `aegis_accounts.version`,
   `aegis_idempotency`, `accountOps.debit`. Measurements still compare like with like.
6. **Surfaces.** `factory.surface({ viewId, contractView, zones, manifest })` builds an adapter
   for a dynamic surface. It has the contract view's handlers and store scope, and its own zone
   bindings (ADR-017).

## H-DX-HANDLER (informative)

Non-blank, non-comment lines that are specific to the transfer endpoint, excluding the business
rules both share (`validateTransfer`, `parseAmountToCents`, `accountOps.debit`):

| | Lines | Where |
|---|---:|---|
| Aegis `transferSubmit` | 12 | `examples/03-aegis/server/events.ts:20-31` |
| Aegis `transferLoad` | 3 | `examples/03-aegis/server/events.ts:16-18` |
| 01 route block | 9 | `examples/shared/server/api.mjs:239-248` |
| 01 rate-limit branch for the route | 6 | `examples/shared/server/api.mjs:201-206` |
| 01 `sendTransferOutcome` | 19 | `examples/shared/server/api.mjs:257-275` |
| 01 `service.transfer` (idempotency key, validation) | 15 | `examples/shared/server/business.mjs:68-82` |
| 01 `store.transfer` (transaction, idempotency, version) | 47 | `examples/shared/server/store/postgres.mjs:120-171` |
| **01 total** | **96** | |

Not counted on the Aegis side:

- the lab's `EventStore` (`event-store.mjs`). It is written once per storage, not per handler,
  and the framework could ship one per database;
- the contract entries (`server/contract.ts`).

Not counted on the 01 side: the client code that calls the route. No verdict (informative).

## Consequences

- Handlers contain business code only; the 15-case type corpus (H-DEFINE-TYPES) shows wrong
  paths, values, events, inputs, params, message keys, argument counts and return shapes as
  compile errors.
- A store that breaks the contract (for example, no lock on the version) breaks the guarantees.
  The contract is documented and tested with the memory store and with the lab's PostgreSQL
  store (security matrix, E2E). It is not enforced by types.
- Sprint 5's hand-written adapters for these views are removed (`transfer-view.mjs`,
  `device-panel-view.mjs`). The login view keeps a hand-written adapter: it creates sessions and
  is not a state view.
