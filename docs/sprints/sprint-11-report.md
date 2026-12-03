# Sprint 11 (Phase 2) — Report: the final name and security assurance

Date: 2026-12-01. Scope: the Sprint 11 brief ("LUXEL (antes Aegis) — SPRINT 11 (Fase 2): nombre
definitivo y garantía de seguridad").

- **Step 0.** The tree was clean at the start (`git status` empty at `c726600`). Frozen criteria:
  `docs/criteria-phase2c.md`, the literal table and the tie rule, committed in `716977a`; its date
  and hash in `f9a0ec0`; not touched since. Security tests: assertions changed only where §6 says,
  each in its own commit. Core: 8 144 B at the start, **8 106 B** at the end, no check removed (§2,
  Step 1).
- **Code measured:** the final packages are `61cf0fc` (nothing under `packages/` changed after it; later
  commits add tests and docs). The suites ran at `326bfe2`; fuzzing, mutation and the reproducible
  build on `61cf0fc`; the timing window, the pilot application and the bytes series on earlier commits whose packages
  differ from the final ones only by S11-8 (a start-up check and a type check per item key; no byte the
  browser receives changes). Which file comes from which commit: `examples/bench/results/sprint11/INDEX.md`.
- **The pilot application:** read only. `git archive` copies of `a commit in the private pilot repository` (the pilot) and `a commit in the private pilot repository` (Next.js); no
  worktree was created this sprint (§8).
- **Out of scope, not started:** publication (npm, a public repository, Sigstore: Sprint 12), OIDC,
  animations, push, A2UI, Canvas, Vue, Angular, full multi-language, any change to the pilot application,
  any computation in the browser. H-DX-EXTERNAL stays PENDING (the owner runs it); it was not run.

## 1. Verdicts against `docs/criteria-phase2c.md`

| ID | Verdict | Evidence |
|---|---|---|
| H-RENAME | **VERIFIED** | Every suite green at `326bfe2` (§3); the old name appears only in the history list (`tests/conformance/name.test.mjs`); create-luxel passes H-CREATE; core and module sizes explained (§2, Step 1) and every Luxel wire change explained (cold −23 to −53 B: the smaller core; warm +5 to +30 B: RT-14's 304 headers) |
| H-PROVENANCE | **VERIFIED** | Two fresh containers built `61cf0fc` byte for byte the same (397 files); signed manifest with SBOM; luxel-host refuses a changed, missing or added file, static page or server module; the browser receives exactly the manifest's hashes (E2E); a revoked build's view and form tokens are refused on 3 nodes |
| SEC-STATIC-REVIEW | **VERIFIED** | A static load cannot reach session, user, scopes or roles (LUXEL-E056, build and `luxel check`, plus a run-time throw); browser policy documented and checked in Chromium, Firefox and WebKit; `accountLimit` refuse/delay/handler tested; the replay guard's limits tested; the red team's sign-in findings (RT-1–5, RT-11) fixed (§5, item 7) |
| H-READ-H2 v2 | **REFUTED** | Behind Caddy, TLS and HTTP/2, second request: search 1 440 vs 1 546 B (×0.93), change page 1 429 vs 1 549 B (×0.92), **sort 1 294 vs 1 256 B (×1.03)**. The event id is gone from reads (0 B), and the sort answer still costs more than the SPA's |
| SEC-READ | **VERIFIED** | A read that writes does not build (LUXEL-E055) and runs on a read-only connection; reads keep authorization, scopes, limits and context; a repeated read has no effect (`tests/security/reads.test.mjs`); no GET route (ADR-051) |
| H-SPEC | **VERIFIED** | `docs/spec/vsa-0.9.md` with a formal grammar, the page state machine and security considerations; each of the 53 MUSTs has a fixture or test; the capabilities test passes |
| SEC-FUZZ-DIFF | **VERIFIED** | Final code: 12 000 000 inputs, 0 discrepancies; guided fuzzing 23.26 CPU-hours (3 targets × 8 processes, 1 h of wall clock), 469 M executions, 0 crashes (§2, Step 6; the "8 h in total" reading, §5 item 2) |
| H-MUTATION | **VERIFIED** | 4 045 / 4 211 = **96.06 %** on the critical modules; every survivor in a check has a test, or is proved equivalent (`mutation/survivors.md`); the two that cannot be reached are discussed in §5, item 9 (read literally: REFUTED) |
| H-REDTEAM | **VERIFIED** | 14 findings: 0 critical, 0 high, 3 medium, 6 low, 5 informative; 12 fixed with regression tests; open: RT-6 (low), RT-13 (informative) |
| H-SUPPLY | **VERIFIED** | Runtime and luxel-host: 0 third-party run-time dependencies; `npm audit`: 0 at every severity in both workspaces (re-run at the end); SBOM; secret-scan and internal-reference reports; `SECURITY.md` |
| H-EXTERNAL-REVIEW | **PENDING** | The review pack is ready (`docs/security/review-pack/`); the owner commissions the review |
| H-MODULE-BUDGETS v5 | **REFUTED** (literal) | Core 8 106 B ≤ 8 144 ✓; modules ≤ 2 KiB ✗: canvas 6 643 B (unchanged in size since Sprint 5; 6 647 B in Sprint 10). With the v2–v4 reading (modules new or grown ≤ 2 KiB: poll 106 → 108 B) it holds (§5, item 1) |
| Informative | — | Provenance verification: +11.5 ms at host start (467.8 vs 456.3 ms, median of 30), 3.9 ms to hash the build files; ADR-051 (no GET), ADR-052 (CSRF in the page); survivors (`mutation/survivors.md`); the pilot application gaps (Step 9) |
| Regression | **VERIFIED** | Every suite green. H-DEFAULTS, H-PILOT v2, H-PUBLIC-STATIC (×0.478), H-CREATE, H-DEV-RELOAD (lab and the pilot application), H-ERRORS (26/26), H-WIRE-A v2 (×0.997), H-WIRE-D, H-DASH, H-INTERACTIVE v2 and B-C, H-CSS-CRITICAL: VERIFIED; H-BOOT-ARCH VERIFIED with the tie rule (×1.006; §5, item 4) |

### In plain words

- **H-REDTEAM.** A separate agent spent 31 minutes attacking the lab and the template with the threat
  model. It found nothing high or critical. Of its 14 findings, 12 are fixed with a test; the two left
  are a low one (pages and state loads have no rate limit) and an informative one (invisible characters
  in names). A short exercise finding little is weak evidence that little is there, and the fixes were
  not attacked again.
- **SEC-STATIC-REVIEW.** The login page that is the same for everyone was reviewed and attacked. Its
  load cannot see who is asking (the build refuses it); the browsers it needs are listed and checked;
  the "lock an account by failing its password" problem now has three behaviours to choose from; the
  store of one-use form tokens refuses new ones when full instead of forgetting old ones. Every red-team
  finding about the login was fixed.
- **H-READ-H2 v2.** Reads no longer carry an event id. That helped search and paging, which now cost
  less on the wire than the best alternative behind HTTP/2. Sorting /transactions still costs 3 % more
  than the React SPA (1 294 vs 1 256 B): the hypothesis is refuted, and "reads behind HTTP/2 cost no
  more" stays limited to search and paging.

## 2. What was built

### Step 1 — Aegis becomes Luxel (H-RENAME)

- One rule, case kept (`aegis`→`luxel`, `Aegis`→`Luxel`, `AEGIS`→`LUXEL`), applied by
  `scripts/rename-to-luxel.mjs` to packages (`@luxel/*`), the CLI (`luxel`, `luxel-host`,
  `create-luxel`), environment variables (`LUXEL_*`), cookies, `data-luxel-*`, the resume block id,
  runtime file names, the placeholder token, log events, diagnostics (`LUXEL-E###`), the guide,
  `docs/dx-external`, the template and the pack scripts (`2265df3`). `Avt` and the name VSA are
  unchanged. No compatibility layer: an app built with the old name does not run (migration guide:
  `docs/migration-aegis-to-luxel.md`).
- Historical documents are not rewritten. `scripts/history-exceptions.txt` lists them (sprint reports,
  results of Sprints 4–10, the old summary scripts, literal mentions in CLAUDE.md and README);
  `tests/conformance/name.test.mjs` fails on any other tracked occurrence, and fails when an
  occurrence is planted (it caught one in ADR-049, fixed in `a9db7ee`).
- **Sizes.** The core grew from 8 144 B to 8 155 B (Brotli of the new letters). Savings, no check
  removed: header names lower-cased, one destructured `dataset` read, two state checks merged → 8 143 B.
  Reads (Step 4) took it to 8 167 B; the shipped runtime then drops the texts of protocol `reject()`
  reasons (`globalThis.__LUXEL_TERSE__`, an esbuild define: the check runs, the explanation string is
  not shipped) → 8 081 B; the fuzzing fixes and the pilot application gaps → **8 106 B**. Canvas grew 6 B with the
  rename (`--luxel-*`, `data-luxel-surface`) and was brought back below Sprint 10 by a shorter error
  message (6 647 → 6 643 B).
- **Wire** (bytes series, the benchmark machine, against Sprint 10's): every Luxel cold load is 23–53 B smaller
  (the core −38 B, canvas −4 B); every Luxel warm load is 5–30 B larger, all of it HTTP overhead, the
  payload identical: since RT-14 a 304 carries the entity tag of the encoding it validates
  (`"…-br"`, 3 B) and `Vary: Accept-Encoding` (23 B). The other apps moved by −26 to +2 B (not
  investigated; they are the comparison, not Luxel). Every Luxel byte change is explained.

### Step 2 — Provenance (H-PROVENANCE, ADR-048)

- **The compiler's output is documented** (`docs/spec/compiler-ir.md`): manifests, slot maps, pages,
  assets, the handlers bundle, the provenance.
- **Signed build manifest.** `luxel sign` writes `.luxel/provenance.json` (canonical JSON: compiler and
  VSA versions, runtime modules, every build file's SHA-256, every served byte's SHA-256 including each
  filled static page, the app's server modules since RT-8, and a CycloneDX SBOM from the lockfile) and
  an ed25519 signature. `luxel keygen`, `luxel verify`, `luxel revoke` complete the CLI.
- **luxel-host refuses** to start in production without `LUXEL_PROVENANCE_KEYS`, with a signature of an
  unknown key, or when any file is changed, missing or added, a static page fills differently, or a
  server module differs (`tests/security/provenance.test.mjs`, `critical/provenance-unit.test.mjs`).
- **The browser receives what the provenance names:** a real browser signs in to a signed
  create-luxel app served by luxel-host; every public file it downloads (runtime modules, templates,
  slot maps, stylesheets, manifests, the static login page) hashes to its provenance entry, and the
  page's CSP lists exactly the runtime modules' hashes the provenance names
  (`tests/e2e/provenance.spec.mjs`).
- **The build digest is part of every view and form token's build id**, so a token of another deploy
  fails. **Revocation:** `luxel revoke <digest>` writes to a shared list (PostgreSQL); every node polls
  it (`LUXEL_REVOCATION_POLL_MS`) and answers 503 to everything; tested on 3 nodes.
- **Incident response** (`docs/security/incident-response.md`): rotate view keys, end sessions, revoke a
  build, rotate the signing key; each procedure has a test (`tests/security/incident.test.mjs`).
- **Reproducible build** (`scripts/reproducible-build.mjs`): `git archive` of the commit, `npm ci`, `tsc -b`,
  the runtime bundle, `luxel build` of the lab and of the template; the SHA-256 of 397 files. Two fresh
  containers from one image (`mcr.microsoft.com/playwright:v1.65.1-noble`, Node v26.13.1) built the
  final code, `61cf0fc`, byte for byte the same (digest `00ed0e4b…`). The Mac (darwin-arm64, same
  Node) differs in one file, `packages/runtime/dist/runtime-manifest.json`: it records each module's
  gzip size, and zlib differs between platforms; every JavaScript file the browser receives is
  identical. Earlier runs on `6c0fa3b` and `63246c6` gave the same picture (kept in the results).

### Step 3 — Review of ADR-042 and ADR-046 (SEC-STATIC-REVIEW, ADR-049)

- A static view's load has no session at all: `StaticLoadContext`, LUXEL-E056 in the build and in
  `luxel check`, and a throw at run time (the host does not start).
- `views.<id>.accountLimit`: `refuse` (default), `delay` (the attempt waits for the account's next
  slot, at most 6 s) and `handler` (`ctx.throttled`, for a second factor or a CAPTCHA). After the red
  team, `delay` holds no exclusive slot (RT-3) and `handler` with a handler that ignores `throttled`
  does not build (LUXEL-E057, RT-4).
- Browser policy for static forms (Chrome/Edge 76/79+, Firefox 90+, Safari 16.4+), checked in
  Chromium 159, Firefox 159 and WebKit 27.2; a client without Fetch Metadata gets 403 with a message
  that says why. The non-static sign-in is the documented alternative and, since RT-1, has the same
  sign-in limits.
- The memory replay guard now refuses new claims when full instead of evicting (fails closed);
  measured cost: about 0.2 µs per claim in memory, 0.4 ms and 120 B per claim in PostgreSQL.

### Step 4 — Reads without an event id (SEC-READ, H-READ-H2 v2, ADR-050, ADR-051)

- VSA 0.9.0: an event declared `read: true` in the manifest has no event id in its request
  (`[vsa, viewId, event, stateVersion, inputs, param?]`). Writes keep it: it is their idempotency key.
- A read handler gets a read-only context (`ReadContext`: no `eventId`, no write helpers) and a
  read-only store connection (`default_transaction_read_only=on` in the lab); LUXEL-E055 refuses a read
  handler whose text writes. A write without an event id is refused (`VALIDATION`).
- ADR-051: no GET route for reads. A GET would need the CSRF token and the view token in the URL or
  lose them; the gain in bytes is the event id, which reads no longer carry.

### Step 5 — The VSA 0.9 specification (H-SPEC)

- `docs/spec/vsa-0.9.md`, RFC style: a formal grammar (ABNF, and `vsa-0.9.schema.json`), the state
  machine of a page, the security considerations, and 53 requirements `{M-…}`, each mapped to at least
  one fixture or test in `specs/fixtures/must-matrix.json` (`tests/conformance/spec.test.mjs`).
- `tests/conformance/capabilities.test.mjs`: the shipped runtime evaluates no code, imports only its
  closed list, writes text as text.
- `docs/security/threat-model.md` and the review pack (`docs/security/review-pack/`, with the attack
  matrix). External review: **PENDING** (the owner commissions it).

### Step 6 — Fuzzing and mutation (SEC-FUZZ-DIFF, H-MUTATION)

- `tests/fuzz/reference.mjs`: an independent implementation of the grammar from the spec. `diff.mjs`
  runs it beside the gateway's decoders and the runtime's decoders (bundled as shipped, TERSE) on
  generated, fixture and mutated inputs; all three must agree on accept/refuse and on the result.
- Jazzer.js targets for the projector, the token verifiers and the compiler of dynamic surfaces.
- Mutation: Stryker 10.1.1 over the compiled critical modules (`tests/mutation/run.mjs`, groups in
  its README), with in-process suites written for it (`tests/security/critical/`).
- Found and fixed: S11-1 (an item op could rename its item), S11-2 (an 11th message argument dropped
  silently), S11-3 (`luxel check` crashed on a numeric `bind`), S11-7 (the adapter trusted the
  decoder's row shape) and **S11-8** (the forbidden-markup checks missed `<svg/onload=…>` and a
  `javascript:` hidden by character references or whitespace, and the projector took a non-string item
  key; found while killing projector mutants, fixed in `61cf0fc`, no core byte). All in
  `docs/security/CHANGELOG.md`.
- **Differential fuzzing, final code:** 12 000 000 inputs (3.0 M requests, 6.0 M answers, 3.0 M states;
  11.0 M parsed) on 16 workers in 91 s: **0 discrepancies**. The same count on `e212196` and `d709871`
  gave 0 too.
- **Guided fuzzing, final code** (the reading of "8 h" the owner settled, §5): the three targets at once,
  8 processes each, 1 h of wall clock (18:29–19:29 UTC):

  | Target | Wall clock | CPU-hours | Executions | Crashes |
  |---|---:|---:|---:|---:|
  | projector | 1 h | 7.83 | 69 050 801 | 0 |
  | tokens | 1 h | 7.76 | 370 502 671 | 0 |
  | surface | 1 h | 7.67 | 29 878 392 | 0 |
  | **total** | **1 h** | **23.26** | **469 431 864** | **0** |

  CPU-hours are each process's user + system time; the container's cgroup counted 23.27 h over the
  same hour. Every process exited 0. Earlier runs, not counted: B on `e212196` (24.03 CPU-hours, 531 M
  executions, 0 crashes), A on `e212196` (561 M executions, CPU not recorded: the measurement ran in a
  pipeline's subshell, fixed), part 1 on `d709871` (3 h per target, one process each, 388 M executions).
- **Mutation, final code** (`results/sprint11/mutation/`; every survivor in `survivors.md`):

  | Group | Killed / total | Score | Survivors |
  |---|---:|---:|---:|
  | gateway | 841 / 896 | 93.86 % | 55 |
  | tokens | 181 / 185 | 97.84 % | 4 |
  | support | 324 / 358 | 90.50 % | 34 |
  | provenance | 309 / 325 | 95.08 % | 16 |
  | policies (server authorization) | 434 / 450 | 96.44 % | 16 |
  | protocol | 1 215 / 1 239 | 98.06 % | 24 |
  | projector | 451 / 460 | 98.04 % | 9 |
  | sessions | 290 / 298 | 97.32 % | 8 |
  | **all** | **4 045 / 4 211** | **96.06 %** | 166 |

  The first full run on `84a14e6` scored **82.04 %** (projector 54.48 %, protocol 71.27 %, gateway 93.3 %,
  policies 86.67 %): below the threshold. The survivors were then read one by one; those in a check got a
  test (`critical/{gateway-exact,policies-exact,sessions-exact,protocol,projector}`), and the projector's
  revealed S11-8. Two of the five files were written by separate agents in their own copies (protocol,
  projector) and reviewed here (scores re-measured, kills of new mutants checked by hand).

### Step 7 — Red team (H-REDTEAM)

A separate agent, in its own worktree, without write access to `tests/` or `packages/`, attacked the
local lab and copies of the template for 31 minutes with the threat model in hand. 14 findings:
3 medium, 6 low, 5 informative; **none high or critical**; 54 attacks held. Every finding, with
severity, reproduction, root cause, fix and regression test, is in `docs/security/CHANGELOG.md`.
Fixed: RT-1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 14 (`71b07b2`, `f7a15a7`; tests in
`tests/security/redteam.test.mjs`, 12). Open (GAPS.md): RT-6 (pages and state loads take no
rate-limit token) and RT-13 (zero-width characters in text inputs). One observation it could not
reproduce was fixed anyway: an anonymous session's store scope is now a hash, not the session id.

### Step 8 — Supply chain (H-SUPPLY, ADR-052)

- ADR-052 records why the CSRF token travels in the private page.
- `@luxel/runtime` and `luxel-host` have **0 third-party run-time dependencies**; `npm audit` reports 0
  at every severity in both workspaces; every lockfile entry has an integrity hash
  (`docs/security/dependency-audit.md`); SBOM in `docs/security/sbom.cdx.json`.
- Secret scan of the whole history and the tree (`docs/security/secret-scan.md`): no real secret; 67
  findings in history and 47 in the tree, all test fixtures, located by file and type, values not
  copied. The history is not rewritten.
- Internal references (the internal-reference inventory (not published)): where they are, by category, for the
  Sprint 12 publication. `SECURITY.md` at the root.

### Step 9 — the pilot application gaps (optional)

From the pilot's adoption report: input values were not shown at first paint (now written escaped
into the input's attribute, never for a password) and a form with several actions sent the first
button's event whatever was clicked (the runtime now uses the event's submitter). `3ca51e6`.

### Step 10 — Measurement

§4.

## 3. Tests run (real results)

The benchmark machine, `326bfe2` (the final packages), alone on the machine, after a clean `npm ci` and build
(`run-sprint11.sh prepare`; logs in `results/sprint11/logs/`):

| Suite | Result |
|---|---|
| unit | 74 passed, 0 failed |
| conformance | 83 passed, 0 failed |
| security | **318 passed, 0 failed** (197 at `e212196`) |
| sessions (PostgreSQL) | 24 passed, 0 failed |
| consistency | 4 passed, 0 failed |
| cluster | 12 passed, 0 failed |
| e2e | 81 + 65 passed |
| e2e on 3 nodes | 81 + 65 passed |
| browsers | 4 passed, 2 skipped (by design: the "no Fetch Metadata" case runs once, in Chromium) |
| tamper | 43 passed |
| a11y | 56 passed |
| H-ERRORS corpus | 26 / 26 cases useful |

On this Mac, `tests/conformance/structure.test.mjs` fails on an iCloud duplicate (`.luxel/events 2.mjs`)
that is not in the repository; the clean tree on the benchmark machine passes it.

## 4. Measurements (the benchmark machine; `examples/bench/results/sprint11/summary.md`)

- **Timing window** (4G + CPU ×4, alone, other workloads moved to vCPUs 48–95, restored after;
  `isolation-and-restore.txt`): H-DEFAULTS VERIFIED (FVP ×0.17–0.58 of the four originals; interactive
  ×0.25 SPA, ×0.31 Astro, ×0.89 HTMX, ×0.96 vanilla); H-INTERACTIVE v2, H-INTERACTIVE-B-C, H-CSS-CRITICAL
  VERIFIED; H-BOOT-ARCH ×1.006 (tie). During the window, 31 idle template servers left by a mutation
  run were running in the measurement container, on its vCPUs, using 0.8 % of one CPU between them; the
  mutation runner now stops them.
- **The pilot application** (H-PILOT v2 regression, H-PUBLIC-STATIC), third attempt (§5, item 10): on the 9 data screens
  both have, the pilot application on Luxel is interactive at 0.29–0.35 ×, paints at 0.22–0.26 ×, downloads
  0.060–0.068 × the JavaScript and uses 0.03–0.10 × the frontend CPU per view of the pilot application on Next.js; the
  static login 1.1 vs 2.3 ms per view (×0.478). Dev reload on the pilot: p95 ≤ 380 ms, cold ≤ 664 ms.
- **Bytes** (HTTP/1.1, bytes-only series): H-WIRE-A v2 ×0.997, H-WIRE-D and H-DASH VERIFIED. HTTP/2:
  H-READ-H2 v2 above.
- **Provenance cost** (informative): +11.5 ms at host start (median of 30); hashing the build files
  3.86 ms and the served bytes 0.63 ms in process.
- **Reproducible build, fuzzing, mutation:** §2 (Steps 2 and 6).
- **H-CREATE:** a clean create-luxel app installs, builds, passes `luxel check` (0/0) and its E2E, sends
  the 10 headers, ASEF = 0, no edit.

## 5. Criterios cuestionados

1. **H-MODULE-BUDGETS v5 says "módulos ≤ 2 KiB"**, every module. Canvas (Luxel Visual) has been about
   6.5 KiB since Sprint 5 (ADR-017); v2–v4 applied the 2 KiB limit to modules new or grown in the
   sprint. Read literally, v5 is refuted by a module that did not grow this sprint (6 647 → 6 643 B).
   Both readings are reported (§1); the verdict follows the literal text.
2. **SEC-FUZZ-DIFF "≥ 8 h de fuzzing guiado"** does not say per target or in total, nor on which
   commit. The owner settled it during the sprint: **8 h in total**, the targets in parallel with
   several processes each, on the final code, reporting wall-clock hours, CPU hours per target and
   executions. That is what §1 counts: 3 targets × 8 processes for 1 h of wall clock on the final
   packages (`61cf0fc`, run C). Run B, the same on `e212196`, was done before S11-8 changed the
   projector, and run A before CPU time was recorded correctly; both, and the first run (3 h per
   target, one process each, on `d709871`, before the red-team fixes), are reported and not counted.
3. **H-PROVENANCE "dos builds limpios en dos entornos idénticos"**: two fresh containers from the
   same image. The Mac build is reported beside them: every file is identical except the gzip sizes
   inside `runtime-manifest.json` (a size report; zlib differs between platforms). The JavaScript the
   browser receives is identical on all three.
4. **The tie rule** applies "en los criterios de TIEMPO … entre medianas". I applied it where a
   criterion compares two medians (H-DEFAULTS, H-PILOT v2 FVP and CPU, H-PUBLIC-STATIC, H-BOOT-ARCH);
   H-PILOT v2's interactivity is against 0.8 × Next.js, a threshold rather than a comparison, and
   H-DEV-RELOAD has absolute limits, so neither gets a band (ADR-053). It decides one verdict:
   H-BOOT-ARCH. Luxel's cold first paint is the same as in Sprint 10 (210 ms); the Astro CSS control
   got faster (217 → 209 ms), so the ratio went from 0.97 to 1.006. Sprint 8's thresholds alone say
   PARTIALLY VERIFIED; "at least as fast" is "igual o mejor", so with the tie rule it holds. Both are
   in the summary.
5. **H-MUTATION** scores what the security tests catch, but a mutant in an error message or a log
   line counts the same as one in a check. The groups mutate whole files (except the server, where
   only the authorization and read/write paths are mutated, as designed before the run). The kill
   sets were widened after the first run to the existing security suites that exercise each module
   and are safe in parallel; nothing was removed from what is mutated (§4).
6. **H-REDTEAM** measures findings by severity; it does not set a duration or a scope beyond the
   threat model. The red team had 31 minutes and the local lab and template (not the benchmark machine, not
   the pilot application). Fewer findings in a short exercise is weak evidence of absence.
7. **SEC-STATIC-REVIEW "ningún hallazgo del equipo rojo sobre el login sin corregir"**: RT-1 to RT-5
   and RT-11 touch the sign-in and are fixed. RT-6 (loads not rate-limited) and RT-13 (zero-width
   characters) are not about the sign-in and stay open (GAPS.md).
8. **H-SPEC asks for the specification, not its review**: the external review is H-EXTERNAL-REVIEW,
   PENDING by definition.
9. **H-MUTATION "un superviviente en una comprobación de seguridad sin test añadido"**: two gateway
   mutants survive in a check, the static form's own Origin/Fetch Metadata test (gateway.js 343–344). It
   repeats a check `handleEvent` runs first on the same request, so no request can reach it with a
   failing value and no test can kill those mutants; the refusals themselves are tested. I read the
   criterion as "a killable survivor without a test" (VERIFIED); read literally, these two would make
   it REFUTED. Removing the duplicate would have killed the question and removed a check, which the
   brief forbids in spirit.
10. **H-PILOT v2 as a regression** compares this sprint's framework on the pilot. The pilot needed two
    changes to its copy to run on it at all (recorded in `pilot/pilot-patch.json`): the rename had to
    keep the pilot application's backend route (`--keep /aegis-api/v1`), and its hand-written bindings had to mint an event
    id for reads, which VSA 0.9 no longer sends and the pilot application's backend requires. The first is a property of
    the migration script, the second a breaking change of 0.9 that LUXEL-E055 did not catch in code
    outside the handler (GAPS.md). Measured after both.
11. **Mutation scores are not perfectly deterministic.** The same gateway group on the Mac and on
    The benchmark machine disagreed on 4 of 896 mutants, all equivalent: a hosted suite that fails under load
    counts as a kill. The scores above come from the benchmark machine runs.

## 6. Cambios en tests de seguridad

Each in its own commit. **Assertions changed: one** (static-review, below), in a test written this
sprint, because the rule it encoded was the one the red team exploited.

- `28f726a` — the rename: senders, file names, endpoints, environment variables, cookie and header
  names, imports. Every changed file equals the previous one with the rename rule applied, checked
  file by file. No assertion changed.
- `3fadc78` — SEC-S10's helper recomputes the host's build id with the build digest (ADR-048), so its
  forged tokens still reach the checks the cases assert. No assertion changed.
- `dee423b` — the hand-written senders drop the event id for read events (VSA 0.9). No assertion
  changed.
- `dedc565` — after the red-team fixes, in tests written this sprint:
  `critical/provenance-unit.test.mjs` (the fixture has a server module; the expected problem list gains
  "server file changed"; new assertions for a missing server module and a provenance without `server`);
  `provenance.test.mjs` (the static-page case now changes the notice through an environment variable,
  because changing a server module is refused earlier since RT-8; assertion unchanged);
  **`static-review.test.mjs`: one assertion changed** — it required one of two parallel `delay`
  attempts to be refused (one waiting attempt per account); that is the rule RT-3 exploited, and both
  attempts are now delayed and go on.
- `7fa3c86` — `provenance.test.mjs` asks the OS for free ports (it picked random ports in Linux's
  ephemeral range and collided on the benchmark machine). No assertion changed.
- **New:** `provenance`, `incident`, `reads`, `static-review`, `dev-exposure`, `fuzz-regressions`,
  `pilot-gaps`, `redteam` and `critical/{tokens,support,gateway,policies,provenance-unit,sessions}`;
  after the mutation runs, `critical/{gateway-exact,policies-exact,sessions-exact,protocol,projector}`
  (security suite: 197 tests at `e212196`, 318 at the end). No assertion of an existing test changed
  for them. The projector file's expected messages quote the forbidden patterns; it was written and
  adjusted to S11-8 before its first commit.
- **Outside `tests/security`, for transparency:**
  - `2265df3` (the rename): names, imports, environment variables, diagnostic codes and endpoints in
    every test and fixture of the repository (292 files); the protocol version string in fixtures.
  - `a62a6aa` (VSA 0.9.0): `packages/protocol/test`, `specs/fixtures/wire/context.json` (one read
    event), `n01-event-index-out-of-range.json`; the senders that write bodies by hand drop the
    event id of reads (`tests/cluster/wire.mjs`, `tests/consistency/tombstone.test.mjs`,
    `tests/e2e/sprint8.spec.mjs`); `tests/conformance/compile.test.mjs` (0.9.0). New fixtures
    r01–r06.
  - `9027d13`, `3ca51e6`, `e212196`: new fixtures f01, f02, the fuzz regression input, new tests
    (`tests/e2e/sprint11.spec.mjs`, `packages/server/test/server.test.ts`).
  - `3900632`: `tests/e2e/sprint11.spec.mjs` (written this sprint) skips response bodies still
    unread when the page closes; its assertions are unchanged.
  - `a00a411`: a new test in `tests/conformance/name.test.mjs` for the rename's `--keep`.
  - `tests/mutation/run.mjs` and its README: the new files in each group's kill set; the runner stops
    template servers a killed test process leaves behind.
  - The last commit before "Sprint 11" rewrites two setup callbacks in `critical/gateway-exact` and
    `critical/policies-exact` as blocks (lint: no assignment or comma inside an expression); no
    assertion changed.
  - `scripts/history-exceptions.txt` lists the pilot application's backend route `/aegis-api/v1` for `docs/claims.md` and
    the Sprint 11 results, where it is quoted (the pilot copy keeps it).

## 7. Risks

- **No external review yet.** Everything here was designed, attacked and tested by the same team of
  agents. The review pack is ready; H-EXTERNAL-REVIEW is the owner's.
- **The provenance trusts the host process and `node_modules`.** A compromised host serves what it
  wants; installed dependencies are listed in the SBOM, not hashed file by file.
- **The signing key** is the root of the chain; losing it means re-signing every build
  (incident-response.md). Sigstore and a public transparency log are Sprint 12.
- **Rate limits are per node in memory by default**; several nodes need the PostgreSQL limiter, as
  the production checks enforce. Pages and state loads take no token (RT-6).
- **Zero-width characters** in text inputs can make two names look identical (RT-13).
- **The core is at 8 106 of 8 144 B** with `reject()` reasons dropped from the shipped runtime: a
  developer debugging a refusal in the browser sees no reason (the gateway logs it).
- **Fixes after the red team were not attacked again** by a separate agent; their regression tests
  are the only evidence.
- **S11-8 was found late** (mutation testing, after the red team): the forbidden-markup patterns had a
  bypass for months. They are defence in depth behind the compiler and the provenance, but a list of
  regular expressions is a weak guard; nothing else of that kind was audited this sprint.
- **VSA 0.9 breaks apps whose code outside a read handler uses the event id** (the internal pilot did);
  LUXEL-E055 does not see it (GAPS.md).
- **The rename script renames names the app does not own** unless each is kept (`--keep`); the
  mechanical rename also left "an Luxel" in some compiler diagnostics and package descriptions (prose
  in docs fixed; the packages' strings are for Sprint 12, to keep the measured code unchanged).
- **Two protocol observations, both failing closed:** `errorRecoveryProblem` reads inherited keys
  (`toString` gives an odd message), and a rows cell's length limit relies on the manifest validator's
  1..512 bound.
- **Mutation kills are not perfectly deterministic** (±4 of 896 between machines).
- Nothing here protects data from whoever controls the browser; "production ready" is not claimed.

## 8. Left on the benchmark machine and on this machine

Nothing was deleted on the benchmark machine without permission; nothing was pushed. Isolation was restored at
09:50 (-05:00) (`isolation-and-restore.txt`).

- **The benchmark machine (Ubuntu distribution of WSL):**
  - Running containers: `a measurement container` (the measurement tree `/work/luxel`, the mutation trees
    `/work/luxel-mut` and `/work/luxel-mut2`, the full Stryker reports in `/work/mutation-final*`,
    logs in `/work/logs`), `a measurement container` (PostgreSQL for sessions and the cluster), `a measurement container`
    and `a measurement container` (idle, fuzzing done), `a pilot container` and `a pilot container` (the pilot application's
    backend for the pilot measurement; the pilot harness (not published) stop` removes them).
  - Stopped containers: `a measurement container` … `a measurement container` (reproducible builds).
  - Image `a pilot container` (345 MB). Scripts and logs in `/root` (`*-s11.sh`, `*-s11.log`,
    `s11-collect/`, `fuzz-{b,c}-cgroup.txt`); the unredacted isolation record `the working directory on the benchmark machine`
    (second-distribution distribution) holds connection tokens in command lines and stays there.
  - In `the Windows home directory on the benchmark machine`: the bundles and files copied for this sprint (`luxel-*.bundle`, `s11-*.bundle`,
    `pilot-frontend.tar`, two diagnostic scripts, two compiled files, three reproducible-build JSONs).
  - Removing all of this is the owner's call.
- **This Mac:** the scratch copies used for local mutation runs and the reproducible build (session
  scratchpad); the untracked test outputs under `tests/*/.results/` and the iCloud duplicates were left
  as they were and are not committed.
- **The pilot application:** read only. `git archive` of `a commit in the private pilot repository` and `a commit in the private pilot repository`; no worktree was created.

## 9. ADRs, docs and claims

- **ADRs:** ADR-048 (provenance: signed build manifest, build digest in tokens, revocation), ADR-049
  (review of ADR-042 and ADR-046: static loads without a session, `accountLimit`, browser policy, the
  replay guard failing closed; RT-1, RT-3, RT-4), ADR-050 (VSA 0.9: reads without an event id, a
  read-only context), ADR-051 (no GET route for reads), ADR-052 (the CSRF token in the private page),
  ADR-053 (which number decides each criterion, the order and isolation of the measurements, the tie
  rule's scope, including H-BOOT-ARCH).
- **Specification:** `docs/spec/vsa-0.9.md` (+ `vsa-0.9.schema.json`, the MUST → fixture matrix in
  `specs/fixtures/must-matrix.json`), `docs/spec/compiler-ir.md`.
- **Security:** `docs/security/threat-model.md`, `incident-response.md`, `secret-scan.md`,
  the internal-reference inventory (not published), `dependency-audit.md`, `sbom.cdx.json`, `review-pack/` (with the attack
  matrix), `CHANGELOG.md` (Sprint 11: RT-1..RT-14, S11-1..S11-8); `SECURITY.md` at the root.
- **Migration:** `docs/migration-aegis-to-luxel.md` (the name table, what a deployment must know, names
  the app does not own and `--keep`, the pilot application).
- **Guides:** every guide renamed; `server.md` (a read has no event id; code outside the handler),
  `sessions.md` (the limiter table, `maxAnonymousSessions`, `accountLimit`), `production.md` (provenance,
  revocation, Host not checked by luxel-host), `security.md` (exact Origin).
- **GAPS.md:** "Open after Sprint 11" (RT-6, RT-13, Host check, loads without a role policy,
  `node_modules` not hashed, the external review, LUXEL-E055's reach, the rename's `--keep`).
- **claims.md:** new claims 32–39 (provenance, the specification, differential and guided fuzzing,
  mutation, the red team, reads, the static login review, the supply chain); claims 20, 21 and 28 carry
  the Sprint 11 numbers; limited: reads behind HTTP/2 (H-READ-H2 v2 REFUTED), "every module ≤ 2 KiB" and
  "an external review found Luxel secure" are not claimed.
