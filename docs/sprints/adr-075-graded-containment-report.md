# Session report — ADR-075, graded containment (design only)

- Date: 2026-12-25. Branch: a design branch of its own, created from
  `6c6f8ee041cbce49fdee117c3260b98fb527f22c` (the last commit of the 0.5.0 development tree at the time) in its
  own worktree.
- Scope: one design record, `docs/adr/ADR-075-graded-containment.md`, status PROPOSED. No code, no test, no
  change to `ROADMAP.md`, `GAPS.md`, the guides or the criteria. Nothing pushed, published or exported.

## Done

- Read: `CLAUDE.md`, `docs/criteria.md`, `docs/security/incident-response.md`, `docs/adr/ADR-048-provenance.md`,
  `packages/gateway/src/log.ts` (whole); the parts of `GAPS.md`, `docs/security/threat-model.md`,
  `docs/guide/production.md`, ADR-060, ADR-067, ADR-068, ADR-073 and `docs/sprints/sprint-13.5-report.md` that the
  design touches; and the code the ADR cites in `packages/gateway`, `packages/postgres`, `packages/cli`,
  `packages/protocol`, `packages/server`, `packages/compiler`, `packages/runtime` and
  `tests/security/provenance.test.mjs`.
- Wrote ADR-075: the current state of the revocation list with citations, ten candidate levers ranked, 21 numbered
  decisions, 15 acceptance criteria with their proposed test files, the comparison with a REST app behind flags and
  a WAF, the limits for `GAPS.md`, 10 questions for the owner, and what could not be verified.
- Number: 074 is reserved (`GAPS.md:37`), so 075.

## Tests run

None. This session wrote a document. Every statement about current behaviour was **read** at the base commit, not
run; the ADR labels each one. Costs and the "no runtime bytes" claim are estimates until measured (criteria C-9
and C-13): NOT MEASURED.

## Findings the owner should see first

- A node that cannot read the revocation list today keeps its last decision **silently**
  (`packages/gateway/src/host.ts:1463`): no log line, nothing on `/healthz`.
- A revocation records a digest and a time, not who or why (`packages/postgres/src/index.ts:620`).
- Per-session containment cannot be built as asked: the operator has no name for a session.
- Read-only mode would also stop sign-ins: a sign-in is a write event.
- Push is not in the code at the base; the ADR gives the rule for when it is.
- Every event is `POST /_luxel/event`, so a WAF cannot separate actions today. For "one action off" this line
  brings parity with a REST app, not an advantage.

## Pending

- The owner's answers to the 10 questions of the ADR, and acceptance or changes.
- Freezing the acceptance criteria.
- Before any implementation: verify every `file:line` again if `0.5.0` changed the host after the base commit.
- The rows for `incident-response.md`, `threat-model.md` and `GAPS.md` are drafted in decision 21 and are written
  with the implementation.

## Risks

- Level D (no new sessions) touches five session-open sites, one of them the `gateway-jwt` open that needed ten
  blind reviews. The ADR asks for its own review before it is built.
- A new protocol error code is proposed. If adding it changes any runtime module's bytes, work stops for an
  owner decision.
- Citations were read on one commit of a branch that is still moving.

## Second part of the session: Amendment 1 (owner)

The owner accepted ADR-075 with amendments and then answered the five questions left. Done, still without code:

- ADR-075: status ACCEPTED with amendments, for `0.6.0`; "Amendment 1 (owner)" with sections A1.1 to A1.9 and
  "Left by the amendments" (four points the owner's text did not cover, each with the default the first delivery
  would take; none blocks a criterion).
- Acceptance criteria: 24. C-4 leaves the first delivery; C-9, C-10 and C-15 rewritten; C-16 to C-24 added.
- `GAPS.md`: a new section for ADR-075, the sign-in limit first and marked as the priority.
- Read for A1.7 (what the runtime does with a 403 of an unknown code): `packages/runtime/src/transport/http.ts`,
  `packages/protocol/src/wire.ts`, `packages/runtime/src/core/context.ts` and both renderers. Result: the fixed
  text is shown with no new byte where the action has a status zone (verified by reading, not run). That adding
  the code leaves every module's bytes unchanged is an ASSUMPTION until criterion C-21 runs.

Tests run: none. Nothing was measured. `ROADMAP.md`, `docs/claims.md`, the guides and the code are unchanged.

Where the code met the amendments:

- The host cannot be barred from writing the containment tables if it creates them, as lists do today
  (`packages/postgres/src/index.ts:604`). The tables are created by the operator's role (`luxel contain --init`).
- The host cannot write the audit, so an expiry's audit row is written by the next command that reads the list.
- Failing `/healthz` past the ceiling fails it on every node at once when the store is down.

Pending: the implementation task, which needs every `file:line` verified again if `0.5.0` moved the host.

## Third part of the session: Amendment 2 (owner) and criterion C-21

- ADR-075: "Amendment 2 (owner)", A2.1 to A2.7. Past the ceiling a stale node refuses writes and keeps `/healthz`
  at 200 (replaces the `/healthz` failure of A1.3), for both lists. Criteria C-10, C-15, C-16 and C-19 rewritten;
  C-21 carries its result. `GAPS.md`: the isolated node of a revoked build, the write stop on a long outage, the
  revocation table's role, `--actor` on `luxel revoke`.
- Read for A2.1: the control lists and the event store share one database in the template's several-nodes block
  and in the lab, and nothing in the host requires it.

Tests run (only C-21):

- `node --test packages/runtime/dist/test/contained.test.js`: 5 tests, 5 passed. New file
  `packages/runtime/test/contained.test.ts`.
- Hash comparison: with `CONTAINED` added to `packages/protocol/src/error-codes.ts` and to the `ErrorCode` type in
  `packages/protocol/src/messages.ts`, the ten runtime modules and `runtime-manifest.json` are byte-identical to
  the base (51 442 B, 18 849 B Brotli in total).
- That measurement change was taken out again and is not committed: two suites assert the exact list of codes
  (read, not run) and updating them and the specification is implementation.
- NOT RUN: every other suite, and the e2e half of C-21 (what the renderers paint).

Pending: the implementation task for the first delivery, after the citations are verified again.

