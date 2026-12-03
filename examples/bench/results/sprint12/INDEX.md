# Sprint 12 results — which file comes from where

The benchmark machine unless stated; the measurement container (`mcr.microsoft.com/playwright:v1.65.1-noble`, Node v26.13.1,
Chromium 159, vCPUs 0–47). The product code (`packages/`, `site/`) is the same in every commit named here (from
`b49a511` on); the commits between them change the bench harness and one test's environment. "dirty" in a JSON's
`meta` means untracked or rewritten test outputs in the measurement tree, not code.

| File | What | Commit | When (UTC) | Isolated |
|---|---|---|---|---|
| `logs/test:*.log`, `logs/react-mistakes.log`, `logs/real-metrics-unit.log` | Every suite (`run-sprint12.sh prepare`); the consistency and 3-node E2E re-runs are `*-rerun.log` | `3658d7b`; re-runs `e4c8854` | 12-01 | no |
| `react-mistakes.json` | The H-ERRORS corpus (26 cases) | `3658d7b` | 12-01 | no |
| `phase0-bytes.json`/`.csv`, `har/` | Bytes-only series, HTTP/1.1 (H-WIRE-A v2, H-WIRE-D, H-DASH) | `e4c8854` | 12-02 00:29 | no (bytes) |
| `create-luxel-check.json` | H-CREATE from the 0.1.0 tarballs (`npm run pack:local`) | `e4c8854` | 12-02 00:50 | no |
| `reproducible-build-container.json` | H-REPRO-CROSS, linux-x64 | `3658d7b` | 12-02 | no |
| `reproducible-build-mac.json` | H-REPRO-CROSS, darwin-arm64 (this Mac) | `3658d7b` | 12-02 | — |
| `pilot/pilot-real.json`/`.csv`, `pilot/pilot-patch.json`, `pilot/seed.json` | Block A on the pilot application (H-PAINT-REAL, H-TASK, H-NEXT-RSC, H-TOTAL-COST), 20 runs, cgroup CPU | `e4c8854` | 12-02 00:53–01:55 | window 1 |
| `lab/lab-real.json`/`.csv`, `lab/lab-real-runs.csv` | Block A in the lab, 20 runs | `e4c8854` | 12-02 01:55–02:24 | window 1 |
| `defaults.json` | H-DEFAULTS headers | `e4c8854` | 12-02 04:26 | window 1 |
| `dev-reload-lab.json` | H-DEV-RELOAD, lab (20 reloads per kind, 5 cold builds) | `e4c8854` | 12-02 04:26 | window 1 |
| `logs/phase0-4g-attempt1.log`, `attempt2.log` | The 4G series stopping at run 10 (windows 1 and 2) | `e4c8854`, `db11fb9` | 12-02 | windows 1, 2 |
| `phase0-4g.json`/`.csv`, `logs/phase0-4g.log` | The 4G regression series, 20 runs (H-DEFAULTS, H-BOOT-ARCH, H-INTERACTIVE v2, B-C, H-CSS-CRITICAL); `results.deviceResets` (10), `results.retries` (0) | `8af4b2d` | 12-02 06:40–10:51 | window 3 |
| `h2-bytes.json`, `logs/h2-bytes-rerun.log` | Bytes behind Caddy, HTTP/2 vs HTTP/1.1 (informative); the first attempt (`h2-bytes.log`) collided with the internal pilot's ports | `8af4b2d` | 12-02 10:52 | no (bytes) |
| `dev-reload-pilot.json` | H-DEV-RELOAD on a copy of the pilot (22 views) | `8af4b2d` | 12-02 12:09 | window 4 |
| `logs/pilot-bench-v2-window4.log` | The Sprint 10 probes in window 4: measured, then the bench crashed in its operations step before writing | `8af4b2d` | 12-02 11:35–12:09 | window 4 |
| `pilot/pilot-v2.json`, `logs/pilot-bench-v2.log` | The Sprint 10 probes (`pilot-bench.mjs --set v2 --skip-ops`, 21 runs) | `b6e75ef` | 12-02 12:12–12:44 | window 5 |
| `summary.md`, `sprint12-blockA.json` | Block A verdicts (`sprint12-summary.mjs`) | — | — | — |
| `regressions-summary.md`, `sprint11-summary.json`, `regressions.*`, `sprint9-*`, `sprint10-*`, `.definitions/` | The Sprints 8–11 definitions on these results (`sprint11-summary.mjs`); its H-PILOT v2 and H-PUBLIC-STATIC rows read Sprint 10's file format, absent here: see the next row | — | — | — |
| `pilot-regressions.md`/`.json` | H-PILOT v2 and H-PUBLIC-STATIC with the Sprint 10 definitions (`pilot/sprint12-regressions.mjs`): probes from `pilot-v2.json`, frontend CPU from `pilot-real.json` | — | — | — |
| `markup/markup-diff.json` | SEC-MARKUP differential, 1 000 000 inputs, three browsers (this Mac) | `8af4b2d` | 12-02 | — |
| `fuzz/diff-mac.json` | SEC-FUZZ-DIFF differential, 12 000 000 inputs (this Mac) | `34d2bdc` | 12-02 | — |
| `runtime-manifest.json` | Module sizes (H-MODULE-BUDGETS v6) | `3658d7b` | 12-01 | — |
| `window-state.txt`, `machine-state.txt`, `tree-at-measurement.txt`, `caddy-version.txt` | Load, top processes (names only) and memory before and after each series; the tree's state | — | — | — |
| `leftover-processes.txt` | Ten idle servers of the E2E re-run and the first h2-bytes attempt, found in the container after window 3 and stopped before window 4 | — | 12-02 | — |
| `isolation-and-restore.txt` | Isolation and restore records of windows 3–5 (program names only) and the ComfyUI stop/start log of every window | — | — | — |

Not in the repository (size): the suites' Playwright reports (`logs/suite-results`, 90 MB) and the screenshot taken at
the end of every task run (`lab/screens`, `pilot/screens`, 43 MB), archived on the owner's machine
(`Luxel-archive/sprint12/sprint12-suite-reports-and-screens.tgz`) and still in the measurement tree on the benchmark machine.
