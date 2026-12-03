# ADR-010 — The compiler runs the views' JSX at build time (own JSX runtime)

- Status: accepted (Sprint 5, 2026-11-29).
- Adds `packages/ui` (`@aegis/ui`), `packages/compiler` (`@aegis/compiler`) and `packages/cli`
  (`aegis`). Changes `examples/03-aegis`: TSX views, `aegis.config.ts` and a server contract
  replace the hand-written manifests and boot pages.

## Context

Until Sprint 4, people wrote VSA manifests by hand (JSON). The Sprint 5 brief asks for views in
JSX/TSX, the way a React developer writes them, compiled to VSA. It also requires that the
browser never receive app code, and that the build be deterministic, diagnose React habits with a
location, and allow what a React developer expects at build time: imports, constants, helper
components and `.map()` over static data.

## Decision

1. **`@aegis/ui` ships its own JSX runtime** (`jsxImportSource: "@aegis/ui"`). A JSX expression
   evaluates to a plain build-time element (`{ $$typeof, type, props, key, source }`). Components
   are tagged functions, and elements are identified by registered symbols, never by object
   identity, so a bundled copy of the package still works.
2. **The compiler executes each view in Node.**
   - It bundles the view with esbuild (`bundle`, ESM, `jsxDev`), imports the result from a
     `data:` URL (nothing is written to disk) and calls the default export.
   - It walks the elements and calls helper components lazily, so an error inside one is reported
     where it was used.
   - It calls a collection's item template once, with a proxy whose fields are placeholders.
     Computing with a placeholder throws and is reported (`AEGIS-E016`).
3. **Locations come from the development runtime.** `jsxDEV` receives
   `{ fileName, lineNumber, columnNumber }` for every element. esbuild also reports the
   location of resolution errors, which is how an `import … from 'react'` gets its line and column.
   esbuild compiles views with `verbatimModuleSyntax`, so even an unused React import is reported.
4. **Determinism.**
   - No timestamps and no absolute paths: the bundle's working directory is the project.
   - Outputs are sorted, JSON is written as `JSON.stringify(…, null, 2)`, and asset names carry a
     content hash.
   - Each view is evaluated twice and must give the same result (`AEGIS-E026`).
5. **One walk, every output.** Analysis walks the expanded tree once, in document order. From that
   one source it produces the zones, the events, the `render.dom@1` layout, the HTML template, the
   slot map and the server contract (ADR-011).
6. **Trust.** View code runs with the build's privileges, like any build script (`astro build`,
   `vite build`). The build is not a sandbox. That is acceptable because views are the app's own
   source. Building untrusted views is out of scope.

## Alternatives

| Option | What a React developer can write | Locations | Determinism | Kept? |
|---|---|---|---|---|
| **Own JSX runtime, executed at build time** | Imports, constants, helper components, `.map()`, conditionals, fragments: real JavaScript | Exact, from `jsxDEV` and esbuild | Guarded (two evaluations, no time or randomness) | **yes** |
| Static analysis of the TSX AST | Literal JSX only. Constants, helpers and `.map()` need a partial evaluator, which is a second, weaker JavaScript | Exact | Trivially deterministic | no: it would reject the code the brief asks to accept, or re-implement JavaScript |
| React's own runtime (`react/jsx-runtime`) plus a custom reconciler | Same as ours | Exact | Same | no: it would pull React into the build. It invites hooks, which have no meaning here, and turns every "no hooks" message into a runtime surprise |
| A template DSL (not JSX) | Whatever the DSL allows | Exact | Exact | no: the brief asks for JSX/TSX and React habits |

## Consequences

- **Diagnostics, for people and agents.** There are 30 error codes (`AEGIS-E000`–`AEGIS-E029`)
  and one warning. Each has a location, a rule and a suggestion, in text or in JSON
  (`aegis build --json`). The list is in `packages/compiler/DIAGNOSTICS.md`.
- **Corpus.** 31 erroneous views (`packages/compiler/test/project/src/views/e*.view.tsx`) each
  expect a code and a position. A valid view (`features.view.tsx`) uses imports, constants, a
  helper, `.map()`, a fragment and conditionals.
- **Editor support.** `@aegis/ui` types every prop and has no intrinsic elements, so `<div>`,
  `onClick` or `style` are type errors in the editor, before the compiler says the same.
- **The app's "no client code" rule is now about what is served.** `examples/03-aegis` has
  build-time sources (`.tsx`, `.ts`). The structural conformance test allows them only at their
  fixed places (`aegis.config.ts`, `src/views`, `src/components`, `server/`). It also checks every
  file the host publishes: nothing is served as JavaScript except the runtime.
- **Not covered here:** `defineEvent` and generated server types (Sprint 6). The server contract
  (`server/contract.ts`) declares state paths and event names today, which is enough for the
  compiler to check `bind` and `event`.
