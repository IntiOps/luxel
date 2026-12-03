# ADR-062 — The lab's device-panel card is anchored to the top, not centred vertically

- Status: **ACCEPTED** (owner, 2026-12-03, `docs/sprints/12.4-owner-decisions-2026-12-03b.md`, point 2).
- Sprint 12.4, queue row K8. Applies to the comparison lab (`examples/`), not to the framework.
- Changes `examples/shared/` (one rule of `examples/shared/device-panel/devices.css`), so, by the lab's rules,
  it applies to every implementation that uses that file and is recorded here.

## Context

`tests/e2e/sprint8.spec.mjs:132` (H-STREAM-SAFE, cumulative layout shift ≤ 0.02 per view) failed once in the CI of
the development repository: `slow device-panel` 0.1148. The diagnosis (`docs/sprints/12.4-k8-diagnosis.md`, with
its raw data under `the working directory on the benchmark machine/k8-diag/`) found a real layout shift of the page, not a measurement artefact:

- `.devices` was a viewport-high grid with `place-items: center`. When the browser paints the document before it
  has parsed all 30 device rows (likely on a slow CPU or a throttled network), the card is painted short and
  centred, then grows and its top moves up by about half of what it gains (worst load: from 66 px tall at
  y = 467 to 796 px at y = 102).
- It is driven by incremental HTML parsing and the stylesheet, not by the runtime: in the CPU-throttled series
  every shift was timestamped before the runtime mounted, and the saved trace shows parse, layout and the shift
  with no script evaluation (the diagnosis notes that the phase marks cannot time the runtime's first
  instruction, and that some network-throttled loads reported an already mounted phase). The diagnosis's
  streamed series reproduced it with early send on as well.
- Measured before the fix: 46 of 100 loads above 0.02 at 16× CPU throttling; 98–100 of 100 under network
  throttling. Through a rewriting proxy, the same rule with `place-items: start center`: 0 of 100 in both series.

## Decision

`.devices { place-items: start center; }` (was `center`). The card keeps its horizontal centring, its width,
padding and the grid's `min-height: 100vh`; it starts at the top padding (1.5 rem) and grows downward, so the
card's top edge no longer re-centres (moves up) when rows are added below it. This removes the shift the diagnosis
found; it does not make every later layout change impossible (the diagnosis's top-anchor proxy series still
recorded tiny shifts, maximum 0.00001163 at 16× CPU and 0.00003499 on a slow network, far below 0.02).

## Why the change is neutral across the implementations

- **Who uses the file:** `examples/03-luxel` (Luxel DOM; `luxel.config.ts:29` lists it for the device-panel view,
  and the `multi` page composes that view at `:41`, so it inherits the rule) and `examples/05-htmx` (copied and
  linked by `build.mjs` and `server/routes.mjs`; the pruned-CSS control prunes it into the device-panel page's CSS
  record in `build.mjs` and serves that record from `server/routes-css.mjs`, inline when it is small, with its
  hash in `style-src`). 01-react-spa, 02-react-astro and 04-vanilla do not implement D-mini and do not
  load it. Both implementations that load it get the same rule from the same file: their device-panel pages keep
  the same look as each other, as the file's header requires.
- **What it changes:** the card's vertical position on screens taller than the card, nothing else: no element,
  text, attribute, script or request is added or removed; the source stylesheet grows by 6 bytes (`start ` once),
  the same in each implementation. Generated CSS (pruned, inlined or hashed) changes accordingly, so the hashes
  of inline styles in `style-src` change; how the CSP is built and enforced does not.
- **What it does not change:** the bytes of an update (claim 6, H-WIRE-D, measures update messages, not the
  stylesheet), the security controls, the HTML structure or the slot map.

## Rule 7 (published measurements)

No published claim rests on the device-panel page's paint or layout: the paint claims (16, 21, 26, 28, 40, 43)
are measured on Scenario A, the pilot's screens or the pilot application views; the claims that include D-mini are about the
protocol (1) and update bytes (6); claim 17 cites H-STREAM-SAFE for early send's behaviour and security, which
this change does not touch (the test keeps its 0.02 limit). Nothing is
re-measured or restated for this change. The historical phase-0 result files that include D-mini first-paint
figures (`examples/bench/results/sprint6`, `sprint8`, `sprint9`, `sprint11`, `sprint12.1`) stay as they were: they
describe the stylesheet of their time and are not quoted as claims.

## Evidence for the fix

Measured on 2026-12-03 with the diagnosis tooling (`the working directory on the benchmark machine/k8-diag/`: `run-K8fix.sh`, `measure.mjs`, raw
data `out/H-*.jsonl`), the same load as the test (log in, `about:blank`, navigate, wait for load, 300 ms), 1 280 ×
1 000 viewport, one page at a time, the lab host with stubbed data and a 100 ms read delay (not PostgreSQL).
The control is the lab build of `main`; the fix is the lab build of this branch, checked in the browser before
the run (computed `place-items: start center`, card top 24 px; control `center`, 102.1 px).

| Series | Loads | Errors | Loads with any shift | CLS > 0.02 | Maximum CLS |
| --- | ---: | ---: | ---: | ---: | ---: |
| Control, 16× CPU throttling | 100 | 0 | 55 | 52 | 0.122563 |
| Fix, 16× CPU throttling | 100 | 0 | 4 | **0** | 0.0000122 |
| Fix, slow network (100 ms, 50 kB/s), no CPU throttling | 100 | 0 | 0 | **0** | 0 |

Not measured: the fix through early send, with PostgreSQL, in 05-htmx's pages, on the `multi` page, on other
viewports or browsers. The full suites (including `tests/e2e/sprint8.spec.mjs:132`) on this branch in the
measurement container: pending when this ADR was written; the result is recorded in the K8 entries of
`docs/sprints/12.4-progress.md` on `main`. The test's assertion (0.02) is
unchanged.

## Alternatives not taken

- A render-blocking marker in the projected page (`<link rel="expect" blocking="render">`): also 0 of 100, but a
  framework change that delays first paint (median 660 vs 438 ms at 16× CPU in the diagnosis) and would need the
  first-visual-projection claims re-measured.
- Reserving the collection's height: not measured; leaves empty space or needs overflow handling.

## Not covered

Secure transfer (`.scenario-a`, `examples/shared/app-template/src/styles.css`) uses the same centring pattern and
may shift the same way on a slow device; it was not measured and is not changed here.
