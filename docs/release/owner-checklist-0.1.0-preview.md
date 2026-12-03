# Owner checklist — Luxel 0.1.0-beta.1 (the first public release, a beta)

> Owner, 2026-12-03 (eighth set of decisions): the first public release is a **beta**, version **`0.1.0-beta.1`**,
> tag `v0.1.0-beta.1`, npm dist-tag **`beta`**, GitHub **pre-release**. The scope is the preview's, unchanged.
> This file keeps its name; "preview" below means that release.

What only the owner can do, in order. It complements `docs/release-checklist.md` (the gates and the commands)
and follows the owner's decisions of 2026-12-03 (`docs/sprints/12.3-owner-decisions-2026-12-03b.md` and
`…-03c.md`). The orchestrator does none of these steps: it never changes the visibility, settings or
protection of a repository, never creates a tag or a release, never publishes to npm and never changes npm
settings.

Where a step depends on how GitHub or npm work today, it says "check": the exact screens and limits change,
and nothing here was verified against them.

## State on 2026-12-03

| Gate | State |
|---|---|
| 1 External security review | **Not done.** The beta ships saying so: README and `docs/claims.md` state "no external security review" |
| 2 H-DX-EXTERNAL | **Not run.** If no session has run by the release: ADR-061 ships as DRAFT and H-DX-EXTERNAL is "not claimed". The session guide is ready (`docs/dx-external/session-12.3.md`) |
| 3 License | **Confirmed by the owner, 2026-12-03:** Apache-2.0, "The Luxel Authors" |
| 4 GitHub `IntiOps/luxel` | Exists, private and empty (owner's check, 2026-12-03). Settings below |
| 5 npm scope, `create-luxel` | The owner created the organization **`luxel-framework`** on 2026-12-03 (the name `luxel` was taken): the scope is `@luxel-framework`. `create-luxel` was free on 2026-12-03 (owner's check). The tree is renamed to the new scope before the export. **Two-factor authentication is on (owner, 2026-12-03): gate 5 ticked** |
| 6 Trusted publishing | **Bootstrap approved (owner, twelfth set):** npm requires the package to exist, so the first release uses a one-day token in the `npm` environment's secret `NPM_TOKEN`; `release.yml` is prepared for it (step 5) |
| 7 Conduct contact | Set to `luxel@intiops.dev` in `CODE_OF_CONDUCT.md`. The owner checks the mailbox receives mail |
| 8 Export scan | Run by the orchestrator on 2026-12-03 (sprint report, section 6): internal references **1 finding, the release date placeholder in `CHANGELOG.md`** (yours, gate 10); gitleaks 0; trufflehog 0. **The owner reads the result** |
| 9 Sprint 12 numbers | No `⟨S12` placeholder remains in README or `docs/launch/` (test `readme-claims`) |
| 10 Changelog | **Date set by the owner: 2026-12-03** (twelfth set) |
| 11 CI green on the export | A **trial** export (commit `2658d44…`, without the release date) was pushed to `IntiOps/luxel` while private on 2026-12-03; its CI result is in the sprint report, section 6.1. The final export is a different commit: step 2b below |

## Before the tag

1. **Gate 7 — the mailbox.** Send a test message to `luxel@intiops.dev` from an outside account and confirm it
   arrives. If it does not, tell the orchestrator the address to use instead before the final export.
2. **Gate 8 — read the export.** The orchestrator gives you: `docs/release/export-scan.md`, the export's
   summary, and the scan outputs. Read them and a sample of rewritten files (claims, sprint reports, the lab's
   pilot-inspired views). Zero real findings is the condition. The private-terms list stays at
   `the working directory on the benchmark machine/private-terms.txt`; it is never copied into a repository.
2b. **The final export replaces the trial one.** `IntiOps/luxel` holds a trial export on `main` (one commit).
   Once the date is set (step 6) and you have no more changes, the orchestrator makes the final export and
   scans it; it is a new single commit, unrelated to the trial one. The orchestrator does not force-push.
   **Decided (owner, twelfth set): option (b)**, exactly one force push of the final scanned export to `main`,
   while private and before branch protection; its commit and scan are in the progress log. The options were: (a) you run, on the machine that holds the final export, `git push --force origin main`
   (or delete and recreate the repository and push), **before** setting branch protection; (b) you allow the
   orchestrator that one force push while the repository is private; (c) the final tree is committed on top of
   the trial commit (the public history then shows both, each a scanned export). CI must be green on the
   commit you tag.
3. **Gate 4 — GitHub settings of `IntiOps/luxel`.** After the orchestrator's push has created `main`:
   - branch protection on `main`: require the CI workflow (`ci.yml`) to pass; require signed-off commits if you
     want the checklist's rule as written;
   - an environment named exactly **`npm`** with yourself as required reviewer (the release workflow's publish
     job waits for it);
   - private vulnerability reporting (Settings → Code security). Check: GitHub may offer it only on a public
     repository; if so, enable it right after step 8;
   - check that Actions may run and may request an OIDC token (`id-token: write` is in the workflow).
4. **Gate 5 — npm. Done (2026-12-03; `create-luxel` and `@luxel-framework/runtime` still free at 13:05 UTC, owner's check):** the organization **`luxel-framework`** exists (scope
   `@luxel-framework`) with two-factor authentication on. Left for release day: check that the name
   `create-luxel` is still free (`npm view create-luxel` answers 404) before the tag.
5. **Gate 6 — trusted publishing.** The ten packages are `@luxel-framework/check`, `@luxel-framework/cli`,
   `@luxel-framework/compiler`, `@luxel-framework/gateway`, `@luxel-framework/postgres`,
   `@luxel-framework/protocol`, `@luxel-framework/runtime`, `@luxel-framework/server`, `@luxel-framework/ui`
   and the unscoped `create-luxel`. For each, the trusted publisher is: repository `IntiOps/luxel`, workflow `release.yml`,
   environment `npm`.
   - npm configures a trusted publisher only for a package that already exists (`npm trust` documentation), so
     the first release uses **the bootstrap** (approved, twelfth set): create one granular access token limited
     to `@luxel-framework/*` and `create-luxel`, publish-only, valid for one day, able to publish without a second factor (the
     organization requires 2FA; look for the "bypass 2FA" setting of a granular token — check its wording);
     add it as the secret **`NPM_TOKEN` of the `npm` environment** (Settings → Environments → npm → Environment secrets; not a
     repository secret). `release.yml` uses it only in the publish step and only when it is set; provenance is
     still produced through OIDC. The workflow hands the token only to a package with no version on the
     registry. That path of the workflow was NOT RUN (simulated in a shell only).
   - **Check when you create the token:** whether a granular token can name the unscoped `create-luxel`
     before it exists (the scope `@luxel-framework` does not cover it). If not: one-day write access to all
     your packages, or publish `create-luxel` in a second run. Not verified.
   - Right after the first publication: revoke the token on npmjs.com, delete the secret, configure the trusted
     publisher on each of the ten packages (case-sensitive fields; a new configuration expects a successful
     publish within 2 days: check the limit shown there), and note the date in `docs/release-checklist.md`
     (gate 6).
6. **Gate 10 — the date.** Tell the orchestrator the release date, or write it yourself in `CHANGELOG.md`. The
   release workflow refuses a tag that is not the version of every package.
7. **Confirmed by the owner (twelfth set) as prepared.** What the beta says about itself. These lines are prepared and you confirm them (README,
   "What this beta is, and is not"; `docs/claims.md`, "The beta 0.1.0-beta.1: what it says about itself"):
   "beta (0.1.0-beta.1)"; "no external security review"; "known gaps in `luxel check`'s exposure policy"
   (nine, `docs/security/CHANGELOG.md`); no `luxel deploy init` or `luxel doctor` until beta.2; ADR-061 "DRAFT"; H-DX-EXTERNAL "not claimed"; what
   Luxel still loses (`docs/claims.md`, including H-BOOT-ARCH at ×1.033); the rows moved to later betas or 0.2,
   reported as "open, moved by the owner on 2026-12-03" (`docs/criteria-12.3-notes.md`); the CPU figures as
   single-user cold page views (P17 (d)); the model's name, CWP (Compiled Web Projection).

## The release itself (the owner's commands; `docs/release-checklist.md`, steps 3 to 5)

8. Make `IntiOps/luxel` public when you decide to launch. Nothing in the tree does it.
9. Tag and push the tag, **on your Mac, in a fresh clone of `IntiOps/luxel`** (owner, 2026-12-03, eighth set,
   point 15). The tag is signed as **`luxel@intiops.dev`** with the dedicated SSH signing key
   `~/.ssh/luxel_signing`; the identity is configured in that clone only (repo-local), never with `--global`.
   The export commit keeps its neutral author (`Luxel authors <luxel-authors@users.noreply.github.com>`): do
   not amend or re-commit it.

   ```sh
   git clone git@github.com:IntiOps/luxel.git luxel-release && cd luxel-release
   git config --local gpg.format ssh
   git config --local user.signingkey ~/.ssh/luxel_signing.pub
   git config --local user.email luxel@intiops.dev
   git log -1 --format='%H %an <%ae>'          # the export commit the orchestrator reported; neutral author
   git tag -s v0.1.0-beta.1 -m "Luxel 0.1.0-beta.1"
   git tag -v v0.1.0-beta.1                    # before pushing
   git push origin v0.1.0-beta.1
   ```

   Check (not verified from the server, it depends on your Mac's git): `user.name` in that clone (set it
   locally too if the tagger line should not carry your global name); and `git tag -v` on an SSH signature
   needs a list of allowed signers, otherwise it reports that `gpg.ssh.allowedSignersFile` is not configured
   even for a good signature. If so, in the same clone:
   `echo "luxel@intiops.dev $(cat ~/.ssh/luxel_signing.pub)" > .git/allowed_signers` and
   `git config --local gpg.ssh.allowedSignersFile .git/allowed_signers`, then `git tag -v` again. Push only
   after it says the signature is good for `luxel@intiops.dev`.
   Every package's `version` is `0.1.0-beta.1` in the export (the release workflow refuses a tag that is not
   the version of every package). The workflow publishes with the dist-tag `beta` and creates the GitHub
   release as a draft marked pre-release.
   **Not verified (looked up in npm's documentation on 2026-12-03; it does not cover the case):** what the
   npm registry does with `latest` when a package's first version is published with `--tag beta`. The
   documentation says only that publishing sets `latest` "unless the `--tag` option is used"
   (https://docs.npmjs.com/cli/v11/commands/npm-dist-tag). If the registry also sets `latest` to the beta,
   `npm create luxel` without a tag installs the beta; if it does not, `npm create luxel` without a tag
   fails until a version is tagged `latest`. Check after publishing: `npm view create-luxel dist-tags`.
   The documented command is `npm create luxel@beta` in both cases (`docs/release-checklist.md`, step 4).
10. Approve the `npm` environment when the release workflow asks.
11. Verify what was published (step 5 of the release checklist: attestations, `npm audit signatures`, the
    cosign verification, a fresh `npm create luxel@beta`), then publish the draft GitHub release.
12. If the bootstrap token was used: revoke it now (step 5 above).

## Still open after the preview, and not hidden by it

- The external security review (gate 1) and the outsider session (gate 2, row S3).
- D8 (`luxel deploy init`, `luxel doctor`): **not in this beta** (owner, eleventh set, 2026-12-03); built, ten
  blind reviews each blocked, moved to `0.1.0-beta.2`. The beta's texts send the reader to the production guide.
- D5 + D6 (limits explained where they fail; template error positions): built, ten blind reviews each blocked,
  moved to `0.1.0-beta.2`. The faults they found in `luxel check`'s exposure scan and in what `luxel dev` prints (S12.3-D5-1 to D5-9 on the branch) are open in the beta where the code exists on `main` (sprint report).
- C3 (record links): amendment approved, built in 0.2. C13 (chart columns): built, held for the lab conflict,
  moved to `0.1.0-beta.2`.
- The Phase 0 baselines P5, P8, P10, P12: prepared, NOT MEASURED until you open an isolated window.
- Criteria rule 7: the changes of this sprint to a runtime module (the core file, which holds the DOM
  renderer, for `<Logout>`: +61 B raw, +5 B Brotli; and the scope rename, which changed four module files' minified letters and
  hashes with no source change, +2 B Brotli on the core: now 8 113 B Brotli, within the 8 144 B budget) mean the
  claims that depend on it are measured again or withdrawn: the core's size is restated in claim 20; the
  JavaScript totals of the bench and the timing figures are not re-measured (an isolated window). Until
  you open that window, README and `docs/claims.md` mark each affected claim "Rule 7" and say it was not
  re-measured, and the sprint report lists each one and what it rests on.
