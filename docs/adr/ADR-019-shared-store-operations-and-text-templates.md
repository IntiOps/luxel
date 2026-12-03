# ADR-019 — Shared store operations and shared text templates for the lab

- Status: accepted (Sprint 6, 2026-11-29).
- Changes:
  - `examples/shared/server/store/postgres.mjs`: `accountOps` (`ensure`, `read`, `debit`);
    `transfer()` keeps the Sprint 5 SQL by calling `debit` with `bumpVersion`;
  - `examples/shared/server/devices.mjs`: `panelOps` (`ensure`, `read`, `select`, `restart`);
  - `examples/shared/device-panel/text.mjs`: `TEMPLATES`, `fill` and the message helpers
    (`deviceMessage`, `summaryMessage`, `selectedMessage`);
  - `examples/03-aegis/server/contract.ts`: D-mini messages from `TEMPLATES`;
  - `examples/shared/server/vsa/event-store.mjs`, `bindings.mjs`: the Aegis side on top of them;
  - removed: `examples/shared/server/vsa/transfer-view.mjs`, `device-panel-view.mjs`.

## Context

defineEvent (ADR-018) moves idempotency, the transaction and the version check into the
framework. The handler must still run **the same business SQL** as the baselines, or the
measurements stop comparing like with like. In Sprint 5 that SQL lived inside each store's
`transfer()` and `restart()`, wrapped in their own transactions. The D-mini texts were built in
two places: the Aegis adapter and 05-htmx's fragments.

## Decision

1. **Business operations take a transaction.**
   - `accountOps.debit(db, …)` runs the Sprint 5 debit statements on the caller's client: one
     conditional `UPDATE` (refuses more than the balance) and one `INSERT` into movements.
   - `panelOps.select`/`restart` do the same for D-mini.
   - The baselines' `transfer()` keeps its own transaction, idempotency and version logic, and
     calls `debit` with `bumpVersion: true`: its SQL is statement for statement what it was.
   - The Aegis event store runs the handler, and therefore `debit`, inside its transaction.
2. **One source for the D-mini words.**
   - `TEMPLATES` holds the messages with `{0}…{n}` placeholders.
   - Aegis sends `[index, ...args]` (ADR-016) from the contract's messages, which are those
     templates.
   - 05-htmx fills the same templates on the server with `fill`.
   - The helpers choose the template and arguments for both, so the two implementations show
     the same words by construction.
3. **The text bridge for handlers.** `lab.ts` `shared(ctx, [key, args])` turns a
   `[template key, args]` pair from the shared helpers into `ctx.message(key, ...args)`.

## Consequences

- Same tables, same business statements, same rules for all implementations (ADR-002 holds).
- One difference remains, from the framework's contract. The Aegis write moves the version in
  a separate `UPDATE … SET version = version + 1` after the handler. The baselines move it in
  the debit's own `UPDATE`. That is one more statement per Aegis write, on a row already locked
  in the same transaction. It is counted in the measurements, not hidden.
- Aegis reads were measured as heavier than the baselines' in Step 6: five round trips plus a
  connect, against two. They were changed to three (ADR-021).
- A change to a D-mini text is one edit in `text.mjs`, for both implementations.
