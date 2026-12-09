# ADR-069 — H-CREATE runs the development host

- Status: **PROPOSED** (0.2.0, internal red team). Running the scaffold's host in development for H-CREATE is the
  release coordinator's decision of 2026-12-07, awaiting the owner.
- Packages: the create-luxel template (`npm start` runs production through `scripts/start.mjs`; `npm run dev`
  for development) and the bench's create-luxel check (`examples/bench/create-luxel-check.mjs`; recorded here as
  the laboratory rules ask for a change in `examples/bench/`).
- No runtime module, protocol, wire or manifest change.

## Context

H-CREATE signs in with the starter's demo account over loopback HTTP to check the headers on the authenticated
page and the session cookie. Since `0.2.0`, the starter's `npm start` runs `luxel-host` with
`LUXEL_ENV=production`: it requires `LUXEL_HOSTS`, `LUXEL_PROVENANCE_KEYS`, `LUXEL_VIEW_KEYS` and a signed build,
and production disables the demo account. The check could no longer sign in through `npm start`.

## Decision

The bench's create-luxel check runs the scaffolded app's `luxel-host` CLI directly, with
`LUXEL_ENV=development` set explicitly, instead of `npm start`. The build, the browser test, the ten header and
cookie checks, the ASEF check and the file comparison keep their original criteria.

## Consequences

H-CREATE checks the scaffold in development, as a developer runs it locally. It does not exercise the production
launcher; `tests/conformance/starter-deploy.test.mjs` checks that launcher instead. A generated app must be
configured and signed before `npm start` serves it.

## Effect on the other implementations

The bench's H-CREATE check now runs the scaffold's host in development explicitly, with the same measurements.
The change applies to the create-luxel check only: the baselines 01, 02, 04 and 05 and the other bench
scenarios are unchanged, and no benchmark figure was re-measured for it.

## Tests

- `examples/bench/create-luxel-check.mjs`: the H-CREATE check, run against the scaffold's host with
  `LUXEL_ENV=development`.
- `tests/conformance/starter-deploy.test.mjs`: the production launcher (`npm start` sets `LUXEL_ENV=production`)
  and the proxy configurations the starter ships.
