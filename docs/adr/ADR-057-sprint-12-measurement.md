# ADR-057 — How Sprint 12 measures (Block A), fixed before measuring

- Status: accepted before any Sprint 12 series ran (the Mac smoke runs of the harness are not results).
- Harness: `examples/bench/lib/real-metrics.mjs` (+ unit tests), `examples/bench/lib/sprint12-verdicts.mjs`
  (the only place the frozen texts become verdicts), `examples/bench/lab-real.mjs`,
  the pilot harness (not published), the pilot harness (not published),
  `examples/bench/sprint12-summary.mjs`.

## Metrics (all times from navigation start, 4G + CPU ×4, cold, Chromium)

- **FCP and LCP**: `PerformanceObserver` (`paint`, `largest-contentful-paint`, buffered). The Chrome trace's
  values are recorded beside them; the verdicts use the observer's.
- **Filmstrip**: the trace's screenshots. A pixel changes when a channel differs by more than 16/255. First
  visual change: the first frame differing from the reference (the last frame before navigation, or white)
  by more than 0.05 % of pixels. Visually complete: the earliest frame after which every frame is within
  0.2 % of the last one (the trace runs until the network is quiet plus 700 ms). Speed index: informative.
- **Old FVP**: the requestAnimationFrame probe of Sprints 5–11, informative only.
- **Task time**: from navigation start to the first filmstrip frame at or after the moment the result's text
  is in the DOM that differs from the frame before it; if there is none, the moment the text check passed
  (the method is recorded per run). A screenshot is saved at the end of every task.
- **Interaction latency**: Event Timing (`event` with `durationThreshold: 16`, and `first-input`), grouped by
  `interactionId`, each interaction's latency its longest entry; reported per interaction and as the
  task's maximum. Informative.
- **JavaScript downloaded**: encoded bytes of the script responses of the cold load.
- **Total CPU per view**: the cgroup counters of the frontend, the backend and the database, each in its own
  container (cgroup v1 `cpuacct.usage` or v2 `cpu.stat`), read by the bench running in a container that
  mounts the host's `/sys/fs/cgroup` read-only: 5 unmeasured views, then 100 views in 20 batches; each
  batch gives one sample of (the three deltas summed) ÷ views; the verdict uses the median of the 20
  samples. An unreadable counter is NOT MEASURED.
- **Statistics** (rule 4): ≥ 20 runs per target; p50, p75, p95 (nearest rank) and a 95 % bootstrap interval
  of the median (2 000 resamples, seeded by the series' label, reproducible). The verdict uses the median.
  A series with fewer than 20 runs gives no verdict.

## Readings of the frozen texts

- **"La mejor variante de control"** (H-PAINT-REAL, H-TASK in the lab): the lowest median among the CSS control
  variants (02-react-astro-css, 04-vanilla-css, 05-htmx-css), the "same configuration" baselines since
  Sprint 7. The original builds and Luxel Visual are reported, not compared.
- **The tie rule** (rule 3) applies to times between two medians: lab FCP and task times, H-NEXT-RSC's task time
  and LCP, and its CPU per view (CPU time between two medians, as Sprint 11 applied it to H-PILOT v2). Never
  to thresholds: The pilot application's LCP > 0.5 ×, the pilot application's task > 0.8 ×, H-TOTAL-COST > 1.0 ×, H-NEXT-RSC's JS > 0.25 ×.
  Results within ±3 % of a threshold are flagged, not excused.
- **The pilot application task a (log in → the first screen with data)** lands on each implementation's own first screen: the
  pilot's dashboard, the pilot application's Next.js home (`a commit in the private pilot repository`; it shows the user's name and no other server data), the
  RSC baseline's agencies list. Each is reported with its screen; the comparison is of the task as each app
  defines it.
- **The pilot application task b (agencies → search → detail)**: The pilot application's Next.js (`a commit in the private pilot repository`) has no agency detail, so H-TASK
  against it stops at the filtered list (`b-search`); H-NEXT-RSC uses the whole task (`b-detail`). The pilot's
  "Open" writes the selection (an event) before reading; the RSC baseline reads one URL (ADR-055).
- **The pilot copy** is prepared by `prepare-pilot-s12.mjs` (the pilot application itself is read-only): the rename with
  `--keep /aegis-api/v1`; its bindings test `'eventId' in event` before forwarding an id (a read has none and reading
  it throws, LUXEL-E055); every view gets a load policy, `allow(["admin","operador"])` (the union of its
  events' roles) except the login, `publicLoad()`. Recorded in `pilot/pilot-patch.json`.

## Order and isolation (rule 7)

Timing series run alone: the benchmark machine's other workloads move to vCPUs 48–95 at nice 19 and ComfyUI is stopped
(recorded, restarted after); no fuzzing, mutation or suite runs during them. The suites, the reproducible
build and the export run before or after.
