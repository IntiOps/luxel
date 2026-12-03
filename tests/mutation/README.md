# Mutation testing (Sprint 11, H-MUTATION)

```sh
npm run build
node tests/mutation/run.mjs --concurrency 40 --out tests/mutation/.results    # every group
node tests/mutation/run.mjs --groups tokens,gateway                          # some
```

- Stryker 10.1.1 (`npx`, outside the framework's lockfile) with the command runner. Mutants are
  switched in place by an environment variable, so child processes see them.
- Each group mutates the compiled JavaScript of one critical area (`packages/*/dist/src`, what
  actually runs) and runs the tests that must kill its mutants. Most are the in-process suites in
  `tests/security/critical/`.
- In `packages/server/dist/src/index.js` only the authorization and read/write paths are mutated:
  `allowedBy`, `load`, `handleEvent` and `inputProblem`. The rest of that file formats values.
- The summary (`summary.json`) gives the score per group and file, and every survivor.

| Group | Mutated | Killing tests |
|---|---|---|
| tokens | view-token.js | critical/tokens, gateway units, SEC-S10, provenance |
| support | support.js (headers, Origin, body limit, rate limiter, replay guard, client address, address groups, revocation list) | critical/support, critical/gateway-exact, gateway units, the hosted suites (redteam, static-review, sprint10, incident) |
| gateway | gateway.js (state and event endpoints, static form, sign-in limits) | critical/gateway, critical/gateway-exact, gateway units, the hosted suites, provenance, pilot-gaps |
| provenance | provenance.js | critical/provenance-unit, provenance, incident, redteam |
| policies | server: allowedBy, load, handleEvent, inputProblem | critical/policies, critical/policies-exact, server units, redteam, static-review |
| protocol | wire.js, lean.js, grammar.js, codes.js | critical/protocol, protocol, runtime and gateway units, fixtures, fuzz regressions (with the differential smoke) |
| projector | projector.js | critical/projector, gateway units, slots-projector, mxss |
| sessions | session-store.js | critical/sessions, critical/sessions-exact, tests/sessions (PostgreSQL), gateway units, critical/gateway, redteam, sprint10 |

Only suites that are safe to run in parallel are in a kill set (port 0 or OS-assigned ports, random
or per-process schemas): mutants run concurrently, and a port collision would fail a run and count
as a kill. `reads`, `wire-fuzz`, `matrix`, `authz-matrix` and `sprint7/8/9` use fixed or narrow
random ports and stay out. Stryker's `disableTypeChecks` is off: it rewrote project files in place.