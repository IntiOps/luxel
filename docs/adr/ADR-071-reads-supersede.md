# ADR-071 — A newer read supersedes the read in flight, and a read does not lock the view

- Status: **PROPOSED** (0.2.1, issue #11). Decision 6 (a write sent while a read is pending) is the one the issue
  left open: it is decided here and awaits the owner.
- Packages: `@luxel-framework/runtime` (the core module: the context and the DOM renderer's click listener) and
  `@luxel-framework/protocol` (reasons folded in the shipped core, decision 10; no check changes).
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
6. **A write sent while a read is pending supersedes the read.** The write is sent at once and the read is
   aborted. The alternative, making the write wait for the read, is not taken:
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
9. **Unmounting** aborts the read in flight; nothing in flight is applied afterwards.
10. **The core budget (8 144 B Brotli, ADR-037).** The 0.2.0 core was at the budget exactly, so the change needed
    room. Two sources, neither a change in behaviour:
    - ADR-050 decision 7, extended. The build-time flag `globalThis.__LUXEL_TERSE__` already folds `reject`'s
      reasons to `""` in the shipped modules. It now also folds the reasons of a composed message and of
      `parseJson` to `""`, and the reasons the lean checks return to the mark `"!"`. The lean checks' reasons are
      read as "is there a problem?", so they never fold to `""`. The runtime reads the path and whether there is a
      problem, never the reason. Every check and every refusal stays; outside the shipped modules (the gateway,
      the compiler, the fixtures, the tests) the reasons stay. `plainTextProblem` is not touched.
      This changes one sentence of ADR-050 decision 7 ("Reasons used as 'is there a problem?' flags
      (`plainTextProblem`, the lean checks) are untouched"): the lean checks now return the mark. It also changes
      what one security test records: `tests/security/critical/protocol.test.mjs` pins, row by row, the reason the
      shipped core returns for each refused answer. 16 of those expected reasons change (`"!"` or `""` in place of
      the text); no refused answer and no path changes. **This needs the owner's confirmation before the merge**
      (see Tests). The alternatives are a larger core budget or a smaller change; both lengths were measured:
      without the lean fold the core is 8 196 B, without the composed-message fold 8 171 B.
    - Four spellings in the core with the same effect: the declared zones are passed to `ViewState.apply` as the
      map they already are; the boot passes `createHttpTransport` itself; `load` and a zone's `items` are passed
      as possibly `undefined` properties.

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

- P15 stays open: a read (a poll's press included) sent while a **write** is in flight is still dropped.
- No busy presentation for a collection that sent a read.
- Luxel Visual (Canvas) reads the same `busy` and `disabled` of a zone, so it follows decisions 5 and 7; this was
  not measured or tested in a browser for the Canvas renderer (NOT TESTED).
- Per-intent write records (design item 2f) are not part of this change.

## Constants introduced

No tunable value, timing, size, limit or user-visible text. Three literals, all internal:

| Literal | Where | Why it is not a setting |
|---|---|---|
| `'superseded'` | the `outcome` of `event:settled` | A name for listeners, beside `applied`, `resync`, `network-error`, `protocol-error` and the server's codes |
| `"!"` | the lean checks, in the shipped modules only | A problem mark, read only as truthy; `""` would read as "no problem" |
| `luxelPoll` | the DOM renderer's click listener | The existing `data-luxel-poll` attribute the compiler emits for `<Action poll>`, read by the `poll` module since Sprint 8 |

## Effect on the other implementations

None. No file under `examples/shared/` or `examples/bench/` changes, and no baseline (01, 02, 04, 05) changes. The
E2E example uses the lab's `/dom/agencies` as it is and makes a read slow by holding its request in the browser.

## Measurements

Measured with `packages/runtime/build.mjs` (Brotli quality 11), Node.js 26.13.1, macOS arm64.

| Module | 0.2.0 | This change |
|---|---|---|
| core | `luxel-core.c8fc979f4925.js`, 23 066 B raw, 8 144 B Brotli | `luxel-core.94b6bf221392.js`, 23 072 B raw, 8 139 B Brotli (+6 B raw, −5 B Brotli) |
| the other eight | | byte-identical (same file names and hashes) |

E2E example (`tests/e2e/reads-supersede.spec.mjs`, Chromium, one run): page 2 pressed, then page 3 while page 2
was pending: 2 presses, 2 requests sent, 1 aborted, 1 applied (page 3), 0 presses lost, 0 elements disabled by the
read. No latency figure is claimed: the read is held by the test, not timed.

## Tests

- `packages/runtime/test/reads-supersede.test.ts` (12 tests, a transport that answers only when the test says so):
  supersede and the order of answers; a late answer, refusal or network error of a superseded read discarded;
  three reads in a row; the same read again; busy scoping for an action and for a collection; writes unchanged
  (the view locked, every press dropped, the request never aborted, the event id and version kept for a retry
  through superseded reads); a write sent while a read is pending; the poll mark; unmount; the DOM renderer's
  click listener.
- `tests/e2e/reads-supersede.spec.mjs` (3 tests): pages, search and a row write on the lab's agencies view.
- Existing tests changed, each because it pins a value this change moves:
  - `tests/security/critical/protocol.test.mjs`: the shipped-form column of the refused-answers table (16 rows:
    the reason, not the refusal or the path). The same file gains shipped-form checks it did not have: the lean
    checks (`zoneStateProblem`, `itemProblem`, `checkDynamicState`: same states pass, same problems at the same
    paths, the mark never `""`), `composeMessage` and `parseJson` (2 new tests, 45 in the file).
  - `tests/conformance/readme-claims.test.mjs` and `docs/perf/view-transitions.baseline.json`: the core's file
    name, size and hash.
  - `tests/conformance/release-metadata.test.mjs`: the changelog may hold the one section "0.2.1 (unreleased)"
    between `[Unreleased]` and `[0.2.0]`, and nothing else there.
- Unchanged and passing: the runtime's existing context tests (double submit, retry id, `STATE_CONFLICT`, queued
  intents), `tests/conformance/write-idempotency.test.mjs`, `tests/e2e/write-idempotency.spec.mjs`, every other
  security test, and the differential fuzzing of the decoders (`tests/fuzz/diff.mjs`), which bundles the protocol exactly
  as the shipped modules are and compares accept/refuse and the decoded result with the reference.
