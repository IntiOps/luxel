# Forward precommit checks through the shared lab event store

Accepted for Luxel 0.2.0 on 2026-12-08.

[Approach A](2026-12-07-stale-view-guard.md) rechecks the selected record just before a checked
write commits. The Luxel lab host requires its event store to run the hook in the write
transaction and roll back if it throws. The lab's binding previously dropped the write options
and did not advertise either capability, so the host refused to load `device-panel`.

The shared VSA binding forwards the write options to its PostgreSQL store and declares
`callsBeforeCommit` and `rollsBackOnThrow`. The underlying store already runs `beforeCommit`
after persisting the result and directly before `COMMIT`. A throw rolls back the result, the
idempotency claim, and the write. The database store and business handlers are unchanged.

03-luxel uses this binding in DOM, Visual Accessible, and Visual Pure. Verified from the
startup scripts and their imports that 01-react-spa, 02-react-astro, 04-vanilla, and 05-htmx
use the shared API server and do not load this VSA binding. The change has no effect on
those four implementations.

No measurement impact is expected from forwarding write options. Benchmark impact is
**NOT MEASURED**.
