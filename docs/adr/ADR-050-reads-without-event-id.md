# ADR-050 — VSA 0.9.0: reads without an event id, with a read-only context

- Status: accepted (Sprint 11, 2026-12-01).
- Changes: `packages/protocol` (`EventDecl.read`, the request codec, 0.9.0), `packages/compiler`
  (manifests mark read events, generated types, LUXEL-E055), `packages/check` (`read-check.ts`, also
  run by `luxel check` on the built bundle), `packages/server` (`ReadContext`, `HandlerContext`,
  `EventStore.read(…, { readOnly })`), `packages/gateway` (optional event id),
  `examples/shared/server/vsa/event-store.mjs` (read-only pool), `specs/fixtures/wire`,
  `tests/security/reads.test.mjs` (SEC-READ).

## Context

H-READ-H2 (Sprint 9) was refuted by one operation: a sort on /transactions behind HTTP/2 cost ×1.03
of the best alternative's second request. The 24-byte event id travels in every body. It changes
with every intent, so HPACK cannot index it. ADR-042 §4 kept it whole, because splitting it would
make the browser count.

A read has no effect. Its event id was never used for idempotency: the server ran reads without a
claim (`effect: 'read'`, Sprint 7). It travelled only because the wire had one shape for every
event.

## Decision

1. **The manifest says which events are reads.** The compiler writes `"read": true` on every event
   whose policy has `effect: 'read'`. The runtime and the gateway read the same manifest (with SRI),
   so they agree on the shape.
2. **Two request shapes, chosen by the manifest:**
   `[vsa, viewId, event, eventId, stateVersion, inputs, param?]` for a write,
   `[vsa, viewId, event, stateVersion, inputs, param?]` for a read. The decoder reads the event index
   first, then expects exactly that event's shape. A read with an id, or a write without one, is
   refused (`VALIDATION`). Nothing is guessed from the length.
3. **What a read keeps.** Everything except idempotency and the version lock: the session, the CSRF
   token, Origin and Fetch Metadata, the view token in `Avt` (bound to view, build and session), the
   roles of its policy, the object scopes of its `refs`, the rate limit, and the closed grammar of
   its inputs. Tested one by one in SEC-READ.
4. **A read-only context.** A read's handler gets a `ReadContext`: no `eventId`. Its `tx` is the
   store's read connection, requested with `read(…, { readOnly: true })`. A store that can SHOULD
   make it read-only. The lab's PostgreSQL store runs read handlers on a pool with
   `default_transaction_read_only=on`: a write through `tx` fails ("cannot execute INSERT in a
   read-only transaction") and changes nothing, at no extra round trip. The in-memory store cannot
   enforce it.
5. **The build refuses a read that writes** (LUXEL-E055), as far as the handler's own text shows: it
   reads the event id, holds an SQL statement that writes, or calls a store's `write()`. `luxel check`
   applies the same rule to the built bundle. A helper called by the handler is not followed: that is
   what the read-only connection is for.
6. **Session changes stay allowed in reads.** `ctx.signIn` and `ctx.signOut` are the framework's
   (a new session id, a cookie). They change no application data, so a login can stay a read. Its
   replay protection is the static form's single-use token (ADR-046), not an event id.
7. **The core.** The encoder adds one conditional (8 B in the source). The protocol's refusal
   reasons in the shipped modules fold to `""` with a build-time flag (`globalThis.__LUXEL_TERSE__`,
   esbuild `define`). The runtime already reported only "answer (HTTP n)". Every refusal still
   happens; only `reject`'s text is affected. Reasons used as "is there a problem?" flags
   (`plainTextProblem`, the lean checks) are untouched. Core: 8 081 B (budget 8 144 B).

## Consequences

- Reads save the event id: 24 B of JSON per body on HTTP/1.1, and the part of each read HPACK could
  not compress on HTTP/2. Measured as H-READ-H2 v2 (Sprint 11 report).
- A network retry of a read sends the same read again. It has no effect, so nothing needs
  deduplicating.
- A 0.8 page gets `INCOMPATIBLE` and reloads.
- An app whose "read" changed data was wrong before this ADR too (no idempotency). It now fails the
  build, or fails on a read-only store.
- Not covered: a read whose handler writes through a helper, on a store that cannot be read-only
  (the memory store, a delegated backend). GAPS.md.
