# ADR-075 — Graded containment: an operator narrows what a running host accepts, without a redeploy

- Status: **ACCEPTED with amendments** (owner, 2026-12-25); the first delivery (read-only, one event, one view)
  was accepted by the owner on 2026-12-26 and is released in `0.6.0` ("Release record (0.6.0)" at the end).
  Proposed on 2026-12-25 as a design record written before any code: the text down to Amendment 1 describes the
  host as it was then. The owner's decisions are in "Amendment 1 (owner)" at the end; where
  that section and the text above it disagree, the amendment wins. "Amendment 2 (owner)" follows it and wins over
  both. "Amendment 3 (owner)", at the end of this file, closes the first delivery and wins over all three. For
  `0.6.0`.
- Number: ADR-074 is reserved for pending numbers and charts (`GAPS.md:37`, `docs/adr/ADR-073-load-in-parts.md:245`),
  so this is 075. (`docs/adr/` already holds two files numbered 072; that is not changed here.)
- Base: `6c6f8ee041cbce49fdee117c3260b98fb527f22c` (the last commit of the 0.5.0 development tree when this was
  written). Every
  statement about current behaviour cites `file:line` at that commit and was read there, not run. **If `0.5.0`
  changes the host after that commit, every citation is verified again before any implementation starts.**
- Evidence labels (ADR-073): **verified** (read in the source at the cited place), **measured** (a figure recorded
  in the repository), **estimate** (not built; to be replaced by a measurement), **ASSUMPTION** (could not be
  verified).
- Packages: `@luxel-framework/gateway` (the list's contract, the host's poll, the checks, the log allowlist),
  `@luxel-framework/postgres` (the shared list), `@luxel-framework/cli` (`luxel contain`, `luxel release`),
  `@luxel-framework/protocol` (one error code). **No runtime module changes and nothing new runs in the browser**;
  if the build shows otherwise, work stops and the owner decides (see "Could not be verified").
- Target version: proposed as `0.6.0` (decision 20); the first delivery is released in `0.6.0`. `ROADMAP.md` is not changed.
- Builds on ADR-048 (build revocation and its shared list), ADR-050 (reads), ADR-065 (allowlist logging, gateway
  identity), ADR-067 and ADR-068 (what a write does before it commits). Meets ADR-060 (push) only as a rule for
  when push exists.

## Context

An operator of `luxel-host` has four levers (`docs/security/incident-response.md:8-15`): view keys, sessions, build
revocation and signing keys. Between "do nothing" and "this build answers 503 to everything" there is one
intermediate step, per user: `sessionStore.revokeUser(userId)` ends every session of a user on every node sharing the
store (`docs/security/incident-response.md:33-35`, verified in the guide, not run). Everything else that stops
traffic already flowing is the build revocation.

### How the revocation list works today

| Fact | Evidence |
|---|---|
| The list's contract is `kind`, `shared`, `list(): Promise<readonly string[]>` (build digests) and `revoke(digest)`. There is no way to remove an entry. | verified, `packages/gateway/src/support.ts:721-727` |
| The PostgreSQL list is one table, `luxel_revoked_build (digest text PRIMARY KEY, revoked_at bigint)`. `list()` is `SELECT digest`; `revoke` inserts with `Date.now()` of the machine that runs the command. Rows are never removed. | verified, `packages/postgres/src/index.ts:594-621` |
| Without a binding the host uses a memory list seeded from `LUXEL_REVOKED_BUILDS`. With `LUXEL_NODES > 1` in production a list that is not `shared` refuses the start (`LUXEL-S004`). | verified, `packages/gateway/src/host.ts:1323`, `1161-1162` |
| At start the host reads the list once and does not start when its own digest is listed (`LUXEL-S064`). The read is awaited with no handler around it, so a list that cannot be read stops the start. | verified, `host.ts:1451-1452` (the effect of a failed read was read, not run) |
| After start a timer reads the list every `LUXEL_REVOCATION_POLL_MS` (default 5 000). A listed digest sets a process flag that is never cleared, and logs `luxel.revoked` once with the first 12 characters of the digest. | verified, `host.ts:1455-1466` |
| **A node that cannot read the list keeps its last decision and says nothing**: the rejection handler of the poll is empty. No line is logged, nothing on `/healthz` changes. | verified, `host.ts:1463` |
| The request path reads no store for this: every request tests the process flag and, when set, answers a plain-text 503, `/healthz` included. | verified, `host.ts:1640-1646` |
| An entry that is not this node's digest is ignored (`list.includes(digest)`). | verified, `host.ts:1452`, `1460-1461` |
| Who can write: whoever can run `luxel revoke` with the app's bindings and a database credential that may insert into the table. The command imports the app's bindings module. | verified, `packages/cli/src/provenance.ts:221-227` |
| What is recorded: the digest and a time. Not who, not why. The command prints one line of text; it has no `--json`. | verified, `packages/postgres/src/index.ts:620`, `packages/cli/src/cli.ts:203` |
| The convergence proof is three nodes of one build plus one of another, `LUXEL_REVOCATION_POLL_MS=200`, asserting one second after the command. It is in `tests/security`, not `tests/cluster`. | verified, `tests/security/provenance.test.mjs:248-347` |

### What the gateway already knows about a request

- **Every business event enters through one function.** `handleEvent` (`packages/gateway/src/gateway.ts:990`) for a
  session's events and `handleStaticEvent` (`gateway.ts:1470`) for a static public view's forms. Both call the
  adapter at one place (`gateway.ts:1103`, `1531`). verified.
- **Read or write is in the manifest.** The compiler writes `read: true` on an event whose contract policy says
  `effect: 'read'` (`packages/compiler/src/build.ts:877`); everything else is a write (ADR-068 decision 1,
  `docs/adr/ADR-068-stale-version-on-writes.md:22`). The wire decoder and the gateway take the body's shape from
  that flag (`packages/protocol/src/wire.ts:174`, `gateway.ts:1415`): a read carries no event id. The manifest is a
  build file under the signed provenance (`docs/adr/ADR-048-provenance.md:19-22`). verified.
- **What the read flag does not prove.** A read handler of the framework's adapter runs on `store.read` with
  `readOnly: true`, which a store SHOULD run in a READ ONLY transaction (`packages/server/src/index.ts:901-905`,
  `2145-2147`), and `luxel check` refuses a read handler that writes (`LUXEL-E055`,
  `packages/check/src/read-check.ts:623`, `761`). It is a SHOULD and a static check. The reserved "load again" read
  runs the view's load, **not** on a READ ONLY transaction (`server/index.ts:2146-2147`). A hand-written adapter
  gives up the framework's paths altogether (`docs/security/threat-model.md:89-92`). verified.
- **Sessions open in five places**: a visitor session on the state route (`gateway.ts:939`), a visitor session for a
  page (`gateway.ts:2335`), a sign-in returned by an event (`gateway.ts:1165`) or by a static form (`gateway.ts:1559`),
  and the identity gate under `gateway-jwt` (`host.ts:1718`, `packages/gateway/src/identity.ts:725-790`). verified.
- **Push does not exist at the base.** No package source produces `text/event-stream` except the development
  server (`packages/cli/src/dev.ts`), and `GAPS.md:198` records it as missing. ADR-060 is accepted in direction
  only. The long-lived answers that do exist are an answer in parts (`gateway.ts:1208`) and a streamed page
  (`host.ts:2174`, `2256`), both bounded. verified.
- **Logs are a closed list.** Events, fields and reasons are fixed sets, the keys written are the allowlist's own,
  and "no path, query, message, stack or app-chosen name reaches a line" (`packages/gateway/src/log.ts:1-3`,
  `11-25`, `31-48`, `87-131`). A view id, an event name and a user id are app-chosen values. verified.

## Where the code contradicts the request

1. **"Only revoking the build stops an attack in progress."** Ending a user's sessions also does, for one account
   (`incident-response.md:33-35`). The gap this ADR fills is narrower: nothing today stops one action, one view or
   all writes while the rest keeps working.
2. **Containing one session.** The operator has no name for a session: the store keeps only the hash of a session
   id (`incident-response.md:36-37`) and no log field carries a session (`log.ts:87-131`). The per-session lever
   is not buildable as asked; the per-user lever is (decision 4).
3. **"Reads cannot write"** holds for a framework read handler on a store that honours `readOnly`, not for the
   "load again" read, a load, or a hand-written adapter (above). Read-only mode is stated accordingly (decision 3).
4. **Push** is not at the base, so "close the open streams" is a rule for later (decision 19).
5. **What the release after `0.5.0` holds** is not in `ROADMAP.md` at the base (no line names a version); the only
   trace is `CHANGELOG.md:10` ("Planned for `0.5.0`"). What this line depends on is in decision 20. ASSUMPTION
   for what follows `0.5.0`.
6. **The last report in `docs/sprints/`** is `sprint-13.5-report.md` (2026-12-09 at the latest); the 0.3 to 0.5 work
   reports in ADR amendments and release notes. This session's report follows the `docs/sprints/` protocol.
7. **A node without the list** already has a rule, an undeclared one: last known decision, silently
   (`host.ts:1463`). Decision 8 keeps the rule and removes the silence.

## Candidate levers

Value is for the operator in an incident; risk is the risk of building it wrong.

| # | Lever | Stops | Leaves working | Depends on | New state | Value | Build risk | Verdict |
|---|---|---|---|---|---|---|---|---|
| A | **Read-only** | Every event the manifest does not declare a read | Pages, loads, reads, parts, sign-out | The read flag in the signed manifest | One entry | High | Low to medium (sign-in is a write; see decision 3) | **Build first** |
| B | **One event off** | That event of that view, read or write, on every surface bound to the view | Everything else | Closed set of declared events; one event entry point | One entry: view id, event name | High | Low | **Build first** |
| C | **One view off** | The view's state, its events, its parts, and pages that mount it | Other views | View ids are declared; the state and event routes name the view | One entry: view id | High | Medium (pages with several views; cached static pages) | **Build first** |
| E | **One user read-only** | That user's write events, on every session they hold | Their reads; everyone else | The session's `userId` is resolved before the event | One entry: user id | Medium | Medium (a user id in the shared list; visitors have none) | **Build second** |
| D | **No new sessions** | Visitor sessions, sign-ins, gateway-identity opens | Sessions that exist | The five open sites | One entry | Medium | **High**: five sites, and the `gateway-jwt` open has an order that took ten blind reviews (`docs/sprints/sprint-13.5-report.md:20`) | **Build third, after its own review** |
| G | New dynamic surfaces off | Registering a surface | Views and surfaces that exist | `surfaceStore` (`host.ts:1160`) | One entry | Low to medium (only apps with agents) | Medium | Deferred; C already stops a surface's contract view |
| F | One session read-only | — | — | — | — | — | — | **Discarded**: no operator-visible name for a session (contradiction 2) |
| H | Answers whole instead of in parts | Nothing an attacker uses | — | — | — | None | — | Discarded: not a security control |
| I | Tighter rate limits at run time | Volume, not an action | — | The limiter bindings | A multiplier per limiter | Low | Medium (limiter state is in its own store) | Discarded for this line: a proxy does it as well |
| M | Reuse `sessionsFrozen` | — | — | `gateway.ts:467` | — | — | — | Discarded: it is the identity outage switch, answers 503 and also refuses writes (`gateway.ts:453`, `2177`) |

What each built lever does **not** stop:

- A: reading (exfiltration through reads continues); a write hidden in a load or a hand-written adapter's read;
  writes already admitted; the framework's own bookkeeping (sessions, limiter counters, the replay guard).
- B, C: the same data or effect reached through another event or view; a public static page already in a shared
  cache; anything outside luxel-host (the app's backend, other consumers of its database).
- E: that user's reads (a stolen session keeps reading: for a stolen session `revokeUser` is the better lever);
  the same person under another account; a visitor.
- D: sessions that already exist, stolen ones included.

## Decision

### The model

1. **Containment is an admission control on the gateway, read from memory.** Each node holds one immutable
   snapshot of the active entries. A request asks the snapshot before the adapter is called. A request admitted
   before the node applied an entry finishes; a request refused did nothing. Containment never changes
   `/healthz`'s status, never ends a session and never stops the process: the strongest thing an entry can do is
   refuse work, and a balancer keeps the node.
2. **Levels and their targets.** `read-only` (no target), `event` (a view id and an event name, as the manifest
   declares them), `view` (a view id), `user` (a user id, read-only for that user), `sessions` (no target, no new
   sessions). An entry applies to every node sharing the list, whatever its build. Entries add up; the most
   restrictive answer wins. `event` and `view` match a dynamic surface through its contract view as well as its
   own id (`gateway.ts:1051`, `1056`), so a surface is not a way around either.
3. **What "write" means.** An event whose manifest declaration lacks `read: true`. An undeclared kind is a write.
   The classification is the signed manifest's, not the adapter's, so no adapter can relabel an event. What an
   adapter can do is write inside something declared a read; read-only mode does not see that. Consequences
   stated for the operator:
   - a **sign-in is a write** (it is an event that returns `signIn`, `gateway.ts:1165`, `1559`), so read-only
     mode also stops sign-ins. The gateway cannot tell an event that only signs in from one that also writes;
   - `POST /_luxel/logout` is not an event and stays open; an event that ends its own session is a write and is
     refused;
   - `luxel check` gains nothing here: the existing `LUXEL-E055` is what keeps a framework read honest.
4. **Per user, not per session** (contradiction 2). The list stores the user id as the session store already does
   (`packages/postgres/src/index.ts:217`). A visitor has no user id and is not addressable.

### Where the state lives

5. **A sibling list, not an extension of the revocation list.** A new binding `containment` with its own contract
   (`kind`, `shared`, `read()`, `contain(entry)`, `release(id)`), a memory implementation, and
   `createPgContainmentList` in `@luxel-framework/postgres` (table `luxel_containment`, plus the audit table of
   decision 15). Reasons: a revocation is permanent and names a build, containment is reversible and names things
   inside an app; `RevocationList.list()` returns digests and existing custom lists implement exactly that
   (`support.ts:721-727`); and separate tables let a database grant containment to a role that cannot revoke a
   build, and the reverse. With `LUXEL_NODES > 1` in production a `containment` binding that is not `shared`
   refuses the start, as `revocations` does (`host.ts:1162`). A host with no binding has no containment; the
   command says so, as `luxel revoke` does (`cli/provenance.ts:225`).
6. **Zero store reads on the request path.** The node reads the containment list in the same timer tick as the
   revocation list (`host.ts:1457`) and swaps the snapshot. A request costs one call that returns the snapshot and
   at most four set lookups. Added cost per poll: one more query per node (estimate; criterion C-9 measures both).
   The list is capped at 256 active entries; the command refuses more.
7. **Convergence.** An entry holds on a node from its first successful poll after the write: at most one
   `LUXEL_REVOCATION_POLL_MS` plus the query, on every node sharing the list. A release converges the same way.
   Not instant, and not transactional with requests in flight.

### The rules every control of this line shares

8. **A node without the list keeps the last list it read, entirely, for as long as it cannot read.** It neither
   drops entries nor adds refusals, and it does not answer 503. It applies to build revocation too, which already
   behaves so. What changes is visibility: the first failed poll logs `luxel.control.list` (`reason:
   list-unreadable`), the line repeats once a minute with `staleMs`, the first good poll logs `list-readable`,
   and `/healthz` gains a field `controls: "ok" | "stale"` with its HTTP status unchanged. Why this rule:
   - **503 on an unreadable list** turns the list into a switch for the whole host: an outage of the store, or
     anyone who can make it slow, would stop every node. Containment must not become a cheap way to take the host
     down.
   - **Turning off only the doubtful** has no definition: a node that cannot read does not know what is doubtful.
   - **Last known** keeps every restriction the operator already made, which is the case that matters during an
     incident, and loses only entries written during the outage, which the operator can see (the line above) and
     answer with the lever that needs no list: `LUXEL_REVOKED_BUILDS` and a restart, or the balancer.
   A node that has **never** read the list does not start, as today (`host.ts:1452`): a node not yet serving
   denies nothing.
9. **Unknown entries.** Each row is validated on its own; a bad row never voids the others.
   - An unknown **level** (written by a newer command) is not applied, and is logged (`unknown-level`, with a count).
   - A **target this node's build does not declare** (a view or event of another build) is not applied on this
     node, and is logged (`unknown-target`). The command validates names against the build it runs in and refuses
     an undeclared name unless `--any-build` is given.
   - More than 256 entries, or a list that does not parse as a whole, counts as unreadable (rule 8).
   Unknown is never read as "refuse everything": that would let one malformed row stop the host.
10. **Fail open or closed, per failure.**

    | Failure | Decision | Why |
    |---|---|---|
    | The store is down while nodes run | Neither: last known list (rule 8) | Keeps what was contained; cannot be used to stop the host |
    | A node cannot read the list at start | Closed: it does not start | Same as today; nothing in service is denied |
    | Clocks disagree | No node clock is used | `at` and an entry's expiry are the store's clock, evaluated in the list query. During rule 8 an expiry does not fire: the entry stays |
    | A rolling upgrade with nodes older than this ADR | Open on those nodes, and said | They do not read the list. The old nodes are another build, so the operator's lever for them is `luxel revoke <old digest>`. The guide says not to rely on containment until every node runs a version that has it |
    | Unknown level or target | Open for that entry on that node, logged | Rule 9 |
    | The command cannot write | Nothing changes; non-zero exit | No half-applied entry: the entry and its audit row are one transaction |
    | A release written by mistake, or a containment written by mistake | Reversible within one poll (decision 16) | — |

### Where each request is checked

11. **Session events** (`handleEvent`). After the session, CSRF, view token, sign-in limits and the session recheck
    have passed (`gateway.ts:1025-1089`), and before the adapter is called (`gateway.ts:1103`). A request that
    would have been refused today gets the same refusal as today: containment tells nothing to a caller without
    a valid session and token. Order of the tests: `view`, `event`, then for a write `read-only` and `user`.
12. **Static forms** (`handleStaticEvent`). After the form token and the limits (`gateway.ts:1487-1501`) and
    **before the single-use claim** (`gateway.ts:1503`), so a refused form does not spend its token.
13. **State, pages, parts, surfaces.**
    - State route: a `view` entry refuses before the load (`gateway.ts:965`; `918` for a static view) and before a
      visitor session is opened for it (`gateway.ts:939`). `read-only` and `user` do not touch it.
    - Pages: a page that mounts a contained view answers a fixed plain-text refusal, like the host's other
      whole-page refusals (`host.ts:1644`). A static page already in a shared cache keeps being served there; its
      form is refused at the event.
    - Parts: the follow-up read of a load in parts is the reserved read (`packages/protocol/src/reserved.ts:26`):
      it continues under `read-only` and `user`, and is refused under `view`. An answer already being sent in
      parts asks again before each part (`partAllowed`, `gateway.ts:1314-1326`); a `view` or `event` entry that
      lands meanwhile stops the remaining parts with the existing `part-refused` ending (`log.ts:45`).
    - Dynamic surfaces: rule 2. Registering a new surface is not contained (lever G, deferred).
    - `sessions` (third step): one test at each of the five open sites. Its design is a separate review.
14. **A write that already claimed its event id commits.** The check runs before the adapter, so before the claim.
    If an entry is applied while a write is between the claim and the commit, the write finishes. Reasons:
    - ADR-067's last check before COMMIT exists for session liveness, only under gateway identity and only on a
      store that declares the hook (`docs/adr/ADR-067-event-store-before-commit.md:19-26`). Putting containment
      there would make it hold on some stores and adapters and not on others.
    - ADR-068 stores a write's refusal under its event id and answers a replay with the stored answer
      (`ADR-068-stale-version-on-writes.md:26`, `34-36`). A containment refusal stored that way would outlive the
      containment. Refusing before the claim stores nothing: the same event id can be sent again after release
      and runs once.
    - The window is one poll plus the time of a request in flight, and it is stated, not hidden.

### The operator

15. **Who can contain, and the record.** The credential is the database role the command connects with; the
    framework cannot check a person. The guide recommends: the host's role may only SELECT the containment
    tables, and a separate responder role may write them, so a compromised host process cannot release itself.
    Every change writes, in the same transaction as the entry, one row of `luxel_containment_log`: the entry id,
    `contain` or `release`, the level and target, the store's time, the database's own `session_user`, and the
    `--actor` label the operator must give (self-declared, recorded as such). Rows are never updated or deleted
    by the framework. Each node logs its own view of it (decision 18), with the entry id and no target.
16. **The command**, in the shape of `luxel revoke` (`packages/cli/src/cli.ts:54`, `202-203`; same bindings, same
    `--out`):

    ```
    luxel contain read-only            --actor <label> [--for <30m|2h>] [--ref <ticket>] [--json]
    luxel contain event <view> <event> --actor <label> […]
    luxel contain view <view>          --actor <label> […]
    luxel contain user <userId>        --actor <label> […]
    luxel contain sessions             --actor <label> […]        (third step)
    luxel contain --list [--json]
    luxel release <entry-id> | --all   --actor <label> [--json]
    ```

    `--json` prints one object: `entry`, `level`, `target`, `at`, `expiresAt`, `store`, `active` (how many entries
    are active after the change). Exit 0 on a change, 3 when there was nothing to change, 1 on failure. A mistake
    is undone with `luxel release <entry-id>`; an entry is never edited. `--for` is optional; without it an entry
    lasts until released.

### What the person receives

17. **A coded refusal the current runtime already shows.**
    - Code: a new protocol code **`CONTAINED`**, recovery `retry`. The runtime's decoder accepts any code of
      `[A-Z_]{1,32}` (`packages/protocol/src/wire.ts:433`), paints the message in the action's status zone
      (`packages/runtime/src/core/context.ts:291-297`, `437`) and, for `retry`, keeps the write's event id for the
      person's next identical send (`context.ts:435`). Nothing in `context.ts` retries by itself. verified.
    - HTTP status: **403**, not 503. A 503 from an upstream is what proxies use to eject a node or to retry
      elsewhere; containment must not look like a failing node. No `Retry-After`: the host does not know when the
      operator will release, and inventing a time invites retry storms.
    - Text, fixed, in the gateway's language (`gateway.ts:1005`, `1025`): "Esta acción no está disponible
      temporalmente." For a page: the same sentence as plain text.
    - **Controls do not look disabled in the first version.** The message appears when the control is used, and
      only where the action declares a status zone (`context.ts:293-294`). The grammar has `disabled`
      (`packages/protocol/src/messages.ts:199`), so a later step can let the server project it on the next load;
      that changes what a load returns and is left as a question (Q5).

### Visibility

18. **Additions to the closed list of `log.ts`.** No target, user or view name is ever logged; the entry id joins
    a line to the audit row.
    - Events: `luxel.containment` (a node's snapshot changed), `luxel.control.list` (the list's readability, for
      both lists).
    - Reasons: `containment-applied`, `containment-released`, `containment-expired`, `unknown-level`,
      `unknown-target`, `list-unreadable`, `list-readable`, and for the refused request `contained-read-only`,
      `contained-event`, `contained-view`, `contained-user`, `contained-sessions`.
    - Fields: `level` (one of the five), `entry` (`c-` and 12 hex), `active` (count), `staleMs` (amount),
      `containment` (the binding's kind, on `luxel.start` beside `revocations`, `host.ts:2350`).
    - A refused request is the existing `luxel.request` line with `code: CONTAINED` (`gateway.ts:901`) plus its
      `reason`.

### Push, version, documents

19. **Push.** Not at the base (context). When ADR-060 is built, containment joins its per-answer authorization
    (`docs/adr/ADR-060-push-sse.md:38-41`) and, in the tick that applies an entry, the node closes the open
    streams of a contained view, and those of a view whose contained event is the read the stream's answers come
    from. Bound: one poll plus the sweep. `read-only`, `user` and `sessions` close nothing: a stream carries
    reads. The page then falls back to polling, whose reads are refused; the push design must not let that poll
    run faster than `pollMs`. Until push exists the only long answers are parts (decision 13) and a streamed
    page, which finishes.
20. **Version: `0.6.0`.** It adds a binding, two commands, a protocol code and log vocabulary: a minor, not a
    patch; and `0.5.0` is closing its gate on other work. What it needs from `0.5.0`: the
    public-types gate (`CHANGELOG.md:43-47`), under which the new exports are listed in its allowlist; and the
    final shape of `host.ts` and `parts.ts`, which `0.5.0` touches (`CHANGELOG.md:18-22`). Nothing functional.
    Order inside the line: (1) list, poll, rule 8's visibility, levels A, B, C, the commands and the audit;
    (2) level E; (3) level D after its own review. Each step is releasable alone.
21. **Document rows, written with the implementation, not now.**
    - `incident-response.md`: a fifth lever row, "Containment (`luxel contain …`) | Refuses writes, one event,
      one view or one user's writes on every node within a poll | Those actions answer 403 `CONTAINED`; nobody is
      signed out", and a section "Something is being abused and the build is sound".
    - `threat-model.md` §5.4: "An action or view being abused while the build is sound | `luxel contain`:
      refused on every node within a poll; audit row per change | `containment.test.mjs`", and in §6 that
      containment does not stop reads under `read-only`, nor a write inside a load.
    - `GAPS.md`: the limits listed under "What this does not cover".

## Acceptance criteria (to freeze on acceptance)

Amended by Amendment 1: C-4 leaves the first delivery, C-10 and C-15 are rewritten, C-16 to C-24 are added, C-9 is annotated.
Amended by Amendment 2: C-10, C-15, C-16 and C-19 are rewritten; C-21 carries its result.
Amended by Amendment 3: C-11 and C-22 are rewritten; C-2, C-12, C-17 and C-20 are extended. No criterion is added: the
count stays 24.

Proposed test files: `tests/security/containment.test.mjs` (hosted, beside `incident.test.mjs`),
`tests/cluster/containment.test.mjs` (three nodes on PostgreSQL), `tests/security/critical/containment.test.mjs`
(in-process, in the mutation kill set), `examples/bench/containment-cost.mjs` (Luxel only, like
`provenance-cost.mjs`).

| # | Criterion | Test | Measured |
|---|---|---|---|
| C-1 | Under `read-only` every event without `read: true` is refused 403 `CONTAINED` and its handler never runs; pages, state, reads and parts answer as before | security | Handler call count is 0; row counts in PostgreSQL unchanged |
| C-2 | An `event` entry refuses that event and no other, on its view and on a surface bound to it. **(A3.8)** The command refuses a reserved event name (`luxel.load`), with or without `--any-build`, and writes nothing | security | — |
| C-3 | A `view` entry refuses the view's state, events and page; other views answer | security | — |
| C-4 | **Not in the first delivery (A1.8).** A `user` entry refuses that user's writes on two sessions; their reads and another user's writes pass | security | — |
| C-5 | A refused static form does not spend its token: the same token works after release | security | — |
| C-6 | A refused write claimed nothing: the same event id sent after release runs exactly once | security | Event store rows |
| C-7 | A caller without a valid session or token gets today's refusal, byte for byte, with and without an entry | security | Response diff |
| C-8 | On three nodes, each entry and each release holds on every node within one poll | cluster | Time from the command's exit to the first refusal on each node, at `LUXEL_REVOCATION_POLL_MS` 200 and 5 000 |
| C-9 | Added cost. **(A1.9)** An estimate until this runs; it enters neither `docs/claims.md` nor any public text before | bench | Per request with no entry, with one, with 256; queries and writes per poll per node |
| C-10 | **(A2.1)** A node that cannot read a list keeps its entries, logs `list-unreadable` and shows `controls: stale`. Past the ceiling it logs the error line and refuses every write with 403 `CONTAINED`, while pages, state, reads and `/healthz` (200) answer as before. The first good read applies the new entries and accepts writes again | cluster | Time from the first failed read to the first refused write, against the configured ceiling |
| C-11 | **(A3.9)** An unknown level and an undeclared target do not change what the valid entries refuse, and are logged. A malformed target cannot be saved: the command refuses it and the table's constraint refuses the row. A node that reads a malformed row applies nothing of that read: it keeps the list it had, entirely, and follows rule 8 (`list-unreadable`, `controls: stale`, writes refused past the ceiling) until a read without that row | security, cluster | — |
| C-12 | Every change leaves one audit row with level, target, store time, database role and actor; a node's lines carry the entry id and no target, view, event or user value. **(A3.6)** On a `luxel.containment` line the entry's level is the field `control`; the line's `level` is its severity, as on every other line | security + log sweep | — |
| C-13 | Every runtime module has the hash it has at the base, and the page of an app with no entry is byte-identical | conformance | Hashes |
| C-14 | Mutation: with any one check removed (each level, the static form's order, the part check, the poll's swap), the suite fails | `tests/mutation` group `containment` | Survivors: 0 |
| C-15 | **(A2.1)** No entry and no stale list, at any age, changes `/healthz`'s status or makes a node answer 5xx | cluster | — |
| C-16 | **(A2.1)** The same ceiling holds for the build revocation list, on a host with no containment binding too: past it writes are refused and reads continue; a digest revoked meanwhile stops the node on the first good read. A ceiling of 0 is refused at start in production (A2.3) | cluster, `tests/conformance/start-up-codes.test.mjs` | — |
| C-17 | **(A1.4)** In production a host whose database role can write, owns or can alter a containment table does not start, with the new start code and no value in the message; in development it starts and logs the warning. **(A3.2)** A host whose containment tables do not exist does not start, in any environment, with a start code of its own whose text names `luxel contain --init` | security, cluster, `tests/conformance/start-up-codes.test.mjs` | — |
| C-18 | **(A1.4, A1.6)** With the grants of the guide, the host's role can read the containment tables and write only the confirmations table; a write to any other containment table from the host's connection fails in PostgreSQL | cluster | — |
| C-19 | **(A2.4)** `luxel revoke` leaves an audit record with the digest, the store's time, the database role and the actor label, `unset` when none was given; `luxel contain` and `luxel release` without `--actor` change nothing and exit non-zero; a revocation list without the audit refuses nothing it accepted before | security | — |
| C-20 | **(A1.6)** On three nodes the command reports three nodes applied; with one node stopped from reading it reports two applied and one pending and exits with the "not everywhere" code; a node that never confirms is counted as missing against `--nodes`. **(A3.7)** Exit 0 only when at least one node was seen and every node seen applied the change; with no node seen the change is written and the command ends with its own exit code, "written, not confirmed". **(A3.4)** A node that stopped in order no longer counts as seen | cluster, security | Time from the write to the last confirmation |
| C-21 | **(A1.7, A2.7)** The runtime at the base, unchanged, given a 403 whose body is a `CONTAINED` refusal, puts the fixed text in the action's status zone as an error, ends the busy state and reuses the event id on the next identical send; and adding the code to the protocol's list changes no runtime module. **Unit half and hashes: run, passed (A2.7).** The e2e half (the text as the DOM and the Visual renderer paint it) is NOT RUN | `packages/runtime/test/contained.test.ts`; one `tests/e2e` case | Module hashes equal to the base: equal, 10 of 10 |
| C-22 | **(A3.1; replaces the A1.1 text)** Containment goes by the event's declaration. Under `read-only`, and past the stale ceiling, a sign-in the app declares a read is accepted and one it declares a write is refused; a signed-in session keeps reading. An `event` entry on the sign-in event refuses the sign-in with `CONTAINED`, in a session's event and in a static form (whose token is not spent: it works after the release), while the sessions that exist keep working | security, cluster | — |
| C-23 | **(A1.9)** An entry without `--for` never expires. An entry with `--for` stops being applied on every node at its first read after the store's clock passes the expiry, whatever the nodes' own clocks say (one node's clock set ahead and one behind); the audit then holds an `expire` row with the expiry's time; `luxel contain --list` shows the time left before it | cluster | Time from the expiry to the last node's release |
| C-24 | **(A1.9)** `/healthz` carries `controls` with the value `ok` or `stale` and nothing else about containment: its body is identical with no entry, with one and with 256 | security | Response diff |

Level D's criteria are frozen with its own review.

## What a REST app with feature flags and a WAF already has

- **Read-only.** A flag in a middleware that refuses non-GET methods does it, and a WAF can do it by method. It is
  as good as the app's discipline about GET. Luxel's difference: the read/write split is declared per event,
  checked at build and signed, so the list of what read-only stops is known before the incident. A real but
  **small** advantage; it disappears for writes hidden in loads.
- **One action or one page off.** A flag per route or a WAF rule per path does it, with instant propagation, a
  UI, roles and an audit trail that are better than a command and a five-second poll. Here Luxel starts
  **behind**: every event is `POST /_luxel/event` with the event as a position in a JSON array, so a WAF cannot
  tell one action from another. This ADR brings parity, not an advantage. What the model adds is completeness:
  the events are a closed, declared set that all pass one function, so there is no route someone forgot to wrap
  in a flag.
- **No new sessions, one user.** Parity at best; an identity provider usually does both better.
- **Depends on the model**: nothing to redeploy or invalidate in the browser, because no app logic is there; the
  refusal is shown by the universal runtime with no new bytes; the entry names come from a signed manifest, so
  the command can refuse a name that does not exist.
- Nothing here is a claim about any third party's incident.

## What this does not cover (for `GAPS.md`)

- Reads under `read-only` and `user`: data keeps being readable.
- A write inside a load, inside the "load again" read, or inside a hand-written adapter's read.
- A write admitted before the node applied the entry; up to one poll of delay on every node.
- Nodes older than this ADR, and a node whose store is unreachable for entries written meanwhile.
- A static page in a shared cache; anything that reaches the app's data without luxel-host.
- One session; a visitor; the same person under another account.
- Who the operator is: the record holds a database role and a self-declared label.
- A compromised host process or a database credential that can write the list (it can release).
- Controls that look enabled until used; an action with no status zone shows no message.
- A poll of a contained view keeps asking every `pollMs` and is refused each time.

## Open questions for the owner

1. **Levels.** Build A, B, C first, E second, D third after its own review, and drop per-session (F)?
2. **Sign-in under read-only.** Accept that read-only stops sign-ins, or add a declared "signs in only" property
   to an event (a contract and manifest change, so a protocol question)?
3. **Status and code.** 403 with a new code `CONTAINED` (proposed), 503 with `Retry-After`, or the existing
   `FORBIDDEN` with no protocol change? A new code needs your call on the protocol number.
4. **Rule 8.** Last known list, forever, with a visible stale state. Do you want a ceiling after which a stale
   node does something else? The proposal is no ceiling.
5. **Disabled controls.** Leave them enabled until used (proposed), or let the server project `disabled` on the
   next load in a later step?
6. **Expiry.** Keep the optional `--for`, or make every entry permanent until released?
7. **Health.** Is `controls: "ok" | "stale"` on the public `/healthz` acceptable? It says nothing about whether
   anything is contained.
8. **Roles.** Recommend, or require at start, that the host's database role cannot write the containment tables?
   Today the host's role creates the revocation table itself (`packages/postgres/src/index.ts:604`).
9. **Version.** `0.6.0`, and should step 1 wait for the load test and query inventory the roadmap puts first
   (`ROADMAP.md:116`)?
10. **`luxel revoke`.** Give it `--json`, `--actor` and an audit row in the same release, and log its failed
    polls (rule 8 already covers the last)?

## Could not be verified

- That adding `CONTAINED` to the protocol's code list leaves every runtime module's bytes unchanged. The decoder
  uses a pattern, not the list (`wire.ts:433`), but only a build proves it (C-13). If a module's hash changes,
  work stops and the owner decides.
- That no runtime module outside `packages/runtime/src/core/context.ts` reacts to recovery `retry` (only the core
  and the top-level sources were searched).
- What a failed list read at start reports to the operator (read at `host.ts:1452`, not run).
- The per-request and per-poll costs: estimates until C-9.
- How a store outage affects the rest of the request path today (sessions and limiters share the database in the
  reference setup); rule 8 does not depend on it.
- The scope of the release after `0.5.0`.

## Amendment 1 (owner, 2026-12-25)

The owner accepted the ADR with these changes and answered every open question. Where this section and the text
above it disagree, this section wins. Still a design: no code. Citations are at the same base commit and carry the
same labels. The amendment is closed: no acceptance criterion waits for an answer.

### A1.1. Read-only stops sign-ins in the first version (question 2)

Decision 3 stands as written: under `read-only` a sign-in is refused like any other write, and no "signs in only"
property is added to the contract or the manifest. The limit is recorded in `GAPS.md` as the priority limit of this
line: in a long containment sessions expire and nobody can sign in, so read-only drifts toward "nobody in" without
the operator doing anything. The guide will say it next to the command. Criterion C-22 states it as a limit, not as
a goal met.

### A1.2. 403 with `CONTAINED` and a fixed text (question 3)

Decision 17 stands: HTTP 403, code `CONTAINED`, recovery `retry`, the fixed text, no `Retry-After`. The owner chose
the new code over the existing `FORBIDDEN`. The protocol number a new code takes was part of question 3 and was not
answered; it is listed under "Left by the amendments" and blocks no criterion.

### A1.3. A ceiling on serving with an old list (question 4)

Rule 8 changes. A node that cannot read a list keeps the last list it read **up to a ceiling**. When the ceiling
passes, the node **fails `/healthz`** (HTTP 503), beside the existing `draining` and `clock-skew` answers
(`packages/gateway/src/host.ts:1890-1898`). Requests that still reach the node are answered from the last list; the
node does not refuse them itself. The first good read brings `/healthz` back. Decision 1 and rule 10 change
accordingly: an **entry** never changes `/healthz`; a **list unreadable past the ceiling** does.

- Setting: `LUXEL_CONTROL_STALE_MAX_MS`, a whole number of milliseconds, checked at start like the other integers
  (`host.ts:1072`).
- **Proposed default: 300 000 (five minutes)**, 60 polls at the default interval. It is longer than a database
  failover or restart, so a short outage ejects no node; it is short enough that a node cut off from the list does
  not serve for an incident's length on a list it cannot refresh. A value below twice `LUXEL_REVOCATION_POLL_MS`
  is refused at start (one slow read must not eject a node).
- The time is counted on the node's monotonic clock from its last good read. No wall clock is compared.
- **Build revocation: yes, the same rule and the same ceiling**, each list with its own count. The base block asks
  for one rule for every control of this line; and the revocation list is where a stale node costs most: a node
  that cannot read it keeps serving a build the operator revoked, forever and silently (`host.ts:1463`, verified).
  This changes the behaviour of every host with a shared revocation list, with or without containment, so the
  release notes carry it under "behaviour to review".
- What this costs, said plainly: every node reads the same store, so an outage longer than the ceiling fails
  `/healthz` on **all** nodes at once and a balancer may take the whole host out. Before the ceiling, making the
  store unreadable cannot stop the host through these controls; after it, it can. The guide says so with the
  setting.
- Criteria: C-10 and C-15 rewritten, C-16 added.

### A1.4. The host's role may not write the containment tables (question 8)

- **Production:** at start, after the first read of the list, the host asks the list whether its own connection
  can write it. If it can, the host does not start: a new start code, **`LUXEL-S066` (`containment-writable`)
  proposed** (S066 to S069 are unused at the base; the number is confirmed at implementation), with closed
  parameters and no value, as `LUXEL-S004` has (`host.ts:1162`). **Development:** the host starts and logs
  `luxel.control.list` with reason `list-writable`.
- The contract gains `writable(): Promise<boolean>`. The PostgreSQL list answers true when the connection's role
  holds INSERT, UPDATE, DELETE or TRUNCATE on `luxel_containment` or `luxel_containment_log`, owns either, or is a
  superuser (an owner can grant itself). A list in production that does not implement the question is refused
  with the same code: the host cannot show what it was asked to show.
- **Consequence the code forces:** today a list creates its own table from the host's connection
  (`packages/postgres/src/index.ts:604`), which makes the host's role the owner. So the host must **not** create
  the containment tables. They are created by the operator's role with `luxel contain --init` (new), which also
  prints the grants for the host's role: SELECT on the two tables, INSERT and UPDATE on the confirmations table of
  A1.6. A host that finds no table does not start (rule 8: never read).
- Criteria: C-17, C-18.

### A1.5. An audit of who revokes, in the same version (question 10)

`luxel revoke` records who, in the release that ships containment.

- `RevocationList.revoke(digest, by?)` takes an optional second argument, so a custom list written against today's
  contract (`packages/gateway/src/support.ts:721-727`) keeps working and records nothing.
- The PostgreSQL list adds to `luxel_revoked_build` the store's time, the database's `session_user` and the actor
  label, with `ADD COLUMN IF NOT EXISTS` as the session store already does (`packages/postgres/src/index.ts:222`).
  The row stays the single record: a revocation is never undone, so it needs no separate log.
- `luxel revoke` gains `--actor <label>` and `--json`. The database role is always recorded.
- The node's `luxel.revoked` line is unchanged (`host.ts:1460`): it names the build, never a person.
- Criterion: C-19.

### A1.6. The command reports how many nodes applied the change

- A third table, `luxel_containment_ack`, **the only containment table the host can write**. One row per running
  node: a random node id made at start (`n-` and 12 hex, never a host name or an address), the first 12 characters
  of its build digest, the number of the last change it applied, how many entries it did not apply as unknown
  (rule 9), and the store's time. A node writes its row after each good read. Cost: one statement per node per
  poll, none per request (estimate; C-9 measures it).
- Each change gets a number from one sequence, written with the entry and its audit row (decision 15). "Applied"
  means a node's row carries that number or a later one.
- The command, after writing, waits (`--wait <ms>`, default 15 000) and prints, also in `--json`:
  `nodes: { seen, applied, pending, unknown, missing }`. `seen` is the nodes whose row is younger than one minute
  by the store's clock. `missing` is `--nodes <n>` minus `seen`, when `--nodes` is given. Exit 0 when every seen
  node applied and none is missing, **4 when not everywhere**; the entry stays written either way. `luxel release`
  and `luxel contain --list` report the same.
- What a confirmation is not: it is the node's own statement. A node older than this ADR writes no row and is
  counted only against `--nodes`; a compromised host process can write a false row. It tells the operator where a
  rolling deployment stands; it proves nothing about a node the operator does not trust. For `GAPS.md`.
- A failed write of a confirmation never affects serving and is logged (`luxel.control.list`, reason
  `ack-failed`).
- Criterion: C-20.

### A1.7. What the runtime does today with a 403 of an unknown code

Read at the base commit, not run.

| Step | What the code does | Evidence |
|---|---|---|
| The request helper | Passes the response to its reader whatever the status; it never tests `response.ok` | verified, `packages/runtime/src/transport/http.ts:40-51` |
| The event answer | Is parsed and decoded from the body for any status; the status is used only in the text of a protocol error | verified, `http.ts:108-116` |
| The decoder | A JSON object is an error answer. The code must match `[A-Z_]{1,32}`: it is **not** compared with the list of known codes. The message is a plain string of at most 512 characters; the recovery is one of four | verified, `packages/protocol/src/wire.ts:126-127`, `430-449`, `533-535` |
| The context | Any error answer goes to `#eventError` with its message; only `refresh` and `full-sync` do more. For `retry` the pending event id is kept | verified, `packages/runtime/src/core/context.ts:435-440` |
| The message | Is set as the status zone's text with status `error`, **only if the action has a status zone**; the busy state ends either way | verified, `context.ts:291-297` |
| DOM and Visual | Both paint a status zone's error text | verified, `packages/runtime/src/renderers/dom.ts:234-237`, `packages/runtime/src/renderers/visual/index.ts:559-570` |

So: **a 403 `CONTAINED` with the fixed text is shown by the runtime at the base with no new byte, where the action
has a status zone** (verified by reading; not run in a browser). The reading also shows:

- An action **without** a status zone shows nothing; its busy state ends (verified, `context.ts:293-295`).
- A refusal on the **state route** is different: a status that is not 2xx is a transport error (`http.ts:79-82`)
  and `resync` swallows it and keeps the current state (`context.ts:487-497`). An open page of a contained view
  shows no message when it reloads its state; the message appears on its next event. verified.
- **ASSUMPTION:** that adding `CONTAINED` to the protocol's code list leaves the bytes of every runtime module
  unchanged. The decoder does not read the list, but only a build shows what the bundler keeps.

The smallest test that settles what reading cannot (criterion C-21): a unit test in `packages/runtime/test` that
gives the unchanged core a fake fetch answering 403 with `{"e":"CONTAINED","m":"…","r":"retry"}` and asserts the
status zone's text, the end of the busy state and the same event id on the next identical send, for the DOM and
the Visual renderer; plus the comparison of every module's hash with the base. It needs no gateway change, so it
runs before anything else is built.

### A1.8. First delivery

Read-only (A), one event off (B) and one view off (C), with the list, the poll, rule 8 as amended, the commands,
the audits (containment and revocation), the role check and the confirmations. One user read-only (E) and no new
sessions (D) are for later sessions: `luxel contain user` and `luxel contain sessions` are not in the first
delivery, a first-delivery node treats the `user` and `sessions` levels as unknown levels (rule 9), and C-4 leaves
the first delivery's criteria.

### A1.9. The other five questions (owner)

- **Question 1, levels.** The order is accepted as proposed: A, B, C, then E, then D after its own review.
  **Per-session containment is discarded.**
- **Question 5, controls.** They stay enabled in the first delivery. The refusal arrives when a control is used,
  with the fixed text of `CONTAINED`. Projecting them disabled on the next load is for a later delivery and is
  noted in `GAPS.md`.
- **Question 6, `--for`.** Kept, under three conditions.
  1. It is optional and never the default: an entry without `--for` lasts until released, and no setting makes an
     expiry implicit.
  2. An expiry is in the audit as one more change. The `contain` row carries the entry's expiry time from the
     start. When the entry expires, an `expire` row is written with the expiry's own time, its own change number
     and no actor. The host cannot write the audit (A1.4), so the row is written by the next command that reads
     the list, `luxel contain --list` included; until then the audit already says when the entry ends.
  3. `luxel contain --list` shows the time each entry has left.

  **Clock: the store's, not each node's.** The list query returns only the entries whose expiry is later than the
  store's own clock, and the time left is computed in the same query. A node compares no time at all: it applies
  what the list returns. Reason, from work that already exists: where the framework lets hosts compare times, it
  had to add a reference clock and a proof. The session store names its backend's clock the reference
  (`packages/gateway/src/session-store.ts:117-121`), each host measures its own clock against it and is not ready
  until the skew is within `LUXEL_OPEN_CLOCK_MARGIN_MS` (`host.ts:1188`, `1580`; `docs/guide/production.md:294`,
  `467`), and a session's deadlines carry that margin (`session-store.ts:162-171`). An expiry judged by each node
  would need the same margin and would still end at slightly different moments on different nodes. Judged by the
  store it needs no margin, ends at one moment, and reaches each node at its next read, like any other change.
  While a node cannot read the list it keeps an expired entry (rule 8): staleness never releases anything.
- **Question 7, `/healthz`.** The field `controls` is accepted with two values only, `ok` and `stale`. It does not
  say whether anything is contained, nor what. Past the ceiling of A1.3 the HTTP status is 503 and `controls` is
  `stale`; no new status word is added for it.
- **Question 9, version.** `0.6.0`, accepted. Building does not wait for the load test. The cost per request stays
  an **estimate** until C-9 measures it, and it does not enter `docs/claims.md` nor any public text before that.

Criteria: C-9 annotated, C-23 and C-24 added.

### Left by the amendments

Points the owner's text did not cover. None blocks a criterion; each has the default the first delivery would take.

| Point | Default taken unless the owner says otherwise |
|---|---|
| The protocol number for a new error code (A1.2) | Decided with the release, as amendment A6 of ADR-073 did for its number |
| Whether `LUXEL_CONTROL_STALE_MAX_MS=0` may mean "no ceiling" (A1.3) | Refused in production |
| Whether `luxel revoke` requires `--actor` (A1.5) | Recommended, recorded as `unset` when absent, so an emergency command written before this release does not fail on a missing flag; required for `contain` and `release` |
| The same role check for the revocation table (A1.4) | Not added. Today the host's role creates and owns that table (`packages/postgres/src/index.ts:604`), so a compromised host process could delete a revocation; noted in `GAPS.md` |

## Amendment 2 (owner, 2026-12-25)

The owner's second set. Where it disagrees with Amendment 1 or the text above, this section wins. The only code
of this amendment is the unit test of criterion C-21, which was run; nothing else is built.

### A2.1. Past the ceiling a node refuses writes; it does not fail `/healthz`

This replaces the `/healthz` part of A1.3. The setting, its default (300 000), its lower bound and the monotonic
count stay as A1.3 has them.

- When a list has been unreadable for `LUXEL_CONTROL_STALE_MAX_MS`, the node:
  - keeps answering `/healthz` with **200** and `controls: stale` (the field says `stale` from the first failed
    read, so it can be watched before the ceiling);
  - logs **one error line** (`luxel.control.list`, reason `list-stale-ceiling`), repeated once a minute while it
    lasts;
  - **refuses writes as if `read-only` were in force**: the same check at the same places (decisions 11 and 12),
    the same 403 `CONTAINED` and fixed text, with the log reason `contained-stale`. Reads, pages, state and parts
    continue. A sign-in is a write and is refused (A1.1).
- The first good read lifts it, in that tick.
- **It holds for both lists**, the containment list and the build revocation list, each with its own count. A host
  that binds only a revocation list gets the same behaviour.
- A node that has never read a list still does not start (rule 8).
- Recorded in `GAPS.md`: **an isolated node can serve reads and pages of a revoked build**, for as long as it
  cannot read the list, with `/healthz` at 200.

**Do the control list and the event store share a database?** Read at the base:

| Configuration | What the code says | Evidence |
|---|---|---|
| The framework | Ships no PostgreSQL event store. The event store is the app's binding; with several nodes the host asks only that it declare `shared: true`. Nothing ties it to the database of the lists | verified, `docs/adr/ADR-067-event-store-before-commit.md:30`, `packages/gateway/src/host.ts:1161-1163` |
| The starter template | One node: a memory event store. Its commented several-nodes block builds one pool from `DATABASE_URL` for sessions, limiters, the replay guard and the revocation list, and asks for an event store "backed by the same database on every node": the same on every node, not the same as the lists | verified, `packages/create-luxel/template/server/bindings.mjs:13`, `29-30`, `35-42` |
| The lab (03-luxel) | The lists use one pool and the event store another, both from the same `DATABASE_URL`: the same database, two pools | verified, `examples/shared/server/vsa/bindings.mjs:35-46`, `78`, `124-128` |
| A hand-written adapter | Writes wherever the app's backend writes; there may be no event store at all | verified, `docs/security/threat-model.md:89-92` |

So the reference configurations share one database, and nothing requires it.

- **When they share it**, a store outage already stops writes (the event store cannot claim) and, with a
  PostgreSQL session store, signed-in requests as well. The rule then changes little: a write that would have
  failed with an error is refused with the fixed text.
- **When they do not** (the lists in another database, or one node cut off from the lists but not from the app's
  data), the rule is what stops writes on that node after the ceiling, and it is also why that node keeps serving
  reads of a revoked build.

**Whether this is worse than failing `/healthz`** (asked by the owner; written before the rule above was applied
to the criteria). Judgement: not worse overall, and better on the concern this ADR set for itself; worse in one
named case.

- Better: making the list unreadable can no longer take the host out of a balancer, only stop its writes; and on
  the node itself the rule is stronger than A1.3 was, because under A1.3 a request that still reached a stale node
  was served in full, writes included.
- Worse, one case: a node of a **revoked** build that cannot read the list answers `/healthz` 200 and serves pages
  and reads without limit of time. Under A1.3 a balancer would have ejected it. If what was wrong with the build
  is in what it reads or renders, that node keeps showing it. The owner asked for this to be in `GAPS.md`; a
  balancer that can match the health body can still eject on `controls: stale`, and the guide will say so.
- Neither better nor worse: an operator who does not watch the error line or the `controls` field learns of a
  stale node only when writes are refused.

Criteria: C-10, C-15 and C-16 rewritten.

### A2.2. Protocol number

As ADR-073 did (its amendment A6, `docs/adr/ADR-073-load-in-parts.md:482-489`): the **specification** takes its
next number for the new code, set with the release, and the `vsa` field of every message stays `"0.9.0"`. The
condition the owner set, that C-21 confirm the hashes, is met (A2.7). The earlier added code followed the same
reading (`packages/protocol/src/error-codes.ts:1-3`: no `PROTOCOL_VERSION` change).

### A2.3. A ceiling of 0

`LUXEL_CONTROL_STALE_MAX_MS=0` is refused at start in production. Outside production it means no ceiling.

### A2.4. `--actor`

- `luxel contain` requires `--actor`; without it the command changes nothing and exits non-zero. `luxel release`
  is the same command family and requires it too (the owner's text names `contain`; this reading is the ADR's).
- `luxel revoke`: recommended. Without it the revocation is written and the actor recorded as `unset`. The
  release notes of `0.6.0` say that it will become required.
- The audit keeps, for every change of either list, the database role that ran the command (`session_user`), next
  to the actor label. The role is the database's own statement; the label is the operator's.

Criterion C-19 rewritten; C-12 already asks for the role.

### A2.5. No role check for the revocation table in 0.6.0

The start check of A1.4 covers the containment tables only. That the host's role creates, owns and can therefore
alter the build revocation table (`packages/postgres/src/index.ts:604`) is recorded in `GAPS.md`.

### A2.6. Accepted as written in Amendment 1

The containment tables are created by the operator's role with `luxel contain --init` (A1.4). An expiry's audit row
is written by the next command that reads the list (A1.9). That the message is not seen for an action with no
status zone, nor on a page already open when it reloads its state, is in `GAPS.md`.

### A2.7. Criterion C-21, run

Run on 2026-12-25 in this worktree, Node.js v26.13.1, macOS (darwin-arm64), after `npm ci` and
`tsc -b && npm run bundle -w @luxel-framework/runtime`. Only this was run; no other suite.

**The unit half.** `packages/runtime/test/contained.test.ts` (new): the real HTTP transport and the real context of
the runtime, unchanged, with a simulated `fetch` that answers the event with HTTP 403 and
`{"e":"CONTAINED","m":"Esta acción no está disponible temporalmente.","r":"retry"}`.
`node --test packages/runtime/dist/test/contained.test.js`: **5 tests, 5 passed, 0 failed** (measured). It passed
before the protocol's list was touched and again after. What it asserts:

- the status zone holds the refusal's own text with status `error`; the action is neither busy nor disabled; the
  renderer is told; the context reports the outcome `CONTAINED`; no state is reloaded;
- the next identical send carries the same event id;
- an action with no status zone shows nothing and stops being busy (the limit of A2.6);
- the same body with HTTP 503 is read the same way: the runtime does not look at the status.

**The hash half.** The measurement change, and nothing else: `'CONTAINED'` added to `ERROR_CODES` in
`packages/protocol/src/error-codes.ts` and to the `ErrorCode` type in `packages/protocol/src/messages.ts`. The
runtime was bundled before and after.

| Module | File (base and after) | Bytes | Brotli |
|---|---|---:|---:|
| core | `luxel-core.273520893cdd.js` | 23 964 | 8 433 |
| canvas | `luxel-canvas.e611511c77be.js` | 19 144 | 6 639 |
| bridge | `luxel-bridge.2e39880015d7.js` | 3 499 | 1 428 |
| dynamic | `luxel-dynamic.165540b3247c.js` | 1 789 | 728 |
| collection | `luxel-collection.ba868f1abc19.js` | 1 696 | 756 |
| late | `luxel-late.731935a81d45.js` | 650 | 368 |
| numeric | `luxel-numeric.569225a84e86.js` | 289 | 190 |
| forms | `luxel-forms.437ee48701ec.js` | 206 | 125 |
| poll | `luxel-poll.377709c3d3f7.js` | 122 | 108 |
| styles | `luxel-styles.240ee530331c.js` | 83 | 74 |

**All ten modules are byte-identical** before and after: `dist/runtime-manifest.json`, which carries each module's
full SHA-256, bytes and Brotli size, is identical as a whole (measured; total 51 442 B, 18 849 B Brotli). No
shipped module contains the word `CONTAINED`. The ASSUMPTION of A1.7 is replaced by this measurement.

Two things the run does **not** show:

- **What a renderer paints.** The test stops at the state the renderer is given. That the DOM and the Visual
  renderer paint an error status zone was read (`packages/runtime/src/renderers/dom.ts:234-237`,
  `renderers/visual/index.ts:559-570`), not run. It is the e2e half of C-21: NOT RUN.
- **The code must go in `error-codes.ts`, not `codes.ts`.** `codes.ts` is among the core's sources and any edit to
  it changes the core's hash (measured on 2026-12-07, `packages/protocol/src/error-codes.ts:5-9`). The measurement
  above is for the place the earlier added code uses.

**The measurement change was taken out again and is not committed.** Two suites assert the exact list of codes
and name the specification's table (`tests/security/critical/protocol.test.mjs:251-268`,
`tests/conformance/capabilities.test.mjs:40`, read, not run): leaving the code in the list without changing them
and `docs/spec/vsa-0.9.md` would leave them failing, and changing them is implementation. The branch holds the
test; the code enters the list with the first delivery. Adding it to the `ErrorCode` type is also a change of a
public type, so it goes through the types gate's allowlist (`CHANGELOG.md:43-47`).

Criterion C-21 rewritten with this result.

## Implementation record: the base changed (2026-12-25)

The first delivery was built on the 0.5.0 integration tree, commit `e328abf42fff3a1a715f2af795b06aff697346e4`
(the 0.5.0 development tree with the reads branch and the zones branch), not on the base named at the top
(`6c6f8ee0`). As the
header asks, every `file:line` citation of this ADR was verified again at that commit, by comparing the text of the
cited lines at both commits. This section records the result; it changes no decision.

- **Files cited here that did not change between the two commits** (their citations hold as written):
  `packages/gateway/src/gateway.ts`, `support.ts`, `log.ts`, `identity.ts`, `session-store.ts`,
  `packages/postgres/src/index.ts`, `packages/cli/src/cli.ts`, `provenance.ts`, `dev.ts`,
  `packages/protocol/src/wire.ts`, `reserved.ts`, `messages.ts`, `error-codes.ts`,
  `packages/compiler/src/build.ts`, `packages/runtime/src/transport/http.ts`, `renderers/dom.ts`,
  `renderers/visual/index.ts`, `packages/create-luxel/template/server/bindings.mjs`,
  `examples/shared/server/vsa/bindings.mjs`, `docs/security/incident-response.md`, `docs/guide/production.md`,
  ADR-048, ADR-060, ADR-067, ADR-068, `docs/sprints/sprint-13.5-report.md`, `ROADMAP.md`,
  `tests/security/provenance.test.mjs`, `tests/security/critical/protocol.test.mjs`,
  `tests/conformance/capabilities.test.mjs`.
- **Citations whose line moved; the cited text is identical:**

  | Cited at `6c6f8ee0` | At `e328abf4` |
  |---|---|
  | `packages/gateway/src/host.ts`, every cited line (1072, 1160-1163, 1188, 1323, 1451-1452, 1455-1466, 1580, 1640-1646, 1718, 1890-1898, 2174, 2256, 2350) | nine lines further down (1081, 1169-1172, 1197, 1332, 1460-1461, 1464-1475, 1589, 1649-1655, 1727, 1899-1907, 2183, 2265, 2359) |
  | `packages/runtime/src/core/context.ts:291-297` (and `293-294`, `293-295`) | `292-298` (one line down) |
  | `context.ts:435-440` (and `435`, `437`) | `444-449` (nine lines down) |
  | `context.ts:487-497` | `496-506` |
  | `packages/check/src/read-check.ts:761` | `940` |
  | `GAPS.md:198` (push is missing) | `217` |
  | `CHANGELOG.md:43-47` (the public-types gate) | `42-46` |

- **Unchanged line numbers in files that did change:** `packages/server/src/index.ts:901-905`, `2145-2147`;
  `read-check.ts:623`; `docs/security/threat-model.md:89-92`; `CHANGELOG.md:10`, `18-22`;
  `docs/adr/ADR-073-load-in-parts.md:245`, `482-489`.
- **One citation whose text changed:** `GAPS.md:37` is now line 52 and says that ADR-074 is a proposal
  (`docs/adr/ADR-074-pending-numbers-and-charts.md` exists at the new base, and so does ADR-076). The number 075 is
  still free of any other use.
- **The module table of A2.7 is of the old base.** At `e328abf4` the core is `luxel-core.915e99a189c8.js`
  (23 977 B, 8 445 B Brotli) and `late` is `luxel-late.8fdbde6ae0c2.js` (654 B, 372 B Brotli); the other eight
  modules are the files A2.7 lists. The comparison this delivery reports is against `e328abf4`.
- **What 0.5.0 added and containment meets** (none of it needed a decision the ADR and its amendments had not made;
  each is tested in `tests/security/containment-050.test.mjs`, `tests/e2e/containment-050.spec.mjs` and
  `packages/runtime/test/contained-reads.test.ts`):
  - A view whose load leaves values pending (ADR-073 amendments 4 and 5): its document, its automatic read (the
    reserved read, decision 13) and the hash in `style-src` are the same under `read-only` and past the ceiling;
    under a `view` entry the document is the fixed refusal and the automatic read of a page already open is
    refused, so the page shows the fixed text in the load's alert with the link under it.
  - The reads rule (ADR-071 amendment): a read refused with `CONTAINED` settles like any refusal, so a read of
    another zone that waited is sent after it.
  - `packages/gateway/src/gateway.ts` did not change between the two commits: 0.5.0 added no way into a handler
    that the checks of decisions 11 to 13 do not cover.
- **The laboratory (`examples/`), recorded here because a change under `examples/shared` or `examples/bench` is
  recorded in an ADR.** `examples/shared/server/vsa/bindings.mjs` (the bindings of the Luxel host only) exports
  `containment` when `LUXEL_LAB_CONTAINMENT=1`, for `tests/e2e/containment.spec.mjs` and the cost bench; unset,
  the export is `undefined` and the lab is what it was: no baseline (01, 02, 04, 05) and no existing measurement
  reads it. `examples/bench/containment-cost.mjs` is the Luxel-only bench criterion C-9 names; it adds no metric
  to the common bench.

## Amendment 3 (owner, 2026-12-25)

The owner's answers to the twelve open points of the first delivery (`docs/sprints/adr-075-first-delivery-report.md`,
section 11, same numbering). Where this section disagrees with the text above, Amendment 1 or Amendment 2, this
section wins. It was written before any of its changes was applied: at the commit that adds it the code still
behaves as the first delivery left it (head `36a44e6f`). Citations are at that commit.

### Where an answer contradicts the code (said before applying it)

The owner asked to be told before an answer that contradicts the code is applied. Four do. Each is applied as
answered; what it changes is stated here first.

| Answer | What the code and its tests do today | What the answer changes |
|---|---|---|
| 9, a malformed row | `applyEntries` counts a malformed row (`unknown-level` or `unknown-target`), skips it and applies the other rows (`packages/gateway/src/containment.ts:298-329`). Rule 9 and criterion C-11 say so in as many words ("a bad row never voids the others", "that would let one malformed row stop the host"), and two tests assert it (`tests/security/critical/containment.test.mjs:408`, `containment-exact.test.mjs:206`) | A node that reads a malformed row applies **nothing** of that read and follows rule 8. So a malformed row that stays in the store refuses writes on every node once the ceiling passes, and a node that meets one at its first read does not start. That is the outcome rule 9 was written to avoid; what makes it acceptable is the other half of the answer (such a row cannot be saved). The two tests change with the rule |
| 7, no node seen | The command exits 0 when it saw no node (`packages/cli/src/containment.ts:129`), and **4** when `--nodes N` was given and none was seen (missing). A test asserts both (`tests/security/containment.test.mjs:380`, `387`; `392` for `--list`) | No node seen is exit 5, with or without `--nodes`. The test changes |
| 8, reserved names | The command accepts `luxel contain event <view> luxel.load` when the build declares the reserved read; the lists accept it; a node applies it; `tests/security/containment-050.test.mjs:312` tests what it does | The command refuses it. The lists' `contain()` and what a node does with such a row are not changed (see A3.8), so that test stays as it is: it writes through the list, not through the command |
| 12, the site | Nothing in the repository knows what "published" is: `site/scripts/generate.mjs` reads the working tree's documents, and `npm run site:build` runs it (`package.json:39`), as the gate's `a11y` suite does (`scripts/gate.mjs:53`) and the export | After the revert a run of `site:build` (so the `a11y` suite) rewrites those 17 files in the working tree. They are not to be committed by a branch. The rule is a rule for people and for the release step until the generator has a way to know a published version; no test enforces it |

Two answers change a test that asserts today's behaviour, without contradicting the design: answer 6 (the test
that reads the field `level`, `tests/security/containment.test.mjs:191`) and answer 2 (the three-node test that
accepts any start code for missing tables, `tests/cluster/containment.test.mjs:226`). Answer 1 contradicts no code:
the code already goes by the declaration; it contradicts the text of decision 3, A1.1 and A2.1.

### A3.1. Read-only goes by the declaration; new sign-ins are stopped by containing the sign-in event (point 1)

**A1.1 is withdrawn**, and with it the first consequence of decision 3 ("a sign-in is a write") and the sentence of
A2.1 "A sign-in is a write and is refused (A1.1)".

- Containment is guided by the event's declaration in the signed manifest and by nothing else (decision 3, first
  sentences, unchanged). The starter template and the classic fixture declare their sign-in a read
  (`packages/create-luxel/template/src/screens/login.screen.tsx:25`, `tests/fixtures/classic-app/server/contract.ts:16`),
  and they stay so. Under `read-only`, and past the stale ceiling, such a sign-in is accepted: **read-only does
  not keep anyone out**. An app that declares its sign-in a write has it refused like any other write: that is the
  app's declaration, not a rule about sign-ins.
- **To stop new sign-ins the operator contains the sign-in event**:
  `luxel contain event <sign-in view> <sign-in event> --actor <label>`. It is refused wherever it is sent: as a
  session's event (decision 11) and as a static form (decision 12, before the single-use claim, so the form's
  token is not spent). Sessions that exist are not touched, and `POST /_luxel/logout` stays open.
- The entry of A1.1 in `GAPS.md` ("read-only mode also stops sign-ins", the priority limit) is removed. The entry
  the first delivery added about a sign-in declared a read asked the owner this question; it is answered, so it
  is removed too. The guide says both things next to the command.
- "No new sessions" (level D) is still a later delivery: an `event` entry stops the sign-in event, not a visitor
  session nor a session opened by the identity gate.
- Test, written before anything else of this amendment: containing the sign-in event refuses it in the static
  form. The owner's condition: if it cannot be turned off by that route, the work stops there.

Criterion C-22 rewritten.

### A3.2. Missing containment tables: a start code of its own (point 2)

A host that binds a containment list whose storage does not exist does not start, in any environment, with
**`LUXEL-S067`**. Its fixed name is `containment-tables-missing-run-luxel-contain-init`, so the one line a failed
start prints names the command; its section of `docs/guide/reference/start-up-codes.md` gives the command as it is
typed, `luxel contain --init`. No parameter and no value (the table's name is not printed).

- The list's contract gains an optional question, `initialized(): Promise<boolean>`: whether the storage the
  operator creates exists. The host asks it once, at start, before it reads the containment list. The PostgreSQL
  list answers from the catalogue (the entries, the audit and the confirmations tables). A list that does not
  implement it is read directly, as before, and a failure of that read is `LUXEL-S099` as before.
- As built: the question is asked after the first read of the revocation list, which comes first as it did. So a
  host refused with `LUXEL-S067` has already created the revocation table under its own role (A2.5), exactly as a
  host refused for missing tables did in the first delivery; the guide's order of steps does not change.
- While a host runs, tables that disappear are an unreadable list (rule 8), not a stop.

Criterion C-17 extended.

### A3.3. The host's role and the revocation table (point 3)

No change. It stays in `GAPS.md` (A2.5).

### A3.4. The `stopped` mark is kept (point 4)

The first delivery added it without an amendment naming it; it is now part of A1.6.

- A node that stops in order (the host's `close` and `shutdown`) writes its confirmation one last time, marked
  `stopped`. The lists record it as a confirmation older than the window in which a node counts as seen (the
  PostgreSQL list writes time 0; the memory list a time one day back). From that moment the command neither
  counts the node as seen nor waits for it.
- It is the node's own row and an UPDATE of it: the host's grants of A1.4 and A1.6 are enough.
- Best effort, bounded by one second, never an error: a stop does not wait for a store that hangs.
- What it does not cover is unchanged and stays in `GAPS.md`: a node killed without an orderly stop reads as
  `pending` for up to a minute.
- Tests: the mark in the memory list and the bounded stop (`tests/security/critical/containment-exact.test.mjs`),
  and on three nodes with PostgreSQL: one node stopped in order is not seen by the next command, one node
  killed is (`tests/cluster/containment.test.mjs`).

Criterion C-20 extended.

### A3.5. The six `"yes"` entries of the types allowlist (point 5)

Not approved here. The session's report lists each of the six with the type before and after, for the owner's
review; their `approvedBy` keeps saying that it waits for it.

### A3.6. The log field is `control`, not `level` (point 6)

Decision 18's field `level` is renamed **`control`** (same values: `read-only`, `event`, `view`). On a
`luxel.containment` line the key `level` is the line's severity again, as on every other line of the host's JSON
log, and the closed list of fields no longer has a field of that name, so no field can take the severity's place.

- Renamed: the log field only. The entry's `level` in the list's contract, the tables' column, the audit and the
  command's `--json` output keep their name.
- The hosted test that asserted `"level":"read-only"` on the line now asserts `control` and the severity.
- Its `GAPS.md` entry is removed.

Criterion C-12 extended.

### A3.7. No node seen: written, not confirmed (point 7)

Exit 0 is kept for one case only: **at least one node was seen and every node seen applied the change** (and, with
`--nodes`, none is missing). With no node seen within `--wait` the change is written all the same and the command
ends with exit **5**, saying "written, not confirmed". This holds with `--nodes` too: no node seen is 5, not 4.

| Exit | `luxel contain <level> …`, `luxel release …` | `luxel contain --list` | `luxel contain --init` |
|---|---|---|---|
| 0 | Written; at least one node seen, every node seen applied it, none missing against `--nodes` | At least one node seen; every node seen applied the last change; none missing | The storage exists and is this role's |
| 1 | Failed: nothing written (the entry and its audit row are one change) | Failed | Failed |
| 2 | Usage: nothing written (a missing `--actor`, an unknown option or level) | Usage | Usage |
| 3 | Nothing to change (the same entry is active; nothing to release). Said before any node is counted | — | — |
| 4 | Written; at least one node seen, but not applied everywhere within `--wait`: a node pending, or fewer seen than `--nodes` | The same about the last change | — |
| 5 | **Written, not confirmed**: no node was seen within `--wait` | No node seen: nothing confirms what is listed | — |

- "Seen" is A1.6's: a confirmation younger than one minute by the store's clock, not marked `stopped`.
- `--list` writes nothing; for it 5 means that no running node confirms the list. This is the reading taken
  here of "exit 0 only when at least one node was seen", applied to every form of the command that counts nodes.
- A consequence to know: with a list in memory the command's own process holds the list, so no node is ever
  seen and every change through the command ends 5.

Criterion C-20 extended.

### A3.8. The command refuses reserved names (point 8)

`luxel contain event <view> <event>` refuses an event name the framework reserves: today the reserved read
`luxel.load` (`packages/protocol/src/reserved.ts:9`) and no other. Exit 1, nothing written, with or without
`--any-build`; the message names `luxel contain view <view>`, which is what refuses a view's load.

- What is refused is the command. The lists' `contain()` is not changed, and a row naming the reserved read that
  reaches the store some other way is applied by a node as before (decision 13: the page's automatic read is
  refused; the page asked whole still carries the values). The tests of the first delivery that describe it stay.
- No view id is reserved.

Criterion C-2 extended.

### A3.9. A malformed target cannot be saved; a node that reads one keeps its list (point 9)

Rule 9 changes. It keeps "an unknown **level** is not applied and is logged" and "a **target this build does not
declare** is not applied on this node and is logged": both are well-formed rows, written by a newer command or
for another build. It loses "a bad row never voids the others" for a row that is **malformed**:

- **Malformed** is a row that no command of any version could have written for a level this node knows: it is
  not an object; its id is not an entry id; its level is not text; or, for `read-only`, `view` and `event`, its
  target is not the level's shape (`read-only`: no view and no event; `view`: a view id and no event; `event`: a
  view id and an event name). A target field is absent (null or missing) or text in the name's grammar; a
  number, an object or a text outside the grammar is malformed. A row of a level this node does not know is not
  judged: its target belongs to that level.
- **It cannot be saved.** The command validates the target before it writes (`containmentTargetProblem`, which
  now also refuses a field that is not text); and the entries table carries a constraint, created by
  `luxel contain --init` and added by it to a table an earlier `--init` created: the id's format and, for the
  three levels, the target's shape and grammar. The constraint lets a level it does not know through, for the
  same reason as the first bullet.
- **A node that reads one** applies nothing of that read. It keeps the list it had, entirely, and the read counts
  as a failed read of rule 8: `luxel.control.list` `list-unreadable`, `controls: stale`, writes refused past
  `LUXEL_CONTROL_STALE_MAX_MS`, lifted by the first read without that row. A node that meets it at its first read
  does not start (rule 8: never read).
- The line a node logs is the one of an unreadable list; it does not say that the cause is a row. Recorded in
  `GAPS.md`.

Criterion C-11 rewritten.

### A3.10. The reads rule of the base is accepted (point 10)

The owner accepted the reads rule of the 0.5.0 integration base (the ADR-071 amendment). Only text changes: the
places that say "not accepted yet" (the first delivery's report, `GAPS.md`, `docs/release/notes-0.5.0.md`,
`docs/adr/ADR-076-load-complete-mark.md`). No test and no code depends on the answer. Not changed here: the
status line of ADR-071's own amendment, which still reads "proposed, 2026-12-25, not released"; a status of
another ADR is changed with that ADR's own record, on the 0.5.0 line.

### A3.11. The e2e port scheme in cluster mode (point 11)

Outside this amendment and outside this branch. Nothing here changes `tests/cluster/infra.mjs` or the port
helper.

### A3.12. The site shows published versions only (point 12)

New rule: **the documentation site shows published versions only.** Its generated files (`site/src/views/*.view.tsx`,
`site/luxel.config.ts`, `site/server/contract.ts`) change in the commit that publishes a version, never in a branch
that changes the documents of a version not yet published.

- The first delivery's regeneration is reverted: the fifteen views (thirteen changed, two added) and the two
  generated files that list them are again what they are at the base `e328abf4`.
- `docs/guide/reference/api.md` is not part of the site: it is a document, a test asks that it name every
  export, and it stays regenerated.
- What the rule does not have yet is in the table at the top of this amendment.

### Left by Amendment 3

| Point | Default taken unless the owner says otherwise |
|---|---|
| The exit number for "written, not confirmed" | 5 (the next free one) |
| Whether `luxel contain --list` also ends 5 with no node seen | Yes (A3.7) |
| The start code's number and name | `LUXEL-S067 (containment-tables-missing-run-luxel-contain-init)` |
| A log reason of its own for a list unreadable because of a malformed row | Not added: `list-unreadable` (A3.9) |
| Whether a list's `contain()` should refuse a reserved name too, and what a node does with such a row | Not changed: the command refuses (A3.8) |
| A mechanism that enforces "published versions only" for the site | None; the rule is written, the generator is not changed (A3.12) |

## Owner's acceptance of the first delivery (2026-12-26)

- The owner accepts the first delivery (read-only, one event, one view) as built, with Amendment 3 applied, including the three consequences of his answers that Amendment 3 states: a malformed
  row left in the store stops writes on every node past the ceiling; only the command refuses a reserved name
  such as `luxel.load`, the lists do not; exit 5 means "written, not confirmed".
- The six type entries of `tests/types-compat/allowlist.json` that waited for his review (`Bindings`,
  `GatewayOptions`, `LogEvent`, `Logger`, `createGateway`, `loadViews`, all in `@luxel-framework/gateway`) are
  approved by him, having seen the before and after of each.
- Condition, before any push or integration: the branch is rebased on the published `0.5.0` (which carries the
  e2e port scheme and the fronts change this branch lacks, the cause of its red e2e in cluster mode) and the
  complete gate runs there. Until then the delivery is accepted as design and implementation, not as released code.

## Owner's approval of the twenty `ErrorCode` type entries (2026-12-26)

- Twenty more entries of `tests/types-compat/allowlist.json` say `"yes"` (a program written for the previous
  release can stop compiling): `ErrorCode`, `ERROR_CODES` and the eighteen declarations that carry the union.
  Their `approvedBy` named the instruction of 2026-12-25 to put `CONTAINED` in `error-codes.ts`. The owner has
  ruled that such an instruction is not his approval.
- On 2026-12-26 the owner approves the twenty **as one group**, for `0.6.0`, on one condition: each of them
  changes only because the union `ErrorCode` gains the member `'CONTAINED'`, proved from the types tool's own
  comparison of the declarations and not from the entries' reason text. An entry that changes for another reason
  too is not approved, keeps its `approvedBy` and is reported. All twenty met the condition; none was held.

| Package | Entries (entry point `.`) |
|---|---|
| `@luxel-framework/protocol` (9) | `ErrorCode`, `ERROR_CODES`, `ErrorResponse`, `WireError`, `DecodedAnswer`, `isErrorCode`, `validateErrorResponse`, `checkEventAnswer`, `decodeEventAnswer` |
| `@luxel-framework/runtime` (5) | `Answer`, `Transport`, `TransportFactory`, `RuntimeOptions`, `createHttpTransport` |
| `@luxel-framework/gateway` (3) | `ViewAdapter`, `ViewEvent`, `ViewEventResult` |
| `@luxel-framework/server` (3) | `ServerViewAdapter`, `createAdapterFactory`, `createViewAdapters` |

- **The condition, as checked.** Everything comes from `scripts/types-compat.mjs` (its change list, its texts,
  its probe of the type checker), against the `0.4.1` tarballs, on the built branch at `2b37072a`. Each entry's
  hash in the allowlist is the tool's hash of that change. Three checks per entry:
  1. **Its own text.** The two texts the tool compares. For the eighteen carriers they are identical: they name
     `ErrorCode`, they do not spell it. For `ErrorCode` the only difference is `| 'CONTAINED'` at the end of the
     union; for `ERROR_CODES`, `, "CONTAINED"` at the end of the tuple. No member is lost or moved.
  2. **What it is written in terms of.** Every declaration an entry reaches, following each file's own imports
     across the packages, compared as text in three versions: `0.4.1`, the published `0.5.0` and this branch.
     Between the published `0.5.0` and this branch (what this work changed) one declaration differs in every
     closure: `ErrorCode` (for `ERROR_CODES`, its own tuple). Against `0.4.1`, `createAdapterFactory` and
     `createViewAdapters` also reach five declarations of `@luxel-framework/server` that `0.5.0` changed
     (`CompleteOrPending`, `LoadContext`, `LoadDefinition`, `LoadValues`, `Snapshot`); they are identical in the
     published `0.5.0` and here, they are that release's, and the checker finds both entries equivalent without
     `'CONTAINED'` (check 3).
  3. **The type checker, with the old union.** The tool run again on the same built declarations with one line
     substituted, the `ErrorCode` union of `0.4.1`: nineteen of the twenty go from "breaks" to "equivalent" and
     are no longer a change. With the `ERROR_CODES` tuple of `0.4.1` substituted as well, the twentieth
     (`ERROR_CODES`) does too. In the built declarations the literal `'CONTAINED'` is in those two lines and
     nowhere else.
- **What else the substitution touches**, none of it in the group: `Bindings` (breaks → equivalent) and
  `loadViews` (breaks → compatible), which the owner approved one by one in the section above, and
  `encodeErrorResponse` and `createRuntime` (compatible → equivalent; `"no"` entries, functions that accept
  more). The other 35 changes of the list keep their hashes. The tool counts 28 breaks with the new union and 6
  with the old one: `GatewayOptions`, `LogEvent`, `Logger` and `createGateway` (approved above), and `LoadValues`
  and `buildApp` of `0.5.0`.
- **A consumer program** written for `0.4.1` (an exhaustive `switch` over `ErrorCode`, a `Record<ErrorCode, …>`,
  and code that only reads, compares and passes codes on) compiles against `0.4.1` and against the published
  `0.5.0`. Against this branch the `switch` fails (TS2322) and the `Record` fails (TS2741); the code that only
  reads compiles. With a `CONTAINED` case and key added it compiles.
- **Where the evidence is.** Outside the repository: one file per entry (the two texts the tool compares, the
  checker's message, the three checks and their result), a summary of the three runs of the tool, the list of
  files that differ between the built declarations and the substituted ones, the consumer program's four
  compilations, and the scripts that produced all of it.
- The twenty entries' `approvedBy` now reads "owner (2026-12-26: approved as one group; each changes only because
  ErrorCode gains 'CONTAINED'; ADR-075, for 0.6.0)". Their hashes and reasons are unchanged.
- The owner also asks that the `0.6.0` notes name the break and how to adapt. That text is under "Behaviour to
  review in an existing app" in the changelog's `0.6.0` section, repeated under "Source-breaking changes" in the
  release notes.
- NOT checked: the tree was not rebuilt from sources without `'CONTAINED'`; the substitution was made in the
  built declarations, which are what the tool reads. What the tool cannot see is in `GAPS.md`, "Public types
  compatibility".

## Release record (0.6.0)

- The first delivery is released in `0.6.0`, on top of the published `0.5.0`, together with ADR-078 and one fix
  of the host. The condition of the owner's acceptance is met there: the delivery was rebased on the published
  `0.5.0` (2026-12-26), and the release gate runs on the tree that is released.
- The types allowlist was reviewed again against the published `0.5.0`, the previous release: the types tool
  computes 26 breaks, the 26 entries the owner approved above, and no other (902 exports asked of the type
  checker, 51 changes listed). The entries of `0.5.0` itself were removed, as after every release.
- The levels "one user" and "no new sessions" are not built. What is open is in `GAPS.md`, "Graded containment".
