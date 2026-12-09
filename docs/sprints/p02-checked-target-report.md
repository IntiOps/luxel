# P0.2 checked target implementation report

2026-12-08 · codex/beta1-p02a · base d9ee11c6

Factory adapters refuse a scoped key that no longer matches the selection with HTTP 409
STALE_VIEW, recovery none, and “This page is out of date. Reload the page.” The selection
comparison precedes version checking, and the factory rechecks before commit. Applications
must use the checked key for their mutations and share the selection lock across writers.

## Design and review 1

| Design or review point | Change and verification |
| --- | --- |
| §1a, D1(b), both authoring styles | Build and check enforce the declaration in session-backed views, including public views. Confined screen evaluation exports the resource kind as data. The server bundle registers the callable resolver. Legacy view files use the compiled collection binding and policy.refs.param. The generated JSON carries subject and target metadata. Startup requires a callable resolver for each declared kind. T5 covers both authoring styles, compiled-contract validation, and a missing startup resolver. [Build](../../packages/compiler/src/build.ts#L531) · [Confined evaluation](../../packages/compiler/src/screen-eval.ts#L108) · [Screen server bundle](../../packages/server/src/screen-adapter.ts#L163) · [Generated JSON](../../packages/compiler/src/build.ts#L947) · [Check](../../packages/check/src/project.ts#L145) · [Startup](../../packages/server/src/index.ts#L1248) |
| §1b, blocker 3 | The per-event classes are subject, select, and own. T4 exercises absolute selection. T5 covers missing targets, wrong resource kinds in either style, and local refs. A selection-dependent event needs the subject-kind anchor. Additional scoped inputs keep object authorization. [Declaration rules](../../packages/check/src/targets.ts#L12) · [Object scope](../../packages/server/src/index.ts#L1663) |
| Form, poll, row and identity dispatch | E075 rejects checked ordinary actions, form submit including Enter, and polls. Polls must be reads. E074 covers all checked dispatches, including changeEvent and changeStatus. A static form can carry an existing session, so its writes declare independence. The fixture picker uses a write. T5 exercises negative dispatches and T8 verifies the read poll repainting a key and logout from a mixed view. The existing RT3B-1-R2 tests cover static submission, sign-in, reserved cookies, and sign-out against the request session. [Dispatch checks](../../packages/check/src/targets.ts#L35) · [Picker](../../tests/fixtures/p02-stale-view/src/screens/pick.screen.tsx#L13) · [Mixed view](../../tests/fixtures/p02-stale-view/src/screens/detail.screen.tsx#L22) |
| §1c, transaction order and D5a | The adapter captures the validated key once. Policy and object scope precede the view lock, then the target compare precedes both P4 version branches. The handler receives ctx.target. T1 covers same-version tabs, T2 covers precedence and the matching-key version conflict, and T6 covers generic scope refusal before resolver invocation. [Param capture](../../packages/server/src/index.ts#L1625) · [Ordering](../../packages/server/src/index.ts#L1733) · [Handler context](../../packages/server/src/index.ts#L1764) |
| §1d and §2, blocker 2 | The resolver reads and locks the selection in the event transaction. A second comparison in beforeCommit rolls back on drift. The lab uses ctx.target in the existing restart operation. The guide states what the handler and selection writers must do. T7 exercises rollback and retry in memory. The two-connection PostgreSQL test is written. [Precommit](../../packages/server/src/index.ts#L1702) · [Lab resolver and mutation](../../examples/03-luxel/server/events.ts#L54) · [T3](../../tests/security/p02-stale-view-pg.test.mjs#L73) · [Guide](../guide/views.md#two-tabs-and-one-session) |
| §1e, stored refusal, F3, navigation and queues | Stored STALE_VIEW decodes to the fixed response. Committed replay keeps the acknowledgement and navigation. A rolled-back claim is checked on retry. T7 covers stored success, stored refusal, retry after rollback, and the next activation after replay. T8 verifies a retained queued key displays the refusal and a departed key drops locally. [Decoder](../../packages/server/src/index.ts#L239) · [Write and replay](../../packages/server/src/index.ts#L1877) · [T7](../../tests/security/p02-stale-view.test.mjs#L350) |
| §1f, blocker 4 and dynamic surfaces | Initial and dynamic registration require factory provenance for declared checked writes. The host supplies base metadata for aliases and surfaces. Proposed and restored surfaces must use the base collection and provide a real status zone. T6 covers both registration paths. T8 covers a restored surface inheriting the guard and rejecting a status-less stored proposal. [Gateway](../../packages/gateway/src/gateway.ts#L698) · [Register](../../packages/gateway/src/gateway.ts#L2012) · [Host metadata](../../packages/gateway/src/host.ts#L1431) · [Proposal](../../packages/check/src/surface.ts#L223) · [Restoration](../../packages/gateway/src/host.ts#L1991) |
| §3, blocker 1 | Owner Q1 accepts the frame interval before paint. The guide documents that Canvas activates against the current zone state during that interval. The lab keeps the restart zone and Canvas position while using a keyed item. [Guide](../guide/views.md#two-tabs-and-one-session) · [Lab Canvas layout](../../examples/03-luxel/src/canvas/device-panel.canvas.json#L9) |
| §4, protocol, RT3B and runtime | D3 adds STALE_VIEW to the closed error table with recovery none. Gateway maps the code to 409. PROTOCOL_VERSION stays 0.9.0 and view tokens use v2. The existing RT3B-1-R2 tests passed, including the own-property and cookie cases. [VSA](../spec/vsa-0.9.md#62-errors) · [Error table](../../packages/protocol/src/error-codes.ts#L14) · [ADR](../decisions/2026-12-07-stale-view-guard.md) |
| Migrations, docs and site | Starter contacts declare independent creation and scoped row removal. The lab resolver uses panelOps.read(tx, user, true), select is absolute, and restart uses a keyed one-item collection. Lab and site build/check passed. The site has no write events. The guide, upgrade instructions, CHANGELOG 0.2.0, diagnostics, ADR and generated API are included. [Starter](../../packages/create-luxel/template/src/screens/contacts.screen.tsx#L49) · [Lab contract](../../examples/03-luxel/server/contract.ts#L72) · [Upgrade guide](../guide/upgrading-0.2.0.md#declare-the-target-of-session-writes) · [Diagnostics](../../packages/compiler/DIAGNOSTICS.md#L98) · [API](../guide/reference/api.md) |

## T1–T8 results

The fail-before harness used a clean archive of d9ee11c6 and its compiler, server, gateway and
runtime. The unguarded fixture fallback uses the explicit item param. Base T1 therefore
changed Alpha while Bravo was selected. The test requires refusal and both records preserved.

| Test | Before | Candidate |
| --- | --- | --- |
| T1 | 200 instead of 409, with Alpha marked | Pass. Exact refusal, both records preserved, then successful Bravo write |
| T2 | STATE_CONFLICT with recovery refresh | Pass. Mismatch wins, matching key with a stale version still conflicts, and a fresh write succeeds |
| T3 | NOT RUN | NOT RUN. Docker denied access and loopback returned EPERM. Two-connection test written. The in-memory precommit rollback and retry control passed |
| T4 | Pass | Pass. The clicked key sets the selection |
| T5 | The invalid builds and check exited 0. The startup test observed a missing expected rejection | Pass. E074–E076 and startup resolver cases, including the legacy ref, row-change, poll, form and static form cases |
| T6 | Missing expected exception at both entries. Scope control passed | Pass. Both entries refuse a hand-written adapter, and generic scope refusal skips the resolver |
| T7 | 200 after a stale retry, on the first stale refusal case, and after selection drift before commit | Pass. F3 acknowledgement, exact refusal replay, and fresh check after rollback |
| T8 | Accepted a status-less dynamic proposal and restored surface. Poll, queue, mixed logout and starter controls passed | Socket-free tests pass. Lab manifests, templates, host check and ASEF pass. Live device-panel HTTP and browser DOM/Visual/Pure flows are NOT RUN |

Raw before logs are /tmp/luxel-p02a-fail-before-final.log, /tmp/luxel-p02a-extra-before.log and
/tmp/luxel-p02a-static-before.log. Together they record 25 expected failures and seven passing
controls. PostgreSQL-dependent cases need the coordinator's run.

The targeted candidate batch passed 97 security cases, including 32 P0.2 cases. The changed
package unit suite, targeted conformance, and release-workflow checks passed 296 cases in total
(192 unit, 84 conformance, and 20 release-workflow). The candidate logs are
/tmp/luxel-p02a-security-verified.log and /tmp/luxel-p02a-unit-conf-verified.log.

## Existing expectations and verification limits

- The device-panel test sends keyed restart requests. The dated no-selection expectation is the
  exact stale refusal with zero actions and unchanged state. The former invalid param shape now
  sends the old unkeyed request and expects exact VALIDATION. A keyed request for the wrong
  selected device expects the stale refusal and zero actions. Concurrent replay, stale-version,
  already-online and other-user intents and effects are preserved. [Device test](../../tests/security/device-panel.test.mjs#L107)
- The handwritten lab reference now describes the keyed restart action and its stylesheet. The
  exact manifest, boot-page and host-config comparisons still run. The dated SEC-SLOTS fixture
  tries the truthy non-boolean disabled value on a keyed restart item, so the original positive
  and rejection assertions still exercise real slots. [Exact comparisons](../../tests/conformance/compile.test.mjs#L19) · [Handwritten reference](../../tests/fixtures/handwritten/device-panel.json#L33) · [SEC-SLOTS](../../tests/security/slots-projector.test.mjs#L113)
- Other affected tests update fixture declarations or source-replacement anchors. Their effect
  and diagnostic assertions are retained.
- Package typecheck, runtime bundle, lab build and host check, site build/check, lint and
  git diff --check passed. The standalone lab TypeScript command reports five existing
  dashboard/ledger typing errors. A build of d9ee11c6 reproduced all five.
- A broader security spot check hit loopback EPERM and EROFS for production fixtures under
  /var/lib. The existing exact error-message assertion in critical/policies-exact.test.mjs failed
  on both revisions. Both return “invalid event output: expected an array”.
- Full PostgreSQL security, browser E2E, sessions, cluster and clean-export verification are
  NOT RUN to completion in this sandbox. The clean-export workflow also clones committed HEAD.
- Security invocations held the security flock. Both release locks were absent at preflight.
  Local subprocess stdio used file descriptors through a verification helper outside the worktree
  because the sandbox denied Node's pipes. Confined builds retained the Node permission flag
  and empty environment. HTTP tests used the real host and Node parser over paired streams.

## Runtime SHA-256 and ASEF

All 102 emitted files under packages/runtime/dist, excluding the unshipped TypeScript
incremental cache, matched d9ee11c6. The cache's dependency metadata differs. The runtime
package file list excludes it.

| File | SHA-256 on both revisions |
| --- | --- |
| luxel-bridge.789bd912cd90.js | 789bd912cd905f47f17f39fe2d2a2860081da3cd4d459a0c9d7596cbf30e3904 |
| luxel-canvas.910005172e6c.js | 910005172e6c96be82f80a9092e3b32ab4eea438d7030b8c9b8bce85443db94c |
| luxel-collection.81c520ecf300.js | 81c520ecf300e7a58c1856ae1b43c7f812c3fbe5e78176c81a123bfcaf61ba1b |
| luxel-core.c8fc979f4925.js | c8fc979f4925d933a5fe0120406f0de16efa7bb536a03e7cfc83c9f08a2c0de8 |
| luxel-dynamic.165540b3247c.js | 165540b3247c92a2e0ca75f4fbbbda3a54c90eb02bf2b129159bf6d1eda83bad |
| luxel-forms.437ee48701ec.js | 437ee48701ec8b0abacc9740acf73b37e3a450ca3746f976a2fb60b5bb39d9e7 |
| luxel-numeric.569225a84e86.js | 569225a84e86be3961304220352ec68dbb25eaa234cfc54acac91439672f922c |
| luxel-poll.377709c3d3f7.js | 377709c3d3f7b6b801a31614d8b5bf3d019a58b24881917280dad6058c238b2b |
| luxel-styles.240ee530331c.js | 240ee530331ce1c55a0f56861ce7cc9a23941dccf492f7ecfdbf1b7710c5bbff |
| runtime-manifest.json | 24cd1a70ef30127c34f0debf969d5a40312afb54876de4eabee9f7ff48f8e2f7 |

The no-client-compute test found zero arithmetic sites in its shipped DOM modules.
Lab and site luxel check verified ASEF 0. The runtime, shared backend, benchmark and
RT3B-1-R2 own-property snapshot sources are byte-identical to the base.

## 2026-12-08 extra round on `708f2ea1`

The owner confirmed D1(b), already enforced by E076. This round addresses review blocker 1,
the status-slot part of blocker 3, and blocker 4. Visual Accessible activation and Canvas
activation remain pending the owner's decision.

| Item | Before on `708f2ea1` | After |
| --- | --- | --- |
| Lab host and signed deployment | The startup regression failed in `loadViews`. The signed release failed in `luxel sign --prepare` with the same missing store capabilities. | The shared binding forwards `write` options and exposes the two capabilities supplied by its PostgreSQL store. The new startup test loads `device-panel`, and the existing standalone deployment test passes. [Binding](../../examples/shared/server/vsa/bindings.mjs#L154) · [ADR](../decisions/2026-12-08-shared-store-before-commit.md) |
| Stored refusal | With inherited `toJSON`, the fresh write and the independently seeded exact retry both returned 500. | Both markers are null-prototype records. Credential screening accepts them, the captured store JSON contains the fixed marker, and the exact retry returns `409 STALE_VIEW`, recovery `none`, and “This page is out of date. Reload the page.” [Server](../../packages/server/src/index.ts#L239) · [Regression](../../tests/security/p02-stale-view.test.mjs) |
| Painted status | The build exited 0 with W001 when the checked status was absent from the Canvas layout. `luxel check` also exited 0 after the status slot was removed from the staged lab's compiled DOM map and template. | E074 rejects missing status slots in DOM and in the Canvas layout shared by both Visual profiles. The regression confirms an unrelated missing slot still produces W001. [Checks](../../packages/check/src/targets.ts#L37) · [Regression](../../tests/conformance/provenance-deployments.test.mjs) |
| Visual documentation | The published-description conformance test flagged the Views guide paragraph. | The guide and its generated site page identify Canvas as experimental. The unchanged conformance test passes. [Views](../guide/views.md#two-tabs-and-one-session) |

Typecheck, lint, all five lab builds, the documentation site build and check, and 179 unit
tests in the changed packages passed. The P0.2 and RT3B security regressions ran under
`/root/work/beta1/verify/security.lock`. Both release locks were absent. Socket-free host
verification used the actual adapter loader, and the refusal regression used a JSON round
trip through the test store. Runtime output is byte-identical to `d9ee11c6` across all 102
emitted files, excluding the TypeScript incremental cache. `PROTOCOL_VERSION` is `0.9.0`.
The benchmark sources and RT3B-1-R2 snapshots are intact. The six targeted conformance
cases passed. Broader conformance still reported failures in `luxel-test`,
`perf-measurements`, and `template`. The screen fixture, heap probe, and starter screen
test failures also reproduced on a clean `708f2ea1` archive. The full unit run was stopped
after subprocess and socket failures. The changed-package unit run completed separately.

Docker and loopback access are denied in this sandbox. The live PostgreSQL device-panel
and two-connection rollback tests, the browser suite, the full security, sessions and
cluster gates, and clean-export release verification are **NOT RUN**. The changes are in
the working tree. Benchmark impact is **NOT MEASURED**.
