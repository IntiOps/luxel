# Sprint 7, Step 1: CSS control variants (ADR-023)

These files come from the Mac (darwin arm64, Chromium 159.0.8154.6). The originals and the control
variants were built from the same working tree, which became this branch's first commit.

- `look.json`: written by `node bench/css-control-look.mjs`. It holds one entry per page, state,
  color scheme and viewport, and compares the original with its control pixel by pixel.
  **71 / 71 identical.**
- `look/<control>/*.png`: the screenshots. When the two screenshots were byte-identical, only
  one file is kept, and `look.json` records both sha256s.
- `css-report.json`: what every page serves, for each control variant and each original:
  - the inline `<style>` blocks (bytes, and whether each hash is in the page's CSP `style-src`);
  - the linked stylesheets (decoded bytes);
  - whether `style-src` contains `'unsafe-inline'`.
- `local-smoke/`: a short local run of `bench/phase0.mjs` (4G + CPU ×4, `--smoke`, 3 runs) on
  the control variants, their originals and Aegis DOM. It shows that the targets work in the
  bench. It is **NOT a measurement of record**: the benchmark machine produces the official numbers.

To reproduce, run these from the repository root:

```sh
npm run db:up
npm run build
node examples/bench/css-control-look.mjs
```

`--self` compares each original with a second server of itself, as a check that the tool is
deterministic.
