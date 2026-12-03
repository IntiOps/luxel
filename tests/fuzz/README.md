# Fuzzing (Sprint 11, SEC-FUZZ-DIFF)

## Differential: three implementations of VSA 0.9

```sh
npm run build                                   # the gateway's decoders: packages/protocol/dist
node tests/fuzz/diff.mjs --inputs 10000000 --workers 48 --out tests/fuzz/.results/diff.json
```

- `reference.mjs` is the reference grammar, written from `docs/spec/vsa-0.9.md`. It imports
  nothing of the framework.
- `diff.mjs` runs it beside the gateway's decoders (`@luxel-framework/protocol` as built) and the runtime's
  decoders. The runtime's decoders are bundled from the same sources exactly as the shipped runtime
  modules are (esbuild, minified, `globalThis.__LUXEL_TERSE__`).
- The inputs are generated from the grammar, taken from the conformance fixtures, and mutated
  (structure and bytes).
- Exit 1 when the implementations disagree on accept/refuse or on the decoded result. A finding
  becomes a fixture in `specs/fixtures/wire/`.

## Coverage-guided (Jazzer.js)

```sh
(cd tests/fuzz && npm install)                  # @jazzer.js/core, outside the framework's lockfile
npx --prefix tests/fuzz jazzer tests/fuzz/jazzer/projector.fuzz.mjs --sync -i packages -- -max_total_time=10800 tests/fuzz/corpus/projector
```

| Target | Invariant |
|---|---|
| `projector` | Filling a compiled template with any valid state adds, removes or renames no element or attribute (compared with the same state whose texts are "x"). No script outside the resume block, and the resume block cannot close its element |
| `tokens` | A form or view token that differs from a minted one in any byte never verifies. A minted one fails for another view or build. Nothing throws |
| `surface` | An untrusted dynamic surface that `luxel check` accepts projects to a valid VSA manifest with no markup, no script and no event outside the contract. Nothing throws on any input |

A crash input becomes `regressions/<target>-<what>.bin`; `tests/security/fuzz-regressions.test.mjs`
runs every one through its target.

## Differential: the structural markup check against the browsers (Sprint 12, SEC-MARKUP)

```sh
npm run build                                   # @luxel-framework/check as built (packages/check/dist)
npx playwright install chromium firefox webkit  # once per machine
node tests/fuzz/markup-diff.mjs --inputs 1000000 --seed 1 --out tests/fuzz/.results/markup-diff.json
```

- Inputs are generated from the allowlists of `@luxel-framework/check/markup` (trees of allowed elements and
  attributes in each context the projector writes into: `div`, `template`, `tbody`, `ul`, the SVG `g`,
  `select`; texts and values with character references, case, quoting and whitespace variants), and
  60 % of them are mutated (dangerous snippets spliced in, characters inserted, deleted, duplicated or
  case-flipped).
- Every input goes through the check. For each one it accepts, the tree it validated (parse5) is
  compared with the tree the browser builds with `innerHTML` on the same context element, in a page
  with scripting enabled: element names and namespaces, attribute names and values, texts, `<template>`
  contents. Any difference is a discrepancy (written to the output file, exit 1).
- A control input checks that the comparison sees a difference when the trees differ.
- `--browsers chromium,firefox,webkit` (default all three), `--seed`, `--batch`. Seeds are independent:
  run several processes with different seeds and outputs to use more cores.
- `tests/security/markup-diff.test.mjs` runs 4 000 inputs (`MARKUP_DIFF_INPUTS` overrides) in
  `npm run test:security`.
- A discrepancy becomes a rule of the check and a case in `tests/security/markup-structural.test.mjs`
  (the first one: Chromium 159 decodes `&amp` followed by a letter in an attribute value).
