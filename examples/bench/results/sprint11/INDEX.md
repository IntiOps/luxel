# Sprint 11 results (the benchmark machine) — what each file is and the code it measured

`summary.md` / `sprint11-summary.json` are derived from the files below by `examples/bench/sprint11-summary.mjs`
(the regression definitions of Sprints 8–10 are re-run on these results: `regressions.*`, `sprint9/10-*`).
Order, isolation and which number decides each criterion: ADR-053. Machine: the benchmark machine (WSL2, Ubuntu),
container `mcr.microsoft.com/playwright:v1.65.1-noble` on vCPUs 0–47, Node v26.13.1.

| What | Files | Code |
|---|---|---|
| Timing window (4G series, HTTP/2 bytes, headers, provenance cost, dev reload), alone, other workloads moved to vCPUs 48–95 | `phase0-4g.*`, `h2-bytes.json`, `defaults.json`, `provenance-cost.json`, `dev-reload-lab.json`, `isolation-and-restore.txt` (redacted: program names only) | `e212196`. The final packages (`61cf0fc`) differ only by S11-8: the forbidden-markup patterns (checked once, at start-up) and a `typeof` check on each item key when a page is filled; no byte the browser receives changes |
| The pilot application on Luxel vs Next.js (H-PILOT v2, H-PUBLIC-STATIC) and the pilot's dev reload | `pilot/` (`pilot-patch.json` records the changes to the copy), `dev-reload-pilot.json`; the failed attempts: `dev-reload-pilot.window1.json`, `dev-reload-pilot.rerun1.json`, `logs/` | `16fdc23`, still under isolation (third attempt: the first two failed in the pilot copy's preparation, report §5) |
| Bytes-only series (H-WIRE-A v2, H-WIRE-D, H-DASH) and H-CREATE | `phase0-bytes.*`, `har/`, `create-luxel-check.json` | `84a14e6` (same packages as `61cf0fc` apart from S11-8) |
| Fuzzing | `fuzz/guided.json` (counted: run C), `fuzz/diff.json` (counted), earlier runs `guided-parallel-{a,b}.json`, `guided-part1.json`, `diff-{e212196,part1}.json`, per-process logs and cgroup readings | `61cf0fc` (C, diff); `e212196` (A, B); `d709871` (part 1) |
| Mutation (Stryker 10.1.1) | `mutation/summary.json` (every survivor), `mutation/survivors.md` (the analysis); the full Stryker reports stay on the benchmark machine (report §8) | packages `61cf0fc`; tests `61cf0fc` (gateway, tokens, support, provenance, protocol) and `326bfe2` (policies, sessions, projector) |
| Reproducible build | `reproducible-build-{container,container-2,mac}.json`; earlier: `reproducible-build-63246c6/` | `61cf0fc` |
| Suites and H-ERRORS | `logs/test:*.log`, `react-mistakes.json`, `suites-commit.txt`, `tree-at-measurement.txt` | `326bfe2` |
| Core and module sizes | `runtime-manifest.json` | `326bfe2` (identical to `61cf0fc`) |
