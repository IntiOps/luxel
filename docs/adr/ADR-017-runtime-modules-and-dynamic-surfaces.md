# ADR-017 — Universal runtime modules, on-demand loading and dynamic surfaces

- Status: accepted (Sprint 6, 2026-11-29). Implements decision 15
  (`docs/decisions/2026-11-29-runtime-modules.md`).
- Changes:
  - `packages/runtime/build.mjs`: five modules with their `provides`, the renderer and profile
    tables, and `runtime-manifest.json` with `modules`, `renderers`, `profiles`;
  - `packages/runtime/src`: `boot.ts` (closed loader), `modules/{collection,canvas,bridge,
    dynamic}.ts`; `boot-dom.ts` and `boot-canvas.ts` removed;
  - `packages/check/src/layout.ts` (`modulesFor`, shared by the host and `aegis check`);
  - `packages/gateway/src/host.ts`: import map with integrity, per-page CSP, surfaces route and
    registry;
  - `packages/check/src/surface.ts` (`checkSurface`, `projectSurface`);
  - `examples/shared/server/vsa/assistant.mjs` (a deterministic stand-in for a UI agent);
  - tests: `tests/e2e/sprint6.spec.mjs`, the decision 7 test per module
    (`tests/conformance/structure.test.mjs`).

## Context

Until Sprint 5 there was one universal runtime file with every capability, plus DOM-only and
Canvas-only builds measured as informative. Decision 15 makes the runtime a set of universal
modules. Each is identical for every app, and each page downloads only the modules of the
capabilities its manifest declares. The brief also asks for:

- an optional dynamic projection module;
- an example dynamic surface;
- the Canvas → DOM fallback test, restored.

## Decision

1. **Five modules** (Brotli, from `runtime-manifest.json`):

   | Module | Provides | Brotli | Loaded by |
   |---|---|---:|---|
   | `core` | zones text/money/input/action/status, the context, transport, DOM resume and paint | 7.98 KiB | every page |
   | `collection` | `zone.collection` (read and paint items) | 0.38 KiB | a page whose manifest has a collection (device panel) |
   | `canvas` | `render.canvas` | 6.45 KiB | the Visual variants |
   | `bridge` | the accessible semantic bridge | 1.06 KiB | the Visual Accessible profile |
   | `dynamic` | DOM projection of a page the server did not fill | 0.65 KiB | dynamic surfaces; the Canvas → DOM fallback, on demand |

2. **What a page loads is computed once.** `modulesFor(manifest, variant, layout)` gives:
   - `load`: core, the renderer's module, the modules of the zone kinds present, `dynamic`
     when the page is not filled, and the profile's module;
   - `onDemand`: the modules of the manifest's declared fallback.

   The host serves `load` as module scripts. `aegis check` uses the same function for the JS
   budget per page (ADR-020), so what is checked is what is served.
3. **On-demand loading is closed.**
   - The core imports other modules only as `aegis:<name>`, through four literal
     `import('aegis:…')` expressions in `boot.ts`. There is no computed specifier.
   - The page's import map maps each name the page may need to its hashed file and gives its
     `integrity`.
   - A module that is not in the map cannot load. A module whose bytes differ is blocked by
     the browser.
4. **CSP per page, without `'strict-dynamic'`.** `script-src` lists exactly:
   - the SRI hash of each module the page may run (loaded or on demand);
   - the hash of its import map.

   Verified on Chromium 159:
   - static module SRI works;
   - `import()` through import-map integrity works;
   - a tampered module and an unlisted module are both blocked (E2E `SEC-WIRE`).
5. **Decision 7 per module.** The conformance test rebuilds every module from another directory,
   with another app's files around it and app-like environment variables. Each module must:
   - have the same hash as the shipped one;
   - contain none of the apps' strings.

   `aegis check` repeats the hash and string checks on the built app (`AEGIS-E031`).
   H-RUNTIME-SHARING is evaluated per module (the E2E compares each module's hash across the
   two apps).
6. **Canvas → DOM fallback.**
   - A Visual page declares `fallbacks: [{ capability: 'render.canvas', use: 'render.dom' }]`.
   - When the canvas capability is unavailable, the core loads the `dynamic` module through
     the import map and projects the DOM layout of the manifest into the context.
   - The E2E makes `getContext` return null before the page runs, on `/visual/secure-transfer`
     and `/visual/device-panel`. It checks that `dynamic` (and `collection` for the panel) is
     fetched only then, through the import map, and that a transfer and a selection work.
7. **Dynamic surfaces** (the optional dynamic projection, end to end):
   1. `GET /<variant>/<surface>` asks the agent stand-in for a surface: closed JSON naming a
      contract view and a list of components.
   2. The host runs `checkSurface` with the app's policies. Any error answers **422 "Surface
      refused by policy."** and nothing is registered or projected (H-POLICY-GEN).
   3. `projectSurface` turns an accepted surface into a manifest without `addresses`: zones are
      addressed by path on the wire (ADR-016).
   4. The gateway registers that manifest in a bounded registry (256 surfaces, each with the
      set of sessions that own it).
   5. The page is not filled: the `dynamic` module projects it.
   6. The surface's manifest is served only to its owner sessions, `Cache-Control: no-store`.
   7. Events of a surface run its contract view's handlers and store scope (ADR-018), so a
      transfer made from the surface moves the same version as the compiled view.

## Consequences

- `/dom/secure-transfer` loads only the core: 7.98 KiB Brotli. That is 20 B under the 8 KiB
  criterion, a thin margin (a risk in the Sprint 6 report).
- A compiled view downloads 0 bytes of `dynamic` (E2E H-DYN-MODULE).
- The core no longer contains Canvas code. A Visual page pays core + canvas (+ bridge),
  14.43 KiB (+ 1.06 KiB) Brotli, instead of a universal file.
- The agent stand-in is deterministic. A real agent's output is untrusted in exactly the same
  way and goes through the same check. **The check protects the app's policies; it does not make
  generated UI trustworthy.** What a surface can do is bounded by the contract view it binds and
  its handlers' authorization.
- Nothing here protects data from whoever controls the browser (decision 4); SRI and CSP protect
  the page from a modified or injected script, not from its own user.

## Amendment 2026-12-07 (0.2.0, red team finding RT3B-1): a surface is bound to its configured contract

- luxel-host refuses a surface proposal whose contract view differs from the one its `surfaces.<id>` entry names
  (logged 422 refusal). Static and sign-in views can never be a surface contract: `luxel check` (LUXEL-E068) and host
  start (LUXEL-S056). Events under a surface view id keep the configured view's authorization, rate limits,
  normalization and validation.
- **Change in `examples/shared/` (lab):** `server/surface-store-pg.mjs` stores the configured surface id with each
  projection and the checked proposal it was built from (new nullable columns `surface_id` and `proposal`, added with
  `ADD COLUMN IF NOT EXISTS`), and an upsert keeps the previous owners only when the stored projection is identical; a
  host rebuilds a stored projection from its proposal against its own configured contract and refuses it when the
  rebuilt manifest or zones differ, or when `surface_id` or `proposal` is missing (rows written before the upgrade).
- Static and sign-in views include any view with a handler that can sign in (or whose sign-in cannot be determined
  statically), even without `identity`.
- **Effect on the other implementations:** none. Only 03-luxel uses the surface store; 01, 02, 04, 05 and the bench
  do not read `luxel_surfaces`.
