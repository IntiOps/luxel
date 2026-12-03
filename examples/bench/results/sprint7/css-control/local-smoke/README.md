# LOCAL Mac smoke: NOT a measurement of record

This run checks that the control targets work in the bench. It does not measure them.

- **Machine:** the Mac (darwin arm64). Other processes were running, and no load check was done.
- **Code:** commit `fe2ed26` plus the untracked results directory.
- **Settings:** Chromium 159.0.8154.6, 4G + CPU ×4 through CDP, `--smoke` (which marks the
  output as a harness check), 3 runs plus 1 warm-up, `--no-delta`.
- **Excluded:** H-BOOT-ARCH and every other verdict. The measurement of record runs on the
  The benchmark machine with ≥ 5 runs.

Commands:

```sh
node bench/phase0.mjs --series 4g --runs 3 --smoke --no-delta \
  --targets "02-react-astro,02-react-astro-css,04-vanilla,04-vanilla-css,05-htmx,05-htmx-css,05-htmx device-panel,05-htmx-css device-panel,03-aegis-dom"
node bench/critical-path.mjs --runs 1 --targets 02-react-astro-css,04-vanilla-css,05-htmx-css,04-vanilla
```

p50 of 3 runs (`phase0-4g.json`). The cold load is the wire bytes of a cold load:

| Target | cold FVP (ms) | cold FCP (ms) | cold interactive from TTFB (ms) | cold load (KiB) |
|---|---:|---:|---:|---:|
| 02-react-astro | 374 | 416 | 798 | 80.8 |
| 02-react-astro-css | 189 | 228 | 626 | 78.5 |
| 04-vanilla | 557 | 440 | 250 | 11.6 |
| 04-vanilla-css | 539 | 220 | 230 | 8.4 |
| 05-htmx | 368 | 416 | 295 | 24.4 |
| 05-htmx-css | 174 | 224 | 274 | 21.5 |
| 05-htmx device-panel | 374 | 424 | 304 | 26.5 |
| 05-htmx-css device-panel | 173 | 232 | 291 | 21.9 |
| 03-aegis-dom | 221 | 268 | 291 | 15.7 |

`critical-path.json` (1 run): none of the three control variants requests a stylesheet before the
first paint (`cssRequests` 0, `cssBlockingMs` 0). 04-vanilla requests one, which blocks for
206 ms.

04-vanilla-css's FVP stays high because 04 fetches the balance after load, and the balance is
what FVP waits for (document → JS → data → paint). The CSS does not cause that delay.
