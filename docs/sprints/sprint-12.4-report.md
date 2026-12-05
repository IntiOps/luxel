# Sprint 12.4 report — the beta `0.1.0-beta.2`

Sprint 12.4 had one goal: `0.1.0-beta.2`, as soon as it was ready (owner, `docs/sprints/12.4-owner-decisions-2026-12-03.md`).
It was published on 2026-12-03 (owner's record, `…-03g.md`). Day-by-day detail and every number's source:
`docs/sprints/12.4-progress.md`; rows and states: `docs/sprints/12.4-queue.md`.

## 1. In plain words

- **No package behaviour changes in beta.2.** The ten packages are beta.1's code at a new version. The nine
  runtime module files are byte-identical to beta.1's; the runtime manifest differs only in its `protocol` field.
- What beta.2 fixes is outside the packages: two lab and test problems (K7, K8), the development repository's CI,
  and texts.
- D8 (`luxel deploy init`, `luxel doctor`) and D5 + D6 (diagnostics, with the fixes of the nine exposure gaps) did
  not clear blind review in the rounds the owner allowed. They are moved to beta.3 (criteria note 6). The nine
  gaps S12.3-D5-1 to D5-9 stay open in beta.2, as in beta.1.

## 2. What was merged, in order

| Merge | What | Evidence |
|---|---|---|
| `eab9dd2` | Two agent worktrees committed as gitlinks removed from the index (the development CI failed at checkout since 2026-11-30) | the next CI run passed checkout; lint, unit, conformance, security, create-luxel passed |
| `1fb6086` | **K7**: the rate-limit E2E test runs against its own lab server (burst 30, refill 0.001/s; 0 would make the limiter send `Retry-After: Infinity`) and waits for that server's own listen line; its three assertions unchanged | blind reviews K7, K7b, K7c (no blocker); container suites clean |
| `b14997b` | **K8**: the lab's device-panel card anchored to the top (`place-items: start center`), ADR-062 (why it is neutral across 03-luxel and 05-htmx; rule 7: no published claim rests on that page's paint) | see §4; blind reviews K8fix, K8fixb (no blocker; all points applied); container suites clean on `0ee82c7` |
| `07d210b` | **Release branch**: version `0.1.0-beta.2` (ten packages, lockfiles, `COMPILER_VERSION`, SBOM), CHANGELOG, README/claims/guides/security changelog, site, release checklist, owner checklist; the version test (owner's fourth set) | §3, §5 |
| `6a6e88d`, `490fc59` | Exporter rules `T-B10` (the private repository the website deploys from) and `T-B11` (the private development repository's name), each with a fixture sample | found by the export's scans (§5) |

## 3. Tests run (real results)

- **Container suites on `main` `ff85982`** (gate 11; line 1 of `integ.log` checked):
  - security 501/501;
  - unit 201 + 1 skipped;
  - conformance 154/154;
  - sessions 24/24;
  - E2E 94 + 65;
  - tamper 43;
  - leftover hosts 0.

  Later commits on `main` before the export are the two exporter rules; scripts tests 47/47.
- **On the exported tree** (`546f27c`): lint clean, unit 199 + 1 skipped, conformance 154/154. The create-luxel
  check from the ten tarballs passed: check ok with 0 errors and 0 warnings, ASEF pass, 10 headers.
- **CI of `IntiOps/luxel`:**
  - PR #2 on `648e717` (run 47199486139): lint, unit, conformance, security, e2e, create-luxel all success.
  - `main` `53918c8` after the merge (run 47205627374): lint, unit, conformance, e2e and create-luxel success;
    security was still running when this report was written. Its result is in the progress log.
- **Version test (rule 5, owner's fourth set):** `96d4170` changed the expected values of the 9 failing tests of
  `scripts/rename-scope.test.mjs` to beta.2, with `NEW_VERSION` at beta.2. Blind review VT: one minor (a
  comment), fixed.
- **Not run in 12.4:** the a11y suite; any measurement window (none was opened); D5 + D6's container run on its
  last head `093fd95` (stopped once the owner's last review blocked).

## 4. Measurements

**K8** (diagnosis by Codex, `docs/sprints/12.4-k8-diagnosis.md`; fix measured with the same tooling,
`the working directory on the benchmark machine/k8-diag/out/H-*.jsonl`): 100 loads per series, 1 280 × 1 000 viewport, lab host with stubbed
data and a 100 ms read delay. Each server was checked in the browser before the run.

| Series | CLS > 0.02 | Maximum CLS |
|---|---:|---:|
| Control (`main` before the fix), 16× CPU | 52 | 0.1226 |
| Fix, 16× CPU | **0** | 0.0000122 |
| Fix, slow network | **0** | 0 |

- The first measurement of the fix was **invalid**: the fixed server never started, and a leftover diagnosis
  proxy answered with the unfixed page. It was set aside (`out/invalid-G/`) and run again with a start check.
- NOT MEASURED: the fix through early send, with PostgreSQL, in 05-htmx's pages, on `multi`, on other viewports
  or browsers.
- **Rule 7:** no runtime module changed; nothing was re-measured or withdrawn.

## 5. The export and the publication

- **Export** (release checklist steps 1–2, run as written under `set -euo pipefail`):
  - the first run stopped at the internal-reference scan (the website's private repository); `T-B10` fixed it;
  - a check for the private development repository's name, asked by review RELd, found it in four 12.4 lines;
    `T-B11` fixed it;
  - final scans of the export: internal references 0, gitleaks 0 / 0, TruffleHog 0; of the ten unpacked
    tarballs: 0 / 0 / 0.
- **PR commit** `648e717`: its only parent is `a5e2869`, and its tree `f00772ca…` equals the scanned export's tree.
  The owner merged it as a merge commit (`53918c8`, same tree) and tagged `v0.1.0-beta.2` on it.
- **Release run 47206071962:** build, publish and sign-and-release succeeded.
  - All ten packages are at `0.1.0-beta.2`, published through trusted publishing with a provenance attestation.
  - `beta` is `0.1.0-beta.2` on all ten; `latest` is still `0.1.0-beta.1`.
- **The registry's tarballs are the scanned tarballs:** for all ten, `dist.shasum` (SHA-1) and `dist.integrity`
  (SHA-512) equal those of the tarballs packed and scanned in step 2. Those still match the SHA-256 list
  recorded before the PR. The release run reproduced the scanned packs byte for byte.

## 6. Blind reviews (Codex; the reviewer never got the author's justification)

| Review | Subject | Outcome |
|---|---|---|
| K7, K7b, K7c | K7 | no blocker; applied; merged |
| D8k, D8l | D8 reduced | blocked twice; moved to beta.3 by the owner (second set) |
| D5D6k … D5D6o, D5D6p-src + D5D6p-tests | D5 + D6 (reviews 11–16) | review 16, split in two because the diff exceeded Codex's input limit, blocked; moved to beta.3 (owner: 16 was the last) |
| K8fix, K8fixb | K8 | no blocker; applied; merged |
| VT | the version test | one minor; fixed |
| REL … RELg | release texts and checklists (seven rounds) | every finding fixed, except RELg's blocker on `release.yml`, **overruled by the owner** for beta.2 (sixth set) |

## 7. Known limit accepted for beta.2

`release.yml`'s build job uploads the packed tarballs as a run artifact before the `npm` environment's approval,
so they can be downloaded even if the deployment is rejected. The owner accepted it for beta.2 (sixth set): the
tarballs are built from the public tagged commit and hold nothing that is not in the public source, and their
hashes are compared before approval. It is recorded in `docs/release-checklist.md` and is beta.3 row B3-3.

## 8. Not done, said plainly

- **D8 and D5 + D6:** not merged; branches kept (`claude/d8-init-doctor`, `claude/d8-deploy-doctor`,
  `claude/d5-d6-diagnostics`).
- **C13:** held all sprint, not started.
- **S6:** the first testers' reports (Discussions #1, issues on `IntiOps/luxel`) were not read or listed in 12.4.
- **GAPS.md:** the beta.3 load-policy item (B3-2) is in the queue only, not yet in GAPS.md, as the owner allowed
  ("when convenient").

## 9. Open for the owner

- **The bootstrap secret** `NPM_TOKEN` of the `npm` environment still exists (the publish job saw it and did not
  use it). Gate 6 (delete it) and the beta.1 token's revocation are open.
- Whether `latest` follows the newest beta.
- Publishing the draft GitHub release `v0.1.0-beta.2`, and luxel.intiops.dev.
- **The beta.1 public tree names the private development repository twice** (`docs/sprints/12.3-work-scheme.md`).
  Beta.2's tree no longer does.
- **The beta.3 inventory** (`12.4-queue.md`): B3-1 (the version check's source), B3-2 (load policy not enforced
  for hand-written bindings; a refused load answers 500), B3-3 (`release.yml` artifact), B3-4 (D8, D5 + D6).

## 10. Risks

- Beta.2 carries all of beta.1's open findings: no external security review, the nine exposure gaps, B3-2.
- The publish path depends on the trusted-publisher setting "direct `npm publish`", which npm no longer enables
  by default for new configurations. It worked for beta.2; a re-created configuration needs it again.
- The K8 fix was measured on one page, one browser and one viewport. Secure transfer uses the same centring
  pattern and was not measured.

## 11. Closed

Sprint 12.4 closed on 2026-12-03 with `0.1.0-beta.2` published. Per the owner's seventh set, nothing else is
started until the next sprint's plan arrives as a file; Sprints 13–14 stay paused.
