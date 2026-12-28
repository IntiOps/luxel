# Session report — ADR-075, graded containment: the first delivery on the 0.5.0 integration base

- Date: 2026-12-25. Branch: the first delivery's own branch, created from the 0.5.0 integration tree
  `e328abf42fff3a1a715f2af795b06aff697346e4`. Head: see `git log` (this report is in the last commit; the suites
  below name the commit they ran on).
- Scope (the owner's task, ADR-075 with Amendments 1 and 2): `read-only`, one event off, one view off. One user's
  writes off (level E) and no new sessions (level D) are not in this delivery.
- Nothing was pushed, published or exported. No pull request. `README.md` and `docs/claims.md` are untouched.
- The design session's report is `adr-075-graded-containment-report.md`; this one is the implementation's.

## 1. The check before starting

| Asked | Found |
|---|---|
| The 0.5.0 integration branch exists, with the reads branch and the zones branch merged and measured | The integration tree at `e328abf4` = the 0.5.0 development tree (`8c0a34cc`) + reads (`192fc389`) + zones (`c85a779d`). Its gate result (kept outside the repository; its first line is `GATE: GREEN`) is 17 of 17 suites at that commit |
| Types compatibility repeated against published 0.4.0 | 5/5; 900 exports, 4 breaks, each in the allowlist with `"yes"` and an `approvedBy`; the gate was shown to catch the 0.4.0 regression (exit 1) |
| The list of breaking exports | gateway `. buildApp`, server `. LoadValues`, server `./screen Complete`, `./screen ScreenBuilder` |
| e2e, sessions, the whole conformance suite | 193/0/5 skipped, 69/0/0, 248/0/0 |
| The host test that gave ECONNRESET | 30 of 30 isolated runs passed on the integration branch (at `9ee9e769`, one commit that changes a test's text before `e328abf4`); the security suite at `e328abf4` is green, 1 539/0/16 skipped |

Nothing was missing, so the work started. One thing the owner should know about that base: its hand-off note says
the reads rule (the ADR-071 amendment) is "not accepted by the owner yet; the integration branch is for
measurement". This delivery is tested with that rule in place (section 3, last row).
**Corrected on 2026-12-25 (ADR-075 Amendment 3, A3.10): the owner has accepted the reads rule of the base. The
hand-off note was out of date; nothing in this delivery depends on the answer.**

## 2. The base of work and the citations

- The branch starts at `e328abf4`. The three ADR commits and the earlier session's seven
  implementation commits were brought onto it by cherry-pick, with no conflict (`CHANGELOG.md`, `GAPS.md`,
  `threat-model.md`, `allowlist.json` and `host.ts` merged automatically). As the hand-off asked, nothing in them
  counted as passed until it ran here.
- Every `file:line` citation of ADR-075 was verified again at `e328abf4` by comparing the cited text at both
  commits. The table is in the ADR ("Implementation record: the base changed"). In short: `host.ts` moved nine
  lines down everywhere; `context.ts`, `read-check.ts`, `GAPS.md` and `CHANGELOG.md` moved as listed there; one
  citation's text changed (`GAPS.md:37`, now line 52: ADR-074 is a proposal file and ADR-076 exists);
  `gateway.ts` did not change between the two commits.
- **No difference affects the design.** What 0.5.0 added (a load in parts and its automatic read, a poll, the
  reads rule) enters a handler only through the checks decisions 11 to 13 already place.

## 3. Criteria: what is in and what is out

Of the 24 criteria, **C-4 is out** (one user, level E; A1.8). Level D has no numbered criteria yet (they are
frozen with its own review). The other 23 are in:

| Criteria | Where they are tested |
|---|---|
| C-1, C-2, C-3, C-5, C-6, C-7, C-11, C-22, decisions 13 and 14 (a part, a write in flight), rules 8 and 9 | `tests/security/critical/containment.test.mjs` (17), `tests/security/critical/containment-exact.test.mjs` (16) |
| C-2, C-3 (pages), C-12 (log sweep), C-17 (memory role), C-19 (`--actor`), C-24 (`/healthz`) | `tests/security/containment.test.mjs` (8, a hosted app) |
| C-8, C-10, C-15, C-16, C-17, C-18, C-19, C-20, C-23, rule 10 (the command with the host's role) | `tests/cluster/containment.test.mjs` (7: three nodes, PostgreSQL, real roles) |
| C-9 | `examples/bench/containment-cost.mjs` |
| C-13 | hashes and sizes, section 7 |
| C-14 | `tests/mutation/containment-controls.mjs`, and the Stryker group `containment`, section 6 |
| C-16, C-17 (start codes) | `tests/conformance/start-up-codes.test.mjs` |
| C-21 | `packages/runtime/test/contained.test.ts` (5) and `tests/e2e/containment.spec.mjs` (DOM, Visual, Visual Pure) |
| With what 0.5.0 added | `tests/security/containment-050.test.mjs` (6), `tests/e2e/containment-050.spec.mjs` (3), `packages/runtime/test/contained-reads.test.ts` (4) |

## 4. Tests first

- The acceptance tests were copied into a build of the base `e328abf4` and run there before being trusted:
  critical 1 of 17 passed (C-7, which by design holds without the feature); hosted 0 of 8 (the list's export is
  missing); the 0.5.0 hosted suite 0 of 6; three-node suite 0 of 7 (no `contain` command, bindings refused); e2e
  2 failed and 4 did not run. Evidence: `evidence/red-base/`.
- The tests this session added (with what 0.5.0 added, the rule-10 block, the exact values) were written before
  any change to the code they test; none needed a change to `packages/`: they passed on the implementation as it
  was. That they are not empty is shown by mutation: each of the six `0.5.0: …` controls is killed by
  `containment-050.test.mjs` alone, and `containment-exact.test.mjs` took the mutation score of the list's module
  from 76.87 % to 96.34 % (section 6). `contained-reads.test.ts` is a characterisation of the unchanged runtime and
  passes at the base too, by design.

## 5. What was implemented (step 2 of the task), and where

| Part | Where |
|---|---|
| Tables `luxel_containment`, `luxel_containment_log` (audit), `luxel_containment_ack` (confirmations) and the sequence `luxel_containment_change`, created with the operator's role by `luxel contain --init`, which prints the host's grants | `packages/postgres/src/index.ts` (`createPgContainmentList`), `packages/cli/src/containment.ts` |
| The list's contract, the memory list, the snapshot a request asks, the poll shared with the build revocation list | `packages/gateway/src/containment.ts` |
| The check in the gateway: state of a static view, of a public view (before a visitor session), of a view (before its load), an event (before the adapter), a static form (before its single-use claim), each part of an answer in parts | `packages/gateway/src/gateway.ts` |
| The host: the poll, the page of a contained view, `/healthz` `controls`, the start line, the role check | `packages/gateway/src/host.ts` |
| The stale ceiling `LUXEL_CONTROL_STALE_MAX_MS` (default 300 000; at least twice the poll; 0 refused in production), for the build revocation list too | `containment.ts`, `host.ts`, `start-codes.ts` |
| Per-node confirmations and what the command reports (`applied`, `pending`, `missing`; exit 0, 3, 4) | `containment.ts`, `packages/postgres`, `packages/cli/src/containment.ts` |
| `luxel contain read-only \| event <view> <event> \| view <view>`, `--list`, `--init`, `luxel release <id> \| --all`; `--actor` required; `luxel revoke --actor` (records `unset` without it) | `packages/cli/src/cli.ts`, `containment.ts`, `provenance.ts` |
| `CONTAINED` in `packages/protocol/src/error-codes.ts` (not `codes.ts`), recovery `retry`; its allowlist entry; the two suites that assert the exact list of codes | `error-codes.ts`, `messages.ts`, `tests/types-compat/allowlist.json`, `tests/security/critical/protocol.test.mjs`, `docs/spec/vsa-0.9.md` |
| Start codes `LUXEL-S066 (containment-writable)` and the ceiling's; log events `luxel.containment`, `luxel.control.list` with their reasons and fields in the closed list; the audit | `start-codes.ts`, `log.ts`, `packages/postgres` |

What this session changed on top of the earlier commits (commits `1cb16039` to the head). It changed **no
source file under `packages/` or `examples/`**: the implementation is the earlier commits', read, run and tested
here; what follows is tests, documents and generated files.

- Fixed after the first gate run on the new base: the generated API reference and the site's views (eight new
  gateway exports were not named in the guide: conformance failed 246/2); a second `## ` heading in
  `CHANGELOG.md` that the release-metadata test forbids; the C-21 e2e spec, which read the refusal as
  `body.code` when the wire form is `{"e","m","r"}` (it failed in the DOM renderer).
- **One existing test was adapted, on purpose:** `tests/security/provenance-levels.test.mjs` asserted the exact
  `/healthz` body `{ status, provenance }`. ADR-075 A1.9 adds `controls`, so its 13 cases failed (security:
  1 551 passed, 13 failed, at `5c214440`). The expectation is now `{ status: 'ok', provenance, controls: 'ok' }`.
  Nothing else in that file changed. No test was skipped or disabled.
- New tests: the three files of section 3's last row, the rule-10 block in the three-node suite (`luxel contain`
  with the host's role exits 1 and writes nothing, also after the test grants that role INSERT on the list's
  table: `permission denied`, both tables unchanged), six `0.5.0`
  controls in `containment-controls.mjs`, and `containment-exact.test.mjs`.
- Documents, section 9.

## 6. Suites run (real results)

Machine: the shared machine of this hand-off (96 CPUs, Linux under WSL2), which the hand-off says is not the
benchmark machine; Node v26.13.1, as root. Every suite under
the machine's shared suite lock (`flock`), one at a time, through `node scripts/gate.mjs --only <suite>`.

### The final run, at `f99a589e` (2026-12-25 17:16 to 18:06; load average before each suite 0.1 to 2.1)

| Suite | Result | passed / failed / skipped | At the base `e328abf4` (its gate) |
|---|---|---|---|
| build | PASS | — | PASS |
| lint | PASS | 73 warnings, 15 infos, 0 errors; lint-rules 7, no problems | the same counts |
| unit | PASS | 671 / 0 / 1 | 662 / 0 / 1 |
| conformance | PASS | 248 / 0 / 0 | 248 / 0 / 0 |
| types-compat | PASS | 5 / 0 / 0 | 5 / 0 / 0 |
| security (with `incident.test.mjs` and `provenance*.test.mjs`) | PASS | 1 570 / 0 / 16 | 1 539 / 0 / 16 |
| sessions | PASS | 69 / 0 / 0 | 69 / 0 / 0 |
| consistency | PASS | 4 / 0 / 0 | 4 / 0 / 0 |
| cluster | PASS | 21 / 0 / 0 | 14 / 0 / 0 |
| e2e | PASS | 199 / 0 / 5 | 193 / 0 / 5 |
| e2e-cluster | **FAIL** | 122 / 2 / 5, 10 did not run; the serial part did not run | 193 / 0 / 5 |
| a11y | PASS | 68 / 0 / 0 | 68 / 0 / 0 |

The 16 skips of security, the 1 of unit and the 5 of e2e are the base's (stages S1-B/S1-C deferred; root cannot
test a read-only directory; the fronts specs are opt-in).

### The five other suites of the gate, at `f99a589e` (18:56 to 19:03; load average 0.6 to 2.5)

| Suite | Result | passed / failed / skipped | At the base |
|---|---|---|---|
| create-luxel | PASS | (exit status) | PASS |
| tamper | PASS | 43 / 0 / 0 | 43 / 0 / 0 |
| browsers | PASS | 13 / 0 / 2 | 13 / 0 / 2 |
| e2e-firefox | PASS | 26 / 0 / 0 | 26 / 0 / 0 |
| e2e-webkit | PASS | 21 / 0 / 5 | 21 / 0 / 5 |

So 16 of the gate's 17 suites pass at `f99a589e`, and e2e-cluster does not (below).

### After the last change to tests, at `f5fb3600` (the exact-values tests; no file under `packages/` differs from `f99a589e`)

| Suite | Result | passed / failed / skipped |
|---|---|---|
| lint | PASS | 708 files; 73 warnings, 15 infos, 0 errors; lint-rules 7, no problems |
| conformance | PASS | 248 / 0 / 0 |
| security | PASS | 1 586 / 0 / 16 (the 1 570 of `f99a589e` and the 16 new tests) |

19:03 to 19:23, load average 0.5 to 3.4. The commit that holds this report changes this file only; lint and
conformance were run once more on it, and that result is in this session's result file, outside the repository, since it
cannot be written here.

### The first run on the new base, at `5c214440` (the earlier commits as they came, before any fix of this session)

build PASS; lint PASS; unit 667 / 0 / 1; **conformance 246 / 2** (the API reference, the changelog heading);
types-compat 5 / 0 / 0; **security 1 551 / 13** (the `/healthz` body, one cause); sessions 69 / 0 / 0;
consistency 4 / 0 / 0; cluster 21 / 0 / 0; **e2e 128 passed, 1 failed** (the C-21 spec; the run stops at the
first part); **e2e-cluster 123 passed, 2 failed**. Each failure and what was done about it is in section 5 and
below. Evidence: `evidence/run1-5c214440/`.

### e2e in cluster mode: two failures, counted and diagnosed, not retried until green

`npm run test:e2e:cluster` is the e2e suite with every luxel-host replaced by three nodes behind Caddy. Its first
part (four workers) failed in the final run, so its second part (the serial specs) never started. The two
failures, with every run counted:

| What was run (port base 25800) | Runs | Failed runs |
|---|---|---|
| The whole first part, at `f99a589e` (the gate, then two more with a socket sampler and traces) | 3 | 1 (the gate: the two failures below) |
| The whole first part, at `5c214440` (the first gate run here) | 1 | 1 (`sprint8`, address in use; and C-21, a mistake in the spec, fixed) |
| The whole first part, at the base `e328abf4`, with none of this change | 2 | 1 (`reads-cancel.spec.mjs:130`, address in use) |
| `sprint8.spec.mjs` alone, at `5c214440` | 5 | 0 |
| `phase0-apps.spec.mjs` alone, at `f99a589e` | 5 | 0 |
| The serial part, at `f99a589e` | 1 | 0 (65 passed) |

Summed for the head: the first part passed whole twice (134 passed, 5 skipped each time) and the serial part once
(65 passed), which is the 199 / 0 / 5 of the plain e2e suite. That is a count of runs, not a green gate: the gate
run failed.

**Failure 1, `sprint8.spec.mjs:137` "slower did not start" (`LUXEL-S070 (listen-failed) reason=address-in-use`):
diagnosed, and not caused by this change.**

- In cluster mode the three nodes of a spec listen on `listen + 10000 + i × 1000`
  (`tests/cluster/infra.mjs`). With the port base given to this session, 25800, that is 35 901 to 38 599: inside
  this machine's ephemeral range (`ip_local_port_range` 32768 to 60999), from which the kernel gives a source
  port to every outgoing connection. With the default base, 9800, the nodes are at 19 901 to 22 599, below it.
- The sampler (every 100 ms, the sockets whose local port is in the nodes' range) saw, in one passing run, 232
  different ports of that range held by an established outgoing connection: the suite's own PostgreSQL clients,
  docker-proxy for the Caddy containers, headless Chrome, and processes that are not the suite's. 247 of the 255
  ports seen were even, as the kernel prefers for `connect`; `sprint8` starts fifteen nodes, nine on even ports.
- Caught in the act on the base (`evidence/diag-e2e-cluster/base-parallel-1.*`): the third node of
  `reads-cancel.spec.mjs` asked for port 37976 at 18:49:21 while a docker-proxy connection
  from the container bridge's gateway address (port 37976) to the node's container (port 25951) was in TIME-WAIT on it (18:49:09 to 18:49:58). The other two nodes
  listen from 18:49:21; 37976 never does; the host prints `address-in-use` and the spec fails. A node listens on
  every address, so any local socket on that port that did not ask to share it refuses the bind.
- So the failure belongs to the port scheme and the port base, and it moves from spec to spec. Why it was
  `sprint8`'s `slower` host in both gate runs here is not explained beyond that spec holding the most node ports;
  the socket that held its port was not captured (both sampled runs at the head passed).
- Not changed: `tests/cluster/infra.mjs` and the port helper are the base's, and another port base is not mine to
  take on this machine. Open point 11.

**Failure 2, `phase0-apps.spec.mjs:128` (H-RUNTIME-SHARING): seen once, not reproduced, cause not established.**

- What the failing run shows: on `/visual/secure-transfer` the context ended in phase `failed` with the
  runtime's default text ("Unexpected error."), which the runtime shows only when the failure comes before the
  manifest is attached: the browser's fetch of the manifest or of the state did not succeed. The DOM variant of
  the same test had passed seconds before on the same three nodes. No `address-in-use` line precedes it.
- It passed in the gate's first run (`5c214440`), in both later whole runs at the head, five times alone, in
  both whole runs at the base, and in the plain e2e suite. One failure in eleven runs of that test in cluster
  mode today (nine on trees with this change, two at the base).
- What it is not, as far as the code says: the hosts of that spec have no containment list (the lab exports one
  only with `LUXEL_LAB_CONTAINMENT=1`, which only the C-21 spec sets, for a host with its own schema that is not
  clustered), and a state fetch is not a write, so the ceiling cannot refuse it.
- The failing run kept no trace (the gate does not), so which request failed is **NOT DIAGNOSED**. The later
  runs kept traces on failure and had none to keep. It is listed in section 12 as a risk carried, not as passed.

### Mutation (C-14)

- **One mutation per control** (`node tests/mutation/containment-controls.mjs --with-cluster`, at `f99a589e`):
  25 controls, 25 killed, 0 survivors, 0 not applied. Nineteen are the controls of the list, the gateway and the
  host; six are the same checks seen through what 0.5.0 added, each killed by `containment-050.test.mjs` alone.
- **Every mutant of `containment.ts`** (Stryker 10.1.1, group `containment`, 683 mutants):
  - with the kill set as it was (critical + hosted), at `f99a589e`: 525 killed, **158 survivors, 76.87 %**. The
    repository's own bar for a critical module is 85 % (`docs/criteria-phase2c.md`, H-MUTATION): below it. The
    survivors were in validation, messages, the memory list's clock and how often a log line repeats; none was
    one of the 25 controls above.
  - `tests/security/critical/containment-exact.test.mjs` was written from the list of survivors (no change to
    `packages/`), 16 tests. With it in the kill set: 654 killed, 29 survivors (95.75 %); three more assertions,
    then the last run, on the tree committed as `f5fb3600`: **658 killed, 25 survivors, 96.34 %**.
  - The 25 survivors, one by one (`evidence/final-mutation3/mutation/summary.json`): 24 are equivalent, meaning
    no input tells them from the original (a fallback for a missing view or event that the test before it
    already refused, 5; an event entry's first three tests, which its fourth, "the build declares it", implies
    for any declared name, 8; `undefined` passing a format as text, a fast path over an empty map, a lookup of a
    key no map holds, a row that is not an object, a level that is not text, two levels that can never share a
    target, 6; a memo's first value, an allocation, a parameter that is always true, a guard followed by a
    catch, a timer cleared, 5). **One is not equivalent** and is left alive on purpose: open point 9.
  - Evidence: `evidence/final/mutation/` (first run), `evidence/final-mutation2/`, `evidence/final-mutation3/`.

## 7. Hashes and sizes against the base `e328abf4` (C-13, the owner's stop condition)

- `packages/runtime/dist/runtime-manifest.json` at `f99a589e` is **byte-identical** to the base's: the ten
  modules have the same file names, hashes and sizes (core `luxel-core.915e99a189c8.js` 23 977 B, 8 445 B Brotli;
  collection 756, forms 125, numeric 190, canvas 6 639, bridge 1 428, dynamic 728, poll 108, styles 74, late
  372 B Brotli). The commits after `f99a589e` change tests and documents only.
- The starter's heaviest DOM page, `contacts`: 9 201 B (core + collection), 9 573 B with `late`, of a budget of
  9 574 B. The same at the base and at the head. The lab's heaviest, `cobranza`: 9 391 B at both.
- **Zero bytes added to the browser.** Nothing changed, so nothing stopped here.

## 8. Measurements (exploratory: this is not the benchmark machine; none of this enters `docs/claims.md`)

`uptime` before: `18:09:20 up 2 days, 17:45, load average: 0.57, 0.75, 0.99`; after: `18:12:52 … 1.04, 0.89,
1.00`. Head `f99a589e`. Three luxel-host nodes and PostgreSQL 17 on the same machine.

| Criterion | What | Measured |
|---|---|---|
| C-8 | From the command's exit to the first refusal on each of three nodes, poll 200 ms | 95, 28, 126 ms (contain); 102, 26, 130 ms (release) |
| C-8 | The same at the default poll, 5 000 ms | 4 513, 4 524, 4 501 ms; the release confirmed by every node after 4 858 ms |
| C-10 | From the first failed read to the first refused write, ceiling 1 000 ms, poll 200 ms | 1 215 ms; writes accepted again 67 ms after the store answered |
| C-20 | From the write to the last node's confirmation, poll 200 ms | 204 ms (the command took 405 ms in all) |
| C-23 | From the expiry (the store's clock) to the last node's release, clocks one hour ahead and behind | 203 ms |
| C-9 | The check alone, per call (2 000 000 calls) | 5.3 ns with no entry, 9.5 ns with one, 13.5 ns with 256 |
| C-9 | A read event over loopback HTTP, 20 000 requests × 7 rounds, median | 0.3148 ms with no containment option; 0.3135 ms with an empty list; 0.3135 ms with one entry; 0.3143 ms with 256. The differences (−1.3 to −0.6 µs) are smaller than the spread between rounds (0.308 to 0.364 ms): no cost is measurable this way |
| C-9 | The poll, per node, both lists, PostgreSQL | 3 statements per poll, 1 of them a write (the confirmation); 0.75 to 2.07 ms per poll with 0, 1 and 16 entries |

Every convergence figure is under one poll interval, which is what C-8 asks; the figures themselves are
exploratory.

## 9. Documents in the same change

`docs/security/incident-response.md` (a new row and the step-by-step procedure), `docs/security/threat-model.md`,
`docs/guide/production.md`, `docs/guide/reference/start-up-codes.md`, `docs/guide/reference/api.md` (generated),
`docs/spec/vsa-0.9.md`, `GAPS.md` (the known limits), `CHANGELOG.md`, `docs/release/notes-0.6.0.md`,
`tests/mutation/README.md`, the ADR's implementation record, the site's views (generated from the documents, as
at the base). The release notes say exactly what changes (the header, code, body and status of a refusal, the
`/healthz` field, the start codes, the defaults), warn that build revocation now refuses writes past the ceiling,
and that `--actor` will be required by `luxel revoke`.

The laboratory: `examples/shared/server/vsa/bindings.mjs` exports a containment list only when
`LUXEL_LAB_CONTAINMENT=1` (unset: the lab is what it was, for every implementation), and
`examples/bench/containment-cost.mjs` is a Luxel-only bench. Both are recorded in the ADR, as the project's
rules ask for a change under `examples/shared` or `examples/bench`.

## 10. Isolation on this machine

- Everything in this session's own working directory (the clone `src`, two worktrees of it: `base` at `e328abf4` for the
  red check and the baselines, `gate1` at `5c214440` for the first run). The integration checkout was only read.
- My own PostgreSQL 17 container, `incident-impl-pg`, on `127.0.0.1:55575`, removed at the end. My own e2e port
  base, `LUXEL_E2E_PORT_BASE=25800`. Every suite, bench and mutation run under the shared lock.
- Not under the lock: single in-process test files (no port, no database, no browser) while developing.
- The suites write under `/tmp` as they do by default (their own temporary directories and Caddy files); the
  cluster suites start their own `luxel-caddy-*` containers and remove them.
- Only processes this session started were stopped (one of my own runs, to add a test before the final run).
- One slip of mine, with no effect on a result: the clean-up line of my diagnosis script restored the tracked
  files under `tests/` and with them two uncommitted edits (the mutation group's kill set and its README), after
  the mutation run that used them. They were written again before the commit; nothing committed was touched.
- The commits are authored with the identity the repository's history uses (the machine has no git identity
  configured); each ends with the `Co-Authored-By` line. No `tests/*/.results` file is in a commit.

## 11. Open points for the owner (none decided here)

**All twelve were answered by the owner on 2026-12-25: ADR-075, Amendment 3. What each became is in
`adr-075-amendment-3-report.md`.**

Carried from the earlier session:

1. **A sign-in declared as a read is not refused by `read-only`.** The starter template and the classic fixture
   declare `session.login` as `publicEvent({ effect: 'read' })`; the host goes by the declaration. ADR-075
   decision 3 and A1.1 assume a sign-in is a write. Leave it and correct the ADR's text, or have the template
   declare it a write. (`GAPS.md`, tested both ways in the critical suite.)
2. **A host whose containment tables do not exist fails with `LUXEL-S099 (start-failed)`**, not a code of its own.
3. **The host's role still creates, owns and can alter the build revocation table** (A2.5 leaves it for after
   0.6.0).
4. **A node killed without an orderly stop reads as `pending` for up to a minute**, so the command exits 4. The
   earlier session added one thing the amendments do not name: an orderly stop marks the node's confirmation
   `stopped` so it stops counting at once. It is small and tested; it is yours to keep or remove.
5. **Allowlist entries whose `approvedBy` waits for you**: six entries say `"yes"` with "waits for the owner's
   review"; twenty cite the instruction of this task.

Found in this session:

6. **The log key `level` collides.** Decision 18 names a field `level` (the entry's level) on `luxel.containment`
   lines; the JSON logger writes its severity under the same key and the field wins, so those lines read
   `"level":"read-only"` (or `event`, `view`) where every other line reads `warn`. An existing hosted test asserts
   the literal behaviour. A tool that filters by severity misses these lines. Rename the field, or drop it from
   the line (the entry id is there). Recorded in `GAPS.md` and the release notes; not changed.
7. **`luxel contain` exits 0 when it saw no node at all** after the whole `--wait`: "every node seen applied it"
   is true of zero nodes. `--nodes N` turns that into exit 4. Should zero nodes seen be its own exit?
8. **An operator can contain the reserved read `luxel.load` by name** (an `event` entry). The page then loads its
   pending values only through `?whole`. Tested as it behaves; allowed on purpose or refused by the command?
9. **A target field that is neither text nor null is read as absent**: a row `{ level: 'view', view: 'acct',
   event: 0 }` is applied as a view entry and a `read-only` row with `view: 5` as read-only. The PostgreSQL list
   cannot return such a row (its columns are text); a hand-written list could. Rule 9 does not say whether that
   is "malformed". Left as it is and not pinned by a test (its `event` half is the one mutation survivor that
   is not equivalent).
10. **The reads rule on the base is not accepted yet** (section 1). If it is withdrawn, one e2e test and two unit
    tests of this delivery describe behaviour that no longer exists. **Corrected (A3.10): it is accepted; this
    point is closed.**
11. **The e2e port scheme in cluster mode** (section 6): the nodes listen on `listen + 10000 + i × 1000`. With
    the default port base (9800) that is below the kernel's ephemeral range; with the bases handed out on this
    machine (24800 for the integration gate, 25800 here) every node port is inside it, and a run fails now and
    then with `address-in-use`, at the base too (1 of 2 runs today). It is the base's, not this change's.
12. **The site's views were regenerated** from the documents (15 files), as they are in step with them at the
    base. If the site should show only published versions, that is a rule to write down; the generator has none.

## 12. Pending, NOT TESTED, NOT MEASURED

Pending (the owner's):

- The twelve open points of section 11.
- Level E (one user, C-4) and level D (no new sessions), each a later delivery; level D with its own review.
- The release itself: the packages still carry the base's version (0.4.1); `CHANGELOG.md` holds this change under
  "Planned for `0.6.0`", and `docs/release/notes-0.6.0.md` is written. Nothing was published.
- `--actor` required by `luxel revoke`: the notes announce it for a later release; in this change a revocation
  without it still works, warns and records `unset`.

NOT TESTED:

- **e2e in cluster mode as a gate suite did not pass**: the gate run failed (section 6). The address-in-use
  failure is diagnosed and is the base's; the `phase0-apps` failure was seen once and is not diagnosed.
- What a person sees under containment in Firefox and WebKit: `tests/e2e/containment.spec.mjs` and
  `containment-050.spec.mjs` run in Chromium only (the engines suites run the specs written for three engines,
  and these two are not among them).
- The fronts specs (`LUXEL_E2E_FRONTS=1`: Caddy and nginx with TLS in front of a host), as at the base: opt-in,
  not run. So containment behind nginx (a refusal line ending an answer in parts through a buffering front) is
  not tested.
- A rolling upgrade with real 0.5.0 nodes beside 0.6.0 nodes (the limit is written down from the code, not run).
- More than three nodes; nodes on different machines; a PostgreSQL that is slow for every node rather than
  unreachable for one (the three-node suite cuts one node off; a read that never answers is tested in process).

NOT MEASURED:

- Anything on the benchmark machine: every figure of section 8 is exploratory.
- The cost of the check under concurrent load (C-9's request figure is one request at a time) and the host's
  memory with 256 entries.
- The convergence time with a poll interval other than 200 ms and 5 000 ms.

## 13. Risks

- A long store outage stops writes on every node at once, sign-ins declared as writes included (A2.1 chose this;
  the ceiling is the knob). An operator who sets a short ceiling turns a database blip into a write stop.
- The build revocation list changes behaviour for everyone who upgrades, with or without containment: past the
  ceiling a node that cannot read it refuses writes. The release notes say so first.
- The containment list is only as protected as the operator's credential: who holds it can stop every write.
  The host's role is checked at start; the operator's is not, and `--actor` is a self-declared label.
- A static page served from a shared cache, and data reached without luxel-host, are not contained (`GAPS.md`).
- Older nodes (before 0.6.0) ignore the list: during a rolling upgrade containment holds only on the new ones;
  the command's count of nodes is how an operator sees it.
- Mutation shows the tests of the module; it says nothing about the three-node suite's dependence on timing
  (poll 200 ms, ceiling 1 000 ms): on a loaded machine those tests have less margin than on this one.
