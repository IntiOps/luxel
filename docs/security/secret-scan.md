# Secret scan (Sprint 11)

Date: 2026-12-01 (scans run 08:41–08:43 CET). Scope: the whole git history of the private repository
(every commit reachable from every local branch, remote-tracking branch and tag) and the working tree
on disk. Purpose: decide what the Sprint 12 publication (a NEW git history) must do before anything is
made public.

No secret value appears in this report: findings are identified by file, commit, line and rule only.
The raw reports were written outside the repository (the session scratchpad, `.../scratchpad/s11/supply/`)
with `--redact`, and are not committed.

## Verdict

- **No real secret was found** in the git history or in the tracked tree.
- Every finding (67 in history, 47 in the tracked tree) is a **test fixture**: placeholder VSA view
  tokens in spec fixtures and unit tests, one fake JWT in the bench, and the canaries the H-EXPOSURE
  test plants on purpose to prove that `luxel check` detects leaks.
- The PostgreSQL password that appears in `docker-compose.yml`, `.env.example`, the bench and the tests
  is the **documented local-development default** (overridable through `LUXEL_PG_PASSWORD` /
  `DATABASE_URL`), bound to `127.0.0.1:54329`. gitleaks did not flag it; it was checked separately
  (see "Manual checks").
- TruffleHog (run as a second opinion, without verification) found no verified secret and only the
  same H-EXPOSURE canaries.

## Tools and commands

| Item | Value |
|---|---|
| Primary tool | gitleaks 8.30.1 (Homebrew, `/opt/homebrew/bin/gitleaks`), default ruleset, no `.gitleaks.toml` in the repository |
| Second opinion | trufflehog 3.94.3 (Homebrew), `--no-verification` (no candidate was sent to any provider) |
| Commit scanned (HEAD of `main`) | `28f726a59bf493940a0834a4b113481e8f719ba9` |
| Refs scanned | 13 refs (`git for-each-ref`): 7 local branches (`main`, 4 `codex/*`, 2 `worktree-agent-*`) and 6 remote-tracking refs |
| Commits in scope | `git rev-list --all --count` = 131 (126 non-merge + 5 merge commits) |
| Commits scanned by gitleaks | 125 (reported by gitleaks; `git log -p` does not produce a diff for merge commits, and the one-commit difference to the 126 non-merge commits was not investigated further) |
| Bytes scanned | history ~57.2 MB; working tree ~143.5 MB |

Commands (run from the repository root; `$OUT` is the scratchpad folder outside the repository):

```sh
gitleaks git --log-opts="--all" --redact --report-format json --report-path "$OUT/gitleaks-history.json" .
gitleaks dir --redact --report-format json --report-path "$OUT/gitleaks-tree.json" .
trufflehog git file://. --no-verification --no-update --json > "$OUT/trufflehog-history.jsonl"
```

Note: gitleaks' default configuration has a built-in path allowlist (lockfiles, `node_modules`,
binary media, etc.), so `node_modules/` and `package-lock.json` were not scanned for secrets. They are
third-party content and lockfiles; their integrity is covered in `dependency-audit.md`.

## Findings in the git history (gitleaks, 67)

Rule totals: `generic-api-key` 62, `jwt` 3, `stripe-access-token` 2. Commit = the commit where gitleaks
saw the line added.

How the classification was checked (without copying values): the 29 `viewToken` values in
`specs/fixtures/{valid,invalid}` were decoded and every signature segment is a base64 placeholder
string; the 29 wire fixtures (`specs/fixtures/wire/**`) carry one single identical token constant, of
the same shape as the constants in the protocol unit test and the wire fuzz test; VSA view tokens are view-version tokens, not
authentication credentials (CLAUDE.md, decision 12), and a fixture token is only meaningful against the
test keys generated at test time. The H-EXPOSURE canaries are the provider documentation examples or
made-up strings listed in `tests/conformance/exposure.test.mjs` (cases C1–C12).

| # | File | Commit | Line | Rule | Classification | Reason |
|---:|---|---|---:|---|---|---|
| 1 | `examples/bench/bench.mjs` | `7986fdf` | 61 | `jwt` | test fixture | fake JWT the v1 baseline stored in localStorage; signature segment is a base64 placeholder word |
| 2 | `packages/protocol/test/protocol.test.ts` | `0624c2f` | 117 | `generic-api-key` | test fixture | unit/fuzz-test view-token constant, same shape as the wire fixtures |
| 3 | `packages/runtime/test/runtime-units.test.ts` | `7986fdf` | 15 | `generic-api-key` | test fixture | unit-test token constant; payload and signature are base64 placeholders |
| 4 | `packages/runtime/test/runtime-units.test.ts` | `7986fdf` | 15 | `generic-api-key` | test fixture | unit-test token constant; payload and signature are base64 placeholders |
| 5 | `specs/fixtures/invalid/01-unknown-type.json` | `7986fdf` | 10 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 6 | `specs/fixtures/invalid/02-unknown-top-level-field.json` | `7986fdf` | 10 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 7 | `specs/fixtures/invalid/03-unknown-zone-state-field.json` | `7986fdf` | 8 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 8 | `specs/fixtures/invalid/04-html-in-text.json` | `7986fdf` | 8 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 9 | `specs/fixtures/invalid/05-html-script-in-overlay.json` | `7986fdf` | 8 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 10 | `specs/fixtures/invalid/07-html-field.json` | `7986fdf` | 8 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 11 | `specs/fixtures/invalid/14-float-amount.json` | `7986fdf` | 10 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 12 | `specs/fixtures/invalid/15-unsafe-integer.json` | `7986fdf` | 10 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 13 | `specs/fixtures/invalid/16-negative-state-version.json` | `7986fdf` | 10 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 14 | `specs/fixtures/invalid/17-string-state-version.json` | `7986fdf` | 10 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 15 | `specs/fixtures/invalid/18-missing-view-id.json` | `7986fdf` | 9 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 16 | `specs/fixtures/invalid/19-bad-event-id.json` | `7986fdf` | 10 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 17 | `specs/fixtures/invalid/21-nested-payload.json` | `7986fdf` | 10 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 18 | `specs/fixtures/invalid/22-proto-key-in-zones.json` | `7986fdf` | 8 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 19 | `specs/fixtures/invalid/32-bad-protocol-version.json` | `7986fdf` | 10 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 20 | `specs/fixtures/invalid/36-response-version-mismatch.json` | `7986fdf` | 9 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 21 | `specs/fixtures/invalid/40-bidi-override-text.json` | `7986fdf` | 8 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 22 | `specs/fixtures/invalid/42-empty-zone-state.json` | `7986fdf` | 8 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 23 | `specs/fixtures/invalid/55-navigate-url.json` | `7986fdf` | 9 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 24 | `specs/fixtures/valid/05-state-transfer.json` | `7986fdf` | 8 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 25 | `specs/fixtures/valid/06-state-text-with-less-than.json` | `7986fdf` | 8 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 26 | `specs/fixtures/valid/07-state-unicode-text.json` | `7986fdf` | 8 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 27 | `specs/fixtures/valid/08-state-empty-zones.json` | `7986fdf` | 8 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 28 | `specs/fixtures/valid/11-event-transfer.json` | `7986fdf` | 10 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 29 | `specs/fixtures/valid/12-event-empty-payload.json` | `7986fdf` | 10 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 30 | `specs/fixtures/valid/13-event-boolean-payload.json` | `7986fdf` | 10 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 31 | `specs/fixtures/valid/14-response-transfer.json` | `7986fdf` | 9 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 32 | `specs/fixtures/valid/15-response-replayed.json` | `7986fdf` | 9 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 33 | `specs/fixtures/valid/23-response-navigate.json` | `7986fdf` | 9 | `generic-api-key` | test fixture | spec fixture `viewToken`: placeholder token whose signature segment is a base64 placeholder string |
| 34 | `specs/fixtures/wire/requests/invalid/02-unknown-top-level-field.json` | `545084e` | 18 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 35 | `specs/fixtures/wire/requests/invalid/13-event-boolean-payload.json` | `545084e` | 16 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 36 | `specs/fixtures/wire/requests/invalid/14-float-amount.json` | `545084e` | 16 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 37 | `specs/fixtures/wire/requests/invalid/15-unsafe-integer.json` | `545084e` | 16 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 38 | `specs/fixtures/wire/requests/invalid/16-negative-state-version.json` | `545084e` | 16 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 39 | `specs/fixtures/wire/requests/invalid/17-string-state-version.json` | `545084e` | 16 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 40 | `specs/fixtures/wire/requests/invalid/18-missing-view-id.json` | `545084e` | 16 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 41 | `specs/fixtures/wire/requests/invalid/19-bad-event-id.json` | `545084e` | 16 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 42 | `specs/fixtures/wire/requests/invalid/21-nested-payload.json` | `545084e` | 18 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 43 | `specs/fixtures/wire/requests/invalid/32-bad-protocol-version.json` | `545084e` | 16 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 44 | `specs/fixtures/wire/requests/invalid/65-param-wrong.json` | `545084e` | 14 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 45 | `specs/fixtures/wire/requests/invalid/66-param-out.json` | `545084e` | 14 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 46 | `specs/fixtures/wire/requests/invalid/67-param-injection.json` | `545084e` | 14 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 47 | `specs/fixtures/wire/requests/invalid/68-param-injection.json` | `545084e` | 14 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 48 | `specs/fixtures/wire/requests/invalid/69-param-injection.json` | `545084e` | 14 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 49 | `specs/fixtures/wire/requests/invalid/70-param-uppercase.json` | `545084e` | 14 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 50 | `specs/fixtures/wire/requests/invalid/71-param-empty.json` | `545084e` | 14 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 51 | `specs/fixtures/wire/requests/invalid/72-param-unicode.json` | `545084e` | 14 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 52 | `specs/fixtures/wire/requests/invalid/n01-event-index-out-of-range.json` | `545084e` | 12 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 53 | `specs/fixtures/wire/requests/invalid/n02-event-index-not-integer.json` | `545084e` | 12 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 54 | `specs/fixtures/wire/requests/invalid/n03-inputs-count.json` | `545084e` | 14 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 55 | `specs/fixtures/wire/requests/invalid/n04-input-over-max-length.json` | `545084e` | 15 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 56 | `specs/fixtures/wire/requests/invalid/n05-input-markup.json` | `545084e` | 15 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 57 | `specs/fixtures/wire/requests/invalid/n06-param-on-event-without-param.json` | `545084e` | 16 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 58 | `specs/fixtures/wire/requests/invalid/n07-missing-param.json` | `545084e` | 12 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 59 | `specs/fixtures/wire/requests/valid/11-event-transfer.json` | `545084e` | 15 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 60 | `specs/fixtures/wire/requests/valid/12-event-empty-payload.json` | `545084e` | 12 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 61 | `specs/fixtures/wire/requests/valid/29-event-with-param.json` | `545084e` | 13 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 62 | `specs/fixtures/wire/requests/valid/n01-inputs-at-max-length.json` | `545084e` | 14 | `generic-api-key` | test fixture | spec fixture `viewToken`: a placeholder VSA view-version token (not an authentication credential), no key material |
| 63 | `tests/conformance/exposure.test.mjs` | `2265df3` | 74 | `jwt` | test fixture | canary deliberately planted by the H-EXPOSURE test to prove `luxel check` catches it (provider documentation examples / made-up values) |
| 64 | `tests/conformance/exposure.test.mjs` | `2265df3` | 75 | `stripe-access-token` | test fixture | canary deliberately planted by the H-EXPOSURE test to prove `luxel check` catches it (provider documentation examples / made-up values) |
| 65 | `tests/conformance/exposure.test.mjs` | `9e66e0c` | 74 | `jwt` | test fixture | canary deliberately planted by the H-EXPOSURE test to prove `luxel check` catches it (provider documentation examples / made-up values) |
| 66 | `tests/conformance/exposure.test.mjs` | `9e66e0c` | 75 | `stripe-access-token` | test fixture | canary deliberately planted by the H-EXPOSURE test to prove `luxel check` catches it (provider documentation examples / made-up values) |
| 67 | `tests/security/wire-fuzz.test.mjs` | `91c8a82` | 36 | `generic-api-key` | test fixture | unit/fuzz-test view-token constant, same shape as the wire fixtures |

Summary: 67 × test fixture, 0 × real secret, 0 × local development value, 0 × false positive in the
strict sense (all are intended fake credentials, so "test fixture" is the more precise label).

## Findings in the working tree (gitleaks `dir`, 101)

The directory scan reads everything on disk, so its findings were split by `git ls-files` /
`git check-ignore`:

| Group | Findings | Files | Classification |
|---|---:|---|---|
| Tracked files (would be published) | 47 | the same files and rules as the history table above, at their current lines (spec fixtures 40, `exposure.test.mjs` 2, `runtime-units.test.ts` 2, `protocol.test.ts` 1, `wire-fuzz.test.mjs` 1, `bench.mjs` 1) | test fixture (no finding in the tracked tree is absent from the history findings) |
| Untracked: `.claude/worktrees/agent-*` (two agent git worktrees checked out inside the repository) | 48 | copies of the same test files and fixtures, plus their ignored build output | test fixture; not tracked as content (see the gitlink note below) |
| Ignored build output | 6 | `packages/{protocol,runtime}/dist/test/*.test.js` (3: compiled copies of the unit tests above); `examples/02-react-astro/dist/server/entry.mjs`, `dist-css/server/entry.mjs` and an iCloud duplicate of the latter (3: the `key` field of Astro's server manifest) | test fixture (compiled tests); local development value (the Astro `key` is generated per build by Astro, lives only in ignored, never-committed build output — `git log --all` has no `dist` path) |

The working tree also had uncommitted edits by other sessions while the scan ran (files under
`packages/cli`, `packages/gateway`, `packages/postgres`, new `tests/**/.results`); the `dir` scan covered
them as they were on disk at 08:41 and found nothing in them.

## TruffleHog cross-check (history, 6 unverified, 0 verified)

| File | Commits | Detector | Classification |
|---|---|---|---|
| `tests/conformance/exposure.test.mjs` (lines 68, 75, 79) | `9e66e0c`, `2265df3` | Postgres, Stripe, URI | test fixture (the H-EXPOSURE canaries: a made-up lab connection string to `db.lab.local`, the Stripe documentation example key, a credentials-in-URL example on `internal.example.com`) |

## Manual checks (beyond the scanners)

- **Credentialed URLs across the whole history** (`git log --all -p`, every `scheme://user:pass@host`,
  password classified without printing it): 86 + 37 occurrences use the documented local-development
  default password against `127.0.0.1:54329` (users `aegis` before the rename, `luxel` after); 3 the
  `db.lab.local` canary; 4 `example.com` documentation examples. No other password exists in history.
- **The local-development PostgreSQL password** appears in 41 tracked files (`docker-compose.yml` as the
  default of `LUXEL_PG_PASSWORD`, `.env.example`, bench scripts, test helpers, two historical docs) and in
  30 commits under its pre-rename spelling. Classification: local development value. It protects only a
  disposable container bound to loopback and is documented as non-secret.
- **Gateway keys:** `.env.example` leaves `LUXEL_VIEW_KEYS` empty; every bench script, test, `luxel dev`
  and the `create-luxel` template generate the key at run time (`randomBytes(32)` / `/dev/urandom`); the
  production host refuses to start without one. The internal pilot scripts generate their database,
  admin and `SECRET_KEY` values from `/dev/urandom` at run time. No hard-coded key was found.
- **Sensitive file names in history:** only `.env.example` (a template) and
  `specs/fixtures/valid/22-manifest-login-secret.json` (a manifest fixture for a password input; no
  secret inside). No `.env`, `.pem`, `.key`, `.p12`, `id_rsa`, `.npmrc` or credentials file was ever
  committed. `BEGIN … PRIVATE KEY` appears only as a detection pattern (`packages/check/src/exposure.ts`)
  and a truncated canary (`exposure.test.mjs`).
- **Commit metadata (not a secret, relevant to publication):** 129 of the 131 commits carry the owner's
  email (a corporate address) as author/committer; 2 carry the owner's GitHub no-reply address. The
  tracked tree also contains two gitlinks (`.claude/worktrees/agent-*`, mode 160000, added in commit
  `9f37cce`) pointing at local agent worktrees.

## What the publication (new history) must do

1. **No secret rotation is needed**: nothing real was committed. Rewriting history for secrets is not
   required; the new history is still the right vehicle because of the internal references (see
   the internal-reference inventory (not published)) and the commit metadata.
2. **Keep the test fixtures**, and add a `.gitleaks.toml` allowlist (by path: `specs/fixtures/**`,
   `tests/conformance/exposure.test.mjs`, the token constants in the protocol/runtime unit tests and
   `tests/security/wire-fuzz.test.mjs`, the fake JWT in `examples/bench/bench.mjs`) so that a public
   CI secret scan starts green and any NEW finding stands out.
3. **Keep the local-development password** but keep labelling it as such next to its definition
   (`docker-compose.yml`, `.env.example`); never reuse it outside loopback.
4. **Author the new history with the identity chosen for publication** (not the corporate email), and
   drop the two `.claude/worktrees/*` gitlinks (add `.claude/worktrees/` to `.gitignore`).
5. **Re-run both scans on the new history before the first push** (same commands, plus
   `gitleaks git` on the new repository) and attach the result to the Sprint 12 report.
