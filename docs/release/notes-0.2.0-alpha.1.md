# Luxel 0.2.0-alpha.1: release notes

An **alpha**, published under the npm dist-tag `alpha`. The `latest` tag stays at `0.1.0-beta.1`. Install it with
`npm create luxel@alpha`. Still no external security review, and it is not "production ready". No WCAG or OWASP
conformance is claimed. The authoring API (ADR-061) is still a draft. Full list of changes: `CHANGELOG.md`.
Upgrading: [Upgrading to 0.2.0-alpha.1](../guide/upgrading-0.2.0-alpha.1.md).

This alpha adds identity from a trusted gateway (`identity.mode: "gateway-jwt"`, ADR-065) as stage **S1-A**. S1-A
supports only some combinations, and the host refuses every other one at startup.

## Support matrix (quoted from `docs/guide/support-matrix.md`)

| `identity` | Responses | Session store (`bindings.sessionStore`) | Stage S1-A (0.2.0-alpha.1) |
|---|---|---|---|
| none | complete or streamed | any | supported, unchanged |
| `gateway-jwt` | complete (no `stream`) | `createMemorySessionStore()` (one node), as made or wrapped with `watchSessionStore` | **supported** |
| `gateway-jwt` | complete (no `stream`) | `createPgSessionStore({ pool })` from `@luxel-framework/postgres`, as made or wrapped with `watchSessionStore` | **supported** |
| `gateway-jwt` | streamed (`stream: true` on the app, a view, a screen route or a composite page, or `LUXEL_STREAM=1`) | any | refused: `LUXEL-M001`, stage S1-B |
| `gateway-jwt` | any | `createDelegatedSessionStore(…)` (a delegated backend) | refused: `LUXEL-M002`, stage S1-C |
| `gateway-jwt` | any | any other adapter (a third-party store), including a copy, proxy or relabelled object of any store, whatever its `kind` | refused: `LUXEL-M002`, stage S1-C |

- **Supported:** `gateway-jwt` with complete (non-streamed) responses and one of the bundled stores, the memory
  store or the PostgreSQL store, as made or wrapped with `watchSessionStore`.
- **`LUXEL-M001` (streaming; stage S1-B):** `gateway-jwt` with `stream: true` on the app, a view, a screen route
  or a composite page, or with `LUXEL_STREAM=1`. Reported by `luxel build` (as a `LUXEL-E024` diagnostic), by
  `luxel-host --check`, and at the start of `luxel-host` / `luxel dev`.
- **`LUXEL-M002` (delegated or third-party session backend; stage S1-C):** `gateway-jwt` with a session store not
  made by `createMemorySessionStore` or `createPgSessionStore`, judged from the factory that made it, not its
  `kind`. Reported at the start of `luxel-host` / `luxel dev`, after the bindings are loaded and before the host
  listens; `luxel-host --check` does not load the bindings, so it cannot report this code.
- Nothing is degraded in place of a refusal. Both codes are stable and exported as `SUPPORT_MATRIX_CODES` from
  `@luxel-framework/check`.

## Allowlist logging (breaking for log consumers)

Framework logs are allowlist-only (owner decisions (a) and (1) of 2026-12-05). Framework sinks write only a fixed
event name from a closed set and allowlisted field names chosen by the framework, with values that are numbers,
booleans, framework enums, coded error identifiers (`LUXEL-xxxx` or a fixed error class), the matched route
template (or the literal `unmatched`), the HTTP method from a closed list, status, durations, sizes and counts,
and a framework-generated random request id. Never written: raw paths or query strings, exception messages or
stacks, app-supplied field names, span names outside a closed list, file names derived from session ids. There is
no verbose or detail mode. Applications keep their own loggers.

The framework never writes a session id (delivered or not), its store key, the bearer JWT or the session cookie
value into framework logs, the access log, diagnostics (timing included) or error envelopes. Error envelopes are
built from a checked record (a code from the wire grammar, one of the four recoveries, bounded integers, copied
string arguments). A refusal that holds a protected value or a credential-shaped run (including any run of 43 or
more base64url characters) is replaced by a generic 500 that keeps the framework's clearing cookie. Start failures
and `luxel dev` build diagnostics are printed by code, severity and count.

## Also in this release

- **E1, trusted proxies (breaking):** `LUXEL_TRUST_PROXY` is now a list of proxy addresses or CIDRs; the default
  trusts nothing, `1` and other trust-all values refuse to start, and every spelling of an IPv4-mapped address is
  normalized before the rate-limit buckets.
- **E4, clock margin check:** luxel-host compares its clock with the session store's reference clock at start;
  outside `LUXEL_OPEN_CLOCK_MARGIN_MS` `/healthz` answers 503 (`LUXEL-C001` / `LUXEL-C002`).
- **E5, sign-out to the gateway:** `identity.signOutPath` sends `<Logout>` on to the gateway's own sign-out path;
  a sign-out form with unverified identity headers is refused (401).
- **E6, orphan-session sweep:** a confirmed session that was never read is swept `unusedMs` after its delivery
  deadline (PostgreSQL: plus twice the clock margin; the response gate delivers only within the deadline).
- **E7, measurements:** `docs/perf/` with their scripts and exploratory results.
- **E10, S1-A follow-ups:** a logout retry no longer starts after its close deadline.
- **`luxel dev` with gateway identity:** a provisional session is no longer dropped by the dev store's look at
  its session files.

## Known gaps

- **Allowlist logging, known gaps** (owner decision 2026-12-05c; gaps 1 and 2 must close before 0.2.0-beta.1):
  1. A start-up failure (`HostStartError`) still embeds the configuration diagnostic it came from
     (`invalid configuration: …`), which can quote a configured value. Operator-facing, once, at start.
  2. A refusal message written by an app or adapter that quotes another request's custom session id is not
     detected when that id is short and not credential-shaped. Only custom session ids are affected; the bundled
     stores issue 43-character ids, which are always protected.
  3. The `luxel.start` line keeps the view key ids (`viewKeys`), which a frozen harness assertion needs.
- **Cover review of the allowlist, open (not blockers; `GAPS.md`):** a listen failure (port in use) and a timing
  collector that throws from `dump()` can still print a raw Node exception and stack to stderr; a request cookie
  whose value contains a word of a fixed refusal text turns that framework refusal (429, 413) into a generic 500
  and drops its `Retry-After` / `Connection: close`; `luxel-host --check` prints module names and log records carry
  an ISO timestamp and a build-digest prefix; the canary sweep does not drive the `luxel dev` rebuild failure, the
  dev session-file warning or the sweeper.
- **Review round 3 of the easy items, open (not blockers; `GAPS.md`):** with PostgreSQL, the response gate checks
  the delivery cutoff only after the final read returns, so a stalled final read can hold the response past the
  cutoff without the 503 and the bounded undo; a host whose clock runs ahead (within the margin) can sweep a
  provisional row before the opener confirms it (a refused sign-in, fails closed). Both must close before
  0.2.0-beta.1. Also: under `luxel dev` a failed unlink after `abandon()` can lose the unused marker; the E7
  measurements are exploratory (one or two runs per series; the 20-run criterion is unverified).
- **Redaction scope (a):** text an app or adapter deliberately puts in its own refusal messages is outside the
  guarantee, except that a refusal quoting a protected value (a session id, its store key, the bearer JWT, the
  session cookie value) must not reach the client or a log.
- **Not in this release:** E3; A4 (host-side enforcement of load and event policies; its pieces M1, M3 and M5 were
  not accepted, M5 has no review verdict). E2, E8 and E9 were reclassified out of this release.
- **A5, request bodies over the limit:** not fixed. An early host refusal can leave an unread event body on a
  kept-alive connection.
- **D5 / D6 and the exposure-policy gaps** (S12.3-D5-1 to D5-9): deferred. Do not rely on `luxel check` alone to
  prove that a build's public output holds no secret.
- **Confirmed orphan session** (now swept by E6 when it was never read; see `GAPS.md` for the cases that still end
  at expiry) and **refusal delay under a failing store** (`GAPS.md`, ADR-065 §13 and §24). With PostgreSQL, the
  scheduled `purgeExpired()` must run on a host whose clock is within `LUXEL_OPEN_CLOCK_MARGIN_MS`, and every host
  needs the same margin (documented, not enforced).
- Gateways named in the guide (Envoy, oauth2-proxy, Cloudflare Access) were tested only with a Node stand-in, a
  hand-written Envoy bootstrap and Keycloak.

## Must close before 0.2.0-beta.1

This was the alpha.1 plan. Beta.1 ships the skew-adjusted sweep and moves the remaining work to beta.2.
See the [beta.1 release notes](notes-0.2.0-beta.1.md#known-limitations).

- Allowlist gap 1: coded start-up errors instead of free text (about 24 refusal sites).
- Allowlist gap 2: adapter refusals as codes only.
- E4 x E6 (review round 3): bound the final PostgreSQL read by the delivery cutoff, and a skew-adjusted purge
  deadline for provisional rows.
