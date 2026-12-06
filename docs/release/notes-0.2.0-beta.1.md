# Luxel 0.2.0-beta.1 release notes

Released 2026-12-06. This prerelease builds on `0.2.0-alpha.1`. The authoring API remains a draft, and an
external security review is still pending.

| npm dist-tag | Before 0.2.0-beta.1 | After publication |
|---|---|---|
| `latest` | `0.1.0-beta.1` | `0.1.0-beta.1` |
| `beta` | `0.1.0-beta.2` | `0.2.0-beta.1` |
| `alpha` | `0.2.0-alpha.1` | `0.2.0-alpha.1` |

This prerelease is published under `beta`. Install it with `npm create luxel@beta`.

## What changed

**B4 fixes the PostgreSQL sweep of unconfirmed provisional sessions.** The store now records a purge deadline in
`pending_purge_at`, a column added in place by the store's schema step. The store sweeps an unconfirmed provisional
session only after the sweeping host's clock passes that deadline plus twice the opener's clock margin, so the opener
can confirm a session before its cutoff even if another host's clock runs ahead within the supported margin. Rows left
by `0.2.0-alpha.1` fall back to their unused mark. See [ADR-065 §25](../adr/ADR-065-gateway-jwt-identity.md).

**B1 (core) codes start-up refusals.** `luxel-host`, `luxel-host --check`, `startHost` and `luxel dev` report a failed
start as a stable code (for example `LUXEL-S011 (config-invalid)`) with parameters from closed sets, plus a pointer to
the [start-up codes](../guide/reference/start-up-codes.md) reference page. A refusal never prints a diagnostic's text,
a configured value or a file path; the code and its parameters are available as `HostStartError.code` and
`HostStartError.params`. `luxel verify` checks a build's signature, files and dependencies before it imports the
build's bindings. Scripts or alerts that matched old start-up text must match the code instead. Finer codes and
parameters are planned for `0.2.0-beta.2`.

**P4 enforces optimistic concurrency on write events (breaking, security).** Every write event is compared with the
current version inside its transaction, before its handler, under the lock scope its view declares. `lockScope`
(`'user'` or `'view'`) is required for every view with a write event and has no default. A write carrying any other
version fails with `STATE_CONFLICT` (409, refresh): nothing changes, the runtime reloads state, and the person sends
again. A missing or invalid version fails with `VALIDATION` (400). Every applied write moves the version. Writes use
`READ COMMITTED`. The framework fails closed: `LUXEL-E067` at `luxel build` and `luxel check` when a view has no valid
`lockScope`, `LUXEL-S048` at `luxel-host` start, and `LUXEL-S047` when a custom event store lacks `lockScopes`,
`lockScope(tx, scope)`, `discardEffects(tx, work)` or `appliedVersion(tx, scope, version?)` (`createMemoryEventStore`
provides them). At request time, `LUXEL-S049` is raised in a view that mixes writes with and without `lock` when a
write does not raise the version. Writes of a static view at the page version are all applied in turn. See ADR-068.
Refinements (no new behaviour for normal apps): a write that would advance a view's version past
`Number.MAX_SAFE_INTEGER` is refused with `VALIDATION` (400) and loads keep working, and the docs now state that the
version check runs the view's load `READ ONLY`, so a load that writes, takes a sequence value or uses
`SELECT ... FOR UPDATE`/`FOR SHARE` fails the write (mixed and static views included).

**B3 seals sessions opened with gateway identity (security).** With gateway identity and the PostgreSQL session store,
`luxel-host` opens every session for a request sealed until its delivery is decided. A new column `sealed_until` (the
delivery deadline, added in place by the store's schema step) records the seal. New API: optional
`SessionStore.unseal(id, { timeoutMs })`, `OpenOptions.sealed`, `GatewayOptions.unsealSession`, and the identity option
`sealOpens` (which `luxel-host` sets from the same store). A sealed session is returned only to the request that
opened it, before its deadline; the final read of a sealed session writes nothing and is bounded by the delivery cutoff
(`LUXEL_OPEN_DELIVERY_MS`). The gate unseals once, after the final read has passed and before the response head, never
for a refused request. If the store cannot unseal, the answer is a generic 503 with no cookie and no session is usable
on any node. If the unseal's answer is lost or late at the cutoff, the response is still sent (availability; the
session may stay sealed and ends at its deadline). One extra store round trip is incurred per delivered sign-in
(gateway identity + PostgreSQL). Abandon again waits for the session row (event order kept). See
[ADR-065 §26](../adr/ADR-065-gateway-jwt-identity.md).

**C9 adds design tokens and themes.** The CSS extractor keeps the custom properties (design tokens) a page reads: it
keeps the selectors the page can use, follows their `var()` references across all the page's stylesheets (a token that
references another keeps both), and keeps `@media (prefers-color-scheme)`, `@supports` and `@layer` overrides,
`light-dark()` and `color-scheme`. A new guide page, [theming a view](../perf/theming.md), ships with a fixture and a
byte-size report script. A stylesheet with more than 64 nested group rules is refused at build with `LUXEL-E000`
(syntax).

**Release tooling.** The public export now records the scanned package tarballs (no user-facing change).

## Upgrade steps

1. Pin each `@luxel-framework/*` package your app uses to `0.2.0-beta.1`, then rebuild the app and run its tests.
2. For PostgreSQL, let the store's schema step add `pending_purge_at` and `sealed_until`. Provisional rows from `0.2.0-alpha.1` fall back
   to their unused mark when swept by beta.1.
3. During a rolling upgrade, run `purgeExpired()` only on beta.1 hosts, with the same `LUXEL_OPEN_CLOCK_MARGIN_MS` as
   the opening hosts. An alpha.1 sweeper still uses the original cutoff.
4. Declare `lockScope` on every view with a write event; use `'view'` when unsure.
5. In custom event stores, add `lockScopes`, `lockScope(tx, scope)`, `discardEffects(tx, work)` and
   `appliedVersion(tx, scope, version?)`.
6. Make scripts and tests that post events send the version they last read.
7. Give every write of a view a `lock`, or none. The load of a view with a write and no `lock` must not write: the
   check runs it `READ ONLY`, and loads using `SELECT ... FOR UPDATE`/`SHARE` are refused.
8. Note that `ctx.version` in such a write no longer sets the answer's version.
9. Update scripts or alerts that matched start-up text so they match the new codes.
10. For PostgreSQL with gateway identity, allow the schema step to add `sealed_until` and `pending_purge_at`. A custom
    `SessionStore` may implement `unseal`; stores without it (such as the memory store and `luxel dev`) do not seal.
    During a rolling upgrade, `0.2.0-alpha.1` hosts sharing the table do not know the seal: upgrade every host.

See the [upgrade guide](../guide/upgrading-0.2.0-beta.1.md) for migration and rollout details.

## Known limitations

The following items are planned for `0.2.0-beta.2` unless noted.

- **App and adapter refusals (B2).** Free-text refusal messages can reveal request-specific identifiers. Use fixed
  refusal messages without request data. Planned: codes for app and adapter refusals.
- **B3 limits.** The pool must destroy a connection released with an error (`node-postgres` does; use it). A refusal by
  the last credential check after a successful unseal relies on the bounded abandon. Stores without `unseal` and
  `0.2.0-alpha.1` hosts do not seal.
- **P4 limits.** In a view that mixes writes with and without `lock`, one applied write that does not raise the version
  makes later writes fail with `LUXEL-S049`; give every write of a view a `lock`, or none. The per-scope
  applied-version rows are never swept and grow with sessions on `'user'`-scope views. With `lock`, a write that does
  not move its locked row is not detected. The framework cannot verify a custom store's contract.
- **B1 limits.** A `views` export that is not iterable is treated as empty instead of refusing to start. A successful
  start still prints view-key ids and the port.
- **C9 limits.** Animations inside nested CSS rules can lose their `@keyframes` and the tokens those keyframes read; an
  animation name supplied through a custom property can lose its keyframes; unread custom properties can survive inside
  nested rules (a few extra bytes). Mitigation: declare animations and their keyframes at the top level with literal
  names.
- **Moved to `0.2.0-beta.2`.** View Transitions (C10), the remaining small fixes (state value checks, request-body
  limit plan, exposure-gap triage) and the event store follow-ups. Deferred with no target: `luxel deploy init` and
  `luxel doctor`.

## One release line

From this release on there is a single release line: `0.2.0`. The `0.1.x` line is frozen — there will be no
`0.1.0-beta.3` and no `0.1.0` stable — and what was planned for `0.1.0-beta.3` moves into `0.2.0`. "0.2.0 stable"
means the former v0.1 closing criteria.

See [GAPS](../../GAPS.md) for the full inventory and the [roadmap](../../ROADMAP.md) for planned releases.
