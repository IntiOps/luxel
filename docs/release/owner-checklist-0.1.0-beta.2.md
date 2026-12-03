# Owner checklist — Luxel 0.1.0-beta.2

What only the owner does for `0.1.0-beta.2`, in order. The gates and the commands are in
`docs/release-checklist.md`; the decisions are `docs/sprints/12.4-owner-decisions-2026-12-03.md` (point 5),
`…-03b.md` and `…-03c.md`. The orchestrator prepares the export and opens the pull request; it never merges on
`IntiOps/luxel`, tags, publishes, or changes settings or visibility.

The release: every package and `create-luxel` at `0.1.0-beta.2`, tag `v0.1.0-beta.2`, npm dist-tag `beta`, GitHub
pre-release. No package behaviour changes (only the version); the fixes are K7, K8 (ADR-062), the development CI
and texts (`CHANGELOG.md`).

Where a step depends on how GitHub or npm work today, it says "check": nothing here was verified against their
current screens.

## Before you start

- **The date.** `CHANGELOG.md` says `## [0.1.0-beta.2] - 2026-12-03`. Confirm it or give the orchestrator another
  date before the export (the export is made from the tree that has it).
- **The beta.1 token.** Check that the bootstrap token of beta.1 is revoked on npmjs.com and that the secret
  `NPM_TOKEN` of the `npm` environment is deleted, and give the orchestrator the date for gate 6. Beta.2 does not
  use a token.

## Steps

1. **Read the pull request** "Luxel 0.1.0-beta.2" on `IntiOps/luxel`. It holds one commit on top of `a5e2869`
   (the release commit of beta.1), author `Luxel authors <luxel-authors@users.noreply.github.com>`. Read the scan
   outputs and the export summary the orchestrator gives you (gate 8), and check that the pull request's CI is
   green (gate 12).
2. **Merge it.** Any merge method keeps the scanned tree; check that `git rev-parse HEAD^{tree}` on `main` after
   the merge equals the tree hash the orchestrator reported, and wait for CI to be green on `main`. Note the full
   hash of that merged commit (`MERGED_COMMIT_WITH_GREEN_CI` in step 5): the tag goes on exactly that commit.
3. **Configure the trusted publishers**, close to the tag: a new configuration must complete its first successful
   publish within 2 days, or it expires (npm's documentation, https://docs.npmjs.com/trusted-publishers/). On
   npmjs.com, for each of the ten packages (`@luxel-framework/check`, `cli`, `compiler`, `gateway`, `postgres`,
   `protocol`, `runtime`, `server`, `ui`, and `create-luxel`): package → Settings → Trusted publishing → GitHub
   Actions, with organization or user `IntiOps`, repository `luxel`, workflow filename `release.yml`, environment
   name `npm`, and under **Allowed actions** select direct **`npm publish`**: new configurations allow only `npm
   stage publish` unless you choose it, and the workflow runs `npm publish`. Leave "Allow npm dist-tag" off.
   Publication is through trusted publishing (OIDC) only.
4. **Decide on `latest`** (it can wait until after step 7). The first publication set `latest` to `0.1.0-beta.1` on
   every package. Publishing with `--tag beta` is expected to leave `latest` there (npm's documentation; not
   verified for this case), so `npm create luxel` without a tag would keep installing beta.1. If you want `latest`
   to follow, run `npm dist-tag add <pkg>@0.1.0-beta.2 latest` for each of the ten after the publication. The
   documented command is `npm create luxel@beta` either way.
5. **Tag on your Mac, as for beta.1**: a fresh clone of `IntiOps/luxel`, the repo-local signing identity
   (`luxel@intiops.dev`, `~/.ssh/luxel_signing`, as in `docs/release/owner-checklist-0.1.0-preview.md`, step 9). The
   tag names the merged commit explicitly, after its tree is checked; push only when every line succeeded:

   ```sh
   D=$(mktemp -d) \
     && git clone git@github.com:IntiOps/luxel.git "$D/luxel-release-beta2" \
     && cd "$D/luxel-release-beta2" \
     && git config --local gpg.format ssh \
     && git config --local user.signingkey ~/.ssh/luxel_signing.pub \
     && git config --local user.email luxel@intiops.dev \
     && echo "luxel@intiops.dev $(cat ~/.ssh/luxel_signing.pub)" > .git/allowed_signers \
     && git config --local gpg.ssh.allowedSignersFile .git/allowed_signers \
     && COMMIT=MERGED_COMMIT_WITH_GREEN_CI \
     && test "$(git rev-parse origin/main)" = "$COMMIT" \
     && git log -1 --format='%H %an <%ae> %s' "$COMMIT" \
     && test "$(git rev-parse "$COMMIT^{tree}")" = "TREE_HASH_FROM_THE_ORCHESTRATOR" \
     && git tag -s v0.1.0-beta.2 -m "Luxel 0.1.0-beta.2" "$COMMIT" \
     && git tag -v v0.1.0-beta.2 \
     && git push origin v0.1.0-beta.2
   ```

   Replace `MERGED_COMMIT_WITH_GREEN_CI` with the commit noted in step 2 and `TREE_HASH_FROM_THE_ORCHESTRATOR` with the
   tree hash reported for the pull request. If `main` has moved since step 2, the chain stops: check the new
   commit's CI first. The block is
   one `&&` chain, in a new empty directory: each link runs only if every link before it succeeded, so the push
   happens only after the fresh clone, the signing setup, the commit and tree checks, the signing and the signature check (a
   good signature for `luxel@intiops.dev`) all succeed. If it stops after the tag was made, nothing was pushed;
   start again from a new directory.

6. **Check the tarballs, then approve the `npm` environment** when the release workflow asks. First compare the
   run's `release` artifact with the SHA-256 list of the scanned tarballs that the orchestrator gave you
   (`docs/release-checklist.md`, step 5, has the commands; `RUN_ID` is the release run's id). Approve only if it
   prints "the run publishes the scanned tarballs", or after the orchestrator reports 0 findings on the run's own
   tarballs; otherwise reject the deployment. The publish step should print "no bootstrap
   token: npm publish has trusted publishing (OIDC) only". If one package fails (a missing or wrong trusted
   publisher), the job stops there; do not re-run it before talking to the orchestrator: npm refuses to publish
   over a version that is already on the registry.
7. **Verify** (`docs/release-checklist.md`, step 6, which stops unless `beta` is `0.1.0-beta.2` on all ten): `npm view
   <pkg> dist-tags` for each of the ten (note what `latest` says), the provenance attestations, `npm audit signatures` and a fresh
   `npm create luxel@beta`, and the cosign verification with the identity
   `…/release.yml@refs/tags/v0.1.0-beta.2`.
8. **Publish the GitHub draft release**, marked as a pre-release.
9. **Update luxel.intiops.dev** (your side) to `0.1.0-beta.2`.

## Still open after beta.2, and not hidden by it

- The external security review (gate 1) and the outsider session (gate 2).
- D8 (`luxel deploy init`, `luxel doctor`) and D5 + D6 (diagnostics, with the fixes of the nine exposure gaps
  S12.3-D5-1 to D5-9): moved to `0.1.0-beta.3`, each once it clears blind review (criteria note 6). The nine gaps
  are open in beta.2 (`docs/security/CHANGELOG.md`).
- C13 (chart columns), C3 (record links) and the rows of criteria notes 2 and 4: open, moved by the owner.
