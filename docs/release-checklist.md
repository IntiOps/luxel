# Release checklist: Luxel 0.1.0-beta.1 (the first public release, a beta)

The first public release is a beta (owner, 2026-12-03, `docs/sprints/12.3-owner-decisions-2026-12-03h.md`,
point 13): every package and `create-luxel` at **`0.1.0-beta.1`**, tag **`v0.1.0-beta.1`**, npm dist-tag
**`beta`**, and the GitHub release marked **pre-release**. Users install it with `npm create luxel@beta`.
The meaning is unchanged: no external security review, not "production ready".

The owner's gates before anything is published. Nothing in this repository publishes by itself: the
export, the push, the tag, the npm publication and the Sigstore signature are run by the owner, in
this order, after every gate is checked. Tick each box with the date and who checked it.

## Gates

| # | Gate | How it is checked | Done |
|---|---|---|---|
| 1 | **External security review** (H-EXTERNAL-REVIEW) | The review of `docs/security/review-pack/` is commissioned and its high and critical findings are fixed, each with a regression test (`docs/security/CHANGELOG.md`). If the owner decides to publish the beta (0.1.0-beta.1) before the review, `README.md` and `docs/claims.md` keep saying "no external security review" | ☐ |
| 2 | **H-DX-EXTERNAL** | Run with outside developers as `docs/dx-external/protocol.md` describes; the result goes to `docs/claims.md` (claimed or not claimed) | ☐ |
| 3 | **License confirmed** | The owner confirms Apache-2.0 (`LICENSE`, `NOTICE`, every package's `license` field) and the copyright line "The Luxel Authors", and that the owner has the right to release every file of the export under it (third-party files keep their own notices) | ☑ 2026-12-03, owner (`docs/sprints/12.3-owner-decisions-2026-12-03c.md`, point 7) |
| 4 | **GitHub organization `IntiOps`** | The repository `IntiOps/luxel` exists (empty), with private vulnerability reporting enabled (Settings → Code security), branch protection on `main` (CI required, signed-off commits), and an environment `npm` that requires the owner's approval | ☐ |
| 5 | **npm organization `luxel-framework`** (scope `@luxel-framework`; the name `luxel` was taken) | Created by the owner on 2026-12-03 (`docs/sprints/12.3-owner-decisions-2026-12-03d.md`, point 9). The nine scoped packages are published as `@luxel-framework/<name>`; the unscoped `create-luxel` belongs to the owner's account or that organization; two-factor authentication required. **The tree is renamed to the new scope before the export** (Sprint 12.3 queue); until that change is merged, package names in the tree still say `@luxel-framework/` | ☑ 2026-12-03, owner: organization `luxel-framework` created, two-factor authentication on (`docs/sprints/12.3-owner-decisions-2026-12-03h.md`, point 14). Not part of this tick and still to do: the rename of the tree to the new scope (the orchestrator, queue step 5b); the name `create-luxel` is taken only by its first publication (release day); the trusted-publishing bootstrap is gate 6 |
| 6 | **Trusted publishing configured** | On npmjs.com, each of the ten packages names `IntiOps/luxel`, workflow `release.yml`, environment `npm` as its trusted publisher. No npm token is stored in GitHub. **Bootstrap approved by the owner (2026-12-03, twelfth set):** npm configures a trusted publisher only for a package that already exists (`npm trust`: "The package you're configuring must already exist on the npm registry"), so the FIRST release uses a granular token: publish-only, limited to `@luxel-framework/*` and `create-luxel`, valid for one day, created so that it can publish without a second factor (the organization requires 2FA; npm's token form has a "bypass 2FA" setting for automation — check its wording when you create it), stored by the owner as the secret **`NPM_TOKEN` of the `npm` environment** (not a repository secret). The workflow hands it only to the publish of a package that has no version on the registry (a 404); a package that exists is published through OIDC alone. `release.yml` reads it only in the publish step and only when it is set; without it the workflow publishes through OIDC as before; `--provenance` and `id-token: write` stay, so provenance is produced in both cases. No token is in the tree. **Right after the first publication, in this order:** (1) revoke the token on npmjs.com; (2) delete the `NPM_TOKEN` secret of the `npm` environment; (3) on each of the ten packages configure the trusted publisher — repository `IntiOps/luxel`, workflow `release.yml`, environment `npm` (the fields are case-sensitive; npm expects a new configuration to see a successful publish within 2 days — check that limit on the page when you configure it); (4) write the date here. **Not verified, check when you create the token:** whether npm lets a granular token name the unscoped `create-luxel` before that package exists (the organization scope does not cover it). If it does not: either give the one-day token write access to all packages of your account, or publish `create-luxel`'s first version in a second run after the nine scoped packages. The workflow's token path was NOT RUN (it cannot be, without publishing); it was simulated in a shell with a stub `npm` and a stub `curl` (no token, a blank token, a token with packages that exist and do not, an unreachable registry), and the registry's 404 and 200 were checked with public names | ☐ |
| 7 | **Domain `luxel.dev`** | Registered by the owner; nothing in the packages depends on it yet (homepages point at GitHub). The conduct contact in `CODE_OF_CONDUCT.md` is `luxel@intiops.dev` (owner, 2026-12-03); the owner checks that the address receives mail | ☐ (contact set 2026-12-03; the mailbox check is the owner's) |
| 8 | **Export scan reviewed** | The export is re-run on the final tree and its scans give 0 real findings (below); the owner reads `docs/release/export-scan.md`, the export summary and a sample of rewritten files (claims, sprint reports, the lab's pilot-inspired views) | ☐ |
| 9 | **Sprint 12 numbers** | Every ⟨S12: …⟩ placeholder in `README.md` and `docs/launch/` is replaced by a measurement in `docs/claims.md` with its conditions, or the line is removed | ☐ |
| 10 | **Changelog** | `CHANGELOG.md` has the release date; every package is at the version of the tag (the release workflow refuses otherwise) | ☐ |
| 11 | **CI green on the export** | After the push (step 3 below), `.github/workflows/ci.yml` passes on `main` of `IntiOps/luxel` | ☐ |

## Commands (run by the owner)

### 1. Export the final tree (from the private repository's main checkout)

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

### 2. Check the export builds and passes the suites

```sh
cd ../luxel-public
npm ci && npx tsc -b && npm run bundle -w @luxel-framework/runtime
npm --prefix examples ci && npm run build
npm run lint && npm run test:unit && npm run test:conformance
npm run pack:local -- --out /tmp/luxel-packs
node examples/bench/create-luxel-check.mjs --packs /tmp/luxel-packs --work /tmp/luxel-create
```

### 3. Push the public repository

```sh
cd ../luxel-public
git remote add origin git@github.com:IntiOps/luxel.git
git push -u origin main
```

Wait for CI (gate 11).

### 4. Tag the release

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

### 5. Check what was published, then publish the release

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

## If something goes wrong

- A bad package version: `npm deprecate @luxel-framework/<pkg>@0.1.0-beta.1 "<reason>"` and release
  `0.1.0-beta.2` under the same dist-tag `beta`; unpublishing is limited by npm's policy and breaks
  installs.
- A leaked internal reference after the push: rewrite the public history only if nothing depends on it
  yet; otherwise fix forward and record it.
- Incident procedures for keys, sessions and builds: `docs/security/incident-response.md`.
