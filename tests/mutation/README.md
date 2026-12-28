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
| containment | containment.js (the list's rules, the snapshot, the poll, the stale ceiling; ADR-075) | critical/containment, critical/containment-exact, containment (hosted) |
| policies | server: allowedBy, load, handleEvent, inputProblem | critical/policies, critical/policies-exact, server units, redteam, static-review |
| protocol | wire.js, lean.js, grammar.js, codes.js | critical/protocol, protocol, runtime and gateway units, fixtures, fuzz regressions (with the differential smoke) |
| projector | projector.js | critical/projector, gateway units, slots-projector, mxss |
| sessions | session-store.js | critical/sessions, critical/sessions-exact, tests/sessions (PostgreSQL), gateway units, critical/gateway, redteam, sprint10 |

Only suites that are safe to run in parallel are in a kill set (port 0 or OS-assigned ports, random
or per-process schemas): mutants run concurrently, and a port collision would fail a run and count
as a kill. `reads`, `wire-fuzz`, `matrix`, `authz-matrix` and `sprint7/8/9` use fixed or narrow
random ports and stay out. Stryker's `disableTypeChecks` is off: it rewrote project files in place.

## Containment, one mutation per control (ADR-075 C-14)

`node tests/mutation/containment-controls.mjs [--with-cluster]` removes each containment control by hand from the
compiled JavaScript, one at a time, and requires its suites to fail: each check of `gateway.js` (state of a static
view, of a public view, of a view; event; static form; a part), the contract view of a surface, each level, the
stale ceiling, the poll's swap, the three page checks of `host.js` and the start refusal `LUXEL-S066`. A control
whose removal no suite notices is a survivor and the run exits 1. `--with-cluster` adds the start refusal as the
three-node suite sees it (PostgreSQL roles). The result is written to `.results/containment-controls.json`.

Eight more, named `A3.…`, are the corrections of ADR-075 Amendment 3: the malformed row that makes a read
unreadable, the target field that is not text, the table's constraint (three-node suite), the `stopped` mark, exit
5 with no node seen, the reserved name, and the start refusal `LUXEL-S067` (hosted, and with real tables missing in
the three-node suite).

Six more controls, named `0.5.0: …`, are the same checks seen through what 0.5.0 added (a load in parts, its
automatic read, a poll): each is run against `tests/security/containment-050.test.mjs` alone, so that suite is
shown to notice the removal by itself.

The Stryker group `containment` above is a different measure: every mutant Stryker makes in `containment.js`, not
one removal per control. `critical/containment-exact` pins the exact values the first run of the group left alive
(formats, messages, the memory list's clock, rule 9 row by row, how often a line repeats). On 2026-12-25, at the
first delivery: 658 of 683 killed (96.34 %). On 2026-12-26, after ADR-075 Amendment 3: 684 of 698 killed
(97.99 %); the 14 survivors are equivalent (no input tells them from the original). The survivor the first
delivery left open (a target field that is neither text nor null) is gone: A3.9 answered it and a test pins it.
