# ADR-071 — A newer read supersedes the read in flight, and a read does not lock the view

- Status: **ACCEPTED** by the owner (pull request #13, 2026-12-21) and shipped in `0.2.2` (2026-12-21; issue #11;
  planned as 0.2.1, a version that was never published).
  Decision 11 was added for `0.2.3` and shipped in it (2026-12-21; public issue #14, item 2), approved by the owner
  on 2026-12-21.
  **Amended for `0.5.0` (proposed, 2026-12-25, not released)**: a read of another zone no longer supersedes the
  read in flight; it waits for it. See "Amendment (0.5.0): reads of different zones" at the end; it changes
  decisions 2, 4 and 11 where they say so.
  Owner decisions on the pull request: decision 6 (a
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
2. **A read sent while a read is in flight supersedes it.** (Since the 0.5.0 amendment: only a read sent by
   the same zone; a read of another zone waits, decision 14.) The older request is aborted (each read has its own
   `AbortController`) and the newer read is sent at once, with the version the page shows. Whatever the older
   request still brings (an answer, a refusal, a network error) is not applied: an answer is applied only while
   the event that asked for it is the one in flight. (Corrected in 0.3.1: from 0.2.2 to 0.3.0 the abort did not
   always reach the network in WebKit; see "Correction (2026-12-23, 0.3.1)" under Tests. What is applied was
   never affected.) The superseded read's status zone shows the server's state
   again, and listeners get `event:settled` with the outcome `superseded` under its id.
3. **The same read again is dropped, as before.** A read with the same event, inputs and item key as the read in
   flight asks nothing new: the request in flight is kept. Changed inputs (another search text) supersede.
4. **A press of the poll module never supersedes.** The DOM renderer passes on the `data-luxel-poll` attribute of
   the button that was pressed (the compiler's mark for `<Action poll>`). Such a press is dropped while anything is
   in flight, as before: a person's read is not lost to a refresh, and a poll that answers slower than its interval
   is not aborted by the next one. A person's read does supersede a poll's read. (Changed by the 0.5.0
   amendment, decision 16: a person's read of another zone waits for the poll's read.)
5. **A read does not lock the view.** While a read is in flight only the action that sent it is busy (`aria-busy`,
   its `busyLabel`, its busy indicator). Nothing is disabled by a read, the sender included: decision 3 covers a
   second press of it. A collection has no busy presentation in the DOM renderer and gets none here; its items
   stay enabled, which is what lets a person choose another page or tab. (Changed by decision 11: since 0.2.3
   the collection that sent the read is busy too, and still not disabled.)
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

11. **The collection that sent a read is busy, and nothing in it is disabled** (0.2.3; public issue #14,
    item 2; approved by the owner, 2026-12-21). It closes the gap "no busy presentation for a collection that
    sent a read" that decision 5 left.
    - **What decides.** The same as decision 1: the zone that sent the read in flight. A zone is busy while a
      write is in flight (as before) or while it is that zone, whether it is an action or a collection.
      Nothing else is read, and nothing is configurable. `disabled` does not change: a read disables nothing.
    - **In the page.** The collection module writes `aria-busy` on the collection's list element: `"true"`
      while that collection's own read is pending, `"false"` otherwise. Its items are not disabled by it, so
      another page or tab can be pressed, and that press supersedes (decision 2). The mark is an attribute
      only: no text, no class, no timing. A rule such as `.pager[aria-busy="true"]` is the app's CSS, and the
      compiler keeps it for a view that has a collection.
    - **When it goes.** With the read's answer (applied, or not applicable and followed by the state), with a
      refusal, with a network error or an answer that cannot be decoded, when another event supersedes the
      read (a read of another zone, or a write; since the 0.5.0 amendment only a write: a read of another
      zone waits and the collection stays busy), and when the view is unmounted (the page's elements are
      removed). A read of another item of the same collection supersedes the request and the collection stays
      busy, now with the newer read.
    - **How it is painted.** The zones an event paints when it starts and when it ends now begin with the zone
      that sent it, before its status zone. An action was already painted with every event; a collection was
      not, and it is now painted when its own event starts and ends, and when the event that supersedes its
      read starts. No other collection is painted.
    - **Busy and disabled are separate in the collection module.** Before, an item was disabled when the zone
      was busy (`busy || item.disabled`). For a collection, `busy` and `disabled` were the same thing, "a write
      is pending", and the page showed it only when the list happened to be painted while a write was pending
      (the busy change itself has painted only actions and inputs since 0.2.0); the items then stayed
      disabled until the list's next paint. Now an item is disabled only when the server says so
      (`item.disabled`), and the list is marked busy only for its own read (`busy && !disabled`). A pending
      write changes nothing in a list, so a list painted while a write is pending needs no paint when the
      write ends.
    - **Writes are unchanged** (decision 7). The context still reports every action, input and collection as
      busy and disabled while a write is in flight, and still drops every press. In the page, actions and
      inputs are disabled as before, and a write marks no collection as busy. The one difference is the case
      of the previous point: a list painted while a write is pending no longer has its items disabled.
    - **The semantic bridge (Luxel Visual, accessible profile) follows the collection module.** Its layer for a
      collection carries `aria-busy` by the same rule (`busy && !disabled`) and, when the collection has a
      label, `role="group"` and the label as `aria-label`; an item's button is disabled only when the server
      says so. It used to disable the items while the zone was busy. With the sender among the zones a
      superseding event paints, a write that superseded a collection's read would have disabled them, and
      nothing paints that collection when the write ends: they would have stayed disabled. Dropping the
      zone's wait there, as in the collection module, costs no core byte; painting the superseded zones again
      at the end of the write would have. A unit test drives the bridge from a context on that path.
    - **Luxel Visual's canvas** reads a collection's `disabled` where it read its `busy`, so a read does not
      disable the items it draws; a write does, as before, and the canvas recomputes them on every frame. It
      draws no busy mark for a collection. NOT TESTED in a browser, like the rest of this ADR for Canvas.
    - **Size.** The owner accepted that this would use the last byte of the core budget (the prototype
      measured 8 264 B of 8 264 B). As built it needs less: the core is 8 259 B, 4 B smaller than in 0.2.2,
      because the condition that limited "busy" to actions is gone and the repaint needs no code of its own
      (see "Measurements"). No budget and no size limit changes.
    - No authoring, manifest, protocol, wire, server, gateway or host change. A superseded or refused read is
      settled as before; no outcome is added.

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
  (The 0.5.0 amendment closes the other half: a read sent while a read of another zone is in flight.)
- ~~No busy presentation for a collection that sent a read.~~ Closed in 0.2.3 by decision 11, for the DOM
  renderer and for the semantic bridge's layer. Luxel Visual's canvas draws none.
- The mark of decision 11 is an attribute for assistive technology and for the app's CSS. The framework adds
  no visible indicator and no announcement of its own: a busy indicator for a collection (as `busyClass` is for
  an action) is not part of this change.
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

Decision 11 adds one literal, `'aria-busy'`, in the collection module: the ARIA attribute the DOM renderer
already writes on an action, now also on the list of a collection. It is not a setting either.

## Effect on the other implementations

None. No file under `examples/shared/` or `examples/bench/` changes, and no baseline (01, 02, 04, 05) changes. The
E2E example uses the lab's `/dom/agencies` as it is and makes a read slow by holding its request in the browser.

## Measurements

Measured with `packages/runtime/build.mjs` (Brotli quality 11), Node.js 26.13.1, macOS arm64.

| Module | 0.2.0 | This change |
|---|---|---|
| core | `luxel-core.c8fc979f4925.js`, 23 066 B raw, 8 144 B Brotli | `luxel-core.b970e99efe46.js`, 23 452 B raw, 8 263 B Brotli (+386 B raw, +119 B Brotli) |
| the other eight | | byte-identical (same file names and hashes) |

Decision 11 (0.2.3), same method and machine, against the 0.2.2 build:

| Module | 0.2.2 | Decision 11 | Budget |
|---|---|---|---|
| core | `luxel-core.b970e99efe46.js`, 23 452 B raw, 8 263 B Brotli | `luxel-core.55f2bf77b32b.js`, 23 421 B raw, 8 259 B Brotli (−31 B raw, −4 B Brotli) | 8 264 B (unchanged) |
| collection | `luxel-collection.81c520ecf300.js`, 1 617 B raw, 726 B Brotli | `luxel-collection.5484af0bb18e.js`, 1 665 B raw, 747 B Brotli (+48 B raw, +21 B Brotli) | 2 048 B |
| canvas (experimental) | `luxel-canvas.a34e341aa89b.js`, 19 140 B raw, 6 641 B Brotli | `luxel-canvas.e611511c77be.js`, 19 144 B raw, 6 639 B Brotli | 6 643 B (criteria note 2026-12-08) |
| bridge | `luxel-bridge.e89faa435172.js`, 3 356 B raw, 1 391 B Brotli | `luxel-bridge.2e39880015d7.js`, 3 499 B raw, 1 428 B Brotli (+143 B raw, +37 B Brotli) | 2 048 B |
| the other five | | byte-identical (same file names and hashes) | |

Brotli sizes of the core do not move with its source in small steps: spellings with the same effect differed by
up to 60 B while this was built (8 258 B to 8 320 B). The figure above is the build's, not an estimate, and the
tests that enforce the budget run against it.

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
  - `tests/conformance/release-metadata.test.mjs`: the changelog holds the sections `[0.3.1]`, `[0.3.0]`, `[0.2.3]` and `[0.2.2]`
    between `[Unreleased]` and `[0.2.0]`, and nothing else there.
- Decision 11 (0.2.3):
  - `packages/runtime/test/reads-supersede.test.ts`, 10 tests more (24 in all; the last one drives the semantic
    bridge from a context: a collection's read, a write that supersedes it, the write's end): the mark and what the renderer
    is told to paint; cleared by an answer, by a refusal with and without a refresh, by a network error and by
    an answer that cannot be decoded, by an answer that cannot be applied (before the state it asks for
    arrives), by a read of another zone, by a write, and by unmounting; another item of the same collection
    keeps it; a write sent by an action paints no collection; the collection module on a list (busy is
    `aria-busy`, disabled is only the server's word on an item, a pending write changes nothing).
  - `tests/e2e/reads-supersede.spec.mjs`, 2 tests more (5 in all), with a read held in the browser: `aria-busy`
    on the list of pages during the read and not after; every control enabled meanwhile; a second press
    supersedes and the list stays busy; the mark goes with a network error, with a read of an action and with
    a write; while a write is pending no collection is marked and no item is disabled.
  - `packages/compiler/test/collection-busy-css.test.ts`: a rule on `[aria-busy="true"]` of a list is kept
    for a view with a collection and no action.
  - Existing expectations changed, because decision 11 is the change they pin: in
    `packages/runtime/test/reads-supersede.test.ts`, "busy scoping", a read of a collection now leaves that
    collection busy (it was: no zone busy), and the test's title says "zone" where it said "action"; in
    `tests/e2e/reads-supersede.spec.mjs`, "pages", one element is `aria-busy="true"` during the read, the
    list of pages (it was: none). `tests/conformance/readme-claims.test.mjs` and
    `docs/perf/view-transitions.baseline.json` carry the new file names, sizes and hashes of the four modules
    that changed. No security test changed, and the budget checks (`tests/e2e/sprint6.spec.mjs`,
    `sprint7.spec.mjs`, `sprint8.spec.mjs`) are as they were.
- Unchanged and passing: the runtime's existing context tests (double submit, retry id, `STATE_CONFLICT`, queued
  intents), `tests/conformance/write-idempotency.test.mjs`, `tests/e2e/write-idempotency.spec.mjs` and the
  security suites. The protocol package and every security test are byte-identical to 0.2.0.

### Correction (2026-12-23, 0.3.1): the abort reaches the network in WebKit

Decision 2 says that the older request is aborted, and decision 9 that unmounting aborts the read in flight.
From 0.2.2 to 0.3.0 that was true of the page's own `AbortController` in every engine, but not always of the
request: the transport gave `fetch` a signal made with `AbortSignal.any()` from the caller's signal and the
request's timeout, and kept no reference to it. WebKit can collect such a signal while the request is pending,
and its abort is then lost. A superseded read stayed open until the server answered (its answer was discarded,
as decision 2 requires), and a request that passed the 15 s timeout was not ended, so no network error was
reported for it. Chromium and Firefox were not affected.

- The fix (`packages/runtime/src/transport/http.ts`): one variable holds the signal given to `fetch` and is
  read again when the request fails, so the transport holds it until the request ends. No listener and no
  controller were added; the core is 1 B larger raw and 12 B smaller in Brotli (8 433 B).
- The test (`tests/e2e/reads-cancel.spec.mjs`, Chromium with the E2E suite, Firefox and WebKit with
  `playwright.engines.config.mjs`): a proxy between the browser and the host holds a read and records when the
  browser closes it. 24 superseded reads in a row must all be closed; 4 reads that nobody answers must each be
  closed when the timeout passes, and their pages must report a network error. In Playwright's WebKit 27.2 (Playwright 1.65.1) on
  macOS, before the fix: 24 of 60 superseded reads were not closed, and none of the 4 timed-out reads; after
  it: 0 of 100 and 0 of 4.
  On Linux (the same build, HTTP/1.1) the test fails before the fix and passes after it; there, before the
  fix, the reads that were not cancelled ended up holding every connection to the host and the next read waited.
- The WebKit run of that test goes through a TLS front that offers HTTP/1.1 only. Playwright's WebKit on
  Linux does not reset an HTTP/2 stream when a fetch is aborted, even with the controller's own signal and no
  Luxel code (a page without Luxel: 0 of 8 aborts reached a held request over HTTP/2, 15 of 15 over HTTP/1.1;
  Chromium 8 of 8 over HTTP/2). That is the engine's network layer on Linux and nothing the runtime can change;
  on macOS the same build cancelled over HTTP/2.
- NOT TESTED: Safari on a device; WebKit on Linux over HTTP/2 (see above). `tests/e2e/reads-supersede.spec.mjs`
  is still skipped in WebKit; the reason it gives (no `requestfailed` for a request the page aborts) may be this
  defect or the HTTP/2 behaviour above, and was not re-examined.

## Amendment (0.5.0): reads of different zones

- Status: **ACCEPTED** by the owner (2026-12-26), for `0.5.0`. The owner's answers to the four points are under
  "Decisions for the owner".
- Package: `@luxel-framework/runtime` (the core module: `packages/runtime/src/core/context.ts`). No authoring,
  compiler, manifest, protocol, wire, server, gateway or host change, and no new module.
- It claims criterion P15 of `docs/criteria-12.3.md` for a read sent while a **read** is in flight. A read sent
  while a **write** is in flight is still dropped (decision 7), so P15 as written ("a refresh pressed during an
  event") stays open for that half.

### Context

Decision 2 treats every read as the same line of intent: any newer read aborts the read in flight. That is
right for page 2 then page 3 of one collection. It is wrong for two reads that have nothing to do with each
other. Confirmed on a back-office screen: a person presses "next page" and, 300 ms later, a control that opens a
filter panel, which is also a read, sent by another zone. The page change is aborted and never applied, and
nothing says so: the table stays on page 1.

Since 0.4.0 the same rule has a second effect (ADR-073 decision 9, amendment 3; `GAPS.md`): the automatic read
of a load in parts is sent by a generated zone, so any read a person sends while it is in flight supersedes it,
and the load's pending zones stay empty, not busy and with no message.

### Decision

12. **What decides: the zone that sent the read, and nothing else.** Of what decision 1 lists, two reads are
    the same line of intent when the same zone sent them. Two pages or two tabs of one collection are items of
    one zone, so "the same collection" and "the same zone" are the same test, and no manifest field is read
    for it beyond the event's `read`. The inputs and the item key still decide only whether a read asks the
    same thing again (decision 3). No event name, zone id, target zone, timing or setting is used, and there is
    no authoring API for it. The runtime cannot use "the zones the read will change": it learns them from the
    answer.
13. **A read of the same zone supersedes, as before** (decisions 2 and 3, unchanged): the older request is
    aborted, its answer is never applied, it is settled as `superseded`, and the newer read is sent at once.
14. **A read of another zone does not abort the read in flight and is not dropped: it waits.** It is sent when
    what is in flight has settled (an answer applied, its last part included; a refusal; a network error; an
    answer that cannot be applied, after the state it asks for), through the queue the context already has for
    a row's change event and for a press made before the view is mounted. So:
    - **Order.** Answers are applied in the order the reads were pressed. One request is in flight per view, as
      before; nothing is applied out of order and nothing is merged.
    - **One waiting read per zone, the latest.** A newer read of a zone that already has a read waiting takes
      its place (page 3 pressed while page 2 waits): it is the same line of intent, superseded before it was
      sent. Reads of different zones wait in the order they were pressed. A row's change event of that zone
      keeps its place (decision 8).
    - **Sent with the values, the items and the version of the moment it is sent**, like every queued intent.
      If the answer that settled meanwhile no longer gives the item that was pressed, or gives it disabled, the
      waiting read is dropped by the check every press passes ("the key must be one the server sent").
    - **Events.** A waiting read has no request and no correlation id yet: `event:sent` is emitted when it is
      sent, and `event:settled` when it ends, with the outcomes that exist. No outcome is added. A waiting read
      that is replaced by a newer read of its zone was never sent and settles nothing.
    - **Status zones.** The waiting read's status zone keeps what it shows until the read is sent; then it is
      emptied and shows that read's outcome, as for any read. The status zone of the read in flight is not
      touched by the read that waits.
    - **Busy.** Decision 11 is unchanged: the zone whose read is in flight is busy. With this amendment a
      read of another zone no longer ends that (the case "a read of another zone" of decision 11, "When it
      goes", is gone). The waiting zone is not marked busy until its read is sent: see "What this does not do".
15. **Writes are unchanged.** As today: a write pressed while a read is in flight is sent at once and aborts
    that read (decision 6), and asks it again afterwards if its first part had been applied (ADR-072 decision
    10); while a write is in flight every press is dropped, a read included, and a row's change event waits
    (decisions 7 and 8). Added by the queue, with no new code: a read that was already waiting when the write
    was pressed is sent after the write has settled.
16. **Polls.** A press of the poll module is still dropped while anything is in flight (decision 4), so a
    poll's press never waits and polls do not pile up. Changed: a person's read of another zone no longer
    supersedes a poll's read; it waits for it, like behind any read. A person's press of the poll's own control
    asks what the poll's read already asks and is dropped by decision 3, as before. The context does not record that the read in flight is a poll's; recording it
    was measured at 16 B more in the core, which does not fit the starter's budget (see "Size").
17. **Answers in parts and the load in parts.** A read stays the read in flight until its last part (ADR-072
    decision 10). A read of another zone waits until then; a read of the same zone supersedes it, and its late
    zones are emptied, as before. The automatic read of a load in parts (ADR-073) is sent by its own generated
    zone, which no person can press, so every read a person sends while it is in flight waits, and the load's
    zones are filled. This closes case (2) of the 0.4.0 limitation. Case (1), a write sent before the first
    line of that read, is not changed.

### How the second read is carried: two requests at once, or a queue

What the server does with a read's version (read in `packages/server/src/index.ts`, `runIn`):

- A read is **never compared** with the current version. Both comparisons are inside `write &&`
  (`definition.lock`, lines 1989-1993) or need the lock key that only a write has (lines 1977, 1994-1998). A read
  that carries a version older than the server's is not refused: it runs.
- The version it carried is given to the handler as `ctx.seen` (line 2013).
- The answer's version is the handler's own, if its changes give one, and otherwise **the version the request
  carried, echoed** (line 2082: `reloaded ?? chosen?.version ?? event.stateVersion`; `reloaded` is set only
  for a write). The read "the load again" answers the load's version (line 2037). Every later line of an
  answer in parts carries the first line's version (`packages/gateway/src/gateway.ts`, `sendParts`, line 1257).
- The page adopts the version of every answer it applies and never compares (`view-state.ts`).

| | (a) two requests at once | (b) the second read waits (chosen) |
|---|---|---|
| Version | Both carry the version the page shows. If the first answer brings a newer version (its handler gave one) and the second, which echoes the old one, is applied after it, the page goes **back** to the old version. The next write is refused with `STATE_CONFLICT` and the page is refreshed. Avoiding it needs the page to compare versions, which VSA 0.7 says it never does, or the server to stop echoing: a protocol change either way | The second read is sent after the first has settled, with the version that answer left. Its echo is that version. No version goes back |
| Order of answers | The order they arrive. Two reads that set the same zone (a search and a page of one table) end in the state of the slower one, not of the last one pressed | The order they were pressed |
| Answers in parts | A second read would have to be applied between the parts of the first: two reads in flight, each with its own late zones, and a part applied after a newer version (the same going back) | One read in flight; the second waits for the last part, at most `LUXEL_PARTS_TOTAL_MS` (12 s by default) |
| Load in parts (ADR-073) | Filled, at once | Filled; a person's read waits for the load's last part |
| Writes | A write would have to abort a set of reads and ask again those in parts | As today: it aborts the one read in flight |
| Rate limit | One token per request, both at once; a read in parts takes one per pending value from the parts bucket | The same tokens, one request after the other. No request is aborted, so none is paid for and thrown away |
| Latency of the second read | Its own | The rest of the first read, then its own |
| `event:settled`, status zones | As today, per read | As today, per read; `event:sent` is later |
| `aria-busy` | Both zones | The zone in flight; the waiting zone when its read is sent |
| Core bytes | A set of reads in flight where there is one value: not built; it cannot fit in the 17 B the starter's page has left | +12 B (see "Size") |
| Protocol | Needs a change to be correct | None |

(b) is chosen: it is the only one of the two that is correct with the protocol as it is, and it is P15's
planned fix (a one-slot queue for reads; here one slot per zone). Its cost is latency: the second read is not
sent until the first has settled.

### What this does not do

- **A read sent while a write is in flight is still dropped** (decision 7). P15's criterion names that case.
- **No busy mark and no message for a read that waits.** Between the press and the moment the read is sent,
  the control shows nothing. Marking it needs the zone to be painted when it starts to wait and again if the
  waiting read is dropped (decision 14, third point), which is more core bytes than the starter's page has.
- **Two reads at once.** A slow read delays the reads of other zones pressed after it, by up to its own
  duration (the transport's timeout, 15 s by default; 12 s for an answer in parts).
- **Different zones that mean the same intent.** Tabs or filters built as separate actions, each a zone, used
  to supersede one another; now each is sent and applied, in order, and the last one pressed is what the page
  shows at the end. Nothing is lost, but a change of mind between such controls is no longer aborted: it
  costs one request more and the intermediate answer is shown. A collection (`tabs`, `pages`) is one zone and
  supersedes as before. The runtime has nothing that says two zones are one intent.
- **A person's read no longer supersedes a poll's read of another zone** (decision 16): it waits for it.
- **A waiting read whose item is gone when it is sent is dropped without a sign** (decision 14). It asked for
  something the page no longer offers.
- **Case (1) of the 0.4.0 limitation**: a write sent before the first line of a load's automatic read still
  leaves the load's zones empty (ADR-073 amendment 3).
- **A row's change event** still waits behind a read (decision 8), now in the same queue as waiting reads,
  in the order they were made.
- **Luxel Visual (Canvas)** uses the same context, so the same rule holds there. NOT TESTED in a browser.

### Size

Measured with `packages/runtime/build.mjs` (Brotli quality 11), against the 0.5.0 development tree at `19b65701`.

| | Before | After | Limit |
|---|---|---|---|
| core | 23 964 B raw, 8 433 B Brotli | 23 977 B raw, 8 445 B Brotli (+12 B) | 8 530 B |
| collection | 756 B | 756 B (byte-identical) | 2 048 B |
| late | 368 B | 368 B (byte-identical) | 2 048 B |
| starter's heaviest page (core, collection, late) | 9 557 B | 9 569 B | 9 574 B (5 B to spare; it was 17 B) |
| lab's heaviest page (core, collection, numeric) | 9 379 B | 9 391 B | 9 472 B |

No budget and no limit changes. The limit that binds is the starter's page, not the core's: the core had 97 B
to its ceiling but the starter's heaviest page had 17 B.

- The rule alone costs 39 B (8 472 B): the starter's page would be 9 596 B, 22 B over.
- 27 B are recovered in the same function with no change of behaviour: a press made before the view is
  mounted was compared with the presses already waiting when it was queued, and `mount` coalesces the queue
  again once the manifest is known. The first comparison is dropped; the second gives the same queue (the same
  presses, in the order of their first occurrence). The existing tests of presses made before mounting pass
  unchanged.
- Recording that the read in flight is a poll's (to keep decision 4's last sentence) measured 8 461 B, 11 B
  over the starter's limit. Not taken.
- As in the measurements above, Brotli sizes do not move in small steps: five spellings of the same rule gave
  8 472 B to 8 489 B.

### Tests

Run on macOS arm64, Node.js 26.13.1, Playwright 1.65.1, 2026-12-25.

- `packages/runtime/test/reads-supersede.test.ts`: 34 tests (24 before). Ten new, titled "amendment 0.5.0":
  both reads applied in the order pressed, the first not aborted, the second sent with the version the first
  left, nothing settled as `superseded`; one waiting read per zone and the order of zones; the waiting read
  sent after a refusal with and without a refresh, a network error and an answer that cannot be applied; a
  newer read of the zone in flight still supersedes while another waits; a write pressed while a read waits;
  a waiting read whose item is gone or disabled; no busy mark and no status change while it waits; a row's
  change event keeps its place; unmounting with a read waiting; presses made before mounting are still
  coalesced. Seven existing tests pinned superseding across zones: four now use one zone (another item of the
  collection, or the same action with other inputs), and "busy scoping", "poll" and "decision 11: a read of
  another zone" assert the new rule. A row collection was added to the fixture manifest.
- `packages/runtime/test/parts.test.ts`: 17 tests (16 before). One new (a read of another zone waits for the
  last part; the late value is applied and stays); two changed to supersede from the same zone.
- `packages/runtime/test/load-again.test.ts`: the test of window (3) of ADR-073 amendment A2 now asserts that
  the window is closed (the person's read waits, before and after the first line; the pending zone is filled).
- `tests/e2e/reads-zones.spec.mjs`, new, 5 tests, in Chromium, Firefox and WebKit (added to
  `playwright.engines.config.mjs`), 15 of 15 passed. The reads are slow on the server and each handler
  records whether its request was still open when its answer was ready, so nothing depends on how an engine
  reports an aborted request: next page then another zone's read 60 ms later (both applied, table on page 2,
  one request in flight, neither aborted, the second sent after the first ended); page 2 then page 3 (page 2
  superseded, and the server saw its request closed); a read during the load's automatic read; a read during
  an answer in parts; a read during a poll's read.
- Changed, because they pinned superseding across zones: `tests/e2e/reads-supersede.spec.mjs` (decision 11's
  second test: the list stays busy while a read of another zone waits, then the page change is applied and the
  action's read is sent), `tests/e2e/parts.spec.mjs` ("a newer read supersedes a read whose parts are still
  arriving" is now "a read of another zone waits for the parts", and a test that the same read again is dropped
  while its parts arrive was added: 7 tests), `tests/e2e/load-parts.spec.mjs` ("known limit (amendment A2, 3)"
  is now "a person's read during the follow-up waits for it").
- `tests/e2e/reads-cancel.spec.mjs` is unchanged and passes in the three engines (the abort of a superseded
  read reaches the network). In the WebKit run of the four specs together its first test timed out once at
  the sign-in, before any read; alone it passed (2 of 2).
- `tests/conformance/readme-claims.test.mjs` and `docs/perf/view-transitions.baseline.json` carry the new
  core file (`luxel-core.915e99a189c8.js`); `README.md`, `docs/claims.md` and the site's generated views
  state it. The budget checks (`sprint6`, `sprint7`, `sprint8`) are unchanged.
- **Mutation.** With the rule removed from `context.ts` (the four lines that make a read of another zone
  wait), 13 of the 91 runtime unit tests fail: the nine "amendment 0.5.0" tests of the rule (the test of
  presses made before mounting does not depend on it; the test of refusals was made stricter afterwards and
  was not run again without the rule), the parts test, the load-again test, "busy scoping", "poll" and
  "decision 11: a read of another zone". In Chromium, 7 browser tests fail: four of the five in
  `reads-zones.spec.mjs` ("the same zone" passes, as it must: that behaviour is not changed), and the changed
  tests of `reads-supersede.spec.mjs`, `parts.spec.mjs` and `load-parts.spec.mjs`.
- NOT TESTED: Luxel Visual (Canvas); Safari on a device; a view with more than one context (each context has
  its own queue, as before); the starter app itself (the specs use the lab and the screen fixture app).

### Decisions for the owner

1. **Accept the rule** (the zone decides; another zone waits) and the changes it makes to decisions 2, 4
   and 11 of this ADR, including the two that existing apps can notice: separate actions that mean one choice
   no longer supersede each other, and a person's read waits for a poll's read.
2. **Latency against server work for answers in parts.** A read of another zone waits for the last part of a
   read in parts and of a load in parts (at most `LUXEL_PARTS_TOTAL_MS`, 12 s by default). The alternative for
   that case only: the person's read aborts the read in parts at once and that read is asked again afterwards,
   as a write already does. It is immediate, but the slow values are computed twice, their zones are emptied
   meanwhile, and a person who keeps pressing keeps restarting them. Not taken; it costs about the same bytes.
3. **A busy mark for a control whose read waits**, and **keeping "a person's read supersedes a poll's read"**
   (16 B measured): neither fits while the starter's heaviest page has 5 B left. Each needs room in the
   starter's `jsBudgetKiB` or bytes recovered elsewhere.
4. **The starter's page is 5 B under its budget** (it was 17 B). The next change to the core, to `collection`
   or to `late` will need that decision in any case (`GAPS.md`).

**Owner's answers (2026-12-26).** 1: accepted, with the two changes existing apps can notice. 2: accepted as
built: a read of another zone waits (at most `LUXEL_PARTS_TOTAL_MS`); the abort-and-ask-again alternative is
not taken. 3: not in `0.5.0`: neither the busy mark for a waiting control nor "a person's read supersedes a
poll's read"; both stay as known gaps (`GAPS.md`). 4: noted; with zones and reads together the starter's
heaviest page is 1 B under its budget in `0.5.0` (9 573 B of 9 574 B), not the 5 B measured on this branch
alone, and the budget is not raised.
