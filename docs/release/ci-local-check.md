# Local check of the GitHub Actions workflows (Sprint 12)

Date: 2026-12-02. The workflows in `.github/workflows/` were written for the public repository and
have **not run on GitHub**. They were checked locally with [act](https://github.com/nektos/act) on a
fresh clone of the exported tree. Nothing was pushed, published, signed against a public service or
uploaded.

## Environment

| Item | Value |
|---|---|
| Host | macOS on Apple silicon (arm64), Docker Engine 29.9.3 |
| act | 0.2.99 (Homebrew), `--container-architecture linux/arm64` |
| Runner image | `catthehacker/ubuntu:act-24.04` (for `ubuntu-24.04`) |
| Node.js in the jobs | 26.13.1, installed by `actions/setup-node` (pinned in the workflows) |
| cosign | v3.1.6 (Homebrew), for the signing commands only |

Commands, from the clone's root:

```sh
act -l -W .github/workflows/ci.yml
act -l -W .github/workflows/release.yml
act push -W .github/workflows/ci.yml -j <job> \
  -P ubuntu-24.04=catthehacker/ubuntu:act-24.04 --container-architecture linux/arm64
```

## Results

| Workflow / job | Result under act | Notes |
|---|---|---|
| `ci.yml` and `release.yml` parse | ✅ | `act -l` lists 6 CI jobs and the 3 release jobs (build → publish → sign) |
| `ci.yml` / **unit** | ✅ succeeded (66 s) | checkout, setup-node, `npm ci`, framework build, `test:unit` 74/74 |
| `ci.yml` / **lint** | ❌ failed on one line, then ✅ | `npm run lint` fails on `packages/gateway/src/support.ts:358` (`noControlCharactersInRegex`: the text-normalization pattern lists the control characters it removes). The same error fails `npm run lint` outside act; it must be fixed (or the line annotated) before CI can be green. With that one line suppressed in a scratch copy only, the job succeeded: biome, the repository rules and `tsc -b` pass |
| `ci.yml` / **conformance** | ✅ succeeded (43 s) | full build including the lab; `test:conformance` 83/83 |
| `ci.yml` / **create-luxel** | ✅ succeeded (63 s), after a fix | First run: the template's E2E could not launch Chromium (the runner lacked its system libraries). Fixed in the workflow with `npx playwright install-deps chromium` before the check. Then H-CREATE from the packed 0.1.0 tarballs: install, build, `luxel check` 0 errors 0 warnings, E2E passed, 10/10 security items, ASEF = 0, no file of the app edited |
| `ci.yml` / **security** | ⚠️ ran, 331/333 | Ran with the job container on the host network (`--container-options "--network host"`) so that the PostgreSQL started by `npm run db:up` was reachable. Two failures: (1) the mXSS test needs Firefox and WebKit, which the job did not install: **fixed** in the workflow (`npx playwright install --with-deps chromium firefox webkit`), not re-run under act; (2) `tests/security/authz-matrix.test.mjs` reports `403` for some allowed role × event pairs; it fails the same way outside act on the same tree (not a workflow problem; to be investigated in the code before release) |
| `ci.yml` / **e2e** | not run under act | It needs PostgreSQL, three browsers and the lab's servers on fixed ports; act on arm64 with Docker Desktop networking is not a faithful stand-in. NOT TESTED in this check, under act or outside it; the first run on GitHub is the check |
| `release.yml` / **build** | not run under act | Its steps are the CI steps above plus `pack:local` and the template signing. The signing commands were run locally (below) |
| `release.yml` / **publish**, **sign** | cannot be checked locally | See below |

## What cannot be checked locally, and why

- **npm trusted publishing (OIDC) and provenance.** `npm publish --provenance` exchanges the job's
  GitHub OIDC token (`id-token: write`) for a short-lived npm credential, and npm verifies that the
  token was issued by GitHub Actions for the repository and workflow configured as the package's
  trusted publisher. act cannot mint a GitHub OIDC token, and the packages and their trusted-publisher
  settings do not exist yet. Nothing here can stand in for it without publishing. What was checked:
  the tarballs that would be published (`npm run pack:local`): file lists, manifests, licenses, and
  scans (0 findings), and that npm in the job is at least 11.5.1.
- **Keyless Sigstore signing (`cosign sign-blob` against Fulcio and Rekor).** Keyless signing needs an
  OIDC identity (the workflow's token) for Fulcio to issue a certificate, and it records the signature
  in the public Rekor transparency log. Doing it locally would publish an entry under a personal
  identity, which is out of scope. What was checked, with no network access for cosign (a dead proxy):
  - the template app's build manifest is produced exactly as the workflow does it: `luxel keygen`,
    `luxel sign` (15 build files, 19 served files), `luxel verify` ok. This found a real bug: the
    workflow used `release-v0.1.0` as the key id, which `luxel keygen` refuses (a key id has no dots);
    fixed (`--kid release`);
  - cosign 3 no longer has `--output-signature` / `--output-certificate`: it writes a Sigstore bundle
    (v0.3) that holds the signature, the certificate and the log entry. The workflow was changed to
    write the bundle and extract the signature and certificate from it with `jq`;
  - `cosign sign-blob` with a throw-away local key and an empty signing configuration (no Rekor, no
    timestamp authority) wrote a v0.3 bundle; `cosign verify-blob` verified it, and refused the same
    bundle for a file changed by one byte;
  - keyless `cosign sign-blob` without network fails at the first step (fetching the Sigstore trust
    root), as expected.
- **The GitHub release and the `npm` environment approval** need the repository on GitHub.

## Before the first real run

1. Fix the lint error above (gate for a green CI).
2. Investigate the `authz-matrix` failure on the release tree.
3. After the push, watch the first CI run (e2e and security with browsers have not run under act).
4. The release workflow's first run is the real check of trusted publishing and Sigstore
   (`docs/release-checklist.md`).
