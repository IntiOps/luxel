# ADR-075, Amendment 3: closing the first delivery of graded containment (session report)

Date: 2026-12-25. The first delivery's branch, on top of `36a44e6f` (the first delivery's report). Base of
the comparison: `e328abf4` (the 0.5.0 integration base). Nothing was pushed, published or exported; no pull request
was opened; `README.md` and `docs/claims.md` were not touched.

The task: write Amendment 3 with the owner's twelve answers to the open points of
`docs/sprints/adr-075-first-delivery-report.md` (section 11), adjust the criteria they change, apply each
correction with its test written before the change, run the suites, compare the runtime with the base, and stop.

## 1. What each of the twelve answers became

| # | Answer | What it became | Commit | Test |
|---|---|---|---|---|
| 1 | Sign-in stays declared a read; containment goes by the declaration; new sign-ins are stopped by containing the sign-in event | A1.1 withdrawn in the ADR (A3.1, C-22 rewritten); its `GAPS.md` row and the row that asked the question removed. No code changed: the code already went by the declaration. The template and the fixture were never changed by this branch | `b386d855` (text), `10c4f1a8` (`GAPS.md`, guide, runbook) | `tests/security/critical/containment.test.mjs:297` (static form, token not spent), `tests/security/containment.test.mjs:203` (a host), `tests/cluster/containment.test.mjs:503` (three nodes, through the command) |
| 2 | Missing containment tables: a start code of its own, naming `luxel contain --init` | `LUXEL-S067` (`containment-tables-missing-run-luxel-contain-init`), in any environment. The list's contract gains the optional `initialized()` | `c3e3de15` | `tests/security/containment.test.mjs:385`, `tests/cluster/containment.test.mjs:239`, `tests/conformance/start-up-codes.test.mjs`; `containment-exact.test.mjs:386` (added after the code, `b7304d1f`) |
| 3 | No change | None. The row stays in `GAPS.md` | — | — |
| 4 | The `stopped` mark is kept and written into the amendment, with its test | A3.4 in the ADR; C-20 extended. The code is the first delivery's | `b386d855` | `tests/security/critical/containment-exact.test.mjs:180` and `:488`, `tests/cluster/containment.test.mjs:647` (stopped in order: not seen; killed: seen) |
| 5 | List the six `"yes"` entries, before and after; not approved | Section 3 below and `evidence/delivery2/types-yes-before-after.md` (outside the repository). Their `approvedBy` still says they wait for the owner | — | `tests/types-compat` (the six hashes did not change) |
| 6 | The log field `level` is renamed `control` | Renamed on the `luxel.containment` line and in the log's closed list; `level` is the severity again | `c3e3de15` | The assertions that read `level` were changed on purpose (section 4) |
| 7 | No node seen: written, exit of its own; 0 only for "seen and all applied" | Exit 5, "written, not confirmed", with or without `--nodes`; also for `--list`. Each exit code documented (the command's header, the runbook, the production guide, A3.7) | `c3e3de15` | `tests/security/containment.test.mjs:451`, `tests/cluster/containment.test.mjs:647` |
| 8 | The command refuses reserved names, `luxel.load` included | Exit 1, nothing written, with or without `--any-build` | `c3e3de15` | `tests/security/containment.test.mjs:451`, `tests/cluster/containment.test.mjs:530` |
| 9 | A malformed target cannot be saved (command and table); a node that reads one keeps its list and follows the stale rule | The command validates; `luxel contain --init` adds two CHECK constraints; `applyEntries` makes a read with a malformed row unreadable (rule 8) | `c3e3de15` | `tests/security/critical/containment.test.mjs:450` and `:600`, `containment-exact.test.mjs:67` and `:214`, `tests/cluster/containment.test.mjs:540` |
| 10 | Correct only the text | "not accepted yet" became "accepted by the owner on 2026-12-25" in `GAPS.md`, `docs/release/notes-0.5.0.md`, `docs/adr/ADR-076-load-complete-mark.md`; correction notes in the first delivery's report | `10c4f1a8` | — |
| 11 | Outside this amendment and this branch | Nothing changed. The port scheme of the cluster-mode e2e nodes is as it was | — | Section 5 (counted) |
| 12 | Revert the regeneration of the 15 site views; rule: the site shows published versions only | `site/` is byte-identical to `e328abf4` (`git diff e328abf4 -- site` is empty: 13 views restored, 2 deleted, the config and the contract restored). Rule A3.12 | `407ef0f1`, `b386d855` | None: nothing enforces the rule (`GAPS.md`) |

Order of the commits: `b386d855` the amendment (before any change), `dd3a4ff2` the tests (red), `c3e3de15` the
code, `407ef0f1` the site, `10c4f1a8` the documents, `f8b46e4e` the mutation controls, `b7304d1f` one more test
(three mutation survivors, section 6), then this report.

### The owner's stop condition on answer 1 was not met

"If it cannot be turned off by that route, stop and say so." It can. The three tests of A3.1 were written first
and **passed at the unchanged code** (`b386d855`): an `event` entry on the sign-in event refuses the sign-in in
the static form before the single-use claim (the token works after the release), in process, on a host and on
three nodes through `luxel contain event login session.login`. So no code was needed for answer 1.

## 2. Where an answer contradicts the code (said before applying it)

Written in the amendment itself (`docs/adr/ADR-075-graded-containment.md`, "Where an answer contradicts the code"),
in the commit that precedes every change. Four answers do; each was applied as answered:

- **9.** Rule 9 and C-11 said "a bad row never voids the others", and two tests asserted it. Now a malformed row
  makes the whole read unreadable: if one stays in the store, every node refuses writes once the ceiling passes,
  and a node that meets one at its first read does not start (`LUXEL-S099`). What makes it acceptable is the other
  half of the answer: such a row cannot be saved through the command or into a table that has the constraints.
- **7.** The command exited 0 with no node seen, and 4 with `--nodes N` and none seen. Now both are 5.
- **8.** The command accepted `luxel.load` when the build declares it; the lists accept it and a node applies it.
  Only the command changed: `tests/security/containment-050.test.mjs:312` writes through the list and stays.
- **12.** Nothing in the repository knows what "published" is: `npm run site:build` (and so the gate's `a11y`
  suite) regenerates the site's views from the working tree's documents. The rule is for people and for the
  release step; no test enforces it. For that reason the `a11y` suite was NOT RUN in this session.

Answer 1 contradicts no code, only the text of decision 3, A1.1 and A2.1.

## 3. The six `"yes"` entries of the types allowlist (for the owner's review; NOT approved)

All six are in `@luxel-framework/gateway`, entry point `.`. The allowlist compares against the published 0.4.0.
Each `approvedBy` reads: "ADR-075 accepted with amendments by the owner (0.6.0); this line was written by the
implementing agent and waits for the owner's review". Amendment 3 changed none of the six (same hashes before and
after it). The full texts (0.4.0, `e328abf4`, now, and what the type checker says) are in
`evidence/delivery2/types-yes-before-after.md` (outside the repository), made by a script kept with it.

Two unions grow, and five of the six types only carry them:
`LOG_EVENTS` gains `'luxel.containment'` and `'luxel.control.list'`; `ERROR_CODES` gains `"CONTAINED"`.

| Type | Hash | Before (0.4.0, the allowlist's baseline; for the checker `e328abf4` is equivalent to it, except `loadViews`) | After | Why the checker says "breaks" |
|---|---|---|---|---|
| `Bindings` | `0f046937f602389a` | `interface Bindings { …; revocations?: RevocationList; }` | The same plus `containment?: ContainmentList;` | Not the new optional member: `views?: ViewAdapter[]` carries the wider `ErrorCode` (a new adapter's refusal is not a 0.4.0 `ViewEventResult`). `RevocationList.revoke` also takes an optional second argument (who revokes) |
| `GatewayOptions` | `aad4ae9c7f14d707` | `interface GatewayOptions { … }` without `containment` | The same plus `containment?: () => ContainmentSnapshot` | `logger?: Logger` receives the wider `LogEvent`: a 0.4.0 `Logger` is not assignable to the new one |
| `LogEvent` | `1dd551ebdee14e90` | `type LogEvent = (typeof LOG_EVENTS)[number];` | The same text; the union has the two new members | A program exhaustive over `LogEvent` needs the two cases |
| `Logger` | `a0b486e40eb3c866` | `type Logger = (level: LogLevel, event: LogEvent, fields: LogRecord) => void;` | The same text; `event` is the wider union | A hand-written 0.4.0 `Logger` typed with the old union is not assignable |
| `createGateway` | `85fa3e271c7991ad` | `function createGateway(options: GatewayOptions): { … }` | The same text; its options, logger and adapters carry the wider unions and the new optional member | Through `GatewayOptions`, `ViewAdapter` and `Logger` |
| `loadViews` | `2090d79f8637ac4d` | `function loadViews(config: HostConfig, dir: string, app: BuiltApp): Promise<{ bindings: Bindings; views: ViewAdapter[]; … }>` | The same text; `Bindings` and `ViewAdapter` are the new ones | Through `Bindings` and `ViewAdapter`. At `e328abf4` it was already a listed change against 0.4.0, computed "compatible" (`BuiltApp` with `brotli` optional again) |

One allowlist entry changed in this session, and it is not one of the six: `ContainmentList` (an added type,
`"no"`) has a new hash because of the optional `initialized` (answer 2).

## 4. Tests first, and the tests changed on purpose

The tests of each correction were committed before the code (`dd3a4ff2`) and run against the unchanged code
(`b386d855`), then against the change (`c3e3de15`). Logs: `evidence/delivery2/red` and `evidence/delivery2/green`.

| Suite | Red, unchanged code | Green, after the change |
|---|---|---|
| `tests/security/critical/containment.test.mjs` + `containment-exact.test.mjs` | 28 pass, 7 fail of 35 | 35 of 35 |
| `tests/security/containment.test.mjs` (a hosted app) | 7 pass, 3 fail of 10 (C-1 `control`, A3.2, the command) | 16 of 16, with `containment-050.test.mjs` |
| `tests/cluster/containment.test.mjs` (three nodes, PostgreSQL) | 0 of 11: its first test (the start code) fails and the suite is sequential. A temporary copy with only that assertion relaxed: 7 pass, 4 fail (C-12 `control`, A3.8, A3.9, A3.4/A3.7). The copy was deleted and is in no commit | 11 of 11 |

The red run was taken with the machine loaded by processes that were not mine (load average 24 to 25).

Tests that asserted the behaviour the owner changed, and were changed on purpose:

- **Answer 6** (`level` → `control`): `tests/security/containment.test.mjs` (C-1 on a host: it asserted
  `"level":"read-only"` on the line; it now asserts `control: 'read-only'` and `level: 'warn'`); the line
  expectations of `tests/security/critical/containment.test.mjs` (C-10, C-12) and `containment-exact.test.mjs`;
  the log lines of `tests/cluster/containment.test.mjs` (C-12).
- **Answer 7** (exit 5): the command's test of `tests/security/containment.test.mjs` asserted exit 0 with no node
  seen, 4 with `--nodes 3` and none seen, and 0 for `--list`; the three are 5 now.
- **Answer 9** (a malformed row): the C-11 test of `critical/containment.test.mjs` and "rule 9, row by row" of
  `containment-exact.test.mjs` asserted that a malformed row is counted and skipped; they now assert that the read
  is unreadable, and that an unknown level and an undeclared target are still counted and skipped.
- **Answer 2** (the start code): the first test of `tests/cluster/containment.test.mjs` accepted any start code
  for missing tables; it now asserts the exact `LUXEL-S067` line.

One thing found while applying answer 2, and its fix: asking the list whether its storage exists before the first
read of the revocation list made a refused start no longer create the revocation table, which the guide's step 4
and the three-node suite rely on (10 of 11 failed). The question is now asked after the revocation list's first
read (A3.2, "As built"); the suite passed 11 of 11.

## 5. Suites run (real results)

Every suite ran through `scripts/gate.mjs` (one hold of the machine's shared suite lock per suite), against my own
PostgreSQL (`incident-impl-pg`, `127.0.0.1:55575`) and with my own e2e port base (`LUXEL_E2E_PORT_BASE=25800`).
Logs and summaries: `evidence/delivery2/final`.

### The final run, at `f8b46e4e` (2026-12-25 23:25 to 2026-12-26 00:02)

| Suite | Result | Passed | Failed | Skipped | Time | Load average when it started |
|---|---|---|---|---|---|---|
| build | PASS | — | — | — | 11 s | 0.74 |
| lint | PASS | — | — | — | 1 s | 0.86 |
| unit | PASS | 671 | 0 | 1 | 39 s | 0.86 |
| conformance | PASS | 248 | 0 | 0 | 68 s | 0.77 |
| types-compat | PASS | 5 | 0 | 0 | 2 s | 2.51 |
| security | PASS | 1 590 | 0 | 16 | 1 173 s | 2.51 |
| sessions | PASS | 69 | 0 | 0 | 45 s | 6.96 |
| consistency | PASS | 4 | 0 | 0 | 409 s | 28.74 |
| cluster | PASS | 25 | 0 | 0 | 115 s | 4.50 |
| e2e | PASS | 199 | 0 | 5 | 351 s | 3.10 |

- The six suites the owner named (unit, security, consistency, cluster, conformance, e2e) passed, with no failed
  test and no retry. `sessions`, `types-compat`, `build` and `lint` were run as well.
- Against the first delivery's final run (`f99a589e`): security 1 570 → 1 590 (its 16 exact-values tests of
  `f5fb3600` and four of this amendment), cluster 21 → 25 (four of this amendment); unit, conformance and e2e
  have the same counts.
- The skips are the base's, each with its reason in the suite's summary: unit 1 (a test that needs a non-root
  user), security 16 (deferred to the stages S1-B and S1-C of gateway identity), e2e 5 (the fronts specs,
  opt-in with `LUXEL_E2E_FRONTS=1`). None is a test of containment, and none was added or disabled here.
- No intermittent failure was met in these suites. The load average of 28.74 at the start of `consistency` is the
  one-minute figure just after `sessions`; the suite passed.
- The suites rewrite tracked files under `tests/*/.results`; they were restored (`git checkout`) and none is in a
  commit.

### After the last change to tests, at `b7304d1f` (one test added; no file under `packages/` differs from `f8b46e4e`)

| Suite | Result | Passed | Failed | Skipped | Time | Load average when it started |
|---|---|---|---|---|---|---|
| lint | PASS | — | — | — | 1 s | 2.43 |
| security | PASS | 1 591 | 0 | 16 | 1 206 s | 1.61 |

The other suites were not run again at `b7304d1f`: the commit adds one in-process test to
`tests/security/critical/containment-exact.test.mjs` and nothing else. Evidence: `evidence/delivery2/after`.

### With this report in the tree, at `bf518e6b` (2026-12-26 01:27 to 01:36)

lint PASS; conformance PASS, 248 passed, 0 failed, 0 skipped (69 s, load average 6.95 when it started). The
commit after `bf518e6b` changes this file only (this paragraph and one sentence of section 13). Evidence:
`evidence/delivery2/head`.

### e2e in cluster mode (point 11: outside this branch; run once for the count, then repeated in isolation)

`npm run test:e2e:cluster` is not one of the six suites and its port scheme is point 11, which the owner left
outside this branch. It was run once, at `f8b46e4e` (00:19 to 00:25, load average 6.5 at the start, 15.4 over the
five minutes before: the mutation run had just ended): **FAIL, 127 passed, 2 failed, 5 skipped, 5 did not run**;
its serial part never started (`npm run test:e2e` stops after a failed first part).

Every run counted (port base 25800; none retried until green):

| What was run in cluster mode | Runs | Failed runs | The failing tests |
|---|---|---|---|
| The whole suite through the gate, at `f8b46e4e` | 1 | 1 | `sprint8.spec.mjs:137` (address in use), `reads-zones.spec.mjs:272` (not address in use) |
| The whole first part, at `b7304d1f`, traces kept on failure | 2 | 2 | Run 1: `reads-cancel.spec.mjs:130`. Run 2: `container-queries.spec.mjs:57`, `sprint8.spec.mjs:137`. All three with address in use |
| The serial part, at `b7304d1f` (it never ran in the gate) | 1 | 0 | 65 passed |
| `reads-zones.spec.mjs` alone, at `b7304d1f` | 5 | 0 | 5 passed each time |
| `reads-zones.spec.mjs` alone, at the base `e328abf4` | 3 | 0 | 5 passed each time |

- **Address in use (point 11): met in 3 of 3 whole runs, 4 failing tests in 3 different specs.** Each has the
  line `LUXEL-S070 (listen-failed) reason=address-in-use` before it, and then a node that never becomes healthy
  or a page that cannot be reached. It is the failure the first delivery diagnosed (the cluster-mode nodes listen
  inside the ephemeral port range with this port base) and the owner's answer 11 leaves outside this branch. It
  was more frequent tonight than in the first delivery (1 of 3 whole runs at its head): other sessions were running
  suites on the machine. The port scheme was not changed.
- **`reads-zones.spec.mjs:272`, seen once, not reproduced, cause NOT DIAGNOSED.** In the gate run the desk page
  mounted and its load's pending value (`total`, which the page's own follow-up read brings 1.2 s later) was
  still empty after 10 s; the page showed the "Reload the page" link. No address-in-use line precedes it. The
  same test passed in the two later whole runs, in 5 runs alone at the head and in 3 runs alone at the base: one
  failure in 11 runs of that test in cluster mode. The gate keeps no trace, so which request did not arrive is
  not known. What the code says: the spec, its helper and the cluster infrastructure are byte-identical to the
  base's; the spec's hosts bind no containment list, and on such a host Amendment 3 changes nothing a request
  goes through. The test passed in the plain e2e suite (section 5). The run started seconds after the mutation
  run ended (load average 15 over five minutes). It is carried as a risk, not as passed.
- As a count: no whole cluster-mode run was green in this session. The plain e2e suite passed 199 / 0 / 5. If
  the owner's "e2e" includes the cluster mode, that part is not green, for the two reasons above.

Evidence: `evidence/delivery2/e2e-cluster` (the gate run), `evidence/delivery2/diag-e2e-cluster` (the repeats, with
the traces of the failed runs).

## 6. Mutation (C-14)

- **One removal per control** (`tests/mutation/containment-controls.mjs --with-cluster`, at the tree committed as
  `f8b46e4e`): **33 of 33 killed, 0 survived, 0 not applied**. The 25 controls of the first delivery and eight of
  this amendment: the malformed row that makes a read unreadable, the target field that is not text, the table's
  constraint (three-node suite), the `stopped` mark, exit 5 with no node seen, the reserved name, and the start
  refusal `LUXEL-S067` (hosted, and with real tables missing). Evidence:
  `evidence/delivery2/final/containment-controls.log`.
- **The Stryker group `containment`** (every mutant of `packages/gateway/dist/src/containment.js`), a different
  measure:
  - At `f8b46e4e`: 681 of 698 killed (97.56 %), 17 survivors. Three were not equivalent, all in the storage
    question of A3.2: the memory list's answer, the message of the error, and the arguments the poll asks with.
    One test was added for them after the code (`containment-exact.test.mjs:386`, commit `b7304d1f`).
  - At `b7304d1f`: **684 of 698 killed (97.99 %), 14 survivors**, all equivalent, meaning no input tells them
    from the original: 12 are among the first delivery's 24 (a fallback text for a missing view or event that an
    earlier test already refused, 3; `undefined` passing a format as text, two levels that can never share a
    target, a fast path over an empty map, a lookup of a key no map holds, a memo's first value, an allocation,
    a parameter that is always true, a guard followed by a catch, a timer cleared, 9), and 2 are new with
    Amendment 3: the key of a `read-only` row with a view (such a row is
    malformed now and never reaches it), and "a row that is not an object" (a value that is not an object has no
    entry id that is text, so the next test refuses it with the same answer).
  - The first delivery's one survivor that was not equivalent (a target field that is neither text nor null,
    open point 9) is gone: A3.9 answered it and `containment-exact.test.mjs:67` pins it.
  - The first delivery's figure was 658 of 683 (96.34 %). Evidence: `evidence/delivery2/measure/mutation`
    (first run), `evidence/delivery2/after/mutation` (second run).

## 7. Hashes and sizes against the base `e328abf4` (C-13, the owner's stop condition), and measurements

**Nothing changed, so nothing stopped here.**

- `packages/runtime/dist/runtime-manifest.json` is **byte-identical** to the base's (`cmp`, after the final
  build): the ten modules have the same file names, hashes and sizes. core `915e99a189c8…` 23 977 B (8 445 B
  Brotli), collection `ba868f1abc19…` 756, forms `437ee48701ec…` 125, numeric `569225a84e86…` 190, canvas
  `e611511c77be…` 6 639, bridge `2e39880015d7…` 1 428, dynamic `165540b3247c…` 728, poll `377709c3d3f7…` 108,
  styles `240ee530331c…` 74, late `8fdbde6ae0c2…` 372 B Brotli. 10 of 10 equal
  (`evidence/delivery2/runtime-modules-compare.txt`). This amendment touches no file under `packages/runtime`
  or `packages/protocol`.
- The starter's heaviest DOM page, `contacts`: **9 201 B** (core + collection), 9 573 B with `late`, of a budget
  of 9 574 B. The same at the base and at the head. The lab's heaviest, `cobranza`: 9 391 B at both
  (`evidence/delivery2/measure/sizes.txt`).

Measurements (**exploratory: this is not the benchmark machine; none of this enters `docs/claims.md`**). Head
`f8b46e4e`; three luxel-host nodes and PostgreSQL 17 on the same machine. `uptime` before the three-node run:
`00:03:56 up 2 days, 23:39, load average: 3.31, 7.54, 6.58`; before the bench: `00:04:36 … 3.34, 6.99, 6.44`;
after it: `00:08:17 … 3.59, 5.59, 6.00`. The machine was busier than in the first delivery's run (0.6 to 1.0).

| Criterion | What | Measured |
|---|---|---|
| C-8 | From the command's exit to the first refusal on each of three nodes, poll 200 ms | 47, 46, 61 ms (contain); 107, 127, 126 ms (release) |
| C-8 | The same at the default poll, 5 000 ms | 4 500, 4 488, 4 488 ms; the release confirmed by every node after 4 875 ms |
| C-10 | From the first failed read to the first refused write, ceiling 1 000 ms, poll 200 ms | 1 068 ms; writes accepted again 29 ms after the store answered |
| C-11 (A3.9) | From a malformed row in the store to the first refused write on each node, ceiling 1 000 ms | 1 104, 1 312, 1 119 ms |
| C-20 | From the write to the last node's confirmation, poll 200 ms | 205 ms (the command took 315 ms in all) |
| C-20 (A3.4) | The command after one node stopped in order (two nodes seen, exit 0) | 347 ms |
| C-23 | From the expiry (the store's clock) to the last node's release, clocks one hour ahead and behind | 95 ms |
| C-9 | The check alone, per call (2 000 000 calls) | 5.8 ns with no entry, 11.8 ns with one, 17.6 ns with 256 |
| C-9 | A read event over loopback HTTP, 20 000 requests × 7 rounds, median | 0.3853 ms with no containment option; 0.3905 ms with an empty list; 0.3884 ms with one entry; 0.3913 ms with 256. The differences (3 to 6 µs) are smaller than the spread between rounds (0.342 to 0.416 ms): no cost is measurable this way |
| C-9 | The poll, per node, both lists, PostgreSQL | 3 statements per poll, 1 of them a write (the confirmation); 0.85 to 2.34 ms per poll with 0, 1 and 16 entries |

Every convergence figure is under one poll interval, which is what C-8 asks. Evidence:
`evidence/delivery2/measure` (`cluster-containment-measurements.json`, `containment-cost.json`).

## 8. The 24 criteria

"Pass" means the tests named passed in the final run of section 5 (`f8b46e4e`; `exact:386` in the run after it). Line numbers are the head's. Test files:
**crit** `tests/security/critical/containment.test.mjs`,
**exact** `tests/security/critical/containment-exact.test.mjs`,
**host** `tests/security/containment.test.mjs`, **050** `tests/security/containment-050.test.mjs`,
**3n** `tests/cluster/containment.test.mjs` (three nodes, PostgreSQL, real roles); the number is the test's line.

| Criterion | Status | Test |
|---|---|---|
| C-1 read-only refuses every declared write | Pass | crit:193, host:155, 050:215 |
| C-2 one event, and no other; the command refuses a reserved name (A3.8) | Pass | crit:216, host:247, host:451, 3n:530 |
| C-3 one view: state, events, page | Pass | crit:233, host:247, host:508, 050:285 |
| C-4 one user | **Out: level E, a later delivery (A1.8)** | — |
| C-5 a refused static form does not spend its token | Pass | crit:272 |
| C-6 a refused write claimed nothing | Pass | crit:339 |
| C-7 today's refusal byte for byte without a session or token | Pass | crit:371 |
| C-8 three nodes within one poll | Pass | 3n:312, 3n:627 |
| C-9 added cost | Measured, exploratory (section 7); an estimate until the benchmark machine runs it (A1.9) | `examples/bench/containment-cost.mjs` |
| C-10 a list that cannot be read: stale, the ceiling, lifted by the first good read | Pass | crit:529, host:306, 3n:422, 050:259 |
| C-11 unknown level and undeclared target; a malformed target cannot be saved; a malformed row keeps the list (A3.9) | Pass | crit:450, crit:600, exact:67, exact:214, host:451, 3n:540 |
| C-12 the audit row; the node's lines; the field `control` (A3.6) | Pass | crit:723, crit:759, exact:419, host:155, 3n:366 |
| C-13 every runtime module has the base's hash; the page of an app with no entry is the same | Pass | Section 7 (10 of 10 hashes, the starter's page); 050:215 (the document, byte for byte) |
| C-14 mutation: with any one check removed the suite fails | Pass: 33 of 33 controls killed | Section 6 |
| C-15 no entry and no stale list changes `/healthz`'s status or gives a 5xx | Pass | host:290, host:306, crit:529, 3n:422 |
| C-16 the same ceiling for the build revocation list; 0 refused in production | Pass | crit:652, host:306, host:426, 3n:422, `tests/conformance/start-up-codes.test.mjs` |
| C-17 a host whose role can write the list does not start (S066); missing tables: `LUXEL-S067` (A3.2) | Pass | host:358, host:385, exact:386, 3n:239, 3n:274, `tests/conformance/start-up-codes.test.mjs` |
| C-18 the host's grants: read the list, write only its confirmations | Pass | 3n:274 |
| C-19 the audit of `luxel revoke`; `--actor` required | Pass | host:451, 3n:366 |
| C-20 the command's count of nodes; exit 0, 4 and 5 (A3.7); the `stopped` mark (A3.4) | Pass | 3n:312, 3n:422, 3n:647, host:451, exact:180, exact:488 |
| C-21 the runtime at the base shows the fixed text for `CONTAINED` | Pass (Chromium only) | `packages/runtime/test/contained.test.ts` (unit), `tests/e2e/containment.spec.mjs` (DOM, Visual, Visual Pure) |
| C-22 containment goes by the declaration; the sign-in event contained (A3.1) | Pass | crit:272, crit:297, host:203, 3n:503 |
| C-23 an expiry is the store's | Pass | 3n:464 |
| C-24 `/healthz` carries `controls` and nothing else | Pass | host:290 |

22 pass with tests, 1 is measured only (C-9, by its own text an estimate), 1 is out (C-4, level E). Level D (no new
sessions) has no numbered criterion in the ADR; it is a later delivery too.


## 9. Documents in the same change

- `docs/adr/ADR-075-graded-containment.md`: Amendment 3 (A3.1 to A3.12, the contradictions, "Left by Amendment 3");
  criteria C-11 and C-22 rewritten, C-2, C-12, C-17 and C-20 extended. The count stays 24.
- `docs/security/incident-response.md`, `docs/guide/production.md`: read-only keeps nobody out and how to stop new
  sign-ins; `LUXEL-S067`; the exit codes 0 to 5; the field `control`; the reserved name; the constraints and what a
  malformed row does. `docs/guide/reference/start-up-codes.md`: the section of `LUXEL-S067`.
  `docs/guide/reference/api.md`: regenerated (`scripts/gen-guide-reference.mjs`). `docs/security/threat-model.md`:
  the two rows and the limit about sign-in.
- `CHANGELOG.md` ("Planned for `0.6.0`") and `docs/release/notes-0.6.0.md`: the same changes.
- `GAPS.md`: six rows removed (answers 1, 1, 2, 6, 7, 9), four added: a malformed row says only
  `list-unreadable`; the constraint judges the three known levels only; with a list in memory the command always
  ends 5; nothing enforces the site rule.
- Point 10's text in `GAPS.md`, `docs/release/notes-0.5.0.md` and `docs/adr/ADR-076-load-complete-mark.md`, and
  correction notes in `docs/sprints/adr-075-first-delivery-report.md`. `docs/adr/ADR-071`'s own status line
  ("proposed, 2026-12-25, not released") was left as it is: the answer was about ADR-075's acceptance.
- `tests/mutation/README.md`: the eight new controls. Its sentence about the Stryker group now carries this
  session's figures (section 6).
- The site (`site/`) is not regenerated: the documents above are ahead of it until 0.6.0 is published (A3.12).

## 10. Isolation on this machine

- Everything in this session's own working directory (the clone `src`; the worktree `base` at `e328abf4`, only read and
  measured). The integration checkout was not written.
- My own PostgreSQL 17 container, `incident-impl-pg`, on `127.0.0.1:55575`, started for this session with a new
  password (the earlier session's `.pg-env` was overwritten) and **removed at the end**. My own e2e port base,
  `LUXEL_E2E_PORT_BASE=25800`. Every suite, the mutation runs, the bench and the builds of the final run went
  under the machine's shared suite lock.
- Not under the lock: one `npx tsc -b` (about a second, to regenerate `api.md`), `scripts/gen-guide-reference.mjs`,
  and three runs of `scripts/types-compat.mjs` (the type checker over two package trees; no port, no database, no
  browser) to update the allowlist and to make the list of section 3. The gate's `types-compat` suite itself ran
  under the lock.
- Also not under the lock: single in-process test files while developing (no port, no database, no browser).
- The lock is shared with other sessions, which ran their own suites through the night; my runs waited for
  them. To shorten that, I stopped my own queued script of e2e repeats (it was waiting, not running) and ran
  the rest of it in one hold of the lock.
- One helper of mine wrote two logs under `src/evidence` by mistake (a relative path); the directory was removed
  and is in no commit. A temporary copy of the three-node suite was used for the red run and deleted. The
  suites' `test-results` directories were removed; the tracked `tests/*/.results` files the suites rewrite were
  restored with `git checkout`.
- The cluster suites start and remove their own `luxel-caddy-*` containers. No process that was not mine was
  stopped.
- The commits are authored with the identity the repository's history uses and end with the `Co-Authored-By`
  line. No `tests/*/.results` file is in a commit.

## 11. Decisions I took that the owner did not state (each is in the amendment's table "Left by Amendment 3")

| Point | What was done |
|---|---|
| The exit number for "written, not confirmed" | 5, the next free one |
| `luxel contain --list` with no node seen | Also 5: nothing confirms what is listed |
| The start code | `LUXEL-S067 (containment-tables-missing-run-luxel-contain-init)`; the name carries the command because a failed start prints the code and its name only |
| A log reason for a malformed row | None added: the node says `list-unreadable` |
| A reserved name written through a list's `contain()` and not through the command | Not changed: the lists accept it and a node applies it, as the first delivery tested |
| An unknown level in the table | The constraint lets it through (a newer command may write a level this version does not know; rule 9 still counts and skips it) |
| A mechanism for "published versions only" | None; the rule is written |

## 12. Pending, NOT TESTED, NOT MEASURED

Pending (the owner's):

- The review of the six `"yes"` entries (section 3) and of the table of section 11.
- Point 11 (the port scheme of the cluster-mode e2e nodes), outside this branch.
- Level E (one user, C-4) and level D (no new sessions), each a later delivery.
- The release: the packages carry the base's version; nothing was published; the site waits for it (A3.12).
- A database created by the first delivery's `luxel contain --init` has no constraints until `--init` is run
  again by the operator: the guide says so; no migration runs by itself.

NOT TESTED:

- The gate's `a11y` suite (it runs `site:build`, which would rewrite the reverted site files), `browsers`,
  `e2e-firefox`, `e2e-webkit`, `tamper` and `create-luxel`: not run in this session. The first delivery ran them
  at `f99a589e`; Amendment 3 changes the gateway, the PostgreSQL list and the command, not the browser.
- `--init` run again on a table that still holds a malformed row. By PostgreSQL's rules the `ADD CONSTRAINT`
  is refused while such a row exists; that was not run. The three-node test covers the path where the row was
  removed first and `--init` then restores the constraint.
- The constraints on a PostgreSQL other than 17.
- **e2e in cluster mode did not pass** (section 5): address in use in every whole run, and one failure of
  `reads-zones.spec.mjs:272` that is not diagnosed.
- What the first delivery's report lists as not tested (Firefox and WebKit under containment, the fronts specs, a
  rolling upgrade with real 0.5.0 nodes, more than three nodes) is unchanged.

NOT MEASURED:

- Anything on the benchmark machine: every figure of section 7 is exploratory.
- The cost of the `initialized` question at start (one catalogue query, once per start).

## 13. Risks

- **Answer 9 trades one failure for another.** A malformed row that reaches the store (a table without the
  constraints, or one whose owner dropped them) stops writes on every node past the ceiling,
  and a node that starts meanwhile does not start. Before, such a row was skipped. The constraints are the
  defence, and they exist only where `luxel contain --init` was run with this version.
- **Read-only keeps nobody out.** An operator who reads "read-only" as "nobody new gets in" is wrong for every
  app that declares its sign-in a read (the template does). The runbook says it next to the command; the command
  itself does not.
- **Exit 5 is new for scripts.** A script that treated every non-zero exit of `luxel contain` as "not written"
  will read 5 as a failure although the entry is written; 4 already had that meaning.
- **The site is behind the documents** on purpose, until the version is published, and nothing checks it.
- The three-node suite depends on timing (poll 200 ms, ceiling 1 000 ms): on a loaded machine it has less margin.
- `reads-zones.spec.mjs:272` failed once in cluster mode with no cause established (section 5). Nothing ties it
  to this change, and nothing rules out a real fault in the load's follow-up read behind three nodes.
