# ADR-053 — Sprint 11 bench: which number decides each criterion (fixed before measuring)

- Status: accepted (Sprint 11, 2026-12-01), before the series of record. The functional suites had
  started on the benchmark machine at `6c0fa3b`; no bytes, timing, the pilot application or reload series had.
- Changes: `examples/bench/sprint11-summary.mjs` (new), `examples/bench/provenance-cost.mjs` (new),
  the benchmark scripts (not published) and `run-fuzz-s11.sh` (new),
  the pilot harness (not published) and `prepare-pilot-s11.mjs` (new),
  `examples/bench/h2-bytes.mjs` (a read's body has no event id: `eventIdBytes` 0 for reads),
  `examples/bench/create-luxel-check.mjs` (the sign-in body of a read). Nothing changes what is
  measured for the baselines.

| Criterion | Number | Series |
|---|---|---|
| H-RENAME | Every suite green on the benchmark machine; `tests/conformance/name.test.mjs` (tracked files; it needs git, so it runs in a clone of the measured commit); H-CREATE below; sizes against Sprint 10's `runtime-manifest.json` and wire numbers, each change explained | suites, bytes |
| H-PROVENANCE | `scripts/reproducible-build.mjs` at the measured commit in two fresh containers from the same image (identical environments): equal `files`. The Mac build is reported beside them, with any difference explained. `tests/security/provenance.test.mjs`, `incident.test.mjs`, `tests/e2e/provenance.spec.mjs` green | repro, suites |
| SEC-STATIC-REVIEW | `tests/security/static-review.test.mjs`, `tests/browsers/` (Chromium, Firefox, WebKit), and no red-team finding on the sign-in left open (`docs/security/CHANGELOG.md`) | suites |
| H-READ-H2 v2 | `h2-bytes.json`, h2, second request: "C2: search", "C2: sort", "C2: change page", Luxel DOM (`03-luxel-dom`) against the lowest of the other implementations; refuted if any > 1.0 (bytes, no margin) | timing (h2) |
| SEC-READ | `tests/security/reads.test.mjs`, LUXEL-E055 tests; ADR-051 (no GET route) | suites |
| H-SPEC | `tests/conformance/spec.test.mjs` (every MUST has a fixture) and `capabilities.test.mjs` | suites |
| SEC-FUZZ-DIFF | `fuzz/diff.json`: inputs ≥ 10 000 000 and 0 discrepancies; guided: each of the three Jazzer.js targets ≥ 8 h of wall-clock fuzzing (3 h, then 5 h resumed from its corpus), no open crash | fuzz |
| H-MUTATION | `mutation/summary.json` (Stryker 10.1.1, `tests/mutation/run.mjs`): killed ÷ total over the critical groups ≥ 85 %; every survivor in a security check gets a test or a reason it is equivalent | mutation |
| H-REDTEAM | Findings by severity (`docs/security/CHANGELOG.md`); refuted if a high or critical one is open | — |
| H-SUPPLY | `docs/security/dependency-audit.md` (npm audit, lockfile integrity, runtime dependencies), `sbom.cdx.json`, `secret-scan.md`, the internal-reference inventory (not published), `SECURITY.md` | — |
| H-MODULE-BUDGETS v5 | `runtime-manifest.json`: core Brotli ≤ 8 144 B; modules ≤ 2 KiB. Both readings are reported: literal (every module), and the one of v2–v4 (modules new or grown since Sprint 10's manifest) | build |
| Provenance cost (informative) | `provenance-cost.json`: host start with and without provenance (30 runs, median), and the two checks in process | timing |
| Regression | The definitions of the sprints that verified each criterion, run by `sprint11-summary.mjs` on the Sprint 11 results (renamed copies of `sprint8/9/10-summary.mjs`). Criteria refuted when first measured (H-STREAM, H-TRANSACTIONS) are shown, not counted. The tie rule applies where a criterion compares two medians (H-DEFAULTS, H-PILOT v2 FVP and CPU, H-PUBLIC-STATIC CPU, H-BOOT-ARCH, whose "at least as fast" is "igual o mejor"); interactivity against 0.8 × Next.js is a threshold, and bytes have no margin | bytes, 4G, pilot, dev, create, suites |

## Order and isolation

1. Functional suites, the container reproducible builds, the bytes-only series and H-CREATE may run
   while the guided fuzzer runs (none is a timing series). Mutation runs after the suites, in its own
   copy of the tree (it rewrites `dist/` in place).
2. Every timing series (4G, h2 bytes, security headers, provenance cost, the pilot application, dev reload) runs only
   after the fuzzer and the mutation run have stopped, one after another. During them the other
   processes of the machine are moved to CPUs 48–95 at nice 19, recorded and restored afterwards
   (`isolation-and-restore.txt`), as in Sprint 10.
3. PostgreSQL for the suites: my own container (`a measurement container`, port 54339). The PostgreSQL
   container an earlier sprint left on the machine is not used or changed.

## H-PILOT v2 setup

As ADR-047, with the renamed pilot: Next.js `main` a commit in the private pilot repository unchanged; the pilot `origin/main` a commit in the private pilot repository
copied with `git archive` and changed only in the copy by `prepare-pilot-s11.mjs` (the rename rule,
this sprint's packages in place of the vendored ones, the login as a static public view). The same
comparable screens, seed and backend. The pilot application's repository is read only.
