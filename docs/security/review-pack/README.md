# Security review pack

For an external reviewer of Luxel's security (Gate 2, Sprint 12: "external security review"). The
owner commissions the review; it has not happened yet (H-EXTERNAL-REVIEW: PENDING). This folder
says what to read, what is in scope, and how to run every check yourself.

## 1. Read, in this order

1. `docs/security/threat-model.md`: assets, actors, trust boundaries, threats by component (each with
   its test), what Luxel does not protect, assumptions.
2. `docs/spec/vsa-0.9.md`: the protocol, with a formal grammar (ABNF and
   `docs/spec/vsa-0.9.schema.json`), the state machine and the security considerations. Every
   requirement `{M-…}` maps to a fixture or test in `specs/fixtures/must-matrix.json`.
3. `docs/spec/compiler-ir.md`: what the compiler produces and what a host serves.
4. The decisions with security weight: ADR-025 (authorization and context binding), ADR-039 (sessions),
   ADR-040 (production configuration), ADR-042 (context in headers), ADR-046 (static login), ADR-048
   (provenance), ADR-049 (review of 042 and 046), ADR-050 (reads), ADR-051 (no GET), ADR-052 (CSRF
   token in the page).
5. `docs/security/CHANGELOG.md`: every defect found so far, its cause, its fix and its regression test.
6. `attack-matrix.md` (this folder): every attack the suites send, by component.

## 2. Scope

| In | Out |
|---|---|
| `packages/gateway` (events, pages, sessions, tokens, provenance, revocation), `packages/server` (policies, scopes, idempotency, read/write contexts), `packages/protocol` (grammar, codecs), `packages/runtime` (decoding, writing to the DOM), `packages/compiler` and `packages/check` (what reaches public files; dynamic surfaces), `packages/postgres` (shared stores), `packages/cli` (`luxel dev`, `luxel sign`) | The comparison lab's baselines (`examples/01`–`05` other than `03-luxel`), the measurement scripts, the TLS terminator, the app's own backend |

## 3. Run it yourself

Requirements: Node ≥ 22.12, Docker (PostgreSQL), Chromium/Firefox/WebKit for Playwright.

```sh
npm ci && npm --prefix examples ci
npm run db:up                         # PostgreSQL on 127.0.0.1:54329 (local development password)
npm run build                         # framework, runtime modules, the lab and the baselines
npm run test:unit                     # protocol, runtime, compiler, gateway units
npm run test:conformance              # grammar fixtures, spec matrix, capability budget, ASEF, no client compute
npm run test:security                 # the attack suites (§4)
npm run test:sessions && npm run test:consistency && npm run test:cluster
npm run test:e2e && npm run test:browsers
node tests/fuzz/diff.mjs --inputs 1000000      # differential fuzzing (reference / gateway / runtime)
```

- Coverage-guided fuzzing (Jazzer.js) and mutation testing (Stryker): `tests/fuzz/README.md` and
  `tests/mutation/README.md`.
- A reproducible build: `node scripts/reproducible-build.mjs <commit> --out a.json`, run in two
  environments; the `files` objects must be equal.
- To attack a running app: start the lab
  (`cd examples && LUXEL_VIEW_KEYS=k:$(head -c 32 /dev/urandom | base64) DATABASE_URL=… node node_modules/@luxel-framework/gateway/dist/src/cli.js 03-luxel/luxel.config.json`),
  or a `create-luxel` app (`docs/guide/getting-started.md`).

## 4. Where to look hardest (our own view of the weak spots)

- The app's handlers decide authentication and enumeration; the framework only provides hooks. Look
  at how the template does it (`packages/create-luxel/template/server/`).
- `accountLimit: 'delay'` holds a connection for up to 6 s per waiting attempt. The per-address limit
  applies before it; the one-waiter-per-account rule was removed after RT-3 (it let an attacker with
  two addresses hold the victim's slot).
- LUXEL-E055 and E056 read handler text, not the helpers it calls. The run-time guards (read-only
  connection, the static load's missing session) are what stop the rest. The in-memory event store
  cannot make reads read-only.
- The protocol reasons are dropped from the shipped runtime (`globalThis.__LUXEL_TERSE__`). Only
  `reject()` texts are affected, but check that no "problem string" used as a flag was touched.
- Provenance covers the build outputs, the served bytes and, since RT-8, the bindings module and the
  app's own server modules. It does not cover `node_modules` file by file (the SBOM lists them).

## 5. What we already found

The Sprint 11 red team, the fuzzers and the mutation run: `docs/sprints/sprint-11-report.md` and
`docs/security/CHANGELOG.md` (Sprint 11 section).
