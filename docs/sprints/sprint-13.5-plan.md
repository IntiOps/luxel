# LUXEL — SPRINT 13.5: close what is open, gateway identity, release 0.2.0-beta.1

Owner's plan, 2026-12-03. It replaces `sprint-0.2.0-beta.1-plan.md` (never handed over). It is handed
over now that 0.1.0-beta.2 is published and recorded.

**Goal: `0.2.0-beta.1`, the next minor beta, as soon as it is ready.** The sprint closes what earlier
sprints left open and adds one new capability: identity from a trusted gateway. Nothing else is new
scope.

## Versions (owner's decision)

| Version | Contents |
|---|---|
| **0.2.0-beta.1** | This sprint (13.5) |
| 0.2.0-beta.2 | Base path, external destinations and icons, policy functions (see "Moved") |
| 0.3.0-beta.1 | Sprint 13. Its frozen criteria do not change |
| 0.4.0-beta.1 | Sprint 14. Its frozen criteria do not change |
| 1.0 | After the external security review |

The name "13.5" is the owner's. The sprint runs **before** Sprints 13 and 14, which stay paused.

## Before starting

- **Sprint 12.4 is closed** (`docs/sprints/12.4-owner-decisions-2026-12-03g.md`). If its record or its
  hash check is not finished, finish it first.
- **Sprints 13–14 stay paused** where `docs/sprints/sprint-13-14-progress.md` left them.
- **Read:**
  - `CLAUDE.md`;
  - `docs/claims.md`;
  - `GAPS.md`;
  - `docs/sprints/sprint-12.3-report.md`;
  - `docs/security/threat-model.md`;
  - ADR-039, ADR-046, ADR-049, ADR-059 and ADR-061;
  - `docs/sprints/12.4-queue.md` (the beta.3 inventory);
  - the owner decisions `12.4-owner-decisions-2026-12-03b.md` to `…-03g.md`.
- **Context for step 1.** The owner's pilot puts Luxel behind Envoy Gateway:
  - **Login.** Envoy runs OIDC against Keycloak. It forwards the access token as
    `Authorization: Bearer`, plus `X-User-*` and `X-Actor` headers.
  - **Authority.** The pilot's backend decides everything.
  - **Keycloak tokens.** The access token's `aud` is often `account`; the client is in `azp`.
  - **Today** Luxel cannot turn that identity into a session: a server function cannot read request
    headers.
- **Context for the host items.** A black-box audit of an app in production with hand-written
  bindings (it does not use `@luxel-framework/server`) found that the host enforces none of what the
  server adapter enforces. Two of its findings enter this sprint. The rest is analysis for a later
  sprint and is not handed over.

## Identity (not negotiable)

- The browser computes nothing and decides nothing, and receives no code of the app (ASEF = 0).
- The server is the only authority.
- Nothing new opens an href, a src or an identity from unverified data.
- **Every runtime module stays universal (decision 7): its build reads no input from any app.**
- **No runtime module changes in this sprint.** Core stays ≤ 8 144 B, with the same hash. If any item
  turns out to need a runtime change, stop and ask the owner.

## Step 0 — Criteria and environment

- **Criteria file.** Write `docs/criteria-13.5.md` with the table at the end of this plan, plus the
  Sprint 12 rules:
  - a tie is ±3 %;
  - at least 20 runs per series;
  - every new or extended module ≤ 2 KiB;
  - core ≤ 8 144 B.
- **Commits.** Two commits: criteria first, then everything else.
- **Security tests are protected.** Any adaptation goes in its own commit, titled as a change to
  existing assertions, with the reason.
- **Reproduce first.** For a bug, the first commit is the test that reproduces it on `main`. If it does
  not reproduce, record that and stop that item.
- **Measurements.** Time series run on the benchmark machine, isolated (WINDOW.lock).
- **No push to the public repository.** The export stays a PR delivered for the owner, as for beta.2.
- **Agents.** The owner's standing instruction on models applies:
  - Opus 5.5 at high effort only; never Mythos or Fable unless the owner says so;
  - at most two Claude agents at a time;
  - Codex is the blind reviewer;
  - the GPU queue does first passes, triage and drafts.

## Part A — Close what is open

Each item has its own branch, its own blind review, and merges alone.

**A1. D5 + D6** (diagnostics; the nine exposure gaps).
- Continue from the kept branch `claude/d5-d6-diagnostics`, under their existing criteria.
- Review 16's findings are the starting point.
- **Limit: two more review rounds.** If it still blocks, record it plainly and ask the owner; do not
  hold the release for it without asking.

**A2. Version check source.**
- The version test reads the version from the packages themselves, or from one release source, not
  from `scripts/rename-scope.mjs`.
- A version bump then needs no owner decision under rule 5.

**A3. Approval gate in `release.yml`.**
- Nothing that would be published is uploaded before the `npm` environment's approval.
- The publish job packs after approval and checks the tarballs' hashes against the scanned list.
- **Also:** the publish step must not report a bootstrap token when every package already exists.
  Decide between removing the bootstrap path and keeping it for a future new package; say which in
  the release checklist.

**A4. The host enforces policies for any bindings module.**
- **Loads.** The host enforces the view's load policy (roles) before it calls the load of any bindings
  module, including a hand-written one that does not use `@luxel-framework/server`.
- **Events.** The host checks the contract's event policy (roles) before it calls the event handler
  of any bindings module.
- **A refused load or event answers 403, not 500, whoever refuses it.**
- The policy stays in the server-side contract. It is never written to the manifest, which is public.
- Tests: a hand-written bindings module, a role-restricted view, and a user without the role, for a
  load and for an event.

**A5. Request bodies over the limit** (security fix).
- Reported by the audit: 413 up to 1 MB, 502 from the proxy at 2 MB, and a connection held for more
  than 12 s at 8 MB.
- **Reproduce first:** 2 MB, 8 MB and a slow sender, direct and behind a proxy (Caddy or nginx).
- Suspected cause, from reading the code (not run): when `Content-Length` is over the limit,
  `readBody` drains the whole body before the 413 is sent.
- Fix: answer 413 without reading the body, and close the connection once the answer is flushed. Add
  a body read timeout of the gateway's own, configurable.

**A6. The CSS extractor drops `:root` rules** (first item of the owner's Sprints 13–14 queue).
- Custom properties that no kept rule reads with `var()` are dropped too, so theming with design
  tokens breaks silently.
- Fix with a regression test: tokens on `:root`, read by a kept rule, by a rule of another stylesheet
  of the same page, and inside `@media (prefers-color-scheme: dark)`.
- Only the bug. The theming guide and the new charts stay in Sprints 13–14.

**A7. D8** (`luxel deploy init` + `luxel doctor`) — **only if it fits.**
- It starts after A1–A6 and step 1 are merged.
- If it does not clear blind review within two rounds, **it is deferred explicitly** to 0.2.0-beta.2,
  with a criteria note.
- Its kept branches are `claude/d8-init-doctor` and `claude/d8-deploy-doctor`.

## Step 1 — Identity from a trusted gateway (new ADR)

**Configuration.** `identity: { mode: 'gateway-jwt', … }` in `luxel.config`, with these fields:
- issuer;
- audience (optional), **authorized party (`azp`) or client id** (optional; at least one of `aud` and
  `azp` is required);
- JWKS URL;
- allowed algorithms: default RS256 and ES256; never `none`, never HS* with a public key;
- clock skew;
- required claims;
- **the token header, configurable:**
  - `Authorization: Bearer` (default; Envoy `forwardAccessToken`);
  - `X-Forwarded-Access-Token` (oauth2-proxy);
  - `Cf-Access-Jwt-Assertion` (Cloudflare Access).

**Verification.**
- luxel-host **verifies the JWT on every request**, against the JWKS, checking:
  - signature;
  - `iss`, `aud`/`azp`;
  - `exp`, `nbf`, `iat`;
  - algorithm.
- JWKS cache: rotation by `kid`, and a bounded refresh on an unknown `kid`.
- A verification is cached by the token's hash until the token expires.

**Session.**
- With the identity verified, an app function maps the claims to a principal.
- The delegated SessionStore asks the backend to establish the session.
- **The session is bound to the token's subject:**
  - a renewed token with **the same** subject keeps the session (the gateway refreshes tokens);
  - a missing, invalid or expired token, or a token with **another** subject, closes the session.

**Untrusted headers.**
- **Never** use `X-User-*`, `X-Actor` or any identity header without a verified JWT.
- If such headers arrive alone, they are ignored, and this is logged without their values.

**Failure.**
- If the JWKS cannot be fetched, everything is denied (fail closed), with a generic error.
- No token appears in logs or in a page.

**Sign-out, in this sprint.**
- `<Logout>` still goes to a public view only, and ends the Luxel session.
- With a valid gateway token, the next request signs in again. The real sign-out is the gateway's.
- A link to the gateway's logout needs declared destinations, which come in 0.2.0-beta.2. The guide
  says so.

**Packaging.**
- The JWT verifier lives **inside `@luxel-framework/gateway`**. **No new package:** npm cannot
  configure a trusted publisher for a package that does not exist yet.
- It is written as a module that the native OIDC of Sprint 14 (0.4.0-beta.1) reuses.

**Guide.** "Luxel behind a gateway", covering Envoy Gateway with Keycloak, oauth2-proxy and Cloudflare
Access.

## Moved to 0.2.0-beta.2 (not in this sprint)

- Base path.
- External destinations, icons by key, `<Logout>` to a declared destination, the embeds design.
- Load and event policies written as server functions (`policy(async (ctx) => …)`).
- The other findings of the audit (state version, parameter keys, stale build recovery, address
  limits, manifests by `dataClass`), `luxel audit`, and motion as data. They are analysis only until
  the owner writes a plan for them.

## Everything open, and where it goes

| Item | From | Goes to |
|---|---|---|
| D5 + D6 | 12.3, 12.4 | This sprint (A1) |
| Version check source | 12.4 | This sprint (A2) |
| `release.yml` approval gate | 12.4 | This sprint (A3) |
| Load policy for hand-written bindings | 12.4 | This sprint (A4) |
| D8 | 12.3, 12.4 | This sprint if it fits (A7), else 0.2.0-beta.2 |
| C13 (chart columns), held | 12.3, 12.4 | Sprints 13–14, with the new charts |
| Bugs from the first testers (12.4 S6) | 12.4 | Listed in the progress log; the owner decides what enters |
| CSS extractor `:root` bug | 13–14 queue | This sprint (A6) |
| Theming guide, more charts | 13–14 queue | Sprints 13–14, unchanged |

## Frozen criteria of Sprint 13.5 (copy verbatim to `docs/criteria-13.5.md`)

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

D5 + D6 and D8 keep their existing criteria. They are not restated here.

## Out of scope

- Full native OIDC (Sprint 14; here only the verification of a forwarded JWT).
- Everything under "Moved to 0.2.0-beta.2".
- Islands, View Transitions, Vue.
- Changes in the pilot's apps or backend.
- Publishing: the release goes through the owner, as for beta.2.

## Close

**Report.** `docs/sprints/sprint-13.5-report.md`, with:
- a verdict per criterion;
- the guide "Luxel behind a gateway";
- the ADR;
- claims and GAPS.md updated;
- "Changes to security tests";
- the outcome of D5 + D6 and of D8 (merged, or deferred with its criteria note).

**Release preparation.**
- Version `0.2.0-beta.1` in every package; CHANGELOG entry.
- The public export, regenerated as a new scanned commit, delivered as a PR on `IntiOps/luxel`.
- The release checklist for `0.2.0-beta.1`.
- Commit "Sprint 13.5".

**Then:** wait for the owner. The next plan (0.2.0-beta.2) comes as a file.
