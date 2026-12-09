# ADR-070 — Several production nodes require a shared event store

- Status: **PROPOSED** (0.2.0, internal red team F5). Rule A (refuse unless `shared === true`) is the release
  coordinator's decision of 2026-12-07, awaiting the owner.
- Packages: `@luxel-framework/gateway` (start code `LUXEL-S004`, binding `eventStore`), `@luxel-framework/server`
  (`EventStore.shared`), the create-luxel template, and the lab's PostgreSQL event store and its wrapper
  (`examples/shared/server/vsa/event-store.mjs`, `bindings.mjs`, which only 03-luxel loads; recorded here as the
  laboratory rules ask).
- No runtime module, protocol, wire or manifest change.

## Context

An in-memory event store keeps its claims, locks and applied versions in one process. The same event ID can run
on each node even when the nodes share the application database.

## Decision

In production with `LUXEL_NODES` above 1, `luxel-host` requires a bound `eventStore` to declare `shared: true`.
Before listening it refuses any other value with `LUXEL-S004 binding=eventStore`. The memory store declares
`shared: false`.

The lab's PostgreSQL event store (`examples/shared/server/vsa/event-store.mjs`) and its lazy binding
(`examples/shared/server/vsa/bindings.mjs`) declare `shared: true`. Cluster nodes use the same database and
schema, with claims in shared tables, transaction advisory locks and applied versions in `luxel_scope_applied`.

## Consequences

Apps with a shared custom store must declare the capability on the bound store when they upgrade a multi-node
deployment. The host trusts that declaration. Single-node deployments can still use the memory store.

## Effect on the other implementations

The baselines 01, 02, 04 and 05 do not load `examples/shared/server/vsa/*`; their behaviour is unchanged. No
benchmark was re-run for this change (none of its code runs on a measured request path: the flag is read once at
start).

## Tests

- `tests/security/f5-nodes-event-store.test.mjs`: refusal with `LUXEL_NODES>1` in production for a missing flag,
  a non-boolean value and a spread memory store; no refusal in development or with one node (positive controls).
- `tests/cluster/production.test.mjs`: the lab with a memory event store and 3 nodes is refused with
  `binding=eventStore`; the lab's own 3-node start serves (positive control). Needs PostgreSQL.
- `tests/cluster/cluster.test.mjs`: replay flag corrected to the wire value, 19 replays asserted, 3 nodes answer
  `/healthz`. Needs PostgreSQL.

## Shared rate limiters and surface stores (RT3-1)

The same startup rule applies to the bindings below when production runs with `LUXEL_NODES` above 1.
Each applicable binding must declare literal `shared: true`. Start-up refuses other values with
`LUXEL-S004 binding=<name>`.

- `publicRateLimiter` is required for static views and public sign-in views that name an `identity`.
  Static events use its address bucket, and both kinds of sign-in use its account bucket.
- `anonymousRateLimiter` and `sessionStartLimiter` are required for public views that use sessions,
  including public dynamic surfaces, or when a binding is supplied. They limit anonymous events
  and anonymous session starts per address.
- `surfaceStore` is required when the app configures dynamic surfaces or supplies the binding.
  Each node needs access to the projected surface and its session owners. The host's local surface
  cache alone is process-local.

The gateway's memory rate limiter already declares `shared: false`. The session store, replay guard and
revocation list follow the same explicit declaration rule. The PostgreSQL package already declares
`shared: true` on its session, rate-limiter, replay and revocation implementations. The lab binds
`createPgRateLimiter` for the three rate limits, with separate tables for their refill settings, and
declares its existing PostgreSQL surface store shared at the binding. That surface store lives in the
lab.

### Effect on the other implementations

Baselines 01, 02, 04 and 05 use their existing server bindings. Only the Luxel lab imports the VSA
bindings that configure these shared limits and surface storage. The startup check applies only to
multi-node production hosts. No benchmark was rerun for this change.

`tests/security/rt3-1-nodes-limiters.test.mjs` exercises startup with signed builds and checks the
binding names in the refusals, including a non-static sign-in view, plus shared, single-node and
development configurations. `tests/cluster/production.test.mjs` checks the startup of the lab's
three-node deployment with PostgreSQL.
