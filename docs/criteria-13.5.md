# Criteria — Sprint 13.5: close what is open, gateway identity, release 0.2.0-beta.1

Status: **FROZEN** on 2026-12-03, at the commit that adds this file. The text comes from the owner's plan
`docs/sprints/sprint-13.5-plan.md` (commit `a366409`): the table below is copied verbatim from its section
"Frozen criteria of Sprint 13.5". Not edited after this commit; a criterion is never lowered. A target that is
not reached is reported as not reached, and a note goes in a separate dated file, never here.

## Rules (the Sprint 12 rules, as the plan's Step 0 lists them)

1. **Tie:** two figures tie when they are within ±3 % (ADR-057).
2. **Runs:** at least 20 runs per series.
3. **Module budget:** every new or extended runtime module ≤ 2 KiB.
4. **Core:** the core runtime module ≤ 8 144 B.

Also from the plan:

- **No runtime module changes in this sprint.** The core keeps its size and hash; if an item turns out to need
  a runtime change, work on it stops and the owner is asked.
- **Protected tests:** an adaptation of an existing assertion goes in its own commit, titled as a change to
  existing assertions, with the reason.
- **Reproduce first:** for a bug, the first commit is the test that reproduces it on `main`; if it does not
  reproduce, that is recorded and the item stops.
- **Measurements:** time series run on the benchmark machine, isolated (WINDOW.lock).

## Frozen criteria of Sprint 13.5

| ID | Measurement | Refuted if… |
|---|---|---|
| H-GATEWAY-ID | With Keycloak in a container, behind a proxy that forwards the token (each configurable header tested): a user signs in with no Luxel login; the delegated session is created in a test backend; the session follows the token's subject and survives a renewal with the same subject; the session closes when the token is missing or expired | Any step fails |
| SEC-GATEWAY-ID | Refused with no session and no effect: `X-User-*` or `X-Actor` without a JWT; `alg` none or not allowed; a signature from another key; an unknown `kid`; wrong `iss`, `aud` or `azp`; expired or not-yet-valid; another subject's token with a session's cookie; JWKS unreachable (fails closed). No token in logs or in a page | Any case fails |
| SEC-HOST-POLICY | With a hand-written bindings module: the host enforces the load policy and the event policy before the module is called; a refused load or event answers 403; no policy appears in a manifest | Any case fails |
| SEC-BODY-LIMIT | A body over the limit (2 MB, 8 MB, and a slow sender), direct and behind a proxy: answered 413 without the body being read, the connection closed, no request held past the body read timeout | Any case fails, or a connection stays open. If the report does not reproduce on `main`, the criterion is recorded as NOT REPRODUCED and nothing is changed |
| H-CSS-ROOT | Tokens on `:root` survive extraction in the four cases of A6 | Any case fails |
| H-RELEASE-GATE | In a dry run of `release.yml`, no artifact that would be published exists before the approval; the tarballs packed after approval match the scanned hashes | Any artifact exists before approval, or a hash differs |
| H-MODULE-BUDGETS v8 | Core ≤ 8 144 B and every runtime module byte-identical to 0.1.0-beta.2 | Any module differs or a budget is exceeded |
| Regression | Every criterion verified up to the last sprint, and every suite | Any fails |

D5 + D6 and D8 keep their existing criteria (`docs/criteria-12.3.md`, with the notes in
`docs/criteria-12.3-notes.md`). They are not restated here.

## Note added 2026-12-03 (owner decisions, first set: `docs/sprints/13.5-owner-decisions-2026-12-03a.md`)

The frozen table above is not edited. The owner added item A8 (a rate limit on state loads without a session)
and its criterion, verbatim:

| ID | Measurement | Refuted if… |
|---|---|---|
| SEC-ANON-LIMIT | A burst of requests without a session to every dynamic path (state load, event, page): after the address budget, 429 with `Retry-After`; the budget is shared per address; no path answers without spending from a bucket | Any path answers a burst without a 429. If the report does not reproduce on `main`, the criterion is recorded as NOT REPRODUCED and nothing is changed |

## Note added 2026-12-04 (owner decisions, third set: `docs/sprints/13.5-owner-decisions-2026-12-04.md`)

The frozen table above is not edited. The owner rules on how three criteria are read:

- **SEC-GATEWAY-ID / H-GATEWAY-ID: the in-flight boundary.** A request is admitted as of the gate's check of its
  token and the key set. A store call made after that check, during which the token expires or the key set fails,
  does not refute the criterion **if** a refusal found after the call closes again every session the call opened or
  renewed, before the response is sent, and the response is the refusal; a revocation racing with an open is made
  effective. Anything outside this boundary still refutes the criterion. H-GATEWAY-ID's proxy includes a real
  Envoy proxy in addition to the Node stand-in.
- **SEC-HOST-POLICY: "whoever refuses it" means before the first byte.** Every refusal decided before the first byte
  (the contract's load policy, `mayLoad`, and `defineLoad`'s refusal step) answers 403. A FORBIDDEN thrown by the
  app's load code after a streamed page's first chunk becomes the page's error state with none of that load's data,
  and is logged; it does not refute the criterion.
- **SEC-ANON-LIMIT: redirects and the static 404.** Route-table redirects spend from their own per-address bucket;
  the 404 for an address that matches no route reads nothing and is not limited; an oversize body answered 413
  before any limiter (A5) spends no token. None of these refutes the criterion.
