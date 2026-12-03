# ADR-020 — aegis check: policies, exposure and dynamic surfaces before projection

- Status: accepted (Sprint 6, 2026-11-29).
- Changes:
  - new package `@aegis/check` (`packages/check`):
    - `diagnostics.ts`: the shared code registry, moved from the compiler, which re-exports it;
    - `policies.ts`, `layout.ts` (`modulesFor`), `exposure.ts`, `project.ts`
      (`checkProject`), `surface.ts` (`checkSurface`, `projectSurface`);
  - `packages/cli`: `aegis check [--json] [--root] [--out] [--surface <file>]`;
  - `packages/compiler`: `policies` in `aegis.config.ts`, copied into the host config; codes
    `AEGIS-E030`–`E042` and `W002` in `DIAGNOSTICS.md`;
  - `packages/gateway/src/host.ts`: `checkSurface` before every projection;
  - tests: `tests/conformance/exposure.test.mjs` (H-EXPOSURE),
    `tests/conformance/policy-gen.test.mjs` (H-POLICY-GEN), E2E `H-POLICY-GEN`.

## Context

The brief asks for one checker, as a CLI and a library with the same `AEGIS-E` codes and text
and JSON output. It checks policies declared in `aegis.config.ts`:

- JS budget per view;
- maximum initial transfer;
- ASEF = 0;
- bounded collections;
- maximum payload;
- allowed events and components.

It validates compiled views and dynamic surfaces before projection. It classifies each policy as
static or needing measurement; scalability answers NOT VERIFIABLE STATICALLY. It needs a seeded
corpus of at least 20 leaks.

## Decision

1. **One registry of codes.** `@aegis/check/diagnostics` holds every code with its rule and
   severity. The compiler and the checker report through it, and a test checks that
   `DIAGNOSTICS.md` documents every code. A code is never renumbered or reused.
2. **Policies and what can be proven.**

   | Policy | Kind | What `aegis check` does |
   |---|---|---|
   | `jsBudgetKiB` | static | Brotli bytes of the modules each page loads (`modulesFor`, the same function the host serves with) → `E030` |
   | `asef` (only `0`) | static | No `.js`/`.wasm` asset, no `.aegis/` output published; every runtime module has the shipped hash and no app string → `E031` |
   | `maxCollectionItems` | static | Every collection's `maxItems` (views and surfaces) → `E032` |
   | `maxPayloadBytes` | static | Upper bound of each event's request from its fields' `maxLength` → `E033` |
   | `maxSurfaceBytes` | static | Size of each surface → `E033` |
   | `allowedEvents` | static | Events of views and surfaces → `E034` |
   | `allowedComponents` | static | Components of views and surfaces → `E035` |
   | `exposure` | static | Public outputs scanned for secrets (`E036`), internal hosts (`E037`), secret environment values (`E038`), server state paths and server-only names (`E027`) |
   | `publicMaxDataClass` | static | A public view's data class; a surface's class against its contract view's → `E039` |
   | `initialTransferKiB` | measurement | `W002` NOT VERIFIABLE STATICALLY, with the static lower bound (the runtime modules alone) |
   | `scalability` | measurement | `W002` NOT VERIFIABLE STATICALLY: throughput and latency need a load test |

3. **Surfaces are checked before projection, always.**
   - `checkSurface(raw, ctx)` parses the agent's JSON against a closed surface grammar
     (`E040`) with plain text only (`E041`) and the app's policies.
   - It checks that the surface's Fields and events match the contract view it names
     (`E042`): one Field per event input, `maxLength` within the contract's, an item key only
     from a List.
   - The host calls it on every request and refuses with 422 on any error. `projectSurface`
     runs only on a surface with no errors.
   - The CLI's `--surface` runs the same function, so a surface can be checked in CI.
4. **Exposure detectors are explicit and seeded.**
   - Built-in secret patterns: private keys, cloud and API key formats, tokens. Apps add
     patterns of their own.
   - Internal hosts (with any subdomain).
   - The values of `AEGIS_VIEW_KEYS`, `DATABASE_URL` and the app's `secretEnv` (each key of a
     key list too).
   - Server state paths and `serverOnly` names.

   The corpus seeds 27 leaks across build outputs and `aegis check`. Building it found two
   detector bugs, both fixed: the Google API key length, and hosts with several labels.

## Results (local; these are deterministic tests, not measurements)

- H-EXPOSURE: 27 seeded leaks, 27 detected (`tests/conformance/.results/exposure.json`).
- H-POLICY-GEN: 26 hostile surfaces, 26 refused before projection, nothing registered
  (`tests/conformance/.results/policy-gen.json`; the E2E checks the 422 and the empty
  registry on the running host). The corpus covers the kinds the brief names: event outside the
  contract, unbounded collection, HTML in data, excessive payload, component not allowed.
- `aegis check` on the lab app passes. It reports `initialTransferKiB` and `scalability` as
  NOT VERIFIABLE STATICALLY.

## Consequences

- The lab's `jsBudgetKiB` is 9, not 8. The budget is per page: the device panel loads core +
  collection (8.36 KiB), and a single budget must hold for every page of the app. The 8 KiB
  criterion of H-RUNTIME-MODULES is measured on `/dom/secure-transfer` by the E2E and the bench.
  This is listed under "Criterios cuestionados".
- Pattern-based exposure detection finds what it knows. A secret in a format no pattern
  describes, and not in a declared environment variable, is not found. The report must not read
  "no leaks"; it reads "no leaks of the seeded kinds".
- The check protects the app's declared policies. It does not make an agent's output trustworthy
  (ADR-017), and it does not protect data from whoever controls the browser (decision 4).
