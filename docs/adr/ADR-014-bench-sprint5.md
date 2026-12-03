# ADR-014 — Sprint 5 measurement: Sprint 4 model in the same run, one GPU setting, server cost

- Status: accepted (Sprint 5, 2026-11-29).
- Changes `examples/bench/phase0.mjs` (options `--s4` and `--disable-gpu`, environment record) and
  adds `examples/bench/server-cost.mjs`. A change in `bench/` applies to every implementation
  (CLAUDE.md, lab rules).

## Context

The Sprint 5 brief asks for three things:

- every implementation measured again on the official machine (the benchmark machine), in one
  execution;
- Aegis in **both** models, Sprint 4 (boot page and preloads) and slot projection;
- Chromium with the same GPU setting for everyone, recorded;
- a full environment record;
- the server cost per page view against Astro's SSR page (H-SLOT-COST).

Numbers from the Mac (Sprints 1–4) are not compared with the benchmark machine's.

## Decision

1. **`--s4 <examples dir>`** adds two targets, `03-aegis-dom [sprint4 model]` and
   `03-aegis-dom device-panel [sprint4 model]`.
   - They are served from a checkout of the Sprint 4 commit (`7f655ad`): its own packages,
     runtime and manifests.
   - Same login, same scenarios, interleaved with every other target in the same run.
   - The only thing that differs is the page model.
2. **`--disable-gpu`** launches Chromium with `--disable-gpu` for every target. `meta.chromiumArgs`
   records it.
3. **The environment** is recorded in `meta`:
   - Chromium version and arguments, the PostgreSQL version (`SELECT version()`), Node, OS, CPU,
     cores and RAM;
   - the commit and the Sprint 4 checkout's commit;
   - the load average at the end of the run;
   - the GPU state and its processes (`nvidia-smi`).
4. **`server-cost.mjs`** measures each target strictly one at a time:
   - a fresh server process and schema, an HTTP login, then 100 discarded and 1,000 measured warm
     requests, sequential, on one keep-alive connection, sent as a browser would (cookie,
     `Accept-Encoding: br, gzip`);
   - recorded: time per page view (request sent → last body byte, on localhost) as p50, p95 and
     mean; the server process's CPU (user + system) per view, from `/proc`; bytes per page.
   - Targets: `02-react-astro` (`/secure-transfer`, SSR) and `03-aegis-dom [slots]`
     (`/dom/secure-transfer`).
   - Informative targets: the Sprint 4 model's page view (public boot page + `GET /_aegis/view`)
     and the filled device panel (30 items).
5. **Where it runs.** On the benchmark machine, Docker inside WSL2 Ubuntu:
   - `mcr.microsoft.com/playwright:v1.65.1-noble` for Node and Chromium;
   - the repository's `postgres:17-alpine` service.
   - Nothing is installed on the shared host itself. Timing series run alone; the load average and
     GPU are recorded before and after.

6. **The informative DOM-only and Canvas-only builds are skipped** (`--no-informative`). The
   Sprint 5 brief does not ask for them, and skipping them takes six of nineteen targets out of
   each series. The universal runtime, the only build verdicts use, is measured as always.
7. **A fresh clone builds the packages before installing `examples/`.** npm links a package's
   bin only if its target exists. `run-sprint5.sh` was corrected after its first attempt on the
   The benchmark machine, which stopped at `aegis-host: not found`, and it now runs from outside the
   measured checkout.

## Consequences

- **The verdicts of H-BOOT v2, H-INTERACTIVE and H-SLOT-COST** come from this run only. Results
  are in `examples/bench/results/sprint5/`.
- **H-SLOT-COST's time** includes a loopback round trip for both targets alike. The CPU per view,
  measured alongside, has no network in it.
