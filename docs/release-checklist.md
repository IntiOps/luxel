# Release checklist: Luxel 0.1.0-beta.2

The second beta (owner, 2026-12-03, `docs/sprints/12.4-owner-decisions-2026-12-03.md`, point 5, and
`docs/sprints/12.4-owner-decisions-2026-12-03b.md`): every package and `create-luxel` at **`0.1.0-beta.2`**,
tag **`v0.1.0-beta.2`**, npm dist-tag **`beta`**, and the GitHub release marked **pre-release**. Users install it
with `npm create luxel@beta`. The meaning is unchanged: no external security review, not "production ready".

What it contains (`CHANGELOG.md`, criteria note 6; owner, third set, `docs/sprints/12.4-owner-decisions-2026-12-03c.md`):
the packages of `0.1.0-beta.1` with a new version number and **no change of package behaviour**, and fixes outside
them: K7 (the rate-limit E2E test made independent of timing; `tests/e2e` only), K8 (the lab's device-panel card
anchored to the top, ADR-062; `examples/shared` only), the development repository's CI (two agent worktrees
committed as gitlinks, removed) and texts. Not in it: D8 (`luxel deploy init`,
`luxel doctor`) and D5 + D6, moved to `0.1.0-beta.3`. The nine exposure gaps S12.3-D5-1 to D5-9 stay open
(`docs/security/CHANGELOG.md`).

Nothing in this repository publishes by itself. The orchestrator prepares the export and the pull request; the
owner merges, tags and approves the publication (the orchestrator never makes anything public, tags, publishes,
merges on `IntiOps/luxel`, or changes settings or visibility). The owner's steps, in order, are in
`docs/release/owner-checklist-0.1.0-beta.2.md`. Tick each box with the date and who checked it.

## Gates for 0.1.0-beta.2

| # | Gate | How it is checked | Done |
|---|---|---|---|
| 1 | **External security review** (H-EXTERNAL-REVIEW) | Not done. The beta ships saying so: `README.md` and `docs/claims.md` keep "no external security review" | ☐ |
| 2 | **H-DX-EXTERNAL** | Not run. ADR-061 ships as DRAFT and H-DX-EXTERNAL is "not claimed" | ☐ |
| 3 | **License** | Unchanged since `0.1.0-beta.1`: Apache-2.0, "The Luxel Authors" | ☑ 2026-12-03, owner (beta.1, gate 3) |
| 4 | **GitHub `IntiOps/luxel`** | `main` is protected (owner's point 5: no force push; changes arrive by pull request with CI required); the environment `npm` requires the owner's approval (used by the beta.1 release run). The owner checks that both are still so | ☐ |
| 5 | **npm organization `luxel-framework`** | Exists, two-factor authentication on; all ten packages exist since `0.1.0-beta.1` | ☑ 2026-12-03, owner (beta.1, gate 5) |
| 6 | **Trusted publishing (OIDC) only** | **The only publication path for beta.2.** On npmjs.com (package → Settings → Trusted publishing → GitHub Actions), each of the ten packages gets: organization or user `IntiOps`, repository `luxel`, workflow filename `release.yml`, environment name `npm`, and under **Allowed actions** direct **`npm publish`** selected (case-sensitive fields). npm's documentation (https://docs.npmjs.com/trusted-publishers/, read 2026-12-03): configurations created after 2026-09-03 allow only `npm stage publish` unless direct publishing is chosen, and `release.yml` runs `npm publish`; "Allow npm dist-tag" stays off (the workflow does not move dist-tags). Every package's `repository.url` is `git+https://github.com/IntiOps/luxel.git`, which npm requires to match the repository exactly. The owner configures the ten **before the tag**, and close to it: a new configuration must complete its first successful publish within 2 days, or it expires and must be deleted and created again (npm's documentation, as above). **The bootstrap token path of `release.yml` does not apply:** the workflow hands a token only to the publish of a package that has no version on the registry (HTTP 404), and all ten exist; npm also warned that tokens that bypass 2FA are being restricted for direct publishing. Before the tag, the beta.1 token is revoked and the `NPM_TOKEN` secret of the `npm` environment is deleted (beta.1's gate 6 asks for the date of both; not recorded in this file yet). The publish job checks that its npm CLI supports trusted publishing (11.5.1 or later) | ☐ |
| 7 | **Conduct contact** | `luxel@intiops.dev` receives mail | ☑ 2026-12-03, owner |
| 8 | **Export scan reviewed** | The export of the final tree is a **new commit on top of `a5e2869`** (step 3 below); its scans give 0 real findings; the owner reads the scan outputs and the export summary | ☐ |
| 9 | **No placeholders** | No placeholder in mathematical angle brackets (U+27E8, U+27E9) in the exported tree: the internal-references scanner refuses them | ☐ |
| 10 | **Changelog and versions** | `CHANGELOG.md` has the `0.1.0-beta.2` section with its date (2026-12-03, **to be confirmed by the owner**); every package, `COMPILER_VERSION` and the SBOM are at `0.1.0-beta.2` (the release workflow refuses a tag that is not the version of every package) | ☐ |
| 11 | **Full suites on the release tree** | The container suites on the private tree that is exported (lint, unit, conformance, security, sessions, E2E, tamper), the reproducible build, and the rule 7 check (the runtime module files byte-identical to beta.1's) | ☐ |
| 12 | **CI green on the pull request** | `.github/workflows/ci.yml` passes on the pull request on `IntiOps/luxel`, and again on `main` after the owner merges it | ☐ |

## Commands

### 1. Export the final tree (orchestrator, from the private repository's main checkout)

**Before step 1, gate 11 is ticked** (the container suites, the reproducible build and the rule 7 check on the
private tree that is exported); the script below runs only a subset of the suites and does not replace it.

Run steps 1 to 3 as one bash script with `set -euo pipefail`, one command per line: no `&&` lists, which `set -e`
does not stop on (a failure inside a list that is not its last command is ignored). Every scan, build and check
below then stops the procedure when it fails, before anything is pushed. Paths are absolute, so the steps do not
depend on the directory they are run from.

```sh
set -euo pipefail
PRIVATE=/path/to/the/private/checkout        # the private repository's main checkout
EXPORT="$PRIVATE/../luxel-public"            # where scripts/export-public.mjs writes (one commit, no history)
WORK=$(mktemp -d)                            # the clone of IntiOps/luxel and the PR body
export LUXEL_EXPORT_PRIVATE_TERMS=/path/outside/the/repository   # read by the exporter AND the scanner
test -s "$LUXEL_EXPORT_PRIVATE_TERMS"
cd "$PRIVATE"
test -z "$(git status --porcelain)"          # clean; the export reads HEAD, never the working tree
node scripts/export-public.mjs --force
node scripts/scan-internal-refs.mjs "$EXPORT"
cd "$EXPORT"
gitleaks git --redact .
gitleaks dir --redact .
trufflehog git file://. --no-verification --no-update --fail --json --exclude-paths .trufflehog-exclude.txt \
  > "$WORK/trufflehog-export.json"            # raw output stays local: it would hold a found value
```

gitleaks runs with `--redact`; TruffleHog has no redaction, so its JSON goes to a file in `$WORK` that is never
shared: only the number of findings (0) is reported. The private-terms file stays outside the repository and is passed by path only, through the exported variable, so
that the exporter rewrites its terms and the scanner looks for them; it must list every private name the tracked
sprint records may contain (the private development repository and the private demo among them), since neither
script's built-in rules know them. Every scan must report 0 findings
(the allow-listed test fixtures are documented in `.gitleaks.toml`); a finding stops the procedure.

### 2. Check the export builds and passes the suites

```sh
cd "$EXPORT"
npm ci
npx tsc -b
npm run bundle -w @luxel-framework/runtime
npm --prefix examples ci
npm run build
npm run lint
npm run test:unit
npm run test:conformance
npm run pack:local -- --out "$WORK/packs"
node examples/bench/create-luxel-check.mjs --packs "$WORK/packs" --work "$WORK/create"
mkdir "$WORK/unpacked"                                              # what ships: the ten tarballs, unpacked
for f in "$WORK"/packs/*.tgz; do mkdir "$WORK/unpacked/$(basename "$f" .tgz)"; tar -xzf "$f" -C "$WORK/unpacked/$(basename "$f" .tgz)"; done
test "$(ls "$WORK/unpacked" | wc -l)" -eq 10
node "$PRIVATE/scripts/scan-internal-refs.mjs" "$WORK/unpacked"
gitleaks dir --redact "$WORK/unpacked"
trufflehog filesystem "$WORK/unpacked" --no-verification --no-update --fail --json > "$WORK/trufflehog-tarballs.json"
( cd "$WORK/packs" && sha256sum *.tgz ) | tee "$WORK/packs.sha256"   # reported with the PR (step 5 compares)
```

The tarballs hold compiled files that the source scans of step 1 never saw; each of the three scans must report
0 findings on them too.

### 3. A new commit on top of `a5e2869`, delivered as a pull request (orchestrator; no force push)

`main` of `IntiOps/luxel` is protected and holds `a5e2869`, the release commit of `0.1.0-beta.1`. The beta.2 export
is **one new commit whose parent is `a5e2869` and whose tree is the scanned export's tree**, on a branch, delivered
as a pull request. Nothing is force-pushed and no history is rewritten. Each check below stops the procedure if it
fails, before the push:

```sh
BASE=a5e286996b3eed9238b5f197446066b4b7db5a5a
git clone git@github.com:IntiOps/luxel.git "$WORK/luxel-pr"
cd "$WORK/luxel-pr"
test "$(git rev-parse origin/main)" = "$BASE"                       # main is still beta.1's release commit
git switch -c release/0.1.0-beta.2 "$BASE"
git fetch "$EXPORT" main                                            # the scanned export (step 1)
git read-tree -u --reset FETCH_HEAD                                 # index and files become the export's tree
git -c user.name="Luxel authors" -c user.email=luxel-authors@users.noreply.github.com \
  commit -q -m "Luxel 0.1.0-beta.2"                                 # add --signoff if protection requires it
test "$(git rev-parse 'HEAD^{tree}')" = "$(git rev-parse 'FETCH_HEAD^{tree}')"   # the scanned tree
test "$(git rev-list --parents -n 1 HEAD | cut -d' ' -f2-)" = "$BASE"          # one parent: a5e2869
awk '/^## \[0\.1\.0-beta\.2\]/{f=1;next} /^## \[/{f=0} f' CHANGELOG.md > "$WORK/pr-body.md"
test -s "$WORK/pr-body.md"
git push origin release/0.1.0-beta.2
gh pr create --repo IntiOps/luxel --base main --head release/0.1.0-beta.2 \
  --title "Luxel 0.1.0-beta.2" --body-file "$WORK/pr-body.md"
git rev-parse HEAD 'HEAD^{tree}'                                    # reported to the owner
```

The pull request's CI must be green (gate 12). The orchestrator reports the commit, its tree hash and the scans
in the progress log and stops: it does not merge.

### 4. The owner merges and tags

The owner reads and merges the pull request. Whatever the merge method, the tree of the commit on `main` must be
the scanned export's tree (`git rev-parse HEAD^{tree}` equals the tree hash the orchestrator reported), and CI must
be green on `main` before the tag. The tag is made as for beta.1, on the owner's Mac, in a fresh clone, signed as
`luxel@intiops.dev` with the dedicated SSH key, on the commit whose tree was checked, named explicitly
(`docs/release/owner-checklist-0.1.0-beta.2.md`, step 5, has the full commands, including the allowed-signers file
that `git tag -v` needs):

```sh
COMMIT=MERGED_COMMIT_WITH_GREEN_CI                   # the exact commit whose CI on main was checked
test "$(git rev-parse origin/main)" = "$COMMIT" \
  && test "$(git rev-parse "$COMMIT^{tree}")" = "TREE_HASH_FROM_THE_ORCHESTRATOR" \
  && git tag -s v0.1.0-beta.2 -m "Luxel 0.1.0-beta.2" "$COMMIT" \
  && git tag -v v0.1.0-beta.2 \
  && git push origin v0.1.0-beta.2
```

The push is the last link of one `&&` chain, so it runs only if `main` is still the commit whose CI was checked,
its tree is the scanned one, and the signing and the signature check succeeded, in any shell.

### 5. Publication: trusted publishing (OIDC) only

The tag starts `release.yml`: build and test, pack the ten packages, wait for the owner's approval of the `npm`
environment (**before approving, the owner checks the tarballs the run will publish**, below), publish each with provenance through OIDC (`npm publish <tgz> --provenance --access public --tag beta`),
sign the template app's build manifest with Sigstore (keyless) and verify it, and create a **draft** GitHub release
marked pre-release. With no `NPM_TOKEN` secret the workflow prints "no bootstrap token: npm publish has trusted
publishing (OIDC) only".

The workflow packs the ten tarballs again from the tagged tree and hands them to the publish job as the run's
`release` artifact. While the run waits for approval, the owner downloads that artifact and compares it with the
SHA-256 list of the tarballs scanned in step 2 (reported by the orchestrator with the pull request):

```sh
D=$(mktemp -d) \
  && gh run download RUN_ID --repo IntiOps/luxel --name release --dir "$D" \
  && ( cd "$D/packs" && sha256sum *.tgz ) > "$D/run.sha256" \
  && test "$(wc -l < "$D/run.sha256")" -eq 10 \
  && diff SCANNED_PACKS_SHA256_FILE "$D/run.sha256" \
  && echo "the run publishes the scanned tarballs"
```

If the line is printed, approve. If the hashes differ (the build is meant to be reproducible, but the pack's bytes
were not compared across machines before), do not approve yet: the orchestrator unpacks and scans the run's ten
tarballs with the three scans of step 2 and reports; approve only on 0 findings. If neither is possible, reject the
deployment: nothing is published.

If one package's trusted publisher is missing or wrong, its publish fails and the job stops there. `release.yml`
does not skip a version that is already on the registry, and npm refuses to publish over an existing version, so a
partly published run cannot simply be re-run: fix the configuration and decide with the orchestrator how to publish
the rest.

### 6. Check what was published, then publish the release

```sh
ok=1
for p in @luxel-framework/check @luxel-framework/cli @luxel-framework/compiler @luxel-framework/gateway \
         @luxel-framework/postgres @luxel-framework/protocol @luxel-framework/runtime @luxel-framework/server \
         @luxel-framework/ui create-luxel; do
  echo "$p: $(npm view "$p" dist-tags --json | tr -d ' \n')"
  beta=$(npm view "$p" dist-tags.beta) || beta=
  test "$beta" = 0.1.0-beta.2 || { echo "$p: beta is '$beta', not 0.1.0-beta.2"; ok=0; }
  type=$(npm view "$p@0.1.0-beta.2" dist.attestations.provenance.predicateType) || type=
  case "$type" in https://slsa.dev/provenance/*) ;; *) echo "$p: NO PROVENANCE ($type)"; ok=0 ;; esac
done
test "$ok" = 1 \
  && D=$(mktemp -d) \
  && cd "$D" \
  && env -u LUXEL_PACKAGES npm create luxel@beta luxel-smoke \
  && cd luxel-smoke \
  && npm install \
  && npm run build \
  && npm audit signatures \
  && gh release download v0.1.0-beta.2 --repo IntiOps/luxel \
       --pattern 'luxel-template-provenance.json' --pattern 'luxel-template-provenance.json.sigstore.json' \
  && cosign verify-blob \
       --bundle luxel-template-provenance.json.sigstore.json \
       --certificate-identity https://github.com/IntiOps/luxel/.github/workflows/release.yml@refs/tags/v0.1.0-beta.2 \
       --certificate-oidc-issuer https://token.actions.githubusercontent.com \
       luxel-template-provenance.json \
  && echo "provenance of the ten, smoke app, signatures and Sigstore: ok"
```

The loop prints each package's dist-tags and requires `beta` to be `0.1.0-beta.2` and an SLSA provenance
attestation for that version (a failed lookup counts as missing). The chain after it runs only if all ten have one, in a new empty directory,
without `LUXEL_PACKAGES` (which would make the app use local tarballs): the smoke app from the registry,
`npm audit signatures` inside it, then the two Sigstore files (assets of the draft GitHub release) and their
verification. The check is good only if it ends with the `ok` line.


**`beta` and `latest`.** Expected for each package: `beta` at `0.1.0-beta.2`. `latest` was set to `0.1.0-beta.1` by
the first publication (verified on 2026-12-03, record below). npm's documentation says publishing sets `latest`
"unless the `--tag` option is used" (https://docs.npmjs.com/cli/v11/commands/npm-dist-tag), so after this publish
`latest` is expected to stay at `0.1.0-beta.1`, and `npm create luxel` without a tag would then install beta.1. Not
verified until it is published: read both tags in the loop above. Moving `latest` to `0.1.0-beta.2`
(`npm dist-tag add <pkg>@0.1.0-beta.2 latest` for each of the ten) is the owner's decision; `release.yml` does not
do it. The documented command stays `npm create luxel@beta`.

Then publish the draft GitHub release, marked as a pre-release, and update luxel.intiops.dev (the owner's side).

## Known limit (accepted by the owner for beta.2)

- **The release run's tarballs are downloadable before the owner's approval.** `release.yml`'s build job uploads the
  packed tarballs as the run artifact `release` before the `npm` environment's approval, so they can be downloaded
  even if the deployment is then rejected. Accepted for `0.1.0-beta.2` (owner, 2026-12-03,
  `docs/sprints/12.4-owner-decisions-2026-12-03f.md`): the tarballs are built from the tagged commit, which is
  public when the run starts, and hold nothing that is not in the public source; their SHA-256 are compared with
  the scanned tarballs before approval (step 5). Blind review `RELg` reported it as a blocker; the owner overruled
  that one finding. To be fixed in `0.1.0-beta.3`: nothing that would be published is uploaded before approval;
  the publish job packs after approval and checks the hashes against the scanned list (its own blind review).

## From 0.2.0-beta.1 on: the approval gate in `release.yml` (Sprint 13.5, A3)

### Prepare the scanned tarballs

1. From the private checkout, run `node scripts/export-public.mjs --force --without-scanned-packs` to make the
   preliminary export. Run the source scans in step 1 above.
2. Build and pack inside the export with Node **26.13.1**. Use the paths and shell settings from step 1.

   ```sh
   cd "$EXPORT"
   umask 022
   npm ci
   npx tsc -b
   npm run bundle -w @luxel-framework/runtime
   npm run pack:local -- --out "$WORK/packs"
   ```

3. Unpack and scan the ten tarballs as in step 2 above. After the scans pass, record one SHA-256 per tarball.

   ```sh
   mkdir -p "$EXPORT/release"
   (
     cd "$WORK/packs"
     for name in *.tgz; do sha256sum -- "$name"; done
   ) | LC_ALL=C sort > "$EXPORT/release/scanned-packs.sha256"
   ```

4. Copy `release/scanned-packs.sha256` into the private checkout and commit it on the release ref. Run
   `node scripts/export-public.mjs --force` from that ref. The export gate checks the checksum list and the
   exporter includes it in the final export commit. Repack the final export with the same commands and compare
   its hashes with the committed list. Carry that list into the pull request and the commit the owner tags.

### What the workflow checks

- **Four jobs:**
  - `build`: tests only. It uploads nothing and targets no environment.
  - `pack`: needs the `npm` environment (**approval 1**). No OIDC permission. It installs, builds and packs. Then
    it runs **the canonical check**:
    - the folder holds exactly the version's ten tarballs, as regular files, and nothing else;
    - the list in the tagged commit is exactly their `sha256sum` records, line for line.

    It builds and signs the template app, runs the check again, and checks that the artifact holds only the ten
    tarballs and the template manifest. Only then does it upload the run's `release` artifact. A difference stops
    the job: nothing is uploaded and nothing is published.
  - `publish`: needs the `npm` environment again (**approval 2**) and holds `id-token: write`. It runs no
    install, build or other third-party code. It downloads `pack`'s own upload by its artifact id, runs the
    canonical check, and publishes with OIDC only (`npm publish --ignore-scripts`).
  - `sign`: downloads the same upload by id and runs the canonical check before it attaches the tarballs to the
    draft release.
- **Why two approvals:** the code that installs and builds (third-party packages) never runs in the job that can
  obtain a publish credential. Approve the first when the run asks. Approve the second once `pack` is green: its
  log shows the hash check. The manual comparison of step 5 still works on the artifact and is optional.
- **No npm token of any kind.** The bootstrap path (`NPM_TOKEN`, "no bootstrap token: …") is gone. The workflow
  reads no repository secret; `tests/conformance/release-gate.test.mjs` fails if one comes back. As before, the
  `sign` job uses the token GitHub issues to every run (`github.token`) to create the draft release.
- **A new package** (one not yet on the registry) is not published by `release.yml`. Its first version is a
  separate, manual procedure by the owner, decided case by case. Check on npmjs.com how a trusted publisher is set
  up for a package that does not exist yet: this was not verified.
- **Verified so far:**
  - the static test on `release.yml` (`tests/conformance/release-gate.test.mjs`). It fails on beta.2's workflow
    and on each broken variant tried: an inline `id-token`, a commented-out check, a `secrets[...]` reference, an
    upload in `build`, an install in `publish`, a download by name, a weaker check, a publish without
    `--ignore-scripts`.
  - the dry runs under `act` (H-RELEASE-GATE), positive and negative, in scratch clones of this branch, never
    pushed. Each clone carries:
    - a list made from the clone's own packs;
    - a publish registry pointed at a closed local port;
    - artifact actions v4, because `act`'s server does not handle v7;
    - the pinned hash of that copy.

    Results, the workflow version they ran on, and the limits are in the Sprint 13.5 report. The real list comes
    from the scanned export, as described above.

  How GitHub asks for the two approvals was not checked against its current screens.

## If something goes wrong

- A bad package version: `npm deprecate @luxel-framework/<pkg>@0.1.0-beta.2 "<reason>"` and release
  `0.1.0-beta.3` under the same dist-tag `beta`; unpublishing is limited by npm's policy and breaks installs.
- A leaked internal reference in the pull request: close it unmerged, delete the branch, fix the export and open a
  new one. After the merge, `main` is protected: fix forward and record it.
- Incident procedures for keys, sessions and builds: `docs/security/incident-response.md`.

---

## Record: 0.1.0-beta.1 (history; kept as written for that release)

Everything below is the checklist of the first public release, kept unchanged as the record of what was done and
what happened. It is not the procedure for `0.1.0-beta.2`: that is above. (Its headings are one level lower than
in the original.)

## Release checklist: Luxel 0.1.0-beta.1 (the first public release, a beta)

The first public release is a beta (owner, 2026-12-03, `docs/sprints/12.3-owner-decisions-2026-12-03h.md`,
point 13): every package and `create-luxel` at **`0.1.0-beta.1`**, tag **`v0.1.0-beta.1`**, npm dist-tag
**`beta`**, and the GitHub release marked **pre-release**. Users install it with `npm create luxel@beta`.
The meaning is unchanged: no external security review, not "production ready".

The owner's gates before anything is published. Nothing in this repository publishes by itself: the
export, the push, the tag, the npm publication and the Sigstore signature are run by the owner, in
this order, after every gate is checked. Tick each box with the date and who checked it.

### Gates

| # | Gate | How it is checked | Done |
|---|---|---|---|
| 1 | **External security review** (H-EXTERNAL-REVIEW) | The review of `docs/security/review-pack/` is commissioned and its high and critical findings are fixed, each with a regression test (`docs/security/CHANGELOG.md`). If the owner decides to publish the beta (0.1.0-beta.1) before the review, `README.md` and `docs/claims.md` keep saying "no external security review" | ☐ |
| 2 | **H-DX-EXTERNAL** | Run with outside developers as `docs/dx-external/protocol.md` describes; the result goes to `docs/claims.md` (claimed or not claimed) | ☐ |
| 3 | **License confirmed** | The owner confirms Apache-2.0 (`LICENSE`, `NOTICE`, every package's `license` field) and the copyright line "The Luxel Authors", and that the owner has the right to release every file of the export under it (third-party files keep their own notices) | ☑ 2026-12-03, owner (`docs/sprints/12.3-owner-decisions-2026-12-03c.md`, point 7) |
| 4 | **GitHub organization `IntiOps`** | The repository `IntiOps/luxel` exists (empty), with private vulnerability reporting enabled (Settings → Code security), branch protection on `main` (CI required, signed-off commits), and an environment `npm` that requires the owner's approval | ☐ |
| 5 | **npm organization `luxel-framework`** (scope `@luxel-framework`; the name `luxel` was taken) | Created by the owner on 2026-12-03 (`docs/sprints/12.3-owner-decisions-2026-12-03d.md`, point 9). The nine scoped packages are published as `@luxel-framework/<name>`; the unscoped `create-luxel` belongs to the owner's account or that organization; two-factor authentication required. **The tree is renamed to the new scope before the export** (Sprint 12.3 queue); until that change is merged, package names in the tree still say `@luxel-framework/` | ☑ 2026-12-03, owner: organization `luxel-framework` created, two-factor authentication on (`docs/sprints/12.3-owner-decisions-2026-12-03h.md`, point 14). Not part of this tick and still to do: the rename of the tree to the new scope (the orchestrator, queue step 5b); the name `create-luxel` is taken only by its first publication (release day); the trusted-publishing bootstrap is gate 6 |
| 6 | **Trusted publishing configured** | On npmjs.com, each of the ten packages names `IntiOps/luxel`, workflow `release.yml`, environment `npm` as its trusted publisher. No npm token is stored in GitHub. **Bootstrap approved by the owner (2026-12-03, twelfth set):** npm configures a trusted publisher only for a package that already exists (`npm trust`: "The package you're configuring must already exist on the npm registry"), so the FIRST release uses a granular token: publish-only, limited to `@luxel-framework/*` and `create-luxel`, valid for one day, created so that it can publish without a second factor (the organization requires 2FA; npm's token form has a "bypass 2FA" setting for automation — check its wording when you create it), stored by the owner as the secret **`NPM_TOKEN` of the `npm` environment** (not a repository secret). The workflow hands it only to the publish of a package that has no version on the registry (a 404); a package that exists is published through OIDC alone. `release.yml` reads it only in the publish step and only when it is set; without it the workflow publishes through OIDC as before; `--provenance` and `id-token: write` stay, so provenance is produced in both cases. No token is in the tree. **Right after the first publication, in this order:** (1) revoke the token on npmjs.com; (2) delete the `NPM_TOKEN` secret of the `npm` environment; (3) on each of the ten packages configure the trusted publisher — repository `IntiOps/luxel`, workflow `release.yml`, environment `npm` (the fields are case-sensitive; npm expects a new configuration to see a successful publish within 2 days — check that limit on the page when you configure it); (4) write the date here. **Not verified, check when you create the token:** whether npm lets a granular token name the unscoped `create-luxel` before that package exists (the organization scope does not cover it). If it does not: either give the one-day token write access to all packages of your account, or publish `create-luxel`'s first version in a second run after the nine scoped packages. The workflow's token path was NOT RUN (it cannot be, without publishing); it was simulated in a shell with a stub `npm` and a stub `curl` (no token, a blank token, a token with packages that exist and do not, an unreachable registry), and the registry's 404 and 200 were checked with public names **Record, 2026-12-03 (owner's side): the first publication was made with the bootstrap token** (release run 47122245929, fourth attempt; ten packages at `0.1.0-beta.1`, provenance on all ten). What the earlier attempts showed about the token: it needs the "bypass 2FA" setting (attempt 2: E403 without it) and write access to the new organization-scoped packages (attempt 3: E404 on PUT without it). **Token revocation and deletion of the `NPM_TOKEN` secret: being done by the owner on 2026-12-03; not confirmed in this file — write the date here when done.** **Trusted publishers: NOT configured yet, on purpose** — a new configuration expires if it is not used within 2 days, so configure the ten right before the `0.1.0-beta.2` release. **For beta.2:** npm printed "npm tokens that bypass 2FA are being restricted for account changes and direct publishing" (gh.io/npm-gat-bypass2fa-deprecation), so the token path may not be available again: beta.2 should publish through trusted publishing only | ☐ (first publication done; revocation and trusted publishers open) |
| 7 | **Domain `luxel.dev`** | Registered by the owner; nothing in the packages depends on it yet (homepages point at GitHub). The conduct contact in `CODE_OF_CONDUCT.md` is `luxel@intiops.dev` (owner, 2026-12-03); the owner checks that the address receives mail **Confirmed by the owner on 2026-12-03: the mailbox `luxel@intiops.dev` receives mail** (`docs/sprints/12.4-owner-decisions-2026-12-03.md`, point 1) | ☑ 2026-12-03, owner |
| 8 | **Export scan reviewed** | The export is re-run on the final tree and its scans give 0 real findings (below); the owner reads `docs/release/export-scan.md`, the export summary and a sample of rewritten files (claims, sprint reports, the lab's pilot-inspired views) | ☐ |
| 9 | **Sprint 12 numbers** | Every ⟨S12: …⟩ placeholder in `README.md` and `docs/launch/` is replaced by a measurement in `docs/claims.md` with its conditions, or the line is removed | ☐ |
| 10 | **Changelog** | `CHANGELOG.md` has the release date; every package is at the version of the tag (the release workflow refuses otherwise) | ☐ |
| 11 | **CI green on the export** | After the push (step 3 below), `.github/workflows/ci.yml` passes on `main` of `IntiOps/luxel` | ☐ |

### Commands (run by the owner)

#### 1. Export the final tree (from the private repository's main checkout)

```sh
git status                                   # clean; the export reads HEAD, never the working tree
node scripts/export-public.mjs --force       # → ../luxel-public, one commit, no history
node scripts/scan-internal-refs.mjs ../luxel-public
( cd ../luxel-public && gitleaks git --redact . && gitleaks dir --redact . )
( cd ../luxel-public && trufflehog git file://. --no-verification --no-update --fail \
    --exclude-paths .trufflehog-exclude.txt )
```

Run it on the owner's machine (the scanner also looks for the git identity and the OS user name of
whoever runs it), or put any other private term in a file outside the repository and pass it with
`LUXEL_EXPORT_PRIVATE_TERMS=<file>`. Every scan must report 0 findings (the allow-listed test fixtures
are documented in `.gitleaks.toml`).

#### 2. Check the export builds and passes the suites

```sh
cd ../luxel-public
npm ci && npx tsc -b && npm run bundle -w @luxel-framework/runtime
npm --prefix examples ci && npm run build
npm run lint && npm run test:unit && npm run test:conformance
npm run pack:local -- --out /tmp/luxel-packs
node examples/bench/create-luxel-check.mjs --packs /tmp/luxel-packs --work /tmp/luxel-create
```

#### 3. Push the public repository

```sh
cd ../luxel-public
git remote add origin git@github.com:IntiOps/luxel.git
git push -u origin main
```

Wait for CI (gate 11).

#### 4. Tag the release

```sh
git tag -s v0.1.0-beta.1 -m "Luxel 0.1.0-beta.1"
git tag -v v0.1.0-beta.1
git push origin v0.1.0-beta.1
```

The tag's signing identity (`luxel@intiops.dev`, a dedicated SSH key, repo-local configuration in a
fresh clone on the owner's Mac) and the exact commands that set it up are in
`docs/release/owner-checklist-0.1.0-preview.md`, step 9. Run the commands above only in that clone.

The release workflow builds and tests, packs the ten packages, waits for the owner's approval of the
`npm` environment, publishes them with provenance (`npm publish <tgz> --provenance`, OIDC), signs the
template app's build manifest with Sigstore (keyless, recorded in the public Rekor log), verifies the
signature against the workflow's identity, and creates a **draft** GitHub release with the tarballs,
the manifest, its signature bundle, signature and certificate.

For a prerelease tag such as `v0.1.0-beta.1` the workflow publishes every package under the npm
dist-tag its version names (`npm publish <tgz> --provenance --access public --tag beta`), never under
the default tag, and creates the draft GitHub release marked **pre-release**. The dist-tag and the
pre-release mark are derived from the tag; a plain `vX.Y.Z` tag publishes under npm's default tag as
before. This change to `release.yml` was simulated in a shell and was not run under `act` or on GitHub
(`docs/release/ci-local-check.md` describes the earlier workflow).

**Verified on 2026-12-03 (owner's side, first publication):** the registry set **both** `beta` and `latest` to
`0.1.0-beta.1` on each package's first publish under `--tag beta`. So `npm create luxel` without a tag installs the
beta. The two paragraphs below are kept as written before the publication.

**On a package's first publish the registry may also point `latest` at `0.1.0-beta.1`** (it is the only
version there is). Not verified: check after publishing with `npm view <pkg> dist-tags` for each of the ten.

**The one thing NOT verified:** what the npm registry does with `latest` when a package's FIRST version is published with
`--tag beta`. npm's documentation says "Publishing a package sets the `latest` tag to the published
version unless the `--tag` option is used" (https://docs.npmjs.com/cli/v11/commands/npm-dist-tag) and,
of `npm publish`, that `--tag` "is the tag that will be added to the package submitted to the registry"
(https://docs.npmjs.com/cli/v11/commands/npm-publish). Neither page says anything about a first
publish or about a package that has no `latest` tag (read on 2026-12-03), so the case is not
established. The consequence either way: if the registry also sets `latest` to the beta,
`npm create luxel` without a tag installs the beta; if it does not, the package has no `latest` and
`npm create luxel` without a tag fails until a version is published or tagged as `latest`. The owner
checks it right after publishing with `npm view create-luxel dist-tags` (and
`npm view @luxel-framework/runtime dist-tags`). The documented command is `npm create luxel@beta` in both cases.

#### 5. Check what was published, then publish the release

```sh
npm view @luxel-framework/runtime@0.1.0-beta.1 dist.attestations    # provenance present for every package
npm view @luxel-framework/runtime dist-tags                         # beta: 0.1.0-beta.1
npm audit signatures                                      # in a fresh app made with npm create luxel@beta
cosign verify-blob \
  --bundle luxel-template-provenance.json.sigstore.json \
  --certificate-identity https://github.com/IntiOps/luxel/.github/workflows/release.yml@refs/tags/v0.1.0-beta.1 \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  luxel-template-provenance.json
npm create luxel@beta /tmp/luxel-smoke && cd /tmp/luxel-smoke && npm install && npm run build
```

Then publish the draft release on GitHub, marked as a pre-release, publish the article (`docs/launch/`), and the posts
(the launch post drafts (not published)).

### If something goes wrong

- A bad package version: `npm deprecate @luxel-framework/<pkg>@0.1.0-beta.1 "<reason>"` and release
  `0.1.0-beta.2` under the same dist-tag `beta`; unpublishing is limited by npm's policy and breaks
  installs.
- A leaked internal reference after the push: rewrite the public history only if nothing depends on it
  yet; otherwise fix forward and record it.
- Incident procedures for keys, sessions and builds: `docs/security/incident-response.md`.
