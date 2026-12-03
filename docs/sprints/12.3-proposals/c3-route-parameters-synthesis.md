# C3 — route parameters and record links: where the design round ended, and what the owner is asked

- **Status: PROPOSAL for the owner, 2026-12-03. Nothing built; nothing of C3 merges before the owner's decision**
  (`12.3-disagreements.md` entry 1; owner's instruction of 2026-12-03: design, security review, a Codex round,
  then the ADR-058 point 4 amendment to the owner).
- **Inputs:** the orchestrator's draft (A, `c3-route-parameters-claude.md`) and Codex's proposal (B,
  `c3-route-parameters-codex.md`), each written without seeing the other; Codex's second round on A
  (`c3-route-parameters-codex-round2.md`); the local security model's review (§5).
- A caveat on the second round: Codex was pointed at B's file in a checkout that did not contain it yet, so it
  compared A with the orchestrator's four-line description of B and with its own earlier authoring proposal.
  It wrote B itself in the first round, but a model keeps no memory between runs. Its verdict on the one point
  where A and B differ is therefore a verdict on the described difference, which is the real one.

## 1. What both proposals reached independently

1. A real link (`<a href>`) in a collection row, to a page with an address. No form, no token, no selection.
2. One parameter per route, the **last** path segment, with the protocol's item-key grammar
   `[a-z0-9][a-z0-9_-]{0,31}` (`packages/protocol/src/grammar.ts`, `ITEM_KEY`): it cannot express a scheme, a
   host, a separator, a dot segment, a query, a fragment or an escape.
3. The parameter is typed by a scope kind (`ref('<kind>')`), and the linking collection's key declares the same
   kind; the compiler refuses a mismatch.
4. The host's order: path and grammar → session → the view's load policy → the kind's scope function → the
   load. A record outside the reader's scope and a record that does not exist get the same 404 as an unknown
   path. Timing is not claimed equal.
5. Filled pages stay private (`no-store`, `Vary: Cookie`); templates stay public and identical for all users.
6. ADR-058 point 4 has to be amended; the amendment must be as narrow as the mechanism.
7. Not in 0.1: app-chosen grammars, several parameters, links in dynamic surfaces or in Luxel Visual.

## 2. The one real difference, and how it was settled

| | A (orchestrator) | B (Codex, first round) |
|---|---|---|
| How a row's address is produced | A typed hole `link` in the item template: a fixed prefix written by the compiler + **the item's key**, the value already written to `data-key` and already carried and validated in every item operation. Nothing new travels | The server composes the whole address; a new typed row field (`h`) carries it in answers; the client validates and writes it verbatim; "client-side URL assembly" refused |

- **Evidence read for it** (not run): the runtime already writes a number hole as fixed prefix + value + suffix
  (`packages/runtime/src/modules/collection.ts:38`, `numeric.ts:8`), and the no-compute test checks that its
  scanner ignores concatenation (`tests/conformance/no-client-compute.test.mjs`).
- **Codex's second-round verdict:** "A has the smaller attack surface for C3. Both designs add an `href` sink. B
  additionally admits an address-valued input and must enforce its agreement with the route and key. A makes
  that agreement inherent in the slot shape." It also advised dropping A's relative-key fallback and A's literal
  `param` outside item templates.
- **Settled:** A's key-only hole. No address-valued field enters the wire grammar. Dropped from A: the fallback
  (f) and the literal form outside item templates.
- **The strongest argument against** (Codex, first round, kept): "a durable native address necessarily exposes
  a per-record identifier to URL-handling infrastructure and introduces a writable navigation sink into the
  update path… If the owner keeps the categorical URL-data ban, report C3 as unmet."

## 3. What the second round found missing in A (all accepted)

Codex marked the first three as blockers of A. They are additions to the design, and they are now part of it.

1. **Every entry point that can run a parameterized load enforces the parameter's checks.** Today a view's load
   can also be reached by view id: the state endpoint (`packages/gateway/src/gateway.ts`), which the runtime's
   resync uses (`packages/runtime/src/core/context.ts`), streaming, and static start-up loads. A record page
   reached that way would have no parameter, or would recover one without the route's check. Rule: a
   parameterized load is unreachable without the checked key; the supported recovery for such a page is to
   reload its document address. Static, dynamic and boot-only forms are refused for a parameterized screen in
   0.1.
2. **Route overlap is refused at build, at check and at host start.** `/contacts/new` and `/contacts/:id`
   overlap because `new` is a valid key. Neither precedence is acceptable (one hides a record, the other hides
   a screen), so the declaration is an error.
3. **The checklist line "no new GET route" needs its own narrow exception,** decided together with the URL
   exception: a declared record page answers GET and HEAD through the existing page dispatcher.
4. **Matching is on the raw path,** before any percent-decoding, dot-segment removal or slash folding. HEAD
   takes the same checks and sends no body. The scope check and the load run in the same read transaction (the
   event path's precedent). Every check and `notFound()` are resolved before any header or byte is sent, also
   with streaming on.
5. **The link's prefix is origin-relative and canonical** (settled with C5's route table), because today's
   relative `href="orders"` means something else from `/contacts/abc123`. The check and the host verify the
   destination in every variant that serves the linking view.
6. **Logs.** The host's access log and page-error log print the request path. For a record route they print the
   route's pattern, not the key, including for refused candidates. `Referrer-Policy: no-referrer` is already
   sent and stays on list, record and refusal responses.
7. **"0 writes" is stated precisely.** Opening a record makes no business, selection, event, idempotency or
   session write. The page-load rate limiter still counts, and its PostgreSQL implementation writes a counter:
   that write is accounted for separately and said, not hidden in a "0".
8. **Tests added to A's list:** the same `href` for the same key in the first page, after an insert and after a
   full replacement of the collection; update and move keep it; the 404 comparison done three ways under the
   same conditions (in-grammar foreign key, in-grammar absent key, unknown route).

## 4. The amendment put to the owner

Two texts change, and both need the owner's decision.

**ADR-058, point 4, replaced by:**

> **4. Fixed addresses and the record-link exception.** Link addresses are fixed at build time except for a
> compiled `link` hole on an HTML `<a>` in a collection item template. The hole writes only `href`. Its address
> is the compiler-written canonical origin-relative prefix of one declared parameterized page route, followed
> by the containing item's existing key as the entire final segment. The collection key and the route
> parameter declare the same resource kind. The segment must match the protocol's `ITEM_KEY`
> (`[a-z0-9][a-z0-9_-]{0,31}`). The hole carries no independent value. The projector and the DOM runtime write
> the same address from the same prefix and key. The structural markup check and host start-up verify the
> destination in every serving variant. All other link addresses remain fixed at build time, and all other
> URL-valued sinks keep their existing restrictions.
>
> This exception permits `GET` and `HEAD` for declared record pages through the existing page dispatcher. The
> route table rejects overlaps. The host validates the raw segment, resolves the session, checks the view's
> load policy, and checks the parameter's resource scope before loading the record. Scope and load use the
> same read transaction. Every entry point that can invoke a parameterized load enforces these checks. An
> out-of-scope or absent record receives the ordinary page 404, and `HEAD` applies the same checks with no
> body. Opening a record performs no business or selection write. Operational rate limiting still applies.

(The text is Codex's second-round wording, which already contains A's mechanism; the orchestrator has no
change to it.)

**The security checklist** (`12.3-work-scheme.md`), two lines:

- "no data in an `href`, `src` or URL" → "…, except an item's key as the final path segment of a record link
  (ADR-058 point 4)";
- "no new GET route" → "…, except declared record pages, served by the page dispatcher with the page's checks
  (ADR-058 point 4)".

**What the owner decides:**

- **(1) Approve the amendment** → C3 is built as §1–§3 on top of C5's route table, with the tests of A §4, B's
  table and §3 item 8, each protected-test change in its own "Changes to security tests" commit, and the
  claims that depend on a changed runtime module or protocol extension measured again or withdrawn (criteria
  rule 7).
- **(2) Keep the categorical rules** → C3 is reported as **not met**, with this record; a row still opens its
  record by an action that writes a selection.
- A middle option was looked for and not found: every way of having "a link" to "one record" puts something
  that identifies the record in an address (A §3, B's alternatives table).

## 5. The security review by the local model

**NOT DONE.** The job was started on 2026-12-03 at 03:18 (server time) with the local model
(Foundation-Sec-8B-Reasoning, the two proposals as input) and ended at 04:18, one hour later, with an empty
output file: no finding, no verdict. The cause was not investigated (the GPU was idle afterwards). C3 is
built in 0.2 (criteria note 3); this review is run again, and its result added here, before any C3 code
merges. Until then the design has two reviewers' rounds (the orchestrator's and Codex's) and no third.

## 6. Cost, if approved

The largest row of Phase 1 after D4: the screen declaration (route parameters), the compiler (`<Link param>`,
the `link` hole), the slot-map grammar of the protocol's projection extension (one new item part, with its
version), the projector, the DOM collection module (its hash changes), the structural markup check (protected),
the host's page routing and every load entry point, the logs, the guide and ADR-058. It needs C5 merged first.

## 7. Claims that must not be made (both proposals agree)

Not "ids are hidden"; not "the refusal is indistinguishable" (the response is the same, timing is not
measured); not "no data in any URL"; not "VSA unchanged" or "performance unchanged" before they are measured;
not "possession of a link grants access".
