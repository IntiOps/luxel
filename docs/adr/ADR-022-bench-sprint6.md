# ADR-022 — Sprint 6 measurement: bytes-only series in parallel, Sprint 5 model in the same run

- Status: accepted (Sprint 6, 2026-11-29).
- Changes:
  - `examples/bench/phase0.mjs`: `--bytes-only`, `--s5`, Aegis login through
    `aegis-login.mjs` (0.5 or 0.6), 0.6 answers in the delta runs, informative runtime-build
    targets removed;
  - `examples/bench/critical-path.mjs`: the cascade of a cold first paint (Step 1);
  - `examples/bench/server-cost.mjs`: breakdown pass, compression evaluation, `--s5`, encoded
    bytes measured without decoding (ADR-021);
  - `examples/bench/wire-alternatives.mjs` (ADR-016);
  - `examples/bench/sprint6-summary.mjs` and the benchmark scripts (not published).
- A change in `bench/` applies to every implementation (CLAUDE.md, lab rules).

## Context

The brief asks for:

- Scenario A on all seven implementations and D-mini on 03 and 05, local and 4G + CPU ×4, five
  runs plus a warm-up, median and p95;
- Aegis DOM in the Sprint 5 model and in the Sprint 6 model **in the same run**;
- the server cost breakdown;
- H-INFO-MIN bytes per session at 1, 5, 20 and 100 updates;
- a bytes-only mode run in parallel before the timing series;
- results in `examples/bench/results/sprint6/`, measured from a committed tree.

## Decision

1. **Targets.**
   - Scenario A: `01-react-spa`, `02-react-astro`, `04-vanilla`, `05-htmx`, `03-aegis-dom`,
     `03-aegis-visual`, `03-aegis-visual-pure`.
   - D-mini: `05-htmx device-panel` and the three `03-aegis-*` device panels.
   - With `--s5 <examples dir of a 902dcc8 checkout>`: `03-aegis-dom [sprint5 model]` and
     `03-aegis-dom device-panel [sprint5 model]`, served from that checkout (its own packages,
     runtime and manifests, VSA 0.5).
   - The DOM-only and Canvas-only runtime builds no longer exist (decision 15), so there are no
     informative build targets.
2. **Bytes-only series first, in parallel.** `--bytes-only --series local`:
   - every server runs at once; scenarios stay sequential within one server, because they share
     its user and schema;
   - it measures cold and warm loads, the typical session, the intensive curve to n = 100 (cold
     and warm), and the delta responses;
   - H-INFO-MIN is `B(1)`, `B(5)`, `B(20)`, `B(100)` of that curve;
   - timings measured under this contention are dropped from its output, which is
     `phase0-bytes.json` / `.csv`.

   Bytes do not depend on CPU contention. They depend on what the client and server send, which
   these runs exercise exactly as the timing series do.
3. **Timing series, alone and sequential.**
   - Local, then 4G + CPU ×4: five runs plus one discarded warm-up, targets interleaved, one
     server process and schema per implementation, Chromium `--disable-gpu` for every target
     (as in Sprint 5).
   - Then the critical-path cascades: Astro, HTMX, Aegis DOM Sprint 6, Aegis DOM Sprint 5
     model; five runs plus a warm-up; HAR and trace of the first run.
   - Then the server cost: 1 000 requests after 100 warm-up, then the breakdown pass and the
     compression evaluation.
4. **Machine state.**
   - Before any timing series, and between them, the runner records the WSL load average and
     the top processes.
   - The operator also checks the Windows host (CPU per socket, top processes, GPU and its
     processes) **and the other WSL distributions**, which a container in the Ubuntu distro
     cannot see.
   - If another load is active, the timing series are not started (brief, Step 0).
5. **Where.** As in Sprint 5 (ADR-014): the benchmark machine, Docker in WSL2 Ubuntu,
   `mcr.microsoft.com/playwright:v1.65.1-noble` with `--network host`, and the repository's
   `postgres:17-alpine` service. The commit is brought as a git bundle (nothing is pushed).
   Two fresh clones are made from it, one at the measured commit and one at `902dcc8` (Sprint
   5). The Sprint 5 working clone on the machine is left as it is.
6. **Which numbers decide each criterion (fixed before measuring).** All from the one
   The benchmark machine execution; `sprint6-summary.mjs` computes them:

   | Criterion | Series | Number |
   |---|---|---|
   | H-BOOT v3 | 4G timing | cold FVP p50, `03-aegis-dom` ÷ `02-react-astro` |
   | H-INTERACTIVE v2 | 4G timing | cold interactive from TTFB p50, `03-aegis-dom` against `02-react-astro` |
   | H-RUNTIME-MODULES | local timing, first run inventory; E2E | Brotli wire bytes of the executables `/dom/secure-transfer` downloads; per-module hash across the two apps (E2E) and app strings (conformance) |
   | H-WIRE-A | bytes-only | warm bytes per update (n = 100), `03-aegis-dom` against 01, 02, 04 (JSON) and 05 (HTMX) |
   | H-WIRE-D | bytes-only | warm bytes per update, `03-aegis-dom device-panel` (d̄) against `05-htmx device-panel` (f̄) |
   | Regression, warm FVP | local and 4G timing | warm FVP p50 of `03-aegis-dom` ≤ 1.05 × `03-aegis-dom [sprint5 model]` in **both** series |
   | H-INFO-MIN (informative) | bytes-only | `B(1)`, `B(5)`, `B(20)`, `B(100)`, cold and warm |

   The timing series' own byte counts are reported next to the bytes-only ones as a
   cross-check, not used for verdicts.

## Consequences

- One execution gives every number of the Sprint 6 verdicts, including the Sprint 5 model as a
  same-run baseline. Numbers from the Mac are diagnostics only and are never compared with the
  The benchmark machine's.
- The bytes-only series can be repeated cheaply. The parallel run is not used for any time.
