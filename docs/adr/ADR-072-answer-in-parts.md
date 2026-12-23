# ADR-072 — Settled-first painting: a read's answer may arrive in parts

- Status: **ACCEPTED** by the owner (2026-12-22) and shipped in `0.3.0` (2026-12-22). Written before the feature code, as the owner asked
  (2026-12-21), and **amended with the implementation** the same day: every amendment is marked "(amended)" and
  listed in "Amendments". The owner's binding decisions are quoted in "Context"; every other decision here is this ADR's and
  is open to review. One point is a **proposal for the owner, not a decision**: the spoken "loading" text (decision 11). The page
  budget (decision 16) was decided by the owner on 2026-12-22.
- Packages: `@luxel-framework/runtime` (core: the context, the HTTP transport, the DOM renderer; a new lazy module
  `late`), `@luxel-framework/server` (the adapter), `@luxel-framework/gateway` (the event route, the response gate,
  the host's import map and configuration), `@luxel-framework/check` (the closed module list).
  `@luxel-framework/protocol` does not change: the grammar of an answer and of a zone state is the 0.9 one.
- Protocol: **VSA 0.9.1** (transport only, same minor; bodies keep `vsa: "0.9.0"`, as 0.8.1 did with 0.8.0).
- Design input: `docs/design/0.3.0.md` sections 2 and 3 and `0.3.0-proto-settled-first-results.md` (branch
  `docs/design-0.3.0`); the throwaway prototype `proto/settled-first` (25309ddc) was read, not merged.

## Context

A view shows values that are ready quickly (a page of rows) and values that take longer (counts, facets). Until
0.2.3 the whole answer of a read waits for its slowest value. The prototype measured that sending the settled
state first moves the first paint from "slow part + 57 ms" to about 58 ms (Chromium, loopback), with the time to
complete unchanged.

Owner decisions (2026-12-21), binding:

1. **Transport: one response in parts.** The first line is the ordinary answer; each late part is one more
   ordinary answer. The read stays in flight until its last part, so ADR-071 applies unchanged.
2. **Core budget for 0.3.0: at most 8 530 B Brotli** (was 8 264 B). A ceiling, not a target. The limit changes in
   the same change that ships the feature. Lazy modules stay at 2 048 B each.
3. **Gateway identity is a requirement.** The feature must work with `identity.mode: "gateway-jwt"`, with the
   response gate proven to hold for every part; it does not ship for the other modes only.
4. The 9 KiB page budget (`LUXEL-E030`): open when this ADR was written; decided on 2026-12-22 (decision 16:
   9.25 KiB for the lab, the starter keeps 9).

Authoring rule (owner): no new component, property, template syntax, schema or language. The one new idea is the
prototype's: **a read handler may give `ctx.set(path, value)` a value that is still pending (a promise).**

## Decision

### Authoring

1. **A pending value.** In a handler of a **read** event, `ctx.set(path, promise)` records a late value. Only a
   native promise counts (`util.types.isPromise`: an internal-slot test, so no property of the handler's value is
   read and no `then` accessor is invoked; the value is then consumed with the intrinsic `Promise.prototype.then`,
   which reads the promise's `constructor` as the language requires and nothing else). In the screen API the same
   idea is `ctx.update({ total: promise })`, per value (amended: `Updates` type). Everything else about the handler
   is unchanged. The view file, the
   contract and the manifest do not change and nothing is declared: any read may do it.
   - A pending value in a **write** is refused (the answer of a write is checked and stored inside its
     transaction): the event fails closed with the fixed 500, and nothing is committed.
   - A pending value in a **load** is refused as before (a load's state must be serializable): see decision 15.
   - The same path given twice as pending, or once pending and once settled, in one answer is refused (500).
   - (amended) Only a path bound to a **text**, a **money** or a **collection** zone may be pending; a pending
     value bound to any other kind (the options of an input, a number, a status) is refused (500). Those three are
     the kinds whose empty state is a valid state of the 0.9 grammar. A read that signs in, ends the session or
     sets cookies cannot have pending values (500).
   - "Reads must be idempotent" stays true and matters more: a read with pending parts may be asked again
     (decision 9).
2. **A cancel signal.** A read handler's context has `ctx.signal`, an `AbortSignal` that aborts when the answer is
   no longer wanted: the client left (superseded, unmounted, timed out, connection lost), a part was refused, or a
   limit passed. (amended) It also aborts when the response has ended normally: "aborted" means "nobody is waiting
   any more", not "something failed". A handler may pass it to its source; ignoring it changes nothing but the wasted work. This is the
   only server API added. A rejection of a pending value after nobody waits for it is consumed by the framework
   (it never becomes an unhandled rejection). (amended) The response is logged once as `luxel.parts` with its
   outcome (decision 14); there is no separate `luxel.parts.late` event.

### Wire (VSA 0.9.1)

3. **Framing.** A `POST /_luxel/event` answer with late parts is `200` with
   `Content-Type: application/x-ndjson; charset=utf-8` and the response header **`X-Luxel-Parts: <n>`**
   (`1 <= n <= parts.max`): the number of lines that follow the first one. The body is `n + 1` lines, each one
   answer of the 0.6 wire encoding followed by `\n` (an encoded answer never contains a raw line feed).
   - (amended) Line 1 is the settled answer. For each zone bound to a pending path it carries one `set` whose
     state is the zone's **empty value with `status: "processing"`** (`{ "status": "processing", "text": "" }`; a
     collection: `{ "status": "processing", "items": [] }`): **pending** is the existing `ZoneStatus` value, and a
     pending zone holds no value. The first draft said `clear` then `set`; the 0.9 wire allows one op per zone in
     an answer, so it is the one `set`. It may carry the re-issued view token, as today.
   - (amended) Each later line is the answer of one part, in the order the parts settle: one `set` per zone of
     the part with the settled state, built with the same conversion as a settled value, plus `status: "idle"`
     (a `set` merges, so the pending status must be replaced); the **same `stateVersion` as line 1**; no view
     token, no navigation, no cookie, no session action, no message.
   - A **terminal refusal** may take the place of a later line: an ordinary error answer (decision 7). Nothing
     follows it.
   - A client MUST treat a body that ends before `n` later lines (or a refusal) arrived as a failed read, and
     MUST apply each line only while the read that asked for it is still the one in flight.
   - An answer without late parts is exactly the 0.9.0 answer (`application/json`, no such header): byte for byte
     what 0.2.3 sends. Refusals of the first answer are unchanged, with their HTTP status.
   - Spec text: `specs/VSA-0001-core.md` §2 and changelog 0.9.1; `docs/spec/vsa-0.9.md`.
4. **Compression (amended): none.** A response in parts is sent uncompressed, with no `Content-Length`, the
   ordinary headers of an answer and `X-Accel-Buffering: no`. Reason: under gateway identity the credential check
   (M-CRED) must run synchronously in the turn of the write of each line; a compression stream writes later, in
   another turn, which would put an await between the check and the bytes. Lines are small (a part is a few zone
   states); the first line of a large page of rows is the cost, recorded in GAPS. `LUXEL_PARTS=0` gives the
   compressed whole answer.

### Server and gateway: what is checked, and when

5. **The handler's output is read once.** `snapshotChanges` reads the change list in its single pass and turns a
   `set` whose value is a native promise into an internal `late` change; no second pass reads the handler's
   objects (prototype defect (b); the test `rt3b-1r-surface-signin` "inherited changes, entries and action fields
   do not become session actions" is the proof, unedited).
6. **The response guard, per part and across the cut.** Every line, the first and each later one, passes before
   it is written:
   - the answer grammar (`checkAnswer`, the same self-check as today's answer);
   - the collection bounds (`stepsWithinBounds`) of its ops;
   - (amended) the credential scan (`responseHoldsRequestSecret`) over **the whole body written so far joined to
     the new line**, not a window. A line is one whole JSON text, so a protected value can never be contiguous
     across two lines (a line feed and JSON punctuation sit between them): what this scan adds over a per-line
     scan is nothing for raw copies, and it is kept as the cheap, strict form. A handler that writes half of a
     credential in one value and half in another is **not** caught, in one answer or in several lines: that is
     gap S1l as GAPS states it, unchanged. The first draft claimed the split half of S1l was closed; it is not,
     and the claim is withdrawn.
   - (amended) a later line may hold only `set` ops, exactly one per zone its part named, and no `status` of its
     own (the gateway adds `idle`); anything else is refused.
   A line that fails any of these is not sent: the terminal refusal `INTERNAL` takes its place
   (`luxel.response.refused`, reason `part`).
7. **A part that fails or is refused.** One terminal line, then the end:
   - the pending value rejected, or its conversion threw, or a limit passed (decision 8): `INTERNAL`,
     recovery `none` (what a handler that throws answers today), logged with the reason;
   - the identity or session check refused it (decisions 12, 13): `UNAUTHENTICATED`, recovery `none`; a key-set
     or store outage: `INTERNAL`, recovery `retry`.
   A terminal line holds no state. Parts that had not settled are abandoned and `ctx.signal` aborts.
8. **Limits, as configuration** (luxel-host environment; `GatewayOptions.parts`):
   | Setting | Default | Meaning |
   |---|---|---|
   | `LUXEL_PARTS_MAX` (`max`) | 8 | Most pending values in one answer. More: the event fails closed (500) before anything is sent |
   | `LUXEL_PART_MS` (`partMs`) | 10 000 | Most time one part may take, from the first line |
   | `LUXEL_PARTS_TOTAL_MS` (`totalMs`) | 12 000 | Most time from the first line to the last. Must stay below the browser's transport timeout (15 000 ms by default, `data-luxel-timeout-ms`), which covers the whole response |
   | `LUXEL_PARTS` | on | `0` turns the transport off: the gateway awaits every pending value (bounded by `totalMs`) and sends one whole 0.9.0 answer |
   (0.3.1) No setting for admission: a read in parts takes one token of the event limiter per pending value,
   from the session's parts bucket, and is answered whole when they are missing ("Amendment (2026-12-22, 0.3.1): admission").
   Each part is bounded in size by what bounds any answer (ops, collection bounds). Start-up refuses a value out of
   range (`max` 1..64, the times 1..600 000 ms) and `totalMs < partMs`.
9. **What replaces "no store calls after the head is written" (S1u).** For a response in parts the rule is:
   *after the head is written the framework opens, confirms and ends nothing, and makes exactly one kind of store
   call: the read of the session before each later line (decisions 12 and 13).* The handler's transaction is
   closed before the first line; a pending value is computed by the app outside it (its own connection). So:
   - a late part is **not** guaranteed to come from the snapshot the first part read. It carries the first
     line's version and cannot set another; a part cannot navigate, sign in or out, set a cookie or a message;
   - object authorization is the conversion's: item and row keys of a late part pass the same output-key checks
     as a settled value;
   - the scope and policy checks of the event ran once, before the handler (as for any read).
   The guide tells authors that a late value must be safe to show beside the settled one whatever was written in
   between (a count, a facet), and that a read is asked again after a write (decision 10).

### Runtime

10. **In-flight rules (ADR-071 unchanged).** The read stays the read in flight until its last line. Therefore,
    with no new rule: a person's newer read supersedes it (the response is closed, no later line is applied); the
    same read again and a poll's press are dropped; only the sender is busy; a row's change event waits; unmount
    applies and settles nothing. Added:
    - **A write that supersedes a read whose first line was applied** asks that read again after the write
      settles (once, with the inputs of that moment, through the existing queue). (amended) The late zones are
      emptied and not busy while the write is in flight, and pending again when the read is asked again. This
      fixes prototype defect (a). A write that supersedes a read that has not answered at all is
      ADR-071 decision 6, unchanged.
    - (amended) **A pending zone belongs to the read in flight**, and only the zones that read's first line
      marked pending are its own: a zone the server's state gives as `processing` without parts is never touched
      (review of 2026-12-22, finding 1; the no-promise path is 0.2.3's, with a unit test). When what is in flight changes (the read ended,
      failed, was refused, timed out, got a short body, or was superseded by a newer read or a write), a zone it
      left pending is emptied and is not busy, at that moment and before anything else is applied. It never keeps
      a stale value and never stays busy. The first build emptied it only when nothing was in flight; the browser
      test found the defect: a `set` merges, so a newer read's value for that zone inherited "pending" and was then
      emptied.
    - A failed, refused or short part shows the existing message in the event's status zone (`ErrorResponse`
      message, `messages.network` or `messages.unexpected`), outcome as today's codes.
    - A line that does not fit the state held asks for a full state read, as any answer does, and the response is
      closed.
11. **Accessibility. No visible indicator is imposed.** (amended to what was built)
    - A pending **text or money** zone has `aria-busy="true"` and becomes a polite live region
      (`aria-live="polite"`); when its value arrives the zone is no longer busy, so assistive technology
      announces the value: **completion is announced** by the zone itself. A zone that was never pending is not
      made a live region, and the region is removed by the next paint of the zone after its value arrived (it
      must exist in the paint that writes the value, or nothing is announced).
    - A pending **collection** is `aria-busy="true"` (as when it sent a read, ADR-071 decision 11) and is not made
      a live region: announcing a whole list is noise. Its completion is not spoken.
    - **Loading** is exposed, not spoken by a framework text: the sender stays `aria-busy="true"` with the
      author's busy label until the last part (ADR-071), and each pending zone is busy. *Proposal for the owner:*
      a spoken "loading" needs a text, and the framework has no text an author declared for it; adding one
      (`messages.loading`) is a new author property, which this ADR may not add. Until decided, a failure is
      announced (the status zone is a live region), completion of texts is announced, loading is a state.
    - Authors style pending zones from their stylesheet (`[aria-busy="true"]`); no inline style, no class.
    - The Canvas renderer paints a pending zone empty and marks nothing (GAPS).

### Gateway identity (`identity.mode: "gateway-jwt"`)

12. **The gate, per part.** `LUXEL-M001` keeps refusing streamed *pages*; an answer in parts is allowed and gated:
    - **A response that delivers a session is never in parts.** When the request holds an open (the session was
      opened for this request and its cookie is not delivered yet), the gateway awaits every pending value
      (bounded by `totalMs`) and sends one whole answer through the gate as today: open, confirm, the check after
      it, then head and body. The S1u boundary for that response is untouched.
    - **Head and first line** are held by the response gate and leave only when its one check passes (M-GATE),
      exactly like today's answer. If the gate replaces the response (401, 503), no line is ever written and the
      parts are abandoned.
    - **Each later line**: right before it is written, the gate's one check again (`decide`: no key-set outage,
      the request's token still valid by the clock and the key set held now, the session still live in the store
      for the same user), then M-CRED synchronously in the turn of the write (nothing is awaited between the
      answer and the write). So a token that **expires** between parts, a session **revoked** or ended between
      parts, a user revoked, or an outage sends no further state: the terminal refusal of decision 7 and the end.
    - Nothing is opened, confirmed, ended or abandoned after the head; a refusal between parts changes no
      session (the next request of that browser meets the ordinary refusal).
13. **Other identity modes.** Before each later line the session is resolved again from the request's cookie; a
    session that is gone or belongs to another user refuses the part the same way. So in every mode a session
    that ends between parts receives no further state.
14. **Behind a front that buffers whole bodies** the person gets every line at once: today's behaviour, still
    correct. (amended) An operator can tell from two measures: the host logs each response in parts as
    `luxel.parts` with `parts`, `sent`, `firstMs`, `lastMs` and its outcome (`part-complete`, `part-failed`,
    `part-limit`, `part-refused`, `part-session`, `part-client-left`, ...); the page records one User Timing
    measure `luxel-parts` per answer, from its first line to its last as received. A measure near 0 with
    `lastMs - firstMs` large means a buffering front. `event:settled` is unchanged (the first draft added fields
    to it; the measure costs fewer core bytes). The gateway sends `X-Accel-Buffering: no` on such a response.
15. **Scope: read events only.** A `load` cannot defer in 0.3.0: the filled page is one document, and a streamed
    page under gateway identity is refused (`LUXEL-M001`). The first paint of a page waits for its load as today;
    recorded in GAPS.

### Budgets

16. **Core 8 530 B (owner). Page budget: proposal** (amended with the measured figures).
    The core measures **8 445 B** Brotli (0.2.3: 8 259 B). The lazy module `late` is fetched only on the first
    answer in parts and does not count in a page's budget. The first draft's sum was wrong: it counted
    core + collection only. A page's budget counts every module the page loads at start, and the lab's pages load
    a third one (numeric 190 B, forms 125 B or poll 108 B): at 0.2.3 the heaviest lab page was 9 196 B, 20 B under
    9 216 B. With this core it is **9 391 B (9.17 KiB)**: five lab pages are over `jsBudgetKiB: 9` and
    `luxel check` reports `LUXEL-E030` on them. No core that holds this feature fits (it would have to be at most
    8 270 B).
    The starter, the documentation site and the test fixtures still build clean at 9 KiB (measured: their
    builds and `luxel check` pass). The starter's heaviest page (core + collection) is 9 201 B: 15 B under
    its budget, so **the core cannot grow by more than that** without the starter needing the same decision.
    *Decided by the owner (2026-12-22):* `jsBudgetKiB: 9.25` (9 472 B; 81 B to spare on the heaviest page) in
    the lab (`examples/03-luxel`) only; the starter, the site and the fixtures keep 9. Applied in the lab's
    `luxel.config.ts`.
17. **Closed lists.** `late` joins the framework's module names (the runtime manifest, `ModuleName`, the import
    map of a page whose view declares at least one read event, the conformance list "imports only its closed
    list"). It provides no capability and is never negotiated.

## Guarantees that change, and the test of each

| # | Guarantee | Before | Now | Test |
|---|---|---|---|---|
| G1 | An answer is one body, checked as one piece | every answer | every line is checked alone and with the body so far (decision 6) | `tests/security/parts-guard.test.mjs`: grammar, bounds, closed op set, credential in a line |
| G2 | S1u: no store call after the head | every response written whole | one session read before each later line; never for a session-delivering response (decisions 9, 12) | `tests/security/parts-guard.test.mjs` (gateway identity section, the host's hooks stubbed): store calls counted after the head; a held open sends one whole answer. On the real host: `tests/security/parts-gateway-jwt.test.mjs` (one `validate` and nothing else after the head) |
| G3 | The gate decides before any byte | every response | the head and line 1 as before; each later line passes the gate's check again | same file (hooks stubbed) and `tests/security/parts-gateway-jwt.test.mjs` (real host, RS256 tokens, JWKS server, session store): revoked between parts, token expired between parts, key-set outage between parts; replaced head sends no line (stubbed only) |
| G4 | `LUXEL-M001` | streaming refused under gateway-jwt | streamed pages still refused; answers in parts allowed | the existing `LUXEL-M001` tests, unedited; `parts-gateway-jwt.test.mjs`: a read in parts passes on a host that refuses streamed pages |
| G5 | A handler's change list is read once | yes | yes (single pass) | `rt3b-1r-surface-signin` unedited; `packages/server/test/parts.test.ts`: accessor counters |
| G6 | A read's answer is complete when applied | yes | the sender stays busy and late zones pending until the last line | `packages/runtime/test/parts.test.ts` |
| G7 | A write sent during a read drops the read | yes | also re-asks it when its first line was applied | same file: supersede by write |
| G8 | Core budget 8 264 B; modules listed | | 8 530 B; `late` added | `tests/e2e/sprint6/7/8.spec.mjs` limits; conformance module list |
| G9 | Session ended between request and answer | answer not sent under gateway-jwt | no further line in any mode | `parts-guard` (cookie session, and the gate's hooks) |

Unchanged and re-run unedited: every existing security and conformance test; ADR-071's unit tests.

## What this does not do

- No deferred value in a `load` or a write; no second request; no shared state between nodes (any node answers
  the whole response it started).
- No ordering between parts: they arrive as they settle.
- No retry of a single part: a failed part ends the answer; the next read asks again.
- It does not make a late value consistent with the settled one (decision 9).
- It does not close any part of S1l (decision 6, amended), nor change the streamed page.
- It does not compress a response in parts (decision 4, amended).

## Constants introduced

| Literal | Where | Why it is not a setting |
|---|---|---|
| `X-Luxel-Parts`, `application/x-ndjson` | VSA 0.9.1 | Wire names |
| `late` | module name | Closed list of framework modules |
| `8530` | the three e2e budget tests | The owner's ceiling |
| `8`, `10 000`, `12 000` | defaults of decision 8 | Settings; these are only their defaults |

## Measurements

Measured on this branch (macOS arm64, Node as in the repository, 2026-12-21), with the repository's own build.

| What | 0.2.3 | This branch | Limit |
|---|---|---|---|
| core, Brotli (raw) | 8 259 B (23 421) | **8 445 B (23 963)** | 8 530 B |
| collection, Brotli | 747 B | 756 B | 2 048 B |
| late (new, lazy), Brotli (raw) | | 320 B (553) | 2 048 B |
| forms / numeric / poll / dynamic / bridge / canvas / styles | | byte-identical | |
| heaviest lab page (core + collection + numeric) | 9 196 B | 9 391 B (9.17 KiB) | `jsBudgetKiB: 9` = 9 216 B: **over** |

Browser (Chromium headless, loopback, `tests/e2e/parts.spec.mjs`, a read whose two pending values take 700 ms and
1 400 ms; three runs): the settled value is painted 87 to 122 ms after the press; the first pending value at 878
to 916 ms; the last at 1 674 to 1 715 ms. With `LUXEL_PARTS=0` the same press paints nothing before 1 350 ms.
These are test timings on one machine, not a benchmark: no percentile is claimed.

NOT measured: any real network, any proxy, the cluster, CPU or memory of the host, a page of many rows sent
uncompressed.

## Tests

Run on this branch (counts in the pull request / hand-over report):

- `packages/runtime/test/parts.test.ts` (in-flight rules with parts, the module `late`); ADR-071's tests unedited.
- `packages/server/test/parts.test.ts` (values read once, native promise only, refusals, `ctx.signal`).
- `tests/security/parts-guard.test.mjs` (the gateway: framing, the guard per line, limits, the gate's hooks).
- `tests/security/parts-gateway-jwt.test.mjs` (real host under `identity.mode: "gateway-jwt"`).
- `tests/e2e/parts.spec.mjs` (Chromium: settled first, accessibility attributes, failed part, write, newer read,
  the operator's measure, `LUXEL_PARTS=0`).
- Conformance edited only for the closed lists and pins: `capabilities.test.mjs` (`luxel:late`),
  `arith-scan.mjs` (the module `late` is scanned too), `readme-claims.test.mjs` and
  `docs/perf/view-transitions.baseline.json` (the module files' hashes).

Failing because of the open page-budget decision (decision 16), and for no other reason: the tests that build
the lab and expect a clean `luxel check` (conformance `exposure` "the clean app", `provenance-deployments`
"checked writes"; security "accepted: every view of the lab").

NOT TESTED: nginx, Caddy and a front that buffers whole bodies; the cluster without affinity; assistive
technology itself (only the attributes are asserted); Firefox and WebKit; the Canvas renderer with a pending
zone; a hand-written adapter that returns `late`; the 200 answer that delivers a session, on the real host (it is
tested with the gate's hooks stubbed).

## Review of 2026-12-22: what changed, known limits, open points

- **Static public views.** A read of a static view may not have pending values: the event fails closed (500,
  logged), like a pending value in a write. It is never dropped silently, and that read has `ctx.signal` too. A
  static form holds no session to check before each part, so parts are not supported there.
- **The session check before a later line is inside `totalMs`** and is raced with the client leaving: a store
  read that hangs ends the response with the terminal refusal at the limit, the signal aborts and the parts are
  released.
- **Roles.** In cookie modes a later line is sent only to the same session id, the same user and the same roles.
  **Known limit:** under gateway identity the gate's check proves the token and that the session is live for the
  same user; it does not compare roles. A role removed between two lines of one response (at most `totalMs`,
  12 s by default) does not stop the remaining lines; the next request sees the new roles.
- **S1l, restated.** What stays open is only app code that echoes the caller's OWN credential in pieces (two
  values) or encoded. It discloses nothing to another party, and parts do not change it: a line is a whole JSON
  text.
- **Every refusal path consumes the pending values** (a write, a load, an unknown key or a group in the screen
  API, an item's fields, a wrong zone kind, twice the same path, over `max`): a value that fails later is never an
  unhandled rejection. **A retried transaction** aborts the signal of the abandoned run.
- **The module `late`** fails with the core's errors only: `network` (short or failed body), `protocol` (a
  header that is not a count of 1 to 99, or bytes after the last line). NOT covered: bytes that arrive after the
  last line in a later chunk are not read; the response is simply dropped.
- **`Updates` type.** `ctx.update` accepts a promise only in a read's context; in a write it is a type error
  (type corpus T34 to T36).
- **Admission (finding 3): decided on 2026-12-22, implemented in 0.3.1.** It was an open point of this review:
  a read in parts holds a connection up to `totalMs` and up to `max` detached computations for one rate-limit
  token. The owner accepted the proposal as written; see "Amendment (2026-12-22, 0.3.1): admission" below.

## Amendments (2026-12-21, with the implementation)

Decisions 1, 2, 3, 4, 6, 8, 10, 11, 14 and 16 were amended; each amended sentence is marked. The ones that
change a guarantee stated by the first draft: the split-credential claim of decision 6 is withdrawn (S1l is
unchanged); a response in parts is not compressed (decision 4); the lab's 9 KiB page budget does not hold and was raised to 9.25 by the owner (decision 16).

## Amendment (2026-12-22, 0.3.1): admission

Decided by the owner on 2026-12-22 (decision 13 of the plan after 0.3.0), as proposed in the review above.
Server side only: no protocol, runtime, authoring or configuration change.

**The rule.** When a read's answer is accepted with pending values and would leave in parts (the transport is on
and the response does not deliver a session), the gateway takes **one token per pending value** from the event
limiter (`rateLimiter`) under a key of its own, `p:<session binding>`: the session's *parts bucket*. The request
itself was admitted, as always, by one token of `s:<session binding>`; admission never takes from that key. A
pending value is one late part, whatever the number of zones it fills.

- All N tokens there: the answer leaves in parts, as in 0.3.0.
- A token missing: the read is **answered whole**. The gateway awaits every pending value, bounded by `totalMs`,
  and sends one ordinary answer (`application/json`, no `X-Luxel-Parts`, compressed like any answer), exactly as
  with `LUXEL_PARTS=0`. The final state of every zone is the same; only settled-first painting is lost.
- **Admission never causes a `429`.** The two keys are separate buckets of the same limiter, so a spent parts
  bucket cannot cost a read, a write or any other request its token: every request that 0.3.0 admitted is
  admitted. (The first form of this change, reviewed on 2026-12-22, took the extra tokens from `s:` and kept
  them on a miss: 12 concurrent reads of 2 pending values on the default limiter got two `429` and so did the
  next request, where 0.3.0 answered all 13. That was a regression and is the reason for the separate key.)
- The tokens are taken one at a time and the taking stops at the first that is missing. Tokens taken before it
  are **not given back** (the `RateLimiter` contract has `take` only): they are parts tokens, so the cost is
  only that later reads of that session are whole until the parts bucket refills.
- Admission runs **before the values' time starts**: `partMs` is counted from the moment admission is decided,
  so a slow shared limiter is not charged to the values. Admission itself is bounded by `totalMs`; a limiter
  that fails or does not answer in that time counts as tokens that are missing: a whole answer.
- An answer that is whole for another reason (`LUXEL_PARTS=0`, a response that delivers a session) takes no
  parts token. Reads without pending values, writes and loads are unchanged.
- A whole answer fails as it does with `LUXEL_PARTS=0`: if one pending value rejects or passes `totalMs`, the
  whole event fails (500) and the settled values are not sent either.
- Logged as `luxel.parts`, level `warn`, reason `part-whole`, with `parts` (the number of pending values).

**Settings.** None is added. The parts bucket has the capacity and refill of the event limiter: by default a
burst of 30 pending values per session, then 10 per second (`rateLimiter` in the bindings; shared across nodes
when it is a shared one, which a cluster already requires). With the defaults: 3 reads of 8 pending values in a
burst, then 1.25 per second; 15 reads of 2; 30 reads of 1. The limiter holds one more key per session that has
used parts (a memory limiter's `maxKeys`, a row of the PostgreSQL one).

**Known limits.**
- **`LUXEL_PARTS_MAX` against the limiter's burst.** A read with more pending values than the limiter's burst
  can never be admitted: it always answers whole, and each try empties the parts bucket. Keep `LUXEL_PARTS_MAX`
  (8 by default) well below the burst of `rateLimiter` (30 by default). The host cannot warn at start-up: the
  `RateLimiter` contract does not expose the burst.
- **Concurrent reads of one session interleave** between their takes, so two reads that ask at once may both
  miss where one of them would have fitted. Both are answered whole; nothing is refused. Not fixed: an atomic
  take of N would need a new method in the limiter contract.
- **Not a limit on concurrency.** Nothing counts the answers open at once, across sessions or within one, and
  a read answered whole still holds its connection until its values settle and still runs their computations,
  for the request's one token, like a 0.2.3 handler that awaits N queries. A burst therefore degrades to 0.2.3
  behaviour; it does not become cheaper than 0.2.3. What is bounded is how many pending values a session can
  have painted settled-first in a window: by its parts bucket instead of by `max` times its request tokens.

The same rule is meant to cover the held connections of push and of a load in parts when those are designed
(0.4.0, 0.5.0); nothing of that is built here.

**Tests.** `packages/gateway/test/parts-admission.test.ts` (the token accounting: one per pending value, the
stop at the first missing token, an awaited shared limiter, a failing limiter, the parts key apart from the
requests key); `tests/security/parts-guard.test.mjs`, "ADR-072 admission" (the keys taken; an exhausted parts
bucket gives a whole answer with the same final content; a spent parts budget refuses no read and no write; the
regression above, 12 concurrent reads of 2 pending values and one more request on the default limiter: thirteen
`200`; a failing pending value; a failing, a slow and a hanging limiter; ordinary reads, writes,
`LUXEL_PARTS=0` and a session-delivering response take no parts token). NOT TESTED: admission with the
PostgreSQL limiter (the contract is the same `take`), and in a browser (the runtime already paints a whole
answer; nothing in it changed).

**The 0.3.0 list of what was not tested, re-run for 0.3.1** (2026-12-22, macOS arm64, Docker):
`tests/e2e/parts-fronts.spec.mjs` (`npm run test:e2e:fronts`; with `--browser=firefox` and `--browser=webkit`
for the other two engines) passed 5 of 5 in Chromium, Firefox and WebKit: Caddy and nginx over TLS, the nginx
that buffers whole bodies, and three hosts behind Caddy without affinity with sessions in PostgreSQL, where a
read was answered by a node other than the one that served its page. So of the "NOT TESTED" list under "Tests",
nginx, Caddy, a buffering front, the cluster without affinity and Firefox and WebKit (Playwright's builds) are
covered by that opt-in suite; it is not part of `test:e2e` or of CI. `tests/e2e/parts.spec.mjs` itself cannot
run on the three-node harness (`LUXEL_E2E_CLUSTER=1`): it starts its own host for its own app, and that
harness serves only the lab, which has no page that answers in parts. Still NOT TESTED: assistive technology
itself, the Canvas renderer with a pending zone, `parts.spec.mjs` in WebKit (it needs the suite served over
TLS), admission with the shared PostgreSQL limiter across nodes.

**The uncompressed first line** was measured in 0.3.1:
[ADR-072-first-line-measurement.md](ADR-072-first-line-measurement.md).
