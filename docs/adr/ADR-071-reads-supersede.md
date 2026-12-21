# ADR-071 — A newer read supersedes the read in flight, and a read does not lock the view

- Status: **PROPOSED** (0.2.2, issue #11; planned as 0.2.1, a version that was never published). Owner decisions on the pull request (#13, 2026-12-21): decision 6 (a
  write sent while a read is pending), the one the issue left open, is **accepted**; the first form of decision 10
  (folding refusal reasons to make room in the core) is **rejected**, and the core budget is raised instead; a core
  above 8 KiB is **accepted**.
- Package: `@luxel-framework/runtime` (the core module: the context and the DOM renderer's click listener).
  `@luxel-framework/protocol` does not change.
- No authoring, compiler, manifest, protocol, wire, server, gateway or host change. The manifest already says which
  events are reads: `read: true` on the event (VSA 0.9, ADR-050; `packages/compiler/src/build.ts`). The issue asked
  for that field to be emitted; it was there, and the runtime already used it to send a read without an event id.

## Context

While an answer was pending, the context treated the whole view as busy, in the same way for a read and for a
write: every action, input and collection was busy and disabled, and any other press was dropped. A view with pages,
a search or tabs froze for as long as its backend took to answer, and a change of mind (another page, another tab)
during that time was lost without a sign.

A read stores nothing and has no event id (ADR-050), so abandoning one loses nothing on the server. A write is
different: it is idempotent by event id, compared with the version the person saw (ADR-067, ADR-068), and the
runtime keeps one pending write to retry. None of that may change.

Criterion P15 of `docs/criteria-12.3.md` ("the core drops a click while an event is in flight"; planned fix: a
one-slot queue for reads) is open and frozen. This ADR does not claim it: see "What this does not do".

## Decision

1. **What decides.** Only what the framework already has: the event's `read` in the compiled manifest, the zone
   that sent the event, the event's inputs and item key, and the poll mark of decision 4. No event name, zone id,
   view, route or timing is known to the runtime, and nothing is configurable.
2. **A read sent while a read is in flight supersedes it.** The older request is aborted (each read has its own
   `AbortController`) and the newer read is sent at once, with the version the page shows. Whatever the older
   request still brings (an answer, a refusal, a network error) is not applied: an answer is applied only while
   the event that asked for it is the one in flight. The superseded read's status zone shows the server's state
   again, and listeners get `event:settled` with the outcome `superseded` under its id.
3. **The same read again is dropped, as before.** A read with the same event, inputs and item key as the read in
   flight asks nothing new: the request in flight is kept. Changed inputs (another search text) supersede.
4. **A press of the poll module never supersedes.** The DOM renderer passes on the `data-luxel-poll` attribute of
   the button that was pressed (the compiler's mark for `<Action poll>`). Such a press is dropped while anything is
   in flight, as before: a person's read is not lost to a refresh, and a poll that answers slower than its interval
   is not aborted by the next one. A person's read does supersede a poll's read.
5. **A read does not lock the view.** While a read is in flight only the action that sent it is busy (`aria-busy`,
   its `busyLabel`, its busy indicator). Nothing is disabled by a read, the sender included: decision 3 covers a
   second press of it. A collection has no busy presentation in the DOM renderer and gets none here; its items
   stay enabled, which is what lets a person choose another page or tab.
6. **A write sent while a read is pending supersedes the read** (accepted by the owner, 2026-12-21). The write is
   sent at once and the read is aborted. The alternative, making the write wait for the read, is not taken:
   - A write must carry what the person saw when they pressed (ADR-068: "the version the person saw"). Waiting
     would apply the read's answer first. That answer can change the version, the rows and the values of inputs.
     The write would then be sent against a page the person had not seen: it could pass a version check it should
     fail, or name an item that is no longer shown and be dropped without a sign.
   - A read commits nothing, so aborting it costs only the answer the person no longer waits for.
   - Superseding needs no queue and no timing.
7. **Writes are unchanged.** One write in flight; the whole view waits; every press sent meanwhile is dropped (a
   row change waits in its queue, as before); the pending write keeps its event id and first version for a retry.
   A read never aborts or drops a write: a write has no controller of its own, only the context's, which is
   aborted when the view is unmounted. A read sent while a write is pending is dropped, as before.
8. **Row changes are unchanged.** A row's change event sent while anything is in flight still waits and is sent
   after it, with the values of that moment.
9. **Unmounting** aborts the read in flight; nothing in flight is applied afterwards, and nothing is settled:
   an event whose view was unmounted emits no `event:settled`, for a read or a write, as in 0.2.0. The outcome
   `superseded` is only a read replaced by a newer event.
10. **The core budget is raised from 8 144 B to 8 264 B Brotli** (owner decision, 2026-12-21). The 0.2.0 core
    was at its budget exactly (8 144 B, ADR-037, H-MODULE-BUDGETS), so this change does not fit in it: the core is
    now 8 263 B, 119 B more. The new budget is that measured size rounded up to the next multiple of 8.
    - Rejected by the owner: making room by folding more refusal reasons in the shipped core (the reasons of the
      lean checks, of a composed message and of `parseJson`, with the build flag of ADR-050 decision 7). It kept
      the core at 8 139 B, but it changed 16 expected values of a security test
      (`tests/security/critical/protocol.test.mjs`). Both commits are reverted; the protocol package and that
      test are as in 0.2.0.
    - The criteria files are frozen and keep their text ("Core ≤ 8 144 B"). Read with that figure, the 0.2.2 core
      exceeds the budget. The owner's decision is recorded in `docs/criteria-13.5-notes.md`, and the check that
      enforces the budget (`tests/e2e/sprint8.spec.mjs`) uses the new figure. The budgets of the other modules do
      not change.
    - **Above 8 KiB: accepted by the owner (2026-12-21).** At 8 263 B the core is also above 8 KiB (8 192 B), the
      limit of another frozen criterion, H-RUNTIME-MODULES (`docs/criteria-phase1c.md`: refuted when a compiled DOM
      view downloads more than 8 KiB of executable Brotli), which claim 2 of `docs/claims.md` cites. This limit
      was found in CI after the budget decision, and the owner decided on it separately: the core may be above
      8 KiB, with the same limit of 8 264 B. The criterion's file keeps its text; read with 8 KiB, 0.2.2 does not
      meet that part of it, and claim 2's conditions now say so. Its test (`tests/e2e/sprint6.spec.mjs`) uses
      8 264 B. Recorded in `docs/criteria-13.5-notes.md`.
    - Kept, because they change no behaviour: four spellings in the core with the same effect (the declared zones
      are passed to `ViewState.apply` as the map they already are; the boot passes `createHttpTransport` itself;
      `load` and a zone's `items` are passed as possibly `undefined` properties).

## Consequences

- A slow read no longer freezes a view. Pages, tabs, sorting and searches can be pressed while one is pending, and
  the last press wins.
- What a person types during a read is kept. If the read's answer sets that input's value, the server's value
  wins, as it always did after an answer.
- A superseded request may still run on the server. It is a read, so it has no effect; it does count for the rate
  limit, like any request.
- A sign-in declared as a read (ADR-050 decision 6) can be superseded by another read of the same view. The server
  may then have opened the session although the page did not follow the answer. This is the case of an answer lost
  on the network, which already existed: the next event is refused for its view token and the page reloads.
- A press made by a script that is not the poll module (`element.click()`) is treated as a person's.

## What this does not do

Known gaps:

- P15 stays open: a read (a poll's press included) sent while a **write** is in flight is still dropped.
- No busy presentation for a collection that sent a read.
- A row's change event still waits behind a read in flight (decision 8); it does not supersede it.
- The poll mark is read by the DOM renderer's click listener only. A renderer that does not pass it on (Luxel
  Visual, Canvas) sends a poll's press as a person's, so there a poll's press can supersede a read (NOT TESTED).
- Luxel Visual (Canvas) reads the same `busy` and `disabled` of a zone, so it follows decisions 5 and 7; this was
  not measured or tested in a browser for the Canvas renderer (NOT TESTED).
- While the view asks for its state again (after an answer it cannot apply, or a refusal that asks for a refresh)
  it is not busy. A read sent and answered meanwhile is shown, and the state that then arrives replaces the whole
  view, that read included. This is the same in 0.2.0 and a unit test records it. It is not changed here:
  dropping the state that arrives would skip the repair the refresh exists for (after `STATE_CONFLICT`, the page
  must show the server's state, ADR-067/068), and a read stores nothing on the server, so asking again would not
  bring the read back either.
- Per-intent write records (design item 2f) are not part of this change.

## Constants introduced

No tunable value, timing, limit or user-visible text. Two literals, both internal, and one budget figure:

| Literal | Where | Why it is not a setting |
|---|---|---|
| `'superseded'` | the `outcome` of `event:settled` | A name for listeners, beside `applied`, `resync`, `network-error`, `protocol-error` and the server's codes |
| `luxelPoll` | the DOM renderer's click listener | The existing `data-luxel-poll` attribute the compiler emits for `<Action poll>`, read by the `poll` module since Sprint 8 |
| `8264` | `CORE_BUDGET` in `tests/e2e/sprint8.spec.mjs`, and the same limit in `sprint7.spec.mjs` and `sprint6.spec.mjs` | The measured core (8 263 B) rounded up to the next multiple of 8, by the owner's decision (decision 10); a test's limit, not something the framework reads |

## Effect on the other implementations

None. No file under `examples/shared/` or `examples/bench/` changes, and no baseline (01, 02, 04, 05) changes. The
E2E example uses the lab's `/dom/agencies` as it is and makes a read slow by holding its request in the browser.

## Measurements

Measured with `packages/runtime/build.mjs` (Brotli quality 11), Node.js 26.13.1, macOS arm64.

| Module | 0.2.0 | This change |
|---|---|---|
| core | `luxel-core.c8fc979f4925.js`, 23 066 B raw, 8 144 B Brotli | `luxel-core.b970e99efe46.js`, 23 452 B raw, 8 263 B Brotli (+386 B raw, +119 B Brotli) |
| the other eight | | byte-identical (same file names and hashes) |

E2E example (`tests/e2e/reads-supersede.spec.mjs`, Chromium, one run): page 2 pressed, then page 3 while page 2
was pending: 2 presses, 2 requests sent, 1 aborted, 1 applied (page 3), 0 presses lost, 0 elements disabled by the
read. No latency figure is claimed: the read is held by the test, not timed.

## Tests

- `packages/runtime/test/reads-supersede.test.ts` (14 tests, a transport that answers only when the test says so):
  supersede and the order of answers; a late answer, refusal or network error of a superseded read discarded;
  three reads in a row; the same read again; busy scoping for an action and for a collection; writes unchanged
  (the view locked, every press dropped, the request never aborted, the event id and version kept for a retry
  through superseded reads); a write sent while a read is pending; the poll mark; unmount (the read aborted and
  not applied; nothing settled afterwards for a write or a read, with an answer, a refusal, an abort or a
  network error); the known gap of a read answered while the view asks for its state again; the DOM renderer's
  click listener.
- `tests/e2e/reads-supersede.spec.mjs` (3 tests): pages, search and a row write on the lab's agencies view.
- Existing tests and records changed, each because it pins a value this change moves:
  - `tests/e2e/sprint8.spec.mjs`: the core budget, 8 144 B to 8 264 B (decision 10).
  - `tests/e2e/sprint7.spec.mjs`: "the core does not grow" (8 168 B, its Sprint 6 size), to the same 8 264 B.
  - `tests/e2e/sprint6.spec.mjs`: H-RUNTIME-MODULES, the core on the wire, 8 KiB (8 192 B) to 8 264 B.
  - `tests/conformance/readme-claims.test.mjs` and `docs/perf/view-transitions.baseline.json`: the core's file
    name, size and hash.
  - `tests/conformance/release-metadata.test.mjs`: the changelog holds the one section `[0.2.2]`
    between `[Unreleased]` and `[0.2.0]`, and nothing else there.
- Unchanged and passing: the runtime's existing context tests (double submit, retry id, `STATE_CONFLICT`, queued
  intents), `tests/conformance/write-idempotency.test.mjs`, `tests/e2e/write-idempotency.spec.mjs` and the
  security suites. The protocol package and every security test are byte-identical to 0.2.0.
