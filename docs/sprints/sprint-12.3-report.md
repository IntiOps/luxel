# Sprint 12.3 report — the beta `0.1.0-beta.1`: the authoring API, the scope rename, the release preparation

- **Criteria:** `docs/criteria-12.3.md`, frozen. Not modified. Owner's notes: `docs/criteria-12.3-notes.md`,
  notes 1 to 5.
- **Scope of this report:** what the owner cut for the first public release (decisions of 2026-12-03, eleven
  sets, `docs/sprints/12.3-owner-decisions-2026-12-03*.md`): Phase 1 as far as it merged, the scope rename, the
  release preparation. **Sprint 12.3 as the frozen file defines it is NOT closed**: its exit gate is not met
  and is not claimed (note 2). The rest of the sprint is moved by the owner to later betas or 0.2.
- **Machine:** the benchmark machine; every full suite run in the container `a measurement container`, from a clean tree.
  **No measurement window was opened** (it needs the owner's go): no timing figure of this sprint is a result.
- **Detail, hour by hour:** `docs/sprints/12.3-progress.md`. Queue: `docs/sprints/12.3-queue.md`.
  Disagreements: `docs/sprints/12.3-disagreements.md`.
- **Working method:** each change built by a sub-agent in its own worktree; every merge preceded by the full
  suites in the container and by a blind review (a second model that sees the diff and a neutral criterion
  text, never the author's reasoning). A reviewer's blocker stops the merge.

## 1. In plain words

- The first public release is a **beta, `0.1.0-beta.1`**, under the npm scope **`@luxel-framework`**, with the
  model named **CWP (Compiled Web Projection)**.
- **In it:** screen files (one file per screen: view, typed state, handlers), typed bindings, `luxel test`
  (screen tests without a browser), a route table fixed at build, `<Logout>` without JavaScript, a
  per-collection exemption from the page-size policy bounded on the server, sessions that survive a
  development restart, the template of `create-luxel` rewritten on that API.
- **Not in it, built but not merged** (each stopped by its blind reviews, ten rounds each): `luxel deploy init`
  and `luxel doctor` (D8), and limits and template errors explained in development (D5 + D6). C13 (a table
  column per chart) is built and held.
- **Not done at all:** the external security review, the session with an outside developer, every
  measurement that needs an isolated window, the demo rewritten on the new API.
- **The export is scanned and its CI ran** on the private public-repository (section 6). One scan finding is
  left on purpose: the release date, which is the owner's.

## 2. Verdicts against the frozen rows (Phase 1 and the rows touched)

A row is "met" only with its own criterion measured as written. "Built" is not a verdict.

| Row | State | What supports it, and what does not |
|---|---|---|
| D1 (one screen file) | **Built, merged. Criterion NOT MEASURED as written.** | The criterion is on the demo's orders screen; the demo is not rewritten. On the template: one screen's view, contract and handlers went from 4 files to 1; the guide's "add an input" change touches 2 files (was 4). D1 (b) follows the owner's reading (notes 1 and disagreements 2 and 4) |
| D2 (types follow the state) | **Built, merged. NOT MEASURED on the demo.** | Template: type escapes named by the lint rule 4 → 0, `as` casts 11 → 0; the lint rule fails the build on an escape and parses TSX. Negative type tests exist (`tests/conformance`, the screen-types results) |
| D3 (typed accessors) | **Built, merged. NOT MEASURED on the demo.** | Template: strings in views naming a path, event or input 15 → 0; outside the views 30 → 2 (`ctx.navigate('contacts')` and `route.identity`, both unchecked strings: GAPS). The editor-rename test runs on a fixture, not on the template |
| D4 (`luxel test`) | **Built, merged. Criterion open.** | The row asks for the demo's behaviours covered; the demo is not rewritten. On the template: 4 of 4 screen tests, binding mutation 12 of 12 zones detected. Timing (about 0.7 s) is an indication on a shared machine, not a result |
| D7 (typing gaps) | Built, merged with the authoring API | Type tests in the suites; not listed one by one here: see ADR-061 |
| D13 (dev sessions survive) | **Met as the owner decided** (disagreement 3) | E2E in the container suites; development only, `luxel-host` refuses the setting |
| D15 (READMEs point at the guide) | Merged before this report's scope | The conformance test is in the 154 |
| C5 (route table) | **Built, merged.** First half (the website's route mapping 1 → 0) NOT MEASURED: the site is not moved to it | SEC half: unknown path 404 and no collisions, tests `s12-3-route-table` (24) in the security suite |
| C14 (per-collection exemption) | **Built, merged.** "A 12-month list without workaround" is on the pilot: NOT MEASURED | The policy check still refuses unbounded lists (tests). One hole recorded for the owner: section 8 |
| C15 (`<Logout>`) | **Met** | Works without JavaScript (E2E), CSRF and origin checks (security tests `s12-3-logout`, 20) |
| D5, D6, D8, C13 | **Open, moved to `0.1.0-beta.2`** (note 5) | Built on branches, not merged |
| C3 | **Open, moved to 0.2** (note 3) | Amendment approved, not built |
| Phases 2 to 5, note 4 rows | **Open, moved** (notes 2 and 4) | Not started, except the baselines harness (section 9) |
| Exit gate (external review, outsider session) | **Not met, not claimed** | Gates 1 and 2 of the release checklist |

## 3. What was merged, in order

| Merge | What |
|---|---|
| `51a95bc` D13 | Development-only session files |
| `dbe2483` authoring API | Screen files, confined evaluation at build, typed bindings, D7 (ADR-061, DRAFT) |
| `78b34ef` C15 | `<Logout>`; the only runtime source change of the sprint (the DOM renderer, 4 lines) |
| `5ebd9e0` C5 | Route table fixed at build (LUXEL-E064, E065); two security findings fixed on the way (S12.3-C5-1, C5-2) |
| `e52f520` D4 | `luxel test` |
| `4267cc3` C14 | Per-collection exemption; the gateway bounds every adapter's states and answers |
| `f60f519` release texts | Beta wording, CWP, P17 (d) text correction, rule 7 markers, `release.yml` for a prerelease |
| `3c52c4d` template | `create-luxel`'s template as screens; `luxel dev` handler-reload fix; the type-escape lint rule |
| `7791356`, `bc55b40` rename | `scripts/rename-scope.mjs` applied: scope `@luxel-framework`, version `0.1.0-beta.1` |
| then, on `main` | Note 5 and the "no D8" texts; site and API reference regenerated; rule 7 restated; export tooling; this report |

## 4. Tests run (real results)

All in the container, from a clean tree (`git clean`, `npm ci`, build), one run at a time. Logs:
`the working directory on the benchmark machine/measure/wipaa-<commit>/` on the benchmark machine.

| Tree | lint | unit | conformance | security | sessions | E2E | tamper |
|---|---|---|---|---|---|---|---|
| `42bfb89` (C5) | clean | 132 + 1 skipped | 132/132 | 448/448 | 24/24 | 89 + 65 | 43 |
| `d664d9b` (D4) | clean | 167 + 1 skipped | 146/146 | 460/460 | 24/24 | 94 + 65 | 43 |
| `f60f519` (`main` + C14 + release texts) | clean | 167 + 1 skipped | 146/146 | 501/501 | 24/24 | 94 + 65 | 43 |
| `60b6572` (template) | clean | 179 + 1 skipped | 150/150 | 501/501 | 24/24 | 94 + 65 | 43 |
| `e993be3` (renamed tree) | clean | not copied here (exit 0) | 154/154 | 501/501 | 24/24 | 94 + 65 | 43 |
| `6e3c99e` (the renamed tree with the export tooling) | clean | 201 + 1 skipped | 154/154 | 501/501 | 24/24 | 94 + 65 | 43 |
| **`b49afe0` (with the release date and the `release.yml` bootstrap)** | — | — | — | — | — | — | in the progress log entry after the final push |

- The one skipped unit test needs a non-root user; the container runs as root. It is skipped by its own
  condition, not disabled.
- **After `6e3c99e`, `main` received texts, one scanner allow-list line, the release date and the workflow
  change.** The full suites were started again on `b49afe0`; their result is in the progress log entry made
  after the final push, not here (this file is part of the tree being exported).
- **Reproducible build** of the renamed tree (`c5a0d60`): two builds from empty directories, 435 files,
  identical, digest `c5554afac54d288cb4bbe9d716af58e9f03fb55289987516a20ccc5020cfbfcc` (Node v26.13.1, linux-x64).
- **NOT RUN in this sprint:** the consistency and cluster suites, the a11y suite, the fuzzers, any timing
  series, a real `docker build`, the release workflow on GitHub (simulated in a shell only).
- **Tests on a shared development host are not results:** the agents' own runs there fail 40 security tests
  for the host's PostgreSQL password and missing browser libraries; only the container counts.

## 5. Measurements

**None of this sprint's timing figures is a result: no isolated window was opened.**

### 5.1 Criteria rule 7: the runtime module files (measured, Brotli quality 11, the build's method)

| Module | Before the sprint | After `<Logout>` | After the scope rename |
|---|---|---|---|
| core | `c20fb96ded81`, 23 360 B raw, 8 106 B | `3973d6ba74c7`, 23 421 B raw, 8 111 B | `69d9c408bdcf`, 23 421 B raw, **8 113 B** |
| forms | 206 B raw, 124 B | same file | `437ee48701ec`, 206 B raw, 125 B |
| dynamic | 1 789 B raw, 727 B | same file | `165540b3247c`, 1 789 B raw, 728 B |
| numeric | 289 B raw, 190 B | same file | `569225a84e86`, 289 B raw, 190 B |
| bridge, canvas, collection, poll, styles | — | byte-identical | byte-identical |

- The rename changed no runtime source line; the four files differ only in minified identifier letters. The
  cause (the longer import specifier shifting the minifier's choice of names) is likely and **not proven**.
- No module holds the scope or the version. Pages, manifests and assets of the lab app, the screen fixture and
  the template are byte-identical before and after the rename (the rename agent's comparison).
- `runtime-manifest.json`: 5 757 → 5 764 B; its `protocol` field is the protocol package's version and now
  reads `0.1.0-beta.1` (the VSA protocol version stays 0.9).
- Budget 8 144 B: met (8 113 B). Claim 20 and the README row are restated.
- **Dependent claims not re-measured** (they need a window): the JavaScript totals of claims 26, 28 and 43
  (arithmetic only: each sum grows by the modules it includes) and every timing figure (claims 4, 16, 21, 26,
  28, 30, 40, 42, 43 and the round trip). README and `docs/claims.md` mark each "Rule 7".
- ADR-026's table still reads "forms 124 B" (an ADR is a dated decision; the current figure is 125 B).

### 5.2 Development indications (not results)

- A screen edit under `luxel dev` restarts the host: about 320 ms against about 160 ms for a reload in place
  (the template agent's runs, shared machine). It may matter for P5 when that row is measured.
- `luxel test` on the template: about 0.7 s for 4 tests after the build.

## 6. The public export (release checklist, steps 1 to 3)

Source: `main` at `c5a0d60` plus the scanner's allow-list line. Export commit
**`2658d443e0180e2674048bdde76377c86cc8e1f1`**, author `Luxel authors <luxel-authors@users.noreply.github.com>`,
one commit, 3 982 files. The private-terms list was passed by path only
(`LUXEL_EXPORT_PRIVATE_TERMS=the working directory on the benchmark machine/private-terms.txt`); it was not read, printed or copied.

| Check | Result |
|---|---|
| `scan-internal-refs` (9 categories, 53 rule left-hand sides, 11 private terms, placeholders) | **1 finding: `CHANGELOG.md:10`, the release date placeholder** — left on purpose, the owner sets it (gate 10) |
| gitleaks 8.30.1 `git` and `dir` | 0 and 0 ("no leaks found") |
| trufflehog 3.94.3 `git` (`--no-verification`, the exclude file) | 0 verified, 0 unverified |
| The ten tarballs scanned unpacked | **NOT RUN** this time |
| Build of the export (container): `npm ci`, `tsc -b`, bundle, examples, `npm run build`, lint | all exit 0 |
| Export's unit | 199 pass, 1 skipped |
| Export's conformance | 154/154 |
| `pack:local` | 10 tarballs, `luxel-framework-<name>-0.1.0-beta.1.tgz` and `create-luxel-0.1.0-beta.1.tgz` |
| `create-luxel-check` from the tarballs (container, Chromium) | create, install, build, E2E all exit 0; check ok, 0 errors, 0 warnings; ASEF pass |

- **What changed in the export tooling:** the scan of an export had 21 findings before any of today's work
  (6 in a hand-off note naming where the private website is deployed from; 15 lines holding the placeholder
  delimiter). Now `docs/sprints/handoff-*.md` (X13) and the launch post drafts (not published) (X14, drafts the owner posts)
  are not exported, and the scanner allows only listed words around a delimiter, once per line (12 mentions).
  Two blind reviews: the first blocked (a listed phrase hid its whole line), fixed; the second asked for
  changes, fixed; not reviewed a third time.
- gitleaks and trufflehog were not on the benchmark machine: the two release binaries were fetched from their projects'
  GitHub releases into `the working directory on the benchmark machine/tools/` (outside the repository).
- **Pushed to the private `IntiOps/luxel`** (visibility checked as PRIVATE immediately before; nothing else
  touched: no setting, no tag, no release). CI result: section 6.1.
- **That export was a trial.** It had no release date. The final one is section 6.2.

### 6.1 CI on the export (`IntiOps/luxel`, run 47110693582, commit `2658d44`)

**All six jobs succeeded:** lint, unit, conformance, security, e2e, and create-luxel (H-CREATE from the packed
tarballs). This is the trial export (no release date yet).

### 6.2 The final export (owner's twelfth set, 2026-12-03)

The owner then set the release date (2026-12-03), approved the bootstrap token for the first publication
(`release.yml`, four blind reviews, no blocker; its token path NOT RUN on GitHub, simulated in a shell) and
allowed exactly one force push of the final scanned export to `main` of `IntiOps/luxel` while it is private.
The final export is made from the commit that holds this text, so its own hash, its scans and its CI result
cannot be written here: they are in `docs/sprints/12.3-progress.md` of the development repository, in the
entry made after the push.

### 6.3 Written after the final push (development repository only; not in the exported tree)

- **Release commit of `0.1.0-beta.1`: `a5e286996b3eed9238b5f197446066b4b7db5a5a`** on `main` of the private
  `IntiOps/luxel` (owner's thirteenth set). Scans: internal references 0, gitleaks 0, trufflehog 0; the ten
  tarballs unpacked: 0, 0, 0. Full suites on the source (`b49afe0`, container): lint clean, unit 201 + 1 skipped,
  conformance 154/154, security 501/501, sessions 24/24, E2E 94 + 65, tamper 43.
- **CI on that commit (run 47116186610): green on the second attempt.** First attempt: lint, unit, conformance,
  security and create-luxel succeeded; **e2e failed, 1 of 94** — `tests/e2e/htmx-device-panel.spec.mjs:309`
  (rate limiting), line 322: 403 received, 429 expected. The one re-run of the failed job the owner allowed:
  **e2e succeeded** (94 passed, 65 passed, 4 passed), that test included. Nothing was changed between the two.
- **Why the first attempt failed (known issue, inventory K7).** The test depends on request timing. The shared
  limiter is a token bucket (30 burst, 10 per second, fractions kept); once empty it regains a token every
  100 ms, so one of the posts the test asserts after its burst sometimes passes the limiter and gets the next
  control's answer, 403 (the posts carry no CSRF token). The limiter behaved as specified. Nothing that runs
  differs between the trial export (same test green) and the final one. **Fix in `0.1.0-beta.2`:** a second lab
  server for that one test with `LUXEL_RATE_REFILL=0`, under `tests/e2e` only, assertions unchanged, with a
  blind review. Until then the test can fail again on a slow runner.

### 6.4 Published (reported by the owner's side on 2026-12-03; recorded here, not done or checked by the orchestrator)

- **`0.1.0-beta.1` is published.** `IntiOps/luxel` was made public at about 14:04 UTC; settings applied after
  that: protection of `main` with the six CI jobs required, the `npm` environment with the owner as reviewer, no
  administrator bypass, tags `v*` only, private vulnerability reporting on.
- **Tag `v0.1.0-beta.1`** (tag object `1352e878`, SSH-signed as `luxel@intiops.dev`, tagger "Luxel authors") on
  `a5e2869`.
- **Release run 47122245929, four attempts:** 1 cancelled (repository still private, no token); 2 failed with
  E403 (the token had no "bypass 2FA"); 3 failed with E404 on PUT (the token had no write access to the new
  organization-scoped packages); **4 succeeded**: ten packages at `0.1.0-beta.1`, provenance on all ten.
- **dist-tags: `beta` and `latest`** both point at `0.1.0-beta.1` (the registry sets `latest` on a first
  publish; the open question of the checklist is now answered).
- **Checks by the owner's side:** `npm audit signatures`: 14 verified signatures, 13 verified attestations;
  `npm create luxel@beta`, install, build and check passed; the dev server serves core `69d9c408bdcf` (the hash
  of section 5.1).
- **GitHub release:** created as a draft pre-release; the owner publishes it.
- **Open on the owner's side:** token revocation and deletion of the secret (in progress when reported; not
  confirmed here); trusted publishers not configured yet, deliberately (a new configuration expires if unused
  for 2 days), to be done right before beta.2.
- **For beta.2:** npm announced that tokens that bypass 2FA are being restricted for direct publishing
  (gh.io/npm-gat-bypass2fa-deprecation); plan the beta.2 release on trusted publishing only. The bootstrap path
  of `release.yml`, simulated only before the release, did run in attempt 4.

## 7. Blind reviews

| Change | Rounds | Outcome |
|---|---|---|
| C5 route table | several (progress log) | merged; S12.3-C5-1 and C5-2 found and fixed |
| D4 `luxel test` | 3 | merged; a fault of the time-limit harness under a PID 1 that reaps nothing, fixed without a fourth round |
| C14 | 6 | merged; the last major is recorded, not built (section 8) |
| Release texts | 2 | merged |
| Template | 2 | merged; the dev-server fix and the lint rule were both corrected by the review |
| Rename script | 2 | applied; one finding declined (an escaped letter inside an import specifier; stated in the script's header) |
| Export tooling | 2 | merged |
| **D8** | **10, each blocked** | **not merged** (owner, eleventh set). Round 10's fixes are on the branch, unreviewed |
| **D5 + D6** | **10, each blocked** | **not merged**. After round 10 the agent built the typed design (diagnostic text as typed parts, 330 construction sites converted, the splitting heuristic deleted); unreviewed |
| Baselines harness | 3 | not merged (outside the beta) |

The reviewer was right every time it blocked. What the ten rounds on D8 and on D5 + D6 show: a guarantee
stated as "no secret is ever printed" is not reached by fixing the places a review names; it took a typed
design (D5 + D6, after round 10) or is still being closed place by place (D8).

## 8. Open findings and decisions for the owner

Security-relevant first.

1. **Nine known gaps of `luxel check`'s exposure policy are open in the beta** (S12.3-D5-1 to D5-9,
   `docs/security/CHANGELOG.md`): the check can miss a secret in some public outputs and can print a name its
   own policy matches. Fixed on the D5 + D6 branch only. README says not to rely on the check alone. **Not
   checked one by one against the beta's code.**
2. **C14:** the server does not know the list a page holds, so a stale page, or a handler whose answer omits
   a change it made, can leave a page's list over its bound until the page next reads its state (GAPS,
   ADR-061 section 8, options a to d).
3. **The host re-reads environment settings per request**; fixing it changes protected `LUXEL_TRUST_PROXY`
   tests (owner's word needed).
4. **The shipped template is exercised by fewer security tests than before:** nine security files and four
   browser specs now run against a fixture copy of the older template (no assertion changed). GAPS lists what
   is no longer exercised on the app `create-luxel` gives. Porting them changes assertions.
5. **`ctx.navigate('contacts')` and `route.identity` are unchecked strings** (`navigate('nowhere')` passes the
   type check, the build and `luxel check`).
6. **`luxel build` writes an artifact that `luxel check` refuses for exposure**: should the build run the check?
7. **C13** is held for the lab conflict. **C5's stricter loader** applies to every app.
8. **Rule 7:** the timing claims need a window; until then they stay marked.
9. **The `latest` dist-tag on a first publish under `--tag beta`: NOT VERIFIED** (documentation and a web
   search give only the general rule). Both outcomes are written in the owner checklist; check with
   `npm view create-luxel dist-tags` after publishing.
10. **Trusted publishing** on a package with no version yet: not verified; the bootstrap is in the checklist.
11. The earlier observation that port 11434 was exposed on the benchmark machine stands as reported in the progress log.

## 9. Not done, said plainly

- **The demo (`luxel.dev` clone) is not rewritten** on the new API and scope: rows D1 to D4 as written are
  NOT MEASURED.
- **External security review:** not done. **Outsider session (H-DX-EXTERNAL):** not run, not claimed.
- **Phase 0 baselines (P5, P8, P10, P12):** harness prepared on `claude/baselines-prep` (three reviews, a
  harness check that is not a result), NOT MEASURED, not merged.
- **D8, D5 + D6, C13:** on their branches, which predate the rename; carrying them over means a rebase and a
  re-run of `scripts/rename-scope.mjs` on each.
- **The release workflow** (`release.yml`): NOT RUN on GitHub. **A real `docker build`:** NOT RUN.
- **The generated site views on `main`** are one text commit behind README (the export regenerates them).

## 10. What the owner does next (complete list in `docs/release/owner-checklist-0.1.0-preview.md`)

1. Decided on 2026-12-03 (twelfth set): the date, one force push of the final export by the orchestrator, the
   bootstrap token for the first publication, and the beta's self-description as prepared.
2. After the final push: the repository's settings (gate 4: branch protection with CI required, the `npm`
   environment with its reviewer and its one-day `NPM_TOKEN` secret, Actions and OIDC), the mailbox (gate 7),
   reading the scan (gate 8).
3. Then make the repository public, tag on the Mac, approve the `npm` environment, verify what was published,
   revoke the token and configure trusted publishing on the ten packages (gate 6), as the checklist says.
4. Say whether the launch post drafts should be published in the repository (they are excluded now).

## 11. Changes to security tests (each in its own commit)

`e7ecc42`, `8cf11ba` (C15: `action` allowed on `<form>` for the sign-out route only), `d6368da`, `639b5e6`,
`a32d767`, `30de76c`, `dbc9fe5` (C14: the bound, by layer and by adapter), `1e622c7` (nine files run against
the fixture `classic-app`, no assertion change), `bc55b40` (the scope rename's effect: imports, paths and three
assertions that name the new scope; none weakened). No failing test was disabled or skipped.

## 12. Risks

- **A beta whose check has known gaps** (section 8, item 1) and whose template is covered by fewer security
  tests than its predecessor (item 4).
- **No external review** of a framework whose claim is security by architecture.
- **The authoring API is a draft** with two unchecked strings and no outside developer's hands on it.
- **Timing claims rest on runtime files that no longer exist byte for byte** (rule 7): true as measured,
  unverified for the shipped files.
- **The public repository's first commit will be replaced** before launch; whatever is done must leave exactly
  the scanned final export there.
- **Two long-running branches (D8, D5 + D6) diverge from a renamed `main`.**

## 13. Closed

**Sprint 12.3 was closed by the owner on 2026-12-03** with `0.1.0-beta.1` published (section 6.4)
(`docs/sprints/12.4-owner-decisions-2026-12-03.md`, point 1). Gate 7: the owner confirmed that the mailbox
`luxel@intiops.dev` receives mail. What this report lists as open (D8, D5 + D6, C13, K7, token revocation, the
trusted publishers) continues in Sprint 12.4, whose only goal is `0.1.0-beta.2`.
