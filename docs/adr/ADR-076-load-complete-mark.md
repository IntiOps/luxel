# ADR-076: the server says when a view's load is complete

- Status: **PROPOSED** (2026-12-25), for a later release. Design only: no code, no measurement. Asked for by the owner in
  ADR-073 amendment 5, decision 1.
- Depends on: ADR-071 (reads supersede), ADR-072 (answer in parts), ADR-073 (load in parts) with amendments 4
  and 5.
- Protocol: a specification change, proposed as **VSA 0.10.1**. The `vsa` field of every message stays `"0.9.0"`
  (ADR-073 amendment 1, A6).
- Number: 076 is the number of this ADR, after ADR-074 (pending numbers and charts) and ADR-075 (graded
  containment).

## Context

A document with pending values is followed by one automatic read that brings them (ADR-073). Since 0.5.0 the
page says so when that read fails, and offers a link to the whole page when it was never sent (amendment 4).
One window is still silent:

- **A write pressed before the follow-up's first line.** The write supersedes the read (ADR-071: a write is
  never held behind a read). The write's answer carries what the write changed, not the pending values. Nobody
  asks for them again. The zones stay empty, not busy, with no alert and no link.
- The same happens to any follow-up that ends superseded and is not asked again. Whether a person's read still
  does that depends on the rule of ADR-071's 0.5.0 amendment (a read of another zone waits instead of
  superseding), which the owner accepted on 2026-12-25 (recorded in ADR-075, Amendment 3, A3.10).

What the page can see today, with no script (amendment 4): the generated button has no `aria-busy` until the
core paints it, `aria-busy="true"` while the read is in flight, and the status zone holds an alert after a
failure. A follow-up that completed and one that was superseded leave the same DOM. An empty text is a valid
value, so an empty zone proves nothing.

Telling the two apart needs one positive fact per view: "the values of this view's load all arrived". Two
places can state it (amendment 4, "Not closed here"):

| Who says it | Cost in the browser | Why not, or why |
|---|---|---|
| The module `late`, on the last line | +37 B (+50 B with its test guard): the starter's heaviest page would be 9 594 or 9 607 B against 9 574 B | does not fit; the budget is not raised (amendment 5, decision 5) |
| The server, in the last line | 0 B of script | this ADR |

## Decision (proposed)

1. **The fact travels as state of the generated action zone.** The last line of a follow-up that delivered every
   pending value of the view sets, on the zone `luxel-load`, a state the grammar already has for an action
   zone: `disabled: true`. The DOM renderer already paints it as the `disabled` attribute of the button. No new
   state key, no new op, no new attribute, no script.
2. **The generated style reads it.** `PENDING_STYLE` changes one rule: the link is not rendered while the button
   is busy, or once it is `disabled`; a button that is neither, after the read was sent, means "ended without
   delivering": the link is shown, at once. The 8 s delay stays for a read that was never sent (no `aria-busy`
   yet). The style stays constant; its hash in `style-src` changes with the text, as on any framework version.

   | State of the view | What marks it | The link |
   |---|---|---|
   | never sent | no `aria-busy` | after 8 s (as today) |
   | in flight | `aria-busy="true"` | not rendered (as today) |
   | failed or refused | status zone not empty | at once, under the alert (as today) |
   | complete | `disabled` | not rendered |
   | **ended superseded, not asked again** | not busy, not `disabled`, status empty | **at once (new)** |

3. **Only the follow-up sets it, only when it is true.** The gateway adds the op to the last line of an answer
   in parts to the reserved event `luxel.load`, and only if every part settled. A part that failed or passed
   `LUXEL_PART_MS` ends the answer as today (the alert), without the mark. A write's answer never carries it.
4. **The whole state read agrees.** A state read of a view that has the generated declarations answers whole, so
   it carries the same mark; a view without the declarations carries nothing (its bytes do not change).
5. **What the person sees in the window this closes:** the settled values, the result of their write, the
   pending zones empty, and under the view the link "Reload the page" in a polite live region. Pressing it loads
   the page whole. No automatic retry: the write was the person's intent and already went through.

## What has to change, and what must be checked before accepting

Read from the code of the 0.5.0 development tree; none of it is built or measured.

- `validate.ts` already lets a manifest's `addresses` name a zone that has no slot, so the zone can be addressed.
- The gateway holds the rule that a part's line carries one `set`, for the zone the part named. The mark is a
  second `set` in the last line, for a zone no part named: an exception to write, test and review.
- **To check: a disabled button cannot be pressed.** If anything presses the generated button again after a
  completed follow-up (the re-ask after a write that arrived past the first line, ADR-073 amendment A2), a
  `disabled` button would swallow that press. If so, the re-ask must first clear the mark (a line-1 `set` of
  `disabled: false`), or the mark must be another existing state. This decides whether decision 1 stands.
- **To check: what assistive technology is given.** The button is `hidden`, so `disabled` should add nothing to
  the accessibility tree; assert it in the three engines.
- **To check: an old page against a new host and the reverse** (a deploy in between). An old runtime paints
  `disabled` and its old style ignores it: no change. A new style against an old host never sees the mark: the
  link would show after every completed follow-up. The style and the mark ship in the same host, so this needs
  a document and a follow-up answered by different versions; say what the version check (ADR-068) does there.
- The conformance fixtures of answers in parts, the security files of load in parts and the e2e of each window
  get the new line; the mutation to add: without the mark in the last line, the link shows on a healthy page.

## What stays impossible

- Bringing the pending values without the person's action in this window. The link is the control; the
  automatic re-ask is ADR-071's subject.
- Saying which value is missing. The mark is per view.

## Not chosen

- **The mark from `late`** (+37 B or +50 B): over the starter's budget by 20 or 33 B.
- **A new state key or attribute** (`complete`): a grammar change where an existing state serves.
- **The server remembering, per session, that a document's follow-up is owed**: state on the server for a fact
  the page can show, and nothing in ADR-070's store is for it.

## Questions for the owner

1. Accept the wire change for a later release (specification VSA 0.10.1, messages still `"0.9.0"`)?
2. If the reads rule of ADR-071's amendment is accepted, the only window left is the write before the first
   line. Is the link enough there, or should the write's answer be followed by the read again automatically?
