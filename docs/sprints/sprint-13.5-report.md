# Sprint 13.5 report — close what is open, gateway identity, `0.2.0-beta.1`

Plan: `docs/sprints/sprint-13.5-plan.md` (`a366409`). Criteria: `docs/criteria-13.5.md` (frozen, `118fb52`; the
dated note for SEC-ANON-LIMIT, `2c1b45a`). Owner decisions: `13.5-owner-decisions-2026-12-03a.md` and `…-03b.md`.
The day's detail and every number's source are in `docs/sprints/13.5-progress.md`; the item states are in
`docs/sprints/13.5-queue.md`.

## 1. In plain words

- **`0.2.0-beta.1` was not prepared.** The owner's table (second set) says: "If S1 or A4 cannot be finished,
  stop at the report and do not prepare the release." Neither was finished. So there was no version bump, no
  CHANGELOG entry, no export and no export PR on `IntiOps/luxel`, and no release checklist for `0.2.0-beta.1`.
- **Merged to `main`:** A2 (the version check reads the packages' own version) and A3 (the `release.yml` approval
  gate). Both are release tooling. No package behaviour changed on `main`, and every runtime module is
  byte-identical to `0.1.0-beta.2`.
- **Not merged; each branch kept for the owner:**

  | Item | What stopped it |
  |---|---|
  | **S1** gateway-JWT identity | Ten blind reviews; the last ones kept finding a store call between a check and its use |
  | **A4** host policies | A conflict between its frozen criterion and a protected assertion |
  | **A5** body limit | Five blind reviews; the last one blocked |
  | **A8** anonymous rate limit | A conflict between its criterion and protected route tests |

- **Deferred to `0.2.0-beta.2` with a criteria note:** A1 (D5 + D6, note 7) and A7 (D8, note 8).
- **Stopped as not reproduced:** A6 (the CSS `:root` bug).
- **Every decision the plan left to the owner** was taken with the owner's table and logged as "applied under
  the owner's standing instruction of 2026-12-03 (second set)". Nothing was published, tagged, made public or
  merged on `IntiOps/luxel`. No assertion that exists on `main` was changed, and no runtime module changed on any
  branch.

## 2. Verdict per criterion

| Criterion | Verdict | Evidence |
|---|---|---|
| H-GATEWAY-ID | **NOT VERIFIED** | S1 not merged. On the branch, the S1 agent reported a Keycloak E2E at 4/4 (a Node stand-in for the proxy) on the round-1 head (`3a9ee2b`/`908ff75`). It was not re-run on the final head `4823148`, and no real proxy (Envoy, oauth2-proxy, Cloudflare Access) was tested. |
| SEC-GATEWAY-ID | **NOT VERIFIED** | S1 not merged. On `4823148` the branch's own tests pass (gateway security files 83/83, unit 288 + 1 skipped, conformance 167/167), but blind review S1j blocked (§4). |
| SEC-HOST-POLICY | **NOT VERIFIED; conflict open for the owner** | A4 reproduced on `main` (5 of its first 7 tests failed there). Not merged: review A4c's blocker 1 conflicts with a protected assertion (§5.1). |
| SEC-BODY-LIMIT | **NOT VERIFIED** (reproduced on `main`) | A5 reproduced, though not by the suspected cause (§4). Its container suites were clean on its last head `df0e26a`, but review A5e blocked. |
| SEC-ANON-LIMIT (owner's dated note) | **NOT VERIFIED; conflict open for the owner** (reproduced on `main`) | A8 reproduced: 3 of 3 tests failed on `main`. Not merged: review A8b's blocker conflicts with protected route tests (§5.2). |
| H-CSS-ROOT | **Holds on `main`; the bug does not reproduce** | The four cases of A6 pass against `main`'s extractor (Codex's tests, run on `main`, not merged). What does happen is Sprint 8's documented pruning of tokens nothing reads. Codex's change is kept on `codex/A6`, not merged. |
| H-RELEASE-GATE | **Holds in the dry run**, with limits | A3 merged (`5dcf021`). Positive and negative `act` dry runs (§6). Limits: `act` does not simulate the approval wait, the artifact actions were v4 (act rejects v7), and the hash list came from the clone's packs, not from a scanned export. |
| H-MODULE-BUDGETS v8 | **Holds** | All nine runtime module files built on `main` are byte-identical (`cmp`) to those in the published `@luxel-framework/runtime@0.1.0-beta.2` tarball. That tarball's SHA-256 equals the scanned list `beta2-packs.sha256`. The core is `luxel-core.69d9c408bdcf.js`: 23 421 B raw, 8 113 B Brotli q11, budget 8 144 B. |
| Regression | **Holds on `main`** | Container suites on `9ee2112` (§3). |

## 3. Tests run (real results)

**Container suites on `main`:**

| Run | Security | Unit | Conformance | Sessions | E2E | Tamper | Leftover hosts |
|---|---|---|---|---|---|---|---|
| `9ee2112` | 501/501 | 218 + 1 skipped | 167/167 | 24/24 | 94 + 65 passed | 43 | 0 |
| `2dfc39c7` (baseline after the A2 and A3 merges) | 501/501 | 218 + 1 skipped | 167/167 | 24/24 | 89 passed, 1 failed | 43 | 0 |

- `0334b4d`, the head at this report, differs from `9ee2112` only in docs.
- The baseline's E2E failure was `sprint7.spec.mjs:120` (H-FORMS). It is a known intermittent failure: it has
  failed in 2 of 32 archived runs and is unexplained since 12.3. The second E2E set was not run after it.

**Container suites on unmerged branches** (merge evidence only together with a review that clears):

| Branch head | Security | Unit | Conformance | Sessions | E2E | Tamper |
|---|---|---|---|---|---|---|
| A5 `912cd24` | 545/545 | 218 + 1 skipped | 167/167 | 24/24 | 94 + 65 | 43 |
| A5 `9241546` | 564/564 | 218 + 1 skipped | 167/167 | 24/24 | 94 + 65 | 43 |
| A5 `df0e26a` | 568/568 | 218 + 1 skipped | 167/167 | 24/24 | 94 + 65 | 43 |
| A4 `b99a0ae` | 530/530 | 218 + 1 skipped | 167/167 | 24/24 | 94 + 65 | 43 |
| A8 `0ca8bb9`, run 1 | 518/518 | 218 + 1 skipped | 167/167 | 24/24 | 89 passed, 1 failed | 43 |
| A8 `0ca8bb9`, run 2 | 518/518 | 218 + 1 skipped | 167/167 | 24/24 | 94 + 65 | 43 |

- A4's run includes `sprint8.test.mjs`, so the protected early-send assertion (line 117) holds with A4's design.
- A8's run-1 failure is `sprint7.spec.mjs:120`, the known H-FORMS intermittent failure with its usual symptom (3
  of 35 archived runs). Whether A8 makes it likelier is NOT TESTED.
- **S1 `4823148`:** NOT RUN in the container on its final head.

**Branch runs on the host** (the agents' environment has no PostgreSQL user on 54329 and no Playwright browsers;
the 40 failing and 60 cancelled security tests are those environment failures):

| Branch head | Unit | Conformance | Other |
|---|---|---|---|
| S1 `4823148` | 288 + 1 skipped | 167/167 | gateway security files 83/83; lint clean |
| A4 `b99a0ae` | 218 + 1 skipped | 167/167 | both A4 security files 29/29 |
| A8 `0ca8bb9` | 218 + 1 skipped | 167/167 | A8 file 17/17 |
| A1 `abf9c24` | 271 + 1 skipped | 271/271 | the security files it touches 174/174 |

- For each fix on every branch, the new tests were run against the source without the fix and failed there (or
  were checked by mutation where no source changed), then passed with it.
- **NOT RUN in 13.5:** the a11y suite; any measurement window (no timing figure was taken, so rule 7 has nothing
  to re-measure).

## 4. What happened to each item

| Item | Outcome |
|---|---|
| **A1** D5 + D6 | Reviews 17 and 18 (the two the owner allowed), both blocked. Review 18's blocker: CSS escape decoding applied HTML's windows-1252 remapping, which can let a policy-matched value past the exposure scan. Deferred to `0.2.0-beta.2`, **criteria note 7**. The branch `claude/d5-d6-diagnostics` is kept at `7cad6f0`. The faults found on that branch in code that exists on `main` stay open, as in the earlier betas. |
| **A2** version check source | Merged `a1e4ff7`, after the owner's last round and review A2r (approve). A2r's two minors (crafted-tree cases) are known limits in `GAPS.md`. |
| **A3** `release.yml` approval gate | Merged `5dcf021`. `build` tests and uploads nothing; `pack` runs after approval and checks the tarballs against `release/scanned-packs.sha256`; `publish` runs no third-party code, checks the hashes again and publishes with OIDC only; the bootstrap-token path is removed. Cost: two approvals of `npm` per release. Conformance `release-gate.test.mjs`: 13 tests. |
| **A4** host policies | Reproduced. Three reviews (A4, A4b, A4c). The A4c findings other than blocker 1 are fixed on `b99a0ae` and verified by the agent (fail before, pass after) but not reviewed again. Blocker 1 is the conflict in §5.1. |
| **A5** body limit | Reproduced, though not by the suspected cause. On `main` it showed an intermittent 502 behind Caddy (19 of 600), connections held after refusals made before the body was read, and no body timeout. Five reviews, the last (A5e) blocked; it was not finished under the stop rule recorded before that round. The branch `claude/a5-body-limit` is kept at `df0e26a`. |
| **A6** CSS `:root` | Not reproduced: recorded and stopped (§2). `codex/A6` is kept. |
| **A7** D8 | Not started: its precondition (A1–A6, S1 and A8 merged) was not met. Deferred, **criteria note 8**. |
| **A8** anonymous rate limit | Reproduced. Two reviews. The A8b findings other than the blocker are fixed on `0ca8bb9` (agent-verified, not reviewed again). The blocker is the conflict in §5.2. |
| **S1** gateway-JWT identity | Ten reviews (S1, S1b–S1j), each blocked. From round 3 on, every finding was fixed with a failing-first test, and each round is documented in ADR-065 §6–§12 on the branch. |
| **T** first testers | No issues; Discussions #1 has no comments. |

**Why S1 stopped.** From round 7 on, every blocker was the same class: a check made before a store call, and not
made again after that call returns. Examples are a session opened, revoked or looked up while the key set fails
or a token expires. Round 10's criteria stated the residual plainly: no store call can be made atomic with the
observation of an outage or with a token's expiry, and what is opened meanwhile is closed again. The reviewer did
not accept this as the boundary. As recorded before round 10, S1 was then recorded as cannot be finished. The
reviewer was not overruled.

## 5. Open for the owner: two conflicts between a frozen criterion and protected assertions

### 5.1 A4: a streamed page refused by the app's own load code

- **The criterion.** SEC-HOST-POLICY and the specification say "a refused load … answers 403, whoever refuses
  it".
- **What A4 does.** Every policy (the contract's load policy and the module's `mayLoad` hook) is decided before
  the first byte. But a FORBIDDEN thrown by the app's own load code after a streamed page's first chunk cannot
  change the 200 already sent. The page ends with its error state, carries none of that load's data, and the
  refusal is logged.
- **Why it cannot be closed in the sprint.** A 403 there means holding every streamed page until its load ends.
  That breaks the protected early-send assertion `tests/security/sprint8.test.mjs:117` (the first chunk more than
  200 ms before the data on the lab's streamed pages).
- **The choices:**
  - hold streamed pages back (line 117 then fails), or
  - add an explicit refusal step to `defineLoad` that runs before the first byte, and accept that a refusal
    thrown later becomes the page's error state.

### 5.2 A8: route redirects and the 404 for an address that is no route

- **The criterion.** SEC-ANON-LIMIT says "the budget is shared per address; no path answers without spending
  from a bucket".
- **What A8 does.** The route table's 302/308 redirects spend from a per-address bucket of their own (`r:`). The
  404 for an address that matches no route is not limited: it reads nothing and is the same bytes for everyone.
- **Why it cannot be closed in the sprint.** The shared `a:<address>` bucket has a burst of 30. The protected
  tests `tests/security/s12-3-route-table.test.mjs` (tests 1–2) and `tests/conformance/routes.test.mjs` send
  about 70 such requests from one address and expect each one's own answer. Raising the default budget to fit
  them would weaken the protection to fit a test.
- **The choices:**
  - accept the separate redirect bucket and the unlimited static 404, or
  - allow those protected tests to change, or allow a larger default burst.
- **The same decision covers A5.** A5 answers a declared oversize body with 413 before any limiter, so it spends
  no token.

## 6. Measurements

- **No timing series** was run: no isolated window was opened, and nothing needed one.
- **H-RELEASE-GATE dry runs** (`act` v0.2.99, on `cca80ab`):
  - positive run: every check passes; the first and only artifact file appears during `pack`'s upload step;
    `publish` downloads by id, its check passes, and `npm publish` stops at provenance (no OIDC under `act`);
  - negative run (one listed hash changed): `pack` fails at its first check, no artifact file ever exists, and
    `publish` never starts.
- **A5's Caddy probe:** 19 of 600 requests got a 502 on `main`, and 0 of 600 after A5's first fix. A5 is not
  merged, so this is not a result of `main`.

## 7. Documents

- **The guide "Luxel behind a gateway"** (`docs/guide/behind-a-gateway.md`) exists on the S1 branch only. Its
  outage tables were corrected in round 9.
- **ADRs, all on unmerged branches:**
  - ADR-063 (A4) and ADR-064 (A5), each on its item's branch;
  - ADR-065 (S1), sections 6–12 covering review rounds 3–9;
  - ADR-066 (A8).
- **On `main`:** criteria notes 7 and 8 in `docs/criteria-12.3-notes.md`; A2's two known limits in `GAPS.md`;
  the release checklist's text for the A3 gate.
- **Claims:** `docs/claims.md` is unchanged. Nothing user-facing was merged, so no claim was added or restated.

## 8. Changes to security tests

- **On `main`:** none. A2 and A3 added scripts and conformance tests only; no file under `tests/security` changed,
  and no existing assertion changed anywhere.
- **On branches** (new files or new tests only, each in its own commit):
  - S1: `s13-5-gateway-id.test.mjs` and `s13-5-gateway-late.test.mjs` (new), plus new tests appended to
    `s12-3-logout.test.mjs`;
  - A4: `s13-5-host-policy.test.mjs` and `s13-5-host-policy-review.test.mjs`;
  - A5: `s13-5-body-limit.test.mjs` and `s13-5-body-limit-review.test.mjs`;
  - A8: `s13-5-anon-limit.test.mjs`;
  - A1: `s13-5-review-16.test.mjs` and `s13-5-review-17.test.mjs`.
- **Changed assertions:** only assertions added on the same branch were changed (A1's own review-16 test, A4's
  R2, A5's and A8's branch-only files). No assertion that exists on `main` was changed.

## 9. Blind reviews (Codex; the reviewer never got the author's justification)

| Item | Reviews | Last outcome |
|---|---|---|
| S1 | S1, S1b–S1j (10) | block (S1j) |
| A1 | 17, 18 (src and tests parts) | block (18) |
| A2 | A2 … A2r | approve (A2r) |
| A3 | A3 … A3h | approve (A3h) |
| A4 | A4, A4b, A4c | block (A4c) |
| A5 | A5, A5b–A5e | block (A5e) |
| A8 | A8, A8b | block (A8b) |

## 10. Pending

- **The owner's rulings** on §5.1 and §5.2.
- **S1:** the in-flight-check class. One possible route for `0.2.0-beta.2` is an explicit decision that the
  request is admitted as of the gate, with every store call that opens or ends a session undone on a late
  refusal. That needs the owner's acceptance as the boundary.
- **A5:** A5e's three findings, all about the pipelined-body timer: requests answered by the `Expect` handlers,
  a keep-alive connection destroyed after its body was read, and server work continuing after the socket closes.
- **`0.2.0-beta.1` release preparation** once S1 and A4 can be finished: versions, CHANGELOG, the scanned export
  as a PR, and the release checklist.

## 11. Risks

- `main` carries no new security fix from this sprint. The findings that A4, A5 and A8 reproduced are **open on
  `main`** and in the published `0.1.0-beta.2`:
  - a hand-written bindings module's load and event policies are not enforced by the host;
  - an oversized body can hold a connection, with intermittent 502s behind Caddy;
  - state loads without a session were not limited by a shared address budget.
- No external security review exists for any of this.
- S1's long review series shows that the gateway-JWT design meets races at every store call. Shipping it will
  need the boundary decision in §10, not more rounds of the same kind.
- **Process notes:**
  - A3 was merged under the owner's rule for a non-converging tooling check (one last round, then merge).
  - Agent 1 once tried `pkill -f` to stop its own wait loop. The command was denied, nothing ran, and the agent
    recorded it.

## 12. Closed

Sprint 13.5 stops here, at the report, per the owner's table. Nothing is started until the owner decides on §5
and sends the next plan as a file. Sprints 13–14 stay paused.

## CI maintenance — 2026-12-05

On PR #5's evaluated head `6323bc0`, the new event-loop-delay unit test expected a free-text close log.
That contradicts ADR-065's allowlist logging contract. Its log assertion now checks the exact structured
`luxel.identity.session.close` event and its outcome fields. All deadline, logout-call and clearing-cookie
assertions remain unchanged; no production code changed.

Local checks used CI's Node.js 26.13.1 and the locked dependencies:

- Before the repair, the targeted event-loop-delay test failed on the free-text log assertion.
- The first typecheck of the repair failed because the captured log entries have type `unknown`; the
  assertion was corrected using the file's existing entry-cast convention.
- Final `npm run typecheck`: passed.
- Identity and log-allowlist unit files: 49 passed, 0 failed.
- `npm run lint`: exit 0; 53 warnings and 6 informational diagnostics, no fixes applied.
- Runtime bundle: passed.
- `npm run test:unit`: 369 passed, 0 failed, 0 skipped.

The other in-scope CI failure is the S1l PostgreSQL revocation test. It also failed locally against the
repository's PostgreSQL service, with `SessionRevokedError` and a `PromiseRejectionHandledWarning`.
Its promise is asserted to reject only after awaiting the revoker's commit; that test sequence is unchanged
by the PR. The PR adds unused-session tracking to the store, but does not change the conditional open's
revocation predicate. Causality remains uncertain: no speculative PostgreSQL or test-harness repair was made.
The full security/session suites were NOT RUN locally. New-head CI must re-evaluate that failure; the
old-head run is not retried when publishing this independent unit repair.

Measurements: NOT MEASURED. No sprint verdict or release decision changes. Remaining risk: the PostgreSQL
check is unresolved; passing local unit tests do not establish a passing security check.

## CI maintenance — 2026-12-09

PR #8 CI run `48204142735` passed `test:e2e`, but `test:browsers` failed three Firefox tests:
`sudo -E` kept the runner-owned HOME while Firefox ran as root. The workflow now sets HOME to
`/root`, clears `XDG_RUNTIME_DIR` and keeps Playwright's browser cache in the runner's HOME for
the root browser and security suites. The latter also runs Firefox; its differential markup test
failed in the same CI run, whose security job was subsequently cancelled.

Local validation (Node 24.22.1, Ubuntu 24.04): CI build passed. An initial browser-suite run
with HOME fixed but the runner-owned `XDG_RUNTIME_DIR` retained failed the same three Firefox
launches. With both environment fixes, `test:browsers` passed 13 tests with 2 existing skips;
`mxss.test.mjs` and `markup-structural.test.mjs` passed 14 tests, and `markup-diff.test.mjs`
passed its differential test. Full E2E and security suites on the revised workflow: NOT TESTED.
New-head GitHub Actions validation is pending. Measurements: NOT MEASURED. No sprint verdict changes.
