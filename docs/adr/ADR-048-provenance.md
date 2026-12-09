# ADR-048 — Provenance: what was built is what is served

- Status: accepted (Sprint 11, 2026-12-01).
- Changes: `packages/gateway/src/provenance.ts` (new), `host.ts` (verification at start-up, build
  digest in tokens, revocation), `support.ts` (`RevocationList`), `packages/postgres`
  (`createPgRevocationList`), `packages/cli/src/provenance.ts` (`luxel keygen | sign | verify |
  revoke`), `docs/spec/compiler-ir.md`, `docs/security/incident-response.md`,
  `tests/security/provenance.test.mjs`, `tests/security/incident.test.mjs`,
  `tests/e2e/provenance.spec.mjs`, `scripts/reproducible-build.mjs`.

## Context

Until Sprint 10 a host served whatever files it found next to its configuration. The build report
(`.luxel/build.json`) listed hashes, but nothing checked them. A changed template, an extra
stylesheet or a swapped runtime module would have been served. Gate 2 put "provenance: what is
built is what is delivered" in this sprint.

## Decision

1. **A signed provenance per build.** `luxel sign` writes `.luxel/provenance.json` (canonical JSON:
   build files and their hashes, the hashes of every byte the host will serve including the static
   pages it fills at start-up, compiler, protocol and runtime versions, a CycloneDX SBOM read from
   the lockfile) and `.luxel/provenance.sig` (ed25519). Its fields are in `docs/spec/compiler-ir.md`.
   The signing key is a local key (`LUXEL_SIGNING_KEY`, made by `luxel keygen`). It is never in the
   repository. Keyless signing with Sigstore is Sprint 12.
2. **Production serves only a signed build.** With `LUXEL_ENV=production`, `LUXEL_PROVENANCE_KEYS`
   is required. At start-up, in this order:
   1. the configuration is parsed as data and checked field by field (nothing of the build runs);
   2. the signature is checked, then every build file (changed, missing, or added in the
      directories the compiler owns);
   3. only then are the manifests, templates, bindings and handlers loaded;
   4. the host computes what it will serve, filling the static pages, and compares it with
      `served`: every URL, both ways.

   Any problem stops it: `not starting: provenance: <what>`. The message names the file, never a key
   or content. Outside production the same checks run when `LUXEL_PROVENANCE_KEYS` is set.
3. **A static page is a build artifact.** `luxel sign` fills the static pages exactly as the host
   will, and records their hashes. A static view's load that returns something else at start-up (it
   read the time, a database, an edited module) stops the host. A page "for everyone" must be the
   same page every time.
4. **The build digest names the build.** It is the SHA-256 of `provenance.json`, or of `build.json`
   for an unsigned development build. It goes into the MAC of every view token and form token
   (`buildId` = manifest hash + digest), so a node of another build refuses them. Before this ADR,
   tokens of a view whose manifest had not changed stayed valid across builds.
5. **Revocation.** `luxel revoke <digest>` adds the digest to the bindings' `revocations`
   (`createPgRevocationList`: shared). Every node polls the list (`LUXEL_REVOCATION_POLL_MS`, default
   5 s). A node whose own build is listed answers 503 to everything, `/healthz` included: no page,
   state, event or token. A listed build refuses to start. In production, `LUXEL_NODES > 1` requires
   a shared list. One node can use `LUXEL_REVOKED_BUILDS` at start-up.
6. **Reproducible builds.** `scripts/reproducible-build.mjs` builds the runtime, the lab and the
   create-luxel template from a clean copy of a commit, and prints the hash of every artifact. The
   lists from two environments must be byte-identical (measured on the Mac and in a container on the
   measurement server, Sprint 11 report).

## Consequences

- A deploy invalidates every token of the previous build, not only those of views that changed.
  Open pages reload their state once (`TOKEN_INVALID` → state → retry, as after a key rotation).
  During a rolling deploy, a page whose event reaches a node of the other build pays one extra
  round trip. Rolling restarts of one build are not affected (H-RESTART).
- A production deploy has one more step (`luxel sign`) and one more secret (the signing key, kept
  off the hosts: they hold only public keys).
- Signing needs the app's lockfile (no SBOM without it).
- Revocation is coarse on purpose. A revoked build serves nothing. The operator's next move is to
  deploy a fixed build.
- What it does not cover: a compromised host process (whoever controls it serves what it wants).
  Since the red team's RT-8, `luxel sign` also records the app's server modules (the bindings and
  every own module they import, found through the bundler's metafile) in the manifest's `server`
  field, and luxel-host refuses to start when one differs, is missing or was added. Dependencies in
  `node_modules` are covered by the SBOM, not by file hashes.

## 2026-12-07 — Whole-tree startup benchmark

`examples/bench/provenance-cost.mjs` now signs a standalone copy of the Luxel lab with its installed
production dependencies. It times startup through the serving announcement with and without the
v3 checks. The in-process timings cover the signed tree and served bytes, and `build.files` counts
all hashed files in the release.

**Effect on the other implementations** — None. The benchmark measures Luxel only.
