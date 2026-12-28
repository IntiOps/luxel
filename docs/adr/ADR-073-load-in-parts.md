# ADR-073 — Initial load in parts: a page paints its settled values, its pending values arrive in one automatic read

- Status: **ACCEPTED** (owner, 2026-12-23), for `0.4.0`. Proposed on 2026-12-22 as a design record written before
  any code. The owner's answers to the open questions, the design they asked for (a visible failure of the
  follow-up) and what the build showed are in "Amendment 1 (owner, 2026-12-23)" at the end; where that section
  and the text above it disagree, the amendment wins.
- Base: `0.3.0` (`origin/claude/release-0.3.0` at `db052242`). Every statement about current behaviour cites
  `file:line` at that commit and was read there, not run.
- Evidence labels: **verified** (read in the source at the cited place), **measured** (a figure recorded in the
  repository), **estimate** (not built; to be replaced by a measurement), **ASSUMPTION** (could not be verified).
- Packages: `@luxel-framework/server` (the load, the adapter), `@luxel-framework/gateway` (the page fill, the host's
  page, the event route), `@luxel-framework/compiler` (one generated zone and event per view), `@luxel-framework/runtime`
  (the lazy module `late`; **the core does not change**), `@luxel-framework/check` (reserved names).
- Protocol: **VSA 0.10.0** (reserved names; owner, amendment 1). The `vsa` field of every message stays `"0.9.0"` (amendment 1, A6).
- Design input: `design-after-0.3.0.md` section 4 (option B) and section 7, and the owner's approval of its 13
  recommendations (2026-12-22). Where that note and the code disagree, the code wins: see "Where the code
  contradicts the design note".
- Builds on ADR-071 (a newer read supersedes the read in flight) and ADR-072 (a read's answer may arrive in
  parts), both unchanged.

## Context

ADR-072 decision 15 left one gap, recorded in `GAPS.md:10`: a `load` cannot have pending values, so the first paint
of a page waits for its slowest value. This ADR closes that gap without streaming the document.

Why a streamed page is not the way (verified):

- Under gateway identity a streamed page is refused (`LUXEL-M001`): at build and at start
  (`packages/check/src/support-matrix.ts:50-59`, `packages/gateway/src/host.ts:936`, `1225-1243`), and per request
  when `LUXEL_STREAM=1` appears later (`host.ts:1546-1601`). The page route has a second guard: it streams only when
  `identity === undefined` (`host.ts:2124-2128`).
- The reason is in the streaming code itself: `streamPage` writes the head, loads the state, and then reads the
  session again before the chunk that carries the data (`host.ts:2174-2184`, `2198-2219`). That read comes after the
  head, which the owner's seventh set forbids for a page (`docs/guide/support-matrix.md:52-55`). The test that
  required that read was replaced by the refusal (`tests/security/s13-5-gateway-s1u.test.mjs:714-720`).
- A request that opens a session is never streamed (`host.ts:2128`, `!gateway.isHeld(req)`), so streaming gains
  nothing on the page after sign-in.

What a page is today (verified): the host loads each mounted view's state, fills its template, and sends one whole
document through `sendDynamic` with `Cache-Control: no-store` and `Vary: Cookie` (`host.ts:2129-2141`). The load is
awaited as a whole (`packages/server/src/index.ts:1646`); its values go through the conversion one by one
(`index.ts:1653-1656`).

Owner decisions (2026-12-22), binding, numbered as in the design note:

- **4.** L2: a load gives a pending value as a **function**, not called in the document pass; the same shape is
  accepted in reads, so there is one idiom.
- **5.** Pages with pending zones and no JavaScript get a `<noscript>` refresh to a whole answer if the markup
  check and the CSP accept it; otherwise the guide states that pending values of a load need JavaScript.
- **6.** Hold the core at 8 445 B Brotli (ceiling 8 530; the starter's heaviest page has 15 B to spare). The
  context change must fit in the module or in 15 B.
- **11.** Pending numbers and charts join 0.4.0 if ready; input options as an ADR only; status never.
- **13.** Admission: one more rate-limit token per pending value, answered whole when tokens are missing (being
  implemented in 0.3.1 on another branch). The automatic follow-up read must be covered by it.

Owner rules: a frontend framework; no new schema, language, component or property; nothing specific to any
consumer application; nothing hardcoded (the literals this ADR adds are listed in "Constants introduced").

## Where the code contradicts the design note

| # | The design note says | The code says | Effect on this ADR |
|---|---|---|---|
| C1 | "The `late` module asks the context to send one read" | An event is sent only from an **action zone of the manifest**: `submit` resolves its zone to an action and returns without one (`packages/runtime/src/core/context.ts:299-304`, `338-339`). A module has no reference to a context (`packages/runtime/src/boot-start.ts:1-4`); the one module that sends an event, `poll`, presses a button (`packages/runtime/src/modules/poll.ts:8-10`, `packages/runtime/src/renderers/dom.ts:119-125`) | Decision 8: a generated action zone, pressed by `late`. A new entry point in the context would be core bytes |
| C2 | The page fill writes each pending zone with `status: "processing"` and `aria-busy="true"` | A text slot is a content hole: the projector writes nothing into its tag (`packages/gateway/src/projector.ts:55-56`, `337-355`). At resume a text zone's state is its text only (`dom.ts:160`); a status no slot shows travels in the resume block (`projector.ts:279-283`, `315-334`; `context.ts:164-171`). The context empties only the zones **its read's first answer** left pending; a zone the page's state gives as `processing` is never touched (`context.ts:276-285`) | Decision 5: in the document a pending zone is empty and carries no mark. Line 1 of the follow-up marks it, so the existing ownership rule covers it with no core change |
| C3 | "`ctx.signal` is aborted when the document is written" | A load's context has no signal (`index.ts:1598`, `1635-1638`); only a read's has one (`index.ts:1850-1851`) | Decision 3 |
| C4 | The load runs twice: the document, then the follow-up | The load also runs **inside every write** of a view without its own lock, for the version (`index.ts:1812`, `1835-1838`), after an event that inserts into a list (`index.ts:1886-1887`, `packages/gateway/src/gateway.ts:1101-1102`), and for every state read (`gateway.ts:937`) | Decision 4. It is the strongest reason for L2: with a promise, each of those passes would start the slow work |
| C5 | (not treated) | `resync` and a page the server did not fill read the state with `GET /_luxel/view/<id>` and replace every zone (`context.ts:153-156`, `487-493`) | Decision 6: a state read answers whole, or a pending zone would be emptied for good |
| C6 | "NOT VERIFIED how many contexts a composite page mounts" | One context element per mounted view (`host.ts:585-593`), one mount per element (`boot-start.ts:27-48`), one state per view (`host.ts:2129-2134`) | Decision 10 |
| C7 | The proxy and cluster tests of answers in parts are "NOT TESTED" | They exist in the base: `tests/e2e/parts-fronts.spec.mjs:1-13` (Caddy, nginx, nginx buffering, three hosts without affinity), `npm run test:e2e:fronts` (`package.json:31`), recorded in `GAPS.md:20` | The test plan extends that file |
| C8 | ASSUMPTION: the markup check and the CSP accept a refresh inside `<noscript>` | The markup check **refuses** both elements in a view's markup; it does not cover the document head, which the host writes; the CSP has no directive that governs it | Decision 16 |
| C9 | "Core: 0-40 B" for ownership of the pending zones | With C1 and C2 nothing in the core is needed | Decision 18: 0 B, to be confirmed by the build |
| C10 | The manifest carries the reserved read "without an author's declaration" (ASSUMPTION) | A read is an event whose **contract** entry has `effect: "read"` (`packages/compiler/src/build.ts:867`); the name grammar has no reserved space (`packages/protocol/src/grammar.ts:50`, `56`); the adapter refuses an event with no contract entry (`index.ts:1691-1693`) | Decisions 7 and 11 |

## Decision

### Authoring

1. **A pending value of a load is a function.** In `ctx.snapshot(version, values)` (and in the screen API's load),
   a value may be a function with no parameters that returns the value or a native promise of it. Nothing else
   changes for the author: no view property, no contract entry, no manifest declaration; any load may do it.
   - Only a path bound to a **text**, a **money** or a **collection** zone may be pending (the kinds of ADR-072
     decision 1; `packages/gateway/src/parts.ts:62`), at most `LUXEL_PARTS_MAX` per load (`parts.ts:25`).
     Anything else fails the load closed, as an invalid value does today.
   - A **promise** in a load stays refused. It is already running when the load returns it, and the load is run
     in passes that must not start slow work (C4).
   - A function is recognised with `typeof`: nothing of the value is read. It is called at most once per pass,
     and only in the passes of decision 4.
   - A **static public view** cannot have pending values: its page is built once, at start, and may be stored by
     any cache (`host.ts:273`, `999`); its events are refused parts for the same reason (`gateway.ts:1488-1491`).
     A function there fails the start.
2. **One idiom: a read accepts the same shape.** In a read handler, `ctx.set(path, () => source())` (screen API:
   `ctx.update({ total: () => source() })`) is the pending value. The function is called once, in the single pass
   that reads the handler's output (`index.ts:225-262`), in the place where a promise is read today. The promise
   form shipped in 0.3.0 stays accepted in reads; the guide teaches the function. A function in a write is
   refused, as a promise is (`index.ts:235`).
3. **A load's context has `ctx.signal`.** The same `AbortSignal` a read has (`index.ts:517-519`), so that one
   function body works in a load and in a read. It aborts when the response the pass serves has ended, however it
   ended. In a pass that does not call the function it is never observed.
   The transaction of the load is closed before a pending value settles: a function must use its own connection,
   not `ctx.tx` (the rule of ADR-072 decision 9).

### Server: which pass calls the function

4. **The load has five passes; the function is called in three.**
   | Pass | Where (0.3.0) | Function called? |
   |---|---|---|
   | The document of a filled page | `host.ts:2129-2134` through `gateway.viewState` (`gateway.ts:2301-2309`) | **No** (decision 5), unless the answer is whole (decision 6) |
   | The follow-up read | new, decision 7 | **Yes**, in parts |
   | A state read, `GET /_luxel/view/<id>` | `gateway.ts:937` | **Yes**, awaited: a whole answer (decision 6) |
   | The version of a write | `index.ts:1812`, `1837` | **No**: only the version is used |
   | The state after an event that inserts into a list | `index.ts:1886-1887`, `gateway.ts:1105-1106` | **Yes**, awaited, and only for the collection being counted |
   The adapter's `load` takes the mode from its caller; the default (a caller that says nothing, a hand-written
   adapter's old call) is **whole**, so no existing caller can receive an empty zone by omission.
5. **The document.** For a pending path the load's result holds the zone's empty value (`text: ""`, `items: []`)
   and no status; the adapter also returns the list of pending zones. The page fill writes the empty value
   through the slots it has (`projector.ts:355`; a collection writes its inert template and no item) and nothing
   else: no `aria-busy`, no `status` in the resume block (C2). The document is one whole response, sent by the
   same code as today (`host.ts:2135-2141`): one pass through the response gate, no store call after its head.
   `LUXEL-M001` and every test of it are untouched.
   - Only when at least one mounted view has pending zones, the page carries two more things: the follow-up's
     button (decision 8) inside that view's context element, and the module `late` as a script of the page.
   - A pending zone on a page holds no value and no mark. It is honest without JavaScript (nothing claims to be
     loading) and it cannot inherit a stale "pending" (the defect ADR-072 decision 10 records).
6. **Whole answers.** The document pass calls every function, awaits them together within `LUXEL_PARTS_TOTAL_MS`
   and sends today's document (a value that fails or passes the limit fails the page as a failed load does) when:
   `LUXEL_PARTS=0` (`gateway.ts:1090`); the request carries the no-JavaScript mark (decision 16); the page is
   streamed (a host without gateway identity and with `stream: true`: its head has left before the load runs,
   `host.ts:2174-2204`); the variant is not filled by the server or is the Canvas renderer (`GAPS.md:15`).
   A state read is always whole (C5).

### The follow-up read

7. **One reserved read event per view: "the load again".** Its handler is the load. The adapter answers it as a
   read with pending values: line 1 is the load's settled state as ops (one `set` per zone the load gives, a
   `clear` for a zone it no longer gives, and the pending mark of ADR-072 decision 3 for each pending zone),
   with the load's version; each later line is one pending value. Everything after the handler is the existing
   path: the single pass, `partsOf`, the limits, `sendParts` (`gateway.ts:1078-1099`, `1164-1262`).
   - **Authorization is the load's.** The event has no contract entry, so the adapter must not fall into the
     event policy, which denies by default (`index.ts:1600-1604`, `1693-1695`). It is allowed exactly when the
     view's load is: `mayLoad` (`index.ts:1607`, `1677-1682`), the same function, called for the same session.
   - It takes no input and no parameter, so it names no object. It is a read: no event id, no lock, no version
     comparison (`index.ts:1850-1851`).
   - Before the adapter it passes everything an event passes: the rate limit, Fetch Metadata and origin, the CSRF
     token, the view token bound to the session, the session re-check (`gateway.ts:973-1063`).
8. **How it is sent: through the path every event uses, with no core change.**
   - The compiler adds to the manifest of every view that is not static and has at least one zone that may be
     pending: one action zone and one read event, both with reserved names. They have no markup in the template
     and no slot. An author's zone or event with a reserved name is a build error.
   - The page fill of a document with pending zones appends, inside the view's context element, a hidden button
     for that zone: `<button type="button" hidden data-zone="…">`. Every part of it is in the markup allowlist
     (`packages/check/src/markup.ts:146`); the start-up sample fill (`projector.ts:128-132`) covers it.
   - The module `late` presses that button once when it is evaluated. A press is delegated on the context
     element (`dom.ts:119-125`), which listens before the manifest arrives on a filled page
     (`context.ts:149-151`); a press before mount is queued and sent at mount, after any intent a person queued
     first (`context.ts:327-331`, `185-187`).
   - On a page without the button, `late` presses nothing; it is still fetched only on the first answer in parts.
   Alternative, not chosen: a method of the context that sends the reserved event with no zone. It needs code in
   `submit` and in `mount` (`context.ts:186`, `338-339`), which is core (decision 18).
9. **In-flight rules: ADR-071 and ADR-072 decision 10, unchanged.** From its first byte the follow-up is the read
   in flight. So: a person's read supersedes it; a write supersedes it and, once its first line was applied, it
   is asked again after the write (`context.ts:361-366`, `470-471`); unmount drops it; a failed, refused or short
   answer empties the zones its first line marked (`context.ts:276-285`).
   **Known limits** (open question 2):
   - A write sent before the follow-up's first line drops it and does not ask it again (ADR-071 decision 6;
     `context.ts:365` needs `late`, set at `context.ts:471`). The pending zones stay empty until the next read
     or a reload. They are never busy and never hold a stale value.
   - The same result if `late` is evaluated while a write is in flight: a press is dropped then
     (`context.ts:357`).
   - The reserved action has no status zone, so a failed follow-up shows no message (`context.ts:293-294`). The
     context emits `event:settled` with the outcome and the host logs `luxel.parts` (`gateway.ts:1260`).
10. **Composite pages.** Each mounted view is its own context (C6): each view with pending zones gets its own
    button and sends its own follow-up. The limits of ADR-072 decision 8 apply to each.

### Wire and caching

11. **Wire.** No new endpoint, header or encoding. The follow-up is a `POST /_luxel/event` whose answer is a
    VSA 0.9.1 response in parts. New: two reserved names in the manifest and the meaning of that event. The name
    grammar is unchanged; the reserved names are ordinary names the compiler refuses to authors.
    - The follow-up repeats the settled state, and a response in parts is not compressed (ADR-072 decision 4):
      the settled state travels a second time, raw. The 0.3.1 measurement of an uncompressed line 1 (track H2)
      decides whether this needs a remedy before 0.4.0 (open question 5).
12. **Caching.** The document stays `no-store`, `Vary: Cookie` (`host.ts:2137-2139`); the follow-up is a POST
    answer with `no-store` (`packages/gateway/src/support.ts:25-29`). Nothing is kept between the two requests,
    on any node: the follow-up runs the load again where it lands. A page restored by the back/forward cache
    shows what it showed; a reload asks again.

### Sessions and gateway identity

13. **The document** is gated as today, once, whole. A document that delivers a session (a first visit, the page
    after sign-in) may have pending zones: the cookie leaves with the whole document, and the follow-up is an
    ordinary later request. This is the case a streamed page could never serve.
14. **The follow-up** is a response in parts, so ADR-072 decisions 12 and 13 hold line by line with no new code:
    the head and line 1 are held by the gate (`gateway.ts:1186-1193`); before each later line the gate's check or
    the session resolved again (`gateway.ts:1270-1283`), then the credential check in the turn of the write
    (`gateway.ts:1234`). If the follow-up's own request opens a session, it is answered whole
    (`gateway.ts:1090`). The known limit on roles under gateway identity is unchanged (`gateway.ts:1264-1269`).

### Admission

15. **The follow-up is a read in parts and is admitted as one.** The 0.3.1 rule (one more token per pending value
    from the per-session event limiter, answered whole when tokens are missing) applies to it with no exception
    and no second meaning of a token. The document takes its load token as today (`gateway.ts:2251-2257`) and no
    event token: taking tokens there for a later request would need state shared between nodes.
    - If the follow-up's own token is missing it is refused (`429`, `gateway.ts:975-981`): the zones stay empty
      (decision 9, third limit).
    - The 0.3.1 code is on another branch and was not read. Its final form may move this decision; the test of
      it is in the plan.

### Without JavaScript

16. **A `<noscript>` refresh in the document head, written by the host.** Answer to the owner's condition
    (decision 5 of the design note), from the code:
    - **The markup check does not accept it in a view.** Its allowlist has neither `noscript` nor `meta`
      (`markup.ts:103-149`), and the suite uses both as hostile input that must be refused
      (`tests/security/markup-structural.test.mjs:82`, `170`, `181`). The page fill therefore cannot write it.
    - **The check does not cover the head.** The head belongs to the compiler's shell, which already holds
      `<meta>` elements (`packages/compiler/src/build.ts:181-195`), and to the host, which writes styles into it
      (`host.ts:551-580`, `649-650`). HTML allows `<noscript>` with `<meta>` in a head.
    - **The CSP does not forbid it.** The policy is `default-src 'none'` with closed script, style, image, font,
      connect, base, form and frame directives (`support.ts:40-51`); none governs a `<meta http-equiv="refresh">`.
      ASSUMPTION until run: no browser engine applies another rule.
    So the refresh is taken, in this form: when a document has pending zones, the host adds to the head
    `<noscript><meta http-equiv="refresh" content="0;url=…"></noscript>`. The URL is the view's own address as
    the route table gives it (`host.ts:1529`) plus one constant query mark; nothing of the request is copied
    into it. A query is already ignored by the page route (`host.ts:1587`). A request with the mark is answered
    whole (decision 6), so its document has no pending zone and no refresh: there is no loop.
    If the test in the three engines (JavaScript off) fails in any of them, the refresh is dropped and the guide
    states that pending values of a load need JavaScript (open question 3).

### Accessibility

17. **Nothing new is painted or spoken.** From line 1 of the follow-up a pending zone is what ADR-072 decision 11
    made it (`dom.ts:254-257`): busy, a polite live region for a text or an amount, and its value is announced
    when it arrives. Between the first paint and that line (one round trip) the zone is empty and not busy.
    The button is `hidden`: it is not in the accessibility tree and takes no focus.

### Budgets

18. **Core: 0 B; `late` grows; the page pays only when it has pending zones** (decision 6 of the design note).
    See "Size budget". The three core limits stay 8 530 (`tests/e2e/sprint6.spec.mjs:31`, `sprint7.spec.mjs:27`,
    `sprint8.spec.mjs:42`) and the build must show the core byte-identical to 0.3.0.

### Pending numbers and charts

19. **A separate ADR-074, not designed here.** A number zone has no empty state in the 0.9 grammar (`GAPS.md:11`)
    and the projector has no empty form for one (no attribute for a missing number, `0` for a missing value of a list: `projector.ts:268-275`), so a pending number needs one
    grammar value and its own review. If ADR-074 is accepted in time it ships in 0.4.0 and shares this ADR's
    protocol minor; the kinds of decision 1 then follow `mayBePending`, with no change here. Input options stay
    an ADR only and a status zone is never pending (owner decision 11).

## What stays impossible

- Pending values in a write, in a static public view, on the Canvas renderer, or in a page the server did not
  fill (decision 6 answers those whole).
- A late value read from the same snapshot as the settled ones (ADR-072 decision 9). The follow-up's settled
  values may also be newer than the document's: line 1 carries them and their version.
- Late values in the first HTML bytes: a crawler or a browser without JavaScript gets them only through the
  whole answer of decision 16.
- A first paint earlier than the load's settled values. The head still leaves with the document.
- A busy mark on a pending zone before the follow-up's first line; a message for a failed follow-up (decision 9).
- Order between late values; retry of one part (ADR-072).
- Slow work that is not started twice when a write supersedes the follow-up: it is asked again and the functions
  run again. `ctx.signal` stops the first run for a source that takes it.

## Guarantees, and the test of each

| # | Guarantee | Test |
|---|---|---|
| G1 | The document is one whole response under the gate; `LUXEL-M001` unchanged | The existing `LUXEL-M001` tests and `s13-5-gateway-*`, unedited; a new case in `parts-gateway-jwt.test.mjs`: a page with pending zones on a host that refuses streamed pages, store calls after the head counted as zero |
| G2 | A function of a load is never called in the document pass, in a write's version pass, or twice in one pass | `packages/server/test`: call counters per pass (decision 4's table, row by row) |
| G3 | A pending zone of a document holds no value, no status and no busy mark | Server and projector unit tests; the conformance fixture's HTML |
| G4 | The follow-up is authorized exactly as the load | `tests/security/authz-matrix.test.mjs`: for every role, the follow-up is allowed if and only if the page is; an anonymous session; a view whose load policy excludes the session |
| G5 | Each line of the follow-up passes the guard of ADR-072 decision 6 and the gate of decisions 12, 13 | `parts-guard.test.mjs` and `parts-gateway-jwt.test.mjs` run on the follow-up: revoked, expired and outage between lines |
| G6 | Nothing is shared between the document and the follow-up | The cluster case of `parts-fronts.spec.mjs`: document from one node, follow-up from another, every run |
| G7 | ADR-071 and ADR-072 in-flight rules hold for the follow-up | `packages/runtime/test/parts.test.ts` with the follow-up as the read; the three limits of decision 9 asserted as they are |
| G8 | A state read never leaves a zone empty | Gateway test: `GET /_luxel/view/<id>` of a view with pending values is whole |
| G9 | The core is byte-identical to 0.3.0 | The three budget tests; the hash pins of `readme-claims.test.mjs` |
| G10 | Without JavaScript the page is complete after one refresh, with no loop | The browsers suite, JavaScript off |

## Security review surface

- **Authorization of the follow-up.** A new event that no contract declares. Review that it reaches the load
  only through `mayLoad`, for every identity mode, for a public view with an anonymous session (the sign-in
  limits of `gateway.ts:1051-1056` apply to it), and that a hand-written adapter cannot be made to answer it
  for a session its load refuses. It reads what `GET /_luxel/view/<id>` already reads, for the same session.
- **Cache keys.** No response of this ADR is storable. Review the three places a cache could differ: the document
  (`no-store`, `Vary: Cookie`), the whole document of the no-JavaScript mark (same headers; the mark is in the
  URL, so a cache that ignored `no-store` would still key it apart), and the follow-up (POST).
- **Static public views.** Refused at start. Review that no path serves a static page from a load with a
  function, and that the refusal is a start code, not a per-request error.
- **Credential scan.** The document passes `sendDynamic`'s scan (`support.ts:657-661`); every line of the
  follow-up passes `sendParts`' scan (`gateway.ts:1182`, `1215`). The two new pieces of HTML are constants plus a
  route address: review that nothing of the request (its query above all) can reach the refresh URL or the
  button. Gap S1l is unchanged.
- **The function is author code called by the framework.** Review: `typeof` only, called once, its throw and its
  rejection handled on every path (a refusal, a limit, a client that left) so none becomes an unhandled
  rejection, as `index.ts:232-236` does for a promise.
- **The no-JavaScript mark holds a request** up to `LUXEL_PARTS_TOTAL_MS`. Any client can add it. Review it
  against the load limiter and the 0.3.1 admission rule (open question 4).
- **Reserved names.** Review that an author's manifest, a dynamic surface and a hand-written adapter cannot
  declare or answer the reserved event with another meaning.

## Size budget

| What | 0.3.0 (measured, ADR-072) | With this ADR | Limit |
|---|---|---|---|
| core, Brotli | 8 445 B | **8 445 B, byte-identical** (design goal; the build confirms) | 8 530 B; 15 B before the starter's page budget |
| `late`, Brotli | 320 B | about 380 to 450 B (**estimate**: one selector and one press; the whole `poll` module, the same shape, is 108 B) | 2 048 B |
| A document with pending zones | | about 60 B for the button, one script element for `late` (about 170 B), about 110 B for the refresh (**estimates**, raw) | none |
| Every view that may pend: manifest | | about 120 B raw for the zone and the event (**estimate**) | none |
| Every view that had no read event: page | | `late` joins its import map and the CSP's script hashes (`packages/check/src/layout.ts:63-65`, `host.ts:608-628`): about 200 B raw (**estimate**) | none |

A document with pending zones loads `late` at start. The build cannot know it (nothing is declared), so
`jsBudgetKiB` does not count it: open question 1.

## Test plan

- **Unit.** Server: the passes of decision 4, the refusals of decision 1, the function in a read, the signal.
  Gateway: the document's state and markup, whole answers, the reserved event's checks. Runtime: `late`'s press
  (present, absent, before mount), ADR-071 and ADR-072 tests unedited. Type corpus: a function in a load and in
  a read is accepted, in a write it is a type error (beside T34 to T36).
- **Conformance fixtures.** A fixture app whose load has a pending text, amount and collection; the closed lists
  and pins that change (`capabilities`, `arith-scan`, `readme-claims`, the spec test for the protocol text); the
  guide coverage test for the new guide section.
- **Fuzz corpus.** `tests/fuzz`: the reserved event with hostile heads and tokens; a manifest that declares the
  reserved names; the markup differential with the button and the refresh; regressions recorded as today.
- **End to end, three engines.** Extend `parts-fronts.spec.mjs` (it serves TLS, so WebKit runs it;
  `parts.spec.mjs` cannot, `GAPS.md:21`): settled first, pending values arrive, a write and a newer read during
  the follow-up, a failed part, `LUXEL_PARTS=0`, a composite page, the page after sign-in.
- **Proxies.** The same file's Caddy, nginx and buffering nginx cases: behind a front that holds whole bodies
  the late values arrive together, still correct.
- **Cluster without affinity.** Three hosts, round-robin: the document from one node, the follow-up from
  another, every run of the suite.
- **No JavaScript.** Chromium, Firefox and WebKit with JavaScript off: one refresh, a complete page, no loop;
  the refresh is ignored with JavaScript on.
- **Accessibility.** axe on the page before and after completion; the attributes of decision 17.
- **Measurement.** First paint and completion against 0.3.0 on the same page; bytes of the follow-up's line 1.

## Work breakdown

Each item is one reviewable commit; the gates of the design note's section 6 apply (design review, blind review
by a different agent, the full gate, the three environments).

1. Throwaway prototype on its own branch, not merged: the button, the press, the queue order. It replaces the
   estimates of "Size budget" with measurements and proves the core is byte-identical.
2. Server: a function in a load and in a read; the passes; `ctx.signal` in a load; the refusals. Unit tests.
3. Compiler and check: the reserved zone and event, the build error for an author's use. Conformance.
4. Server and gateway: the reserved read answered from the load, authorized by `mayLoad`. Security tests.
5. Gateway and host: the document with pending zones (empty values, the button, `late` in the page), whole
   answers, the state read.
6. Runtime: `late` presses the button. Runtime tests; the budget tests unedited.
7. The no-JavaScript refresh and its browser test; dropped here if an engine fails it.
8. Admission: the 0.3.1 rule asserted on the follow-up (after 0.3.1 merges).
9. End to end: three engines, proxies, cluster. Fuzz corpus.
10. Spec, guide, `GAPS.md` (row 10 closed; the limits of decision 9 added), changelog, measurements.

## Constants introduced

| Literal | Where | Why it is not a setting |
|---|---|---|
| The reserved event name and zone id (proposed `luxel.load`, `luxel-load`) | VSA, the compiler, the adapter, `late` | Wire names |
| The query mark of a whole answer (proposed `whole`) | The host | A wire name |

No new setting: the limits are those of ADR-072 decision 8.

## Open questions for the owner

1. **Does `late`, loaded at start by a document with pending zones, count in `jsBudgetKiB`?** The build cannot
   see it. If it counts, the starter (15 B to spare) cannot use the feature at 9 KiB. Proposal: it does not count,
   and the guide states the cost.
2. **The windows of decision 9.** A write before the follow-up's first line, or a press dropped during a write,
   leaves the pending zones empty until the next read; a failed follow-up shows no message. Accept and document
   them, or spend core bytes to close them (measured by commit 1; more than 15 B needs a starter decision)?
3. **Is a refresh written by the host in the head, outside the markup check, what decision 5 meant?** The check
   refuses it inside a view. Proposal: yes, with its bytes pinned by a test.
4. **Admission of the whole answer of the no-JavaScript mark.** It holds a request up to
   `LUXEL_PARTS_TOTAL_MS` for one load token. Charge it as the 0.3.1 rule charges a read answered whole?
5. **The settled state travels twice, the second time uncompressed.** Accept for 0.4.0, or let line 1 carry only
   the pending marks when the load's version equals the one the page sent? The second is unsafe for a load
   without a version (`index.ts:1647-1648`).
6. **Protocol number.** Reserving two names narrows what an author may declare: VSA 0.10.0 (shared with ADR-074
   if it lands), or 0.9.2 as transport only?
7. **A generated zone and event in every view's manifest** is the price of holding the core (decision 8). Is that
   acceptable, or is a context entry point preferred, with a starter budget decision?
8. **`ctx.signal` in a load** is the read's API on one more context (decision 3). Confirm it is not a new
   property in the sense of the owner rules.

## Could not be verified

- Nothing was built or run. Every size not marked measured is an estimate; "0 B in the core" is a design goal.
- The 0.3.1 admission code (another branch).
- That every engine honours a refresh inside `<noscript>` in the head under this CSP.
- That a module script placed after the core in the document is always evaluated after the context listens;
  `late` depends on it (`boot-start.ts:61-62`, `context.ts:149-151`). The prototype and the browser tests decide.
- How the Canvas renderer treats an action zone that has no slot; whether a zone without a slot passes every
  manifest and slot-map check of the compiler.
- Whether any build-time budget counts a page's HTML bytes.

## Amendment 1 (owner, 2026-12-23)

The owner accepted this ADR with the answers below. Numbers are the open questions' numbers.

### A1. `late` counts in `jsBudgetKiB` (question 1: the proposal is not taken)

A document with pending zones loads `late` at start, so `late` is JavaScript of that page and counts in its
budget. The build cannot see which load gives a function (nothing is declared), and counting the module for
every view that may pend would make `luxel check` report bytes most pages never download (tried while building:
all nine DOM pages of the lab failed `LUXEL-E030` at 9.34 to 9.53 KiB without sending one more byte). So the
budget is enforced **where the fact is known**, with the figures `luxel check` uses:

- `luxel check` is unchanged: it budgets the modules a page's manifest makes it load at start.
- luxel-host, for a page request whose load left values pending, adds the Brotli size of `late` to the start
  modules of that page and compares with `policies.jsBudgetKiB`. If it fits, the document holds the pending
  values. If it does not, that page **never sends the module**: the document is answered whole (the load runs
  again, awaited, as with `LUXEL_PARTS=0`) and the host logs `luxel.parts` with reason `part-budget`, once per
  page. An app without `jsBudgetKiB` has no such limit.
- So a page that does not use pending values weighs and is checked exactly as before, and a page never downloads
  more JavaScript than its budget. The cost of a budget with no room is a page that waits for its whole load, as
  in 0.3.0. (Amendment 2, F4: only the request that finds it out runs the load twice; `luxel check` warns.)

The starter's budget is raised to the minimum that lets its heaviest page use the feature; the figure is in "What
was built"; the owner confirmed it on 2026-12-23 (amendment 3).

### A2. A failed follow-up is visible (question 2: the proposal is not taken)

A failed automatic follow-up must not leave zones silently empty. Design, with **0 core bytes**:

- The compiler generates **three** things, not two: the action zone `luxel-load`, a status zone
  `luxel-load-status`, and the read event `luxel.load`. The action declares `statusZone: "luxel-load-status"`.
- The page fill of a document with pending zones appends, inside the view's context element, after the view's
  markup: `<button type="button" hidden data-zone="luxel-load"></button><div data-zone="luxel-load-status"></div>`.
  Neither has a slot index, so neither is read back at resume; both are bound by `data-zone`
  (`packages/runtime/src/renderers/dom.ts:88-92`).
- Everything else is the existing error path of an event, unchanged: a refused, failed, short or timed-out
  follow-up goes through `#eventError` (`context.ts:292-298`), which writes the message into the action's status
  zone; the DOM renderer paints it as `<p role="alert">` with the text (`dom.ts:228-236`). The text is the
  server's refusal message, or the manifest's `messages.network` / `messages.unexpected`, or the runtime's
  defaults, as for any event. While the follow-up is in flight and after it succeeds the element is empty.
- So a failure is visible (a paragraph at the end of the view) and accessible (an alert, announced once). It has
  no class of its own: no new author property; it takes the page's text style.
- Not offered: a retry control. The message is the event path's; a reload asks again.

What remains, stated precisely (not closed: closing any of them needs either core bytes or a wire address for a
zone without a slot, see below). In all three the pending zones are **empty and not busy**, never stale, and
**no message is shown**, because a superseded read is not a failed read (ADR-071):

1. **A write sent before the follow-up's first line.** The write supersedes the follow-up; the core asks a
   superseded read again only once its first line was applied (`context.ts:362-366`, `470-471`). The pending zones
   stay empty until a reload or until an answer sets them. After the first line the core does ask again.
2. **A press dropped during a write.** Cannot happen at page start: `late` is evaluated right after the core, while
   the context is still loading, so its press is queued behind anything a person queued (`context.ts:327-331`) and
   sent when the write before it has settled (`#next`). It needs `late` evaluated after mount with a write in
   flight, which the page's script order excludes; asserted by the runtime test of the queue order.
3. **A person's read supersedes the follow-up, at any time** (not listed in decision 9; found while building). A
   read of the page (a search, a page of rows) is the newer read; the follow-up is dropped and, being superseded
   by a read, is not asked again (ADR-071 decision 6). The zones its first line marked are emptied.

Why they are not closed here: the remedy is for `late` to press again when nothing is in flight and the load is
not complete. `late` cannot know "complete" from the page (an empty text is a valid value), so the server would
have to say it in the follow-up's last line on the generated zone, and a compiled view addresses zones on the
wire by slot index (`packages/compiler/src/build.ts:832`): a zone without a slot has no address. Giving it one
changes the slot map's invariants; the other route is the core (`context.ts:365`, dropping `!eventDecl.read`
and tracking `late` before the first line), which is core bytes. Owner decision for a later version.

### A3. The `<noscript>` refresh (question 3)

A refresh written by the host in the document head satisfies owner decision 5, on condition that the
JavaScript-off test passes in Chromium, Firefox and WebKit. If an engine fails it, the refresh is dropped and the
guide states that pending values of a load need JavaScript. Result in "What was built".

### A4. Admission of the whole answer without JavaScript (question 4)

The same 0.3.1 rule: an answer that is whole takes no parts token. The document asked with the mark takes its load
token (`takeLoad`) like any page; it holds its request at most `LUXEL_PARTS_TOTAL_MS`, after which the page fails
as a failed load does.

### A5. The settled state travels twice (question 5)

Accepted for 0.4.0: line 1 of the follow-up repeats the load's settled state, uncompressed. Measured in "What
was built".

### A6. Protocol number (question 6)

VSA 0.10.0. Found while building: the `vsa` field of the messages cannot change. `PROTOCOL_VERSION` is compiled
into the core (`context.ts:176`), so a new value changes the core's bytes (owner decision 6 forbids it), and
`protocolCompatible` refuses a 0.9 peer for a 0.10 one (`packages/protocol/src/version.ts:44-49`). So 0.10.0 is
the number of the **specification** (the reserved names and the meaning of the reserved event), as 0.9.1 was for
answers in parts; messages keep `"vsa": "0.9.0"`. The owner approved the release with that reading stated in
its notes (2026-12-23, amendment 3).

### A7. The generated zone and event (question 7)

Accepted: the core stays byte-identical and the price is in the manifest of every view that may pend.

Found while building: the browser fetches the manifest, so the declarations would be bytes of every such page,
whether or not its load gives a function (+199 B raw, +41 B Brotli on the fixture page), against the owner's
rule that a page that does not use the feature weighs exactly as before. So the host serves **two files** for
such a view: the compiled manifest, named only by a document that holds pending values, and the same manifest
without the three declarations (`withoutLoadAgain`), named by every other document. The second is byte for byte
what the compiler wrote before (compared with a build of the base branch, "What was built"). The server keeps
the full manifest; the event indices of the author's events are the same in both, because the generated event
is the last one.

### A8. `ctx.signal` in a load (question 8)

It is the read's API on the load's context, not a new property.

## What was built (branch `feat/0.4.0-load-parts`, 2026-12-22)

Everything of the Decision as amended, except what "Not built, not tested" lists. Deviations from the text
above, each with its reason:

- **Decision 5 / 8, the page carries a status element too** (amendment A2), and **the manifest has two served
  forms** (amendment A7).
- **Budget** (amendment A1): enforced by the host per request, not by `luxel check`.
- **`vsa` stays `0.9.0`** in every message (amendment A6).
- **A dynamic surface** that names a reserved id is refused by `checkSurface` (`LUXEL-E040`); found by the fuzz
  corpus (`tests/fuzz/regressions/surface-reserved-names.bin`): it passed the check and threw in the projection.
- **A static public view** whose load gives a function does not start (`LUXEL-S043`); `luxel-host --check` does
  not run loads, so it does not see it.

### Sizes (Brotli quality 11, the figures `luxel check` uses)

| File or page | Before | After |
|---|---|---|
| core (`luxel-core.6552548662cb.js`) | 23 963 B raw, 8 445 B | identical (same hash) |
| late | 553 B raw, 320 B (`334e9c286ec6`) | 650 B raw, 368 B (`731935a81d45`) |
| collection and the other seven module files | 756 B (collection) | identical |
| heaviest DOM page of the lab (cobranza: core + collection + numeric) | 9 391 B (9.17 KiB; budget 9.25) | identical; with late it would be 9 759 B, over the budget: answered whole |
| starter and screen fixture, heaviest page (core + collection) | 9 201 B (budget 9: 9 216 B, 15 B spare) | 9 201 B; with late **9 569 B**; budget **9.35** (9 574 B, 5 B spare) |

The starter's budget of 9.35 KiB is the minimum with two decimals that fits; **confirmed by the owner on
2026-12-23** (amendment 3). The lab's budget is unchanged (its pages do not use the feature).

### A page that does not use the feature (byte comparison with the base branch)

The screen fixture plus a screen with one bound text, built and served by the base (`origin/claude/0.3.1-ci`)
and by this branch: the document of the plain page is the same length and differs only in the per-request view
token; its manifest is the same file (`plain.15192097fa29.json`); the three served manifests without the
declarations have the same SHA-256 as the base's; the core is the same file. The only difference is the name and
integrity of `late` in the import map of a page that maps it (same length), and `late` itself when a read in
parts makes the page fetch it (+48 B). Tests: `tests/security/load-parts-host.test.mjs` (the manifest of a page
without pending values), `packages/protocol/test/reserved.test.ts`, the e2e control.

### The settled state travels twice (amendment A5), measured

Fixture page of `tests/security/load-parts-host.test.mjs` (two settled texts, one pending text, one pending
collection): document with pending values 2 265 B raw / 883 B Brotli; the same page whole 1 854 B / 779 B (the
button, the status element, the refresh and the module cost 411 B raw, 104 B Brotli). The read that follows:
165 B in three lines, not compressed; line 1 (the settled state again) 68 B. Timing of first paint against
completion: NOT MEASURED.

### Without JavaScript (amendment A3)

`tests/e2e/load-parts.spec.mjs`, JavaScript off: one refresh to `?whole`, the page complete, no second refresh.
**Chromium: pass. Firefox: pass. WebKit: pass** (WebKit through the TLS front of `tests/e2e/tls-front.mjs`). The
refresh stays.

### The three windows of amendment A2

Asserted as they are in `packages/runtime/test/load-again.test.ts` (and the third in the browser): a write
before the first line, not asked again; a person's read at any time, not asked again; a press queued while
loading goes behind a queued write and is sent when it settles (so window 2 cannot happen at page start).

### Not built, not tested

- NOT TESTED: a page with pending values on a real host under `identity.mode: "gateway-jwt"`, in a cluster of
  hosts, and behind the fronts of `npm run test:e2e:fronts`. (Since amendment 2: tested at the gateway with the
  identity hooks, and a composite page with two views that both pend is tested in the three engines.)
- NOT MEASURED: first paint against completion; the cost of the second run of the load.
- Not built: a retry control; closing the windows of A2; ADR-074.
- `docs/claims.md` still gives the sizes of `late` of 0.3.0: it describes the released files.

## Amendment 2 (independent review of 2a6f2bde, 2026-12-23)

Findings of the review and what was decided for each. No core byte: the core is the same file.

### F1. A rejection left without a handler ended the host (fixed)

`loadIn` called a pending function and derived a promise from it while it was still mapping the settled values
of the same snapshot. A settled value refused after it (`stateFor` throws) left that promise with no handler:
Node ends the process on an unhandled rejection. Now: every settled value is mapped **before any function is
called** (a refused settled value starts nothing), and every derived promise gets a handler when it is made, so
neither a later throw nor a time limit that wins the wait leaves one behind. Tests: the server unit tests of
every pass (they fail on the code before the fix), and `tests/security/load-parts-whole.test.mjs`, which on the
code before the fix finds the host down after `?whole`.

### F2. The state after an insert (decided)

A write that inserts into a list runs the view's load to bound the list (Sprint 12.3, C14). Decision: that pass
calls **only the function of the collection it counts** (decision 4, unchanged), **bounded** by the caller's limit
(the gateway gives `LUXEL_PARTS_TOTAL_MS` as `withinMs` on every event); past it the write fails, is rolled back,
and the load's `ctx.signal` aborts. The function is called once per insert. It runs on its own connection: what
it does is not undone by `discardEffects` (it must be a read, as the guide says of every pending function), and
it does not see the row the handler has just written, so `answerMatchesState` refuses the write. A collection
that receives inserts is therefore given settled; the guide and `GAPS.md` say so. Not calling the function at
all in a write would leave such a list unbounded, which C14 forbids.

### F3. A whole answer stops when its client leaves (fixed)

The whole document and the state read give the load a signal that aborts when the response closes
(`gateway.ts`, `closedSignal`; `host.ts`, `fillPage`). Tested with a client that disconnects from `?whole` and
from a host with `LUXEL_PARTS=0`.

### F4. A budget with no room (fixed)

The host remembers a page found to pend with no room and asks it whole at once: the load runs twice for the
request that finds it out and once afterwards. `luxel check` gains the **warning** `LUXEL-W006` for a page that
may pend, fits its budget, and would not fit with `late`. It cannot be an error (amendment A1). As first built it
was printed for pages that never use the feature when they were that close to their budget (the lab's DOM pages);
amendment 3 narrows it to the views whose load declares a pending value.

### F5. `late` fails to load with JavaScript on (documented, not closed)

Nothing is pressed, no alert, and the `<noscript>` refresh does not apply. The remedy within 0 core bytes would
be an `onerror` attribute on the script that goes to `?whole`; the page's policy forbids it (`script-src` holds
hashes only, no `'unsafe-inline'`, and `require-trusted-types-for 'script'`), and a hash cannot allow an event
handler attribute without `'unsafe-hashes'`. Any other detection is core bytes. It is the fourth window in which
pending zones stay empty with no message (guide, `GAPS.md`). Owner, 2026-12-23: a documented limitation of 0.4.0
(amendment 3).

### F6. Tests added

The adapter's own credential scan of the follow-up's settled state has a unit test that fails when the scan is
removed (checked by removing it). `?whole` with a rejecting function answers a generic 500 with no message and
no stack, in every whole pass.

### F7. What `vsa: "0.9.0"` now covers, and the refresh address

- The wire value `vsa: "0.9.0"` covers the specifications 0.9.0, 0.9.1 (answers in parts) and 0.10.0 (the
  reserved names). **Peers cannot negotiate them by version**: a client learns that a view has the load again
  from its manifest and its document, and a server that does not know the reserved event answers it as an
  unknown event. A runtime older than 0.4.0 given such a manifest sees one more action zone with no element.
- The refresh address is safe only because a page's address is a fixed path of the route table (routes have no
  parameters, `packages/check/src/routes.ts`). `refreshAddress` (`host.ts`) refuses anything but such a path
  plus the mark, and `packages/gateway/test/refresh-address.test.ts` fails if the route grammar ever admits a
  parameter segment, so the refresh has to be decided again then.

### Sizes after amendment 2

Unchanged: core `luxel-core.6552548662cb.js` 8 445 B; late 368 B; starter's heaviest page with late 9 569 B of
9 574 B (9.35 KiB).

### Sizes after the merge of 0.3.1

The figures above were measured on the 0.3.0 core. The branch now holds the released `0.3.1`, whose core is
`luxel-core.273520893cdd.js`, 23 964 B raw and 8 433 B Brotli (the WebKit cancellation fix; ceiling 8 530 B).
`late` is unchanged: `luxel-late.731935a81d45.js`, 650 B raw and 368 B Brotli. The starter's and the screen
fixture's heaviest page (core + collection) is 9 189 B, and 9 557 B with `late`, of 9 574 B (9.35 KiB, 17 B to
spare). The lab's heaviest DOM page (core + collection + numeric) is 9 379 B of 9 472 B (9.25 KiB); with `late`
it would be 9 747 B, over the budget, so it would be answered whole. No budget changed.

## Amendment 3: the owner's decisions before the release (2026-12-23)

1. **The starter's `jsBudgetKiB` is 9.35.** Confirmed. Its heaviest page (core + collection) with `late` is
   9 557 B of 9 574 B, 17 B to spare. No other budget or ceiling changes.
2. **`LUXEL-W006` is printed only for a view whose load declares a pending value.** `luxel check` reads the built
   bundle (`.luxel/events.mjs`) and takes a load to declare one when a function is written as a value in the
   load's own text (`total: () => count(pool)`), for `defineLoad` and for a screen's `load`
   (`pendingLoadViews`, `packages/check/src/read-check.ts`). A page is warned about when one of its views is such
   a view, the page fits its budget and it would not fit with `late`. The lab, whose loads declare none, goes
   from 11 warnings back to 2 (both `LUXEL-W002`). What the check does not see: a function given by name or built
   by a helper outside the load's text, and a project with no built bundle. For those the host's log line
   `luxel.parts` / `part-budget` is the only notice. It stays a warning (amendment A1).
3. **The windows in which pending zones stay empty with no message are known limitations of 0.4.0**, with no new
   core bytes: (a) a write sent before the first line of the read that follows the document; (b) a read of the
   page sent by the person while that read is in flight; (c) the module `late` failing to load with JavaScript
   on (F5); (d) there is no retry control: after a failed read the alert is shown and only a reload asks again.
   The release notes and `GAPS.md` state each, together with: a collection that an event inserts into should not
   be given pending (F2), and the specification number is VSA 0.10.0 while every message keeps `vsa: "0.9.0"`
   (A6, F7).

## Amendment 4 (0.5.0): a pending zone does not stay empty without a word

Amendment 3 accepted four windows in which pending zones stay empty and the page says nothing. This amendment
is the design for them, written before the code. Two branches share the work: the read queue (which read
supersedes which, and whether a superseded follow-up is asked again) is changed on the other branch; this
amendment is what the page **shows**, and it changes no rule of ADR-071.

### What the code allows (read before designing)

- **The byte pool is 17 B.** The starter's heaviest page with `late` is 9 557 B of 9 574 B. Core and `late` both
  count in it, so every byte of JavaScript added by 0.5.0, on either branch, comes out of the same 17 B.
- **What the page can see without JavaScript of its own.** The DOM renderer already writes three facts
  (`packages/runtime/src/renderers/dom.ts`): the generated button gets `aria-busy="true"` exactly while the
  follow-up is the read in flight (`Context.zone`: only the sender of a read is busy) and `aria-busy="false"`
  after any event of the view has been painted; the button has no `aria-busy` at all until the core paints it
  (a resumed page is not painted at mount); the status zone holds `<p role="alert">` after a failed or refused
  follow-up and is empty otherwise.
- **What the page cannot see.** A follow-up that completed and one that was superseded leave the same DOM: the
  button not busy, the status zone empty, each zone not busy. An empty text is a valid value, so "the zone is
  empty" does not mean "the value did not arrive". Telling the two apart needs a fact that only the server or
  the module that reads the lines has (see "Not closed here").
- **`onerror` on the script stays forbidden** (F5): `script-src` holds hashes only.
- **Generated text.** The framework has one mechanism for the text of generated UI: `messages.network` and
  `messages.unexpected` (`luxel.config.ts`, `<View messages>`), translated with the view, carried by the view's
  manifest. The runtime writes them into a status zone; the host already writes `messages.unexpected` into
  markup of its own (`host.ts`, the error tail of a streamed page). No third message exists.

### Decision

1. **A link to the whole page is in the document from the start.** The page fill of a document with pending
   zones appends, in each view that has them, after the two generated elements of A2:
   `<div aria-live="polite"><a href="{the page's address}?whole">{messages.unexpected}</a></div>`.
   - The address is the refresh's (`refreshAddress`, decision 16): the route table's, a constant mark, nothing of
     the request. A request with the mark is answered whole (decision 6), so that document has no link.
   - The text is the view's `messages.unexpected` as its manifest carries it (so it is translated with the
     view), or the host's default when the app declares none: the same lookup as the streamed page's error tail.
     (Replaced by amendment 5, 2: a fixed text of the framework in the page's language.)
   - `div`, `aria-live="polite"`, `a` and `href` are in the markup allowlist; the start-up sample fill covers the
     three generated elements.
   - It is an ordinary link: it works with the runtime absent, broken or not yet mounted.
2. **CSS decides when the link is seen; the document carries the rules.** A document with pending zones gets one
   constant `<style>` in its head, written by the host next to the `<noscript>` refresh; its hash is added to
   `style-src` the way the page's own inline CSS is. The policy's directives do not change, and a document
   without pending zones carries neither the style nor the hash.

   | State of the view | What marks it | The link |
   |---|---|---|
   | The follow-up was never sent | the button has no `aria-busy` (the core never painted it), or no `name` (the module `late` never ran: decision 3) | appears 8 s after the document was parsed |
   | The follow-up is in flight | `aria-busy="true"` | not rendered |
   | The follow-up ended and nothing failed | `aria-busy="false"`, status zone empty | not rendered |
   | The follow-up failed or was refused | the status zone is not empty | appears at once, below the alert |

   - The delay is a CSS animation that keeps the link at `max-height: 0` and `visibility: hidden` for 8 s (no
     box, not focusable, not in the accessibility tree) and then ends. No script, no timer.
   - A slow load that succeeds never shows it: from the press on, the button is busy, and that rule does not
     depend on time. The 8 s only bound the time from the document to the mount (the press is sent at mount).
     A page that takes longer than 8 s to mount shows the link until it mounts.
   - Not chosen: a transition with a very long delay used as memory ("the button was busy once"). It needs no
     byte of JavaScript and closes the same window as decision 3, but it shows the link on a healthy page
     wherever transitions are skipped (a screenshot tool that fast-forwards them, a user style sheet).
3. **`late` marks its button when it runs.** One assignment before the press: the button gets an empty
   `name` attribute. A page where `late` never ran keeps a button without it, so the link stays after the person uses
   the page (an event paints the button, which would otherwise read as "the core is alive, nothing failed").
   This is the only JavaScript of the amendment. It is its own commit: without it the design still holds, with
   one window open (`late` failed to load **and** the person then sent an event of that view).
4. **A failed follow-up says so and offers the link.** Unchanged: the alert of A2, with the event path's text.
   New: the status zone is no longer empty, so the link appears at once under it. The link is the retry: it asks
   for the page whole, which waits for every value. The alert is announced as any event failure is; the link is
   inside a polite live region that is in the page from the start, so its appearance is an addition to it.
5. **No new authoring surface.** No component, property, message key or manifest field. `messages.unexpected`
   is the link's text; an app whose message does not tell the person to reload reads less well, and a text of
   its own would be a third message key (owner decision, below).

### Per window

| Window (amendment 3) | What the person sees | In the HTML | The runtime | Bytes |
|---|---|---|---|---|
| (c) `late` fails to load | after 8 s, the link; it loads the page whole | the link, the style | nothing (`late` did not run, so the button has no `name`) | document only |
| (d) the read fails or is refused | the alert, and under it the link, at once | the same | the existing error path writes the alert | 0 B |
| a press that was dropped, the core failing to load, JavaScript off with refreshes blocked | after 8 s, the link | the same | nothing | 0 B |
| (a) a write before the first line, (b) a person's read | **nothing new from this branch** unless the follow-up, asked again, fails (then (d)) | — | the reads branch asks the follow-up again | 0 B here |

### Not closed here, with the figures

A follow-up that ends superseded, is not asked again and did not fail is still silent. Showing the link for it
needs a positive fact, "this view's load is complete", and there are two places it can come from:

- **`late` says it** (it reads the last line): on the last line of an answer whose view has its generated
  button busy, remove that button; the link is then shown whenever a button that is not busy remains. Precise
  per view (the answer's `delta.viewId`), no core change. Measured on the built module: **+37 B** with the
  test-runner guard removed, **+50 B** with it (`late` 405 or 418 B). The starter's page would be 9 594 or
  9 607 B against 9 574 B: it does not fit. It would need `jsBudgetKiB` 9.37 (9 594 B exactly) or 9.39.
- **The server says it** (0 B in the browser): the last line of the follow-up sets a state on the generated
  action zone, which the renderer paints as an attribute. A manifest's `addresses` may already name a zone
  without a slot (`validate.ts`), but the state read, which is whole, must then carry the same mark for a page
  that has the declarations and not for one that does not, and the gateway's rule that a part holds one `set`
  for the zone it named gets an exception. A wire change (VSA 0.10.1), with its own review.

Neither is built. If the reads branch asks a superseded follow-up again in every case, each follow-up ends
complete or failed, and nothing is left for this.

### Constants

| Name | Value | Where |
|---|---|---|
| the delay before the link of a view whose follow-up was never sent | 8 s | the generated style (`PENDING_STYLE`, `packages/gateway/src/projector.ts`) |

### What was built (2026-12-25)

Decisions 1 to 5, as written. Files: `packages/gateway/src/projector.ts` (`loadAgainMarkup`, `PENDING_STYLE`),
`packages/gateway/src/host.ts` (the link's address and text, the style and its hash),
`packages/runtime/src/modules/late.ts` (the mark). No file of the core, of the read queue or of the DOM
renderer changed.

| | 0.4.1 | This branch | Limit |
|---|---|---|---|
| core | 8 433 B (`273520893cdd`) | the same file | 8 530 B |
| `late` | 368 B, 650 B raw (`731935a81d45`) | **372 B**, 654 B raw (`8fdbde6ae0c2`): the mark +7 B, the selector without `button` -3 B | 2 048 B |
| collection | 756 B | the same file | |
| starter, heaviest page (core + collection) with `late` | 9 557 B | **9 561 B** | 9 574 B (`jsBudgetKiB` 9.35): 13 B to spare |
| lab, heaviest page (core + collection + numeric) | 9 379 B | 9 379 B (its pages have no pending value; no `LUXEL-W006`) | 9 472 B |
| a document with pending values (fixture of `tests/security/load-parts-host.test.mjs`) | 2 262 B raw, 885 B Brotli | 2 661 B raw, 1 027 B Brotli (the style element 299 B raw, the link 100 B raw) | none |

**A page without pending values, by hash against the released 0.4.1 build** (the screen fixture plus a screen
with one bound text and no event, built and served by each tree): the document is 1 207 B in both and its
SHA-256 is the same once the per-request tokens of the resume block are taken out (`5536ba67836f233e…`); the
same `Content-Security-Policy`; the same manifest (`plain.15192097fa29.json`), template, slot map and page CSS
(same file names, which carry their hashes); the same core file. A page that has a read of its own maps `late`
in its import map, so that one line names the new file (same length), as after any change to `late`.

Tests: `tests/e2e/load-parts.spec.mjs` in Chromium, Firefox and WebKit: a load slower than the delay that
succeeds (the link is never seen, sampled before the delay, after it while still in flight, at completion and
after), window (c) with the module's address blocked (not seen at 3 s, seen after 8 s, kept after an event of
the view, focusable, loads the page whole), window (d) with the read failing on the network (alert and link at
once, the link after the alert, polite live region, the link loads the page whole), a value that fails (the
link at once), and the window that stays open (a person's read: no link). `tests/security/load-parts-host.test.mjs`:
the link's address is a route address and the mark whatever the request carries, its text is the view's
message, escaped; the style is one constant, allowed by its hash; the other directives are those of the whole
page; the whole page carries neither.

NOT TESTED: a screen reader's speech (the accessibility tree is asserted: the link is absent from it while
hidden and present by role and name when shown). NOT MEASURED: the cost of the style on first paint.

## Amendment 5 (0.5.0): owner decisions on amendment 4 (2026-12-25)

The owner read the report of amendment 4 and decided the five points below. Where this amendment and amendment 4
differ, this one holds: decision 1's text bullet, decision 2's sentence on the policy and decision 5's sentence
on `messages.unexpected` are replaced.

1. **The write before the follow-up's first line stays open in 0.5.0**, documented (`GAPS.md`). The option that
   costs no byte in the browser (the server says "this view's load is complete") is designed for a later release in
   [ADR-076](ADR-076-load-complete-mark.md). No code here.
2. **The link's text is the framework's, not the app's.** Amendment 4 wrote the view's `messages.unexpected`.
   That text is the app's to write, so nothing made it say what the link does, and in the failure window it
   repeated the alert above it word for word. The link now reads:

   | Page language (`<html lang>`) | Text | Where |
   |---|---|---|
   | Spanish (`es`, `es-PE`, …) | `Volver a cargar la página` | `loadAgainText`, `packages/gateway/src/projector.ts` |
   | any other | `Reload the page` | the same |

   It is chosen as the framework's other own texts are (Spanish for a Spanish page, English otherwise:
   `docs/guide/i18n.md`, "The framework's own messages"). No key for the author, no catalog entry, no manifest
   field. An app cannot change it; a page in a third language reads English (`GAPS.md`).
3. **The policy is described exactly, not as "unchanged".** A document that holds pending values is sent with
   one more source expression in `style-src`: the SHA-256 of the constant style of decision 2. With this
   version's style the directive of the fixture page goes from `style-src 'self' '<page CSS hash>'` to
   `style-src 'self' '<page CSS hash>' 'sha256-YK0XaWSg8CbdDXBRfPu5U9y9ZJy6KNBU/YTY8Qigp54='`. The value is the
   same for every app, page, session and request of one framework version, and holds nothing of them. No
   directive is added or removed, `script-src` is the same, and neither `'unsafe-inline'` nor
   `'unsafe-hashes'` appears. A document without pending values (no pending value in the load, `?whole`,
   `LUXEL_PARTS=0`, no room for the module) carries neither the style nor the hash: its policy is 0.4.1's.

   **Why the rule is not in the compiled stylesheet.** The compiler writes one stylesheet per page
   (`<page>.page.css`, `build.ts` `pageCss`), kept to the rules the page's views can show, and the host sends
   that same file with every document of the page: inline with its hash in `style-src`, or linked. Whether a
   document holds pending values is not known at build time. It is decided per request, by what the load
   returned (a function), by `?whole`, by `LUXEL_PARTS` and by the page's budget; `LUXEL-W006` is the build's
   best reading of it and says itself what it cannot see. So the compiler could only put the rule (a) in every
   page, which changes the bytes and, for inline CSS, the `style-src` hash of pages that never hold a pending
   value (the 0.4.1 comparison by hash would no longer hold), or (b) in the pages W006 names, where a page it
   misses would show the link from the first paint on every load, and a page it names would carry the rule in
   its whole answers too. Neither removes a hash for the common case: an inline page stylesheet is already
   allowed by hash, so the rule would change that hash instead of adding one.

   Not built, for the owner: the style as a constant file of the host, linked only from documents with pending
   values (`style-src 'self'` already allows it, so the policy would be byte for byte 0.4.1's). It costs one
   more request that blocks the first paint of exactly the pages that load in parts to paint sooner, and a
   failed request shows the link at once.
4. **The 8 s are a fixed constant**, documented here, in the guide and in `PENDING_STYLE`. No setting.
5. **The starter's budget is not raised.** This branch and the reads branch are measured together on a local
   integration branch before anything is decided. Pending numbers and charts do not enter 0.5.0 unless as a
   module only the page that declares them loads: proposed apart, in
   [ADR-074](ADR-074-pending-numbers-and-charts.md).

### Found while writing the reduced-motion test

An app's stylesheet often carries the reset `@media (prefers-reduced-motion: reduce) { * { animation-duration:
0.01ms !important } }`. With amendment 4's style it ended the link's delay at once: for a person who asks for
less motion the link was painted on every load of a healthy page until the read was sent (8 frames in the
test). Both animation declarations of the generated style are now `!important`; the rule's selector is more
specific than `*`, so the delay holds. Nothing moves in it: the animation holds one state and ends. An app that
writes an `!important` animation rule in a cascade layer, or with a more specific selector on that link, can
still end the delay (`GAPS.md`).
