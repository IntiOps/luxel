# ADR-054 — The structural markup check (draft)

- Status: draft (Sprint 12, 2026-12-02). Criterion SEC-MARKUP (`docs/criteria-phase2d.md`). Replaces
  the forbidden-markup regular expressions of Sprint 11 (S11-8).

## Context

Compiled templates (`assets/<view>.html`), the static parts of collection item templates and the
children of number lists (both in `assets/<view>.slots.json`) are the only markup Luxel serves. Until
Sprint 11 two lists of regular expressions guarded them: `FORBIDDEN` in the projector
(`packages/gateway/src/projector.ts`) and `FORBIDDEN_MARKUP` in the slot-map grammar
(`packages/protocol/src/ext/projection-slots.ts`, used by luxel-host and `luxel build`). Mutation testing
found that they missed `<svg/onload=…>`, `<img src="x"/onerror=…>` and `javascript:` hidden by character
references or whitespace (S11-8). A list of patterns over the source text cannot see what the HTML
tokenizer sees: case, "/" between attributes, unquoted values, character references, comments, raw-text
elements, foreign content and error recovery. Defence in depth (compiled templates never contain these;
provenance refuses changed build files) is unchanged; this ADR replaces the last line of that defence.

## Decision

1. **Parse, then check the tree.** `@luxel-framework/check/markup` (`packages/check/src/markup.ts`) parses with
   parse5 8.1.1 (pinned exactly; `package-lock.json` records it and its one dependency, `entities` 9.0.0,
   with sha512 integrity), using the fragment parsing algorithm with the element the markup goes into as
   context (`div` for a page template: the page's context element) and scripting enabled, as in the page.
   It walks the tree:
   - **Allowlists** (below): element per namespace, attribute per element, a value rule per attribute,
     applied to values as the tokenizer decoded them.
   - **No parse error** (parse5 reports the tokenizer's), no comment, no doctype, no CDATA (a raw "<" in a
     text's source).
   - **Literal tree**: every element has its own start tag and, unless void, its own end tag; nothing is
     implied, ignored, foster-parented or cloned; the start tags, texts and end tags, in tree order, tile
     the input exactly. Markup that needs the parser's error recovery is refused, not interpreted.
   - **Unambiguous character references**: numeric (`&#…;`, `&#x…;`) or `&amp;` `&lt;` `&gt;` `&quot;`
     `&apos;` `&nbsp;`, each with its ";" (the compiler writes the first four only).
   - **Text placement**: no text, not even whitespace, in `select`, `table`, `thead`, `tbody`, `tr`, `ul`,
     `ol`, `template`, `svg`, `g`, `rect`.
2. **Holes.** An item template is assembled with typed sample values per hole (`key` → `k`, `text` → `x`,
   `value` → `x`, `options` → one `<option>`, `number` → `1`, `enum` → a class token, `disabled` →
   ` disabled`) and checked in `<template>` and in its list element; with a hostile probe in every hole,
   escaped as the projector escapes it (key, number and enum holes with attribute escaping, stricter
   than reality), the tree must keep exactly the same shape (elements, attribute names, texts). A hole in
   an unquoted or single-quoted value, in an attribute name or a text hole inside an attribute changes
   it. Number-list children are checked the same way in their `<g>`.
3. **Where it runs.**
   - `luxel build`: after the slot-map grammar, before a template is written (`checkProjectionTemplate`;
     LUXEL-E022).
   - `luxel check`: every view of a build, template and slot map (LUXEL-E022 on the template file).
   - luxel-host, at start-up (`compileProjection`): the same check, then every split point of the
     projector (marker, end of start tag, end of content) must be the parser's, then the whole page is
     filled once with typed samples and once with the probe in every text, value and label: both allowed
     and literal, and the same shape. Nothing runs per request.
   - The slot-map grammar in `@luxel-framework/protocol` keeps everything else (indices, zones, kinds, paths, the
     key hole, sizes); it checks only the type and size of static markup.
4. **Removed.** `FORBIDDEN` (projector), `FORBIDDEN_MARKUP` (protocol), and the compiler's `/^on/i` test
   of a prop name (an exact JavaScript key; now a prefix comparison). No fallback is kept.

## Allowlists (from `packages/compiler/src/analyze.ts`)

| Namespace | Element | Attributes (value rule) |
|---|---|---|
| HTML | `main` `section` `header` `footer` `figure` `p` `span` `strong` `h1` `h2` `output` `li` `td` `th` `ul` `ol` `table` `thead` `tbody` `tr` | common: `class` (class tokens), `data-zone` (zone id), `data-s` (integer), `data-f` (row marks), `data-key` (item key) |
| HTML | `div` | common, `aria-live` (`polite`) |
| HTML | `form` | common, `novalidate` (boolean), `method` (`post`) |
| HTML | `label` | common, `for` (`<view>-<field>`) |
| HTML | `input` (void) | common, `id`, `name` (field name), `type` (`text` `password` `date`), `inputmode` (`decimal` `numeric`), `autocomplete` (`off` `username` `current-password`), `maxlength` (integer), `placeholder`, `aria-label`, `value` (text), `disabled` (boolean) |
| HTML | `select` | common, `id`, `name`, `aria-label`, `disabled` |
| HTML | `button` | common, `type` (`button` `submit`), `aria-busy` (`false` `true`), `hidden` (boolean), `data-luxel-poll` and `data-a` (integers), `disabled` |
| HTML, filled pages and item holes only | `template`, `option` (`value`: item key, `selected`), `p` + `role` (`alert`) | — |
| SVG | `svg` | common, `viewBox` (numbers), `preserveAspectRatio` (`none`), `role` (`img`), `aria-label`, `aria-hidden` (`true`) |
| SVG | `g` | common |
| SVG | `rect` | common, `x` `width` `height` (numbers) |

No URL-valued attribute exists in the lists (the compiler writes none), nor `style`, `on*`, `is`, `form`,
`formaction`, namespaced attributes (`xlink:href`) or any MathML element.

## Dependency boundary

- parse5 is a dependency of `@luxel-framework/check` only. `@luxel-framework/compiler`, `@luxel-framework/gateway` (luxel-host) and
  `@luxel-framework/cli` reach it through `@luxel-framework/check`, as before for the rest of `luxel check`.
- `@luxel-framework/protocol` has no dependency and does not import `@luxel-framework/check`; `@luxel-framework/runtime` depends only on
  `@luxel-framework/protocol`: **0 third-party run-time dependencies** (`npm ls --all --omit=dev -w @luxel-framework/runtime`).
  A test (`tests/security/markup-structural.test.mjs`, "the dependency boundary") keeps it so.
- The runtime bundle is unchanged: all nine module files have the same hashes; the core is
  `luxel-core.c20fb96ded81.js`, 23 360 B, **8 106 B Brotli before and after** (budget 8 144 B). The
  removed `FORBIDDEN_MARKUP` was never in a runtime module.

## Evidence

- Corpus (`tests/security/markup-structural.test.mjs`): 155 vectors (the S11-8 cases, the Sprint 7 mXSS
  corpus written as markup, public vectors) and 21 attribute vectors, refused in the page template, in an
  allowed start tag, in an item part, in a number-list child and in a slot map alone (653 refusals); the
  same 166 values as data in every text, value and label of the 10 lab views: the same tree as a benign
  fill (1 660 fills). Accepted unchanged: the 10 lab views, the create-luxel template's 2 views, the
  compiler test project's feature view.
- Differential fuzzing (`tests/fuzz/markup-diff.mjs`): 1 000 000 inputs (seed 12), 381 281 accepted,
  compared with Chromium 159.0.8154.6, Firefox 159.0 and WebKit 27.2: **0 discrepancies**; the smoke test
  in `npm run test:security` runs 4 000. The first run found 3 discrepancies, all in Chromium:
  `&amp` followed by a letter inside an attribute value (`&ampacute;`) is kept as written by the
  specification, parse5, Firefox and WebKit, and decoded by Chromium. The rule on character references
  came from it.
- Cost (informative, this Mac, Node 26.13.1, medians of 31 runs): the check of the 10 lab views (25 KB)
  takes 3.4 ms in the compiler, against a 151 ms build; `compileProjection` of the 10 views at host start
  takes 7.5 ms (the Sprint 11 regular expressions: 0.14 ms); loading the module with parse5 takes about
  27–35 ms once per process.

## Residual risk

- **parse5 is not a browser.** The check proves what parse5 builds; the differential fuzzer shows that
  three current engines build the same tree for what the check accepts, within the generated space.
  Parsers change (Chromium's customizable `<select>` parsing, the reference finding above): rerun the
  fuzzer when browsers or parse5 change. The literal-tree rule keeps the accepted language far from
  error recovery, where engines disagree.
- **Per request, nothing is parsed.** Filled pages rely on the projector's escaping and on the start-up
  proof that every hole is in a context its escaping protects (the probe). The Sprint 7 mXSS test and the
  projector's Jazzer target keep checking filled pages in the browsers.
- **Out of scope:** the page shell (`pages/<view>.html`, written by the compiler and the host), the
  Canvas SVG assets of Luxel Visual, and the protocol's wire grammar (`plainTextProblem`'s markup
  refusal, `hasForbiddenScheme`/`urlProblem`): texts are painted as text and links are an allowlist
  (same-origin path or https URL parsed with `URL`); they never become markup, and they run in the
  runtime, where the parser may not go.
- **Kept regular expressions, not security checks:** the projector's marker locator (`data-s="N"`, every
  split point it finds is cross-checked against the parsed tree), the positive value grammars of the
  allowlists (class tokens, ids, keys, integers, numbers), the ids and keys of the protocol grammar.
- **Supply chain:** parse5 and entities run in the compiler, `luxel check` and luxel-host (not in the
  browser). Pinned, with integrity; `npm audit` 0 advisories on 2026-12-02 (`docs/security/dependency-audit.md`).
- **Compiler output that is not literal is now refused at build.** Found while running the existing
  suites: `<Collection as="tbody">` outside `<Stack as="table">` compiled to `<main><tbody …>`, a start
  tag browsers ignore (the rows would be written into nothing). It is now LUXEL-E022 with a suggestion.

## Protected tests (Sprint 12 rule 6)

The change conflicts with assertions in `tests/security/critical/projector.test.mjs` (they pin the old
messages, which named each regular expression, and hand-written fixtures that use elements the compiler
never writes: `<b>`, `<i>`, `<meter>`, `style`, unknown elements) and with the `control` view of
`tests/security/forbidden-slots` (the non-literal `tbody` above, asserted to compile in
`tests/security/sprint7.test.mjs`). They were not edited. The adaptation is proposed for the Sprint 12
report ("Cambios en tests de seguridad") and goes in a separate, documented commit.
