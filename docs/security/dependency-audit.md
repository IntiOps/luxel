# Dependency audit (Sprint 11)

Date: 2026-12-01, 08:45–08:48 CET. Commit: `28f726a59bf493940a0834a4b113481e8f719ba9` (`main`); both
`package-lock.json` files were unmodified in the working tree. Tooling: Node v26.13.1, npm 11.20.0,
registry `https://registry.npmjs.org/`. The audits reached the registry (exit 0, `auditReportVersion` 2
returned); nothing below is estimated.

## Sprint 12 update (2026-12-02, SEC-MARKUP, ADR-054)

Date: 2026-12-02, 00:03 CET, in the SEC-MARKUP worktree (root `package-lock.json` changed by this
update only). Tooling as above.

- **Added:** `parse5` **8.1.1** (MIT; pinned exactly in `packages/check/package.json`) and its one
  dependency `entities` **9.0.0** (BSD-2-Clause, `^9.0.0` in parse5, 9.0.0 in the lockfile). Both resolve
  to `registry.npmjs.org` with sha512 integrity. Why: the structural markup check
  (`@luxel-framework/check/markup`) parses compiled templates with a conformant HTML5 parser.
- **Where it runs:** `@luxel-framework/check` declares it; `@luxel-framework/compiler` (`luxel build`), `@luxel-framework/cli`
  (`luxel check`) and `@luxel-framework/gateway` (luxel-host, at start-up) reach it through `@luxel-framework/check`.
  **Never in the browser.**
- **`@luxel-framework/runtime`: still 0 third-party run-time dependencies.** `npm ls --all --omit=dev -w
  @luxel-framework/runtime` → `@luxel-framework/runtime` → `@luxel-framework/protocol`, nothing else; `@luxel-framework/protocol` declares no
  dependency and imports neither parse5 nor `@luxel-framework/check` (kept by a test:
  `tests/security/markup-structural.test.mjs`, "the dependency boundary"). The runtime bundle did not
  change: same nine module hashes, core `luxel-core.c20fb96ded81.js` 8 106 B Brotli before and after.
- `npm audit --json` (root): 0 critical, 0 high, 0 moderate, 0 low, 0 info; dependencies 24 prod / 37
  dev / 56 optional / 86 total.
- Lockfile integrity (root): 87 entries, 10 links, 66 registry packages, 66 with `integrity`, **0
  missing**.
- `npm ls --all --omit=dev` (root): exit 0; third-party production dependencies are now `esbuild`
  0.28.2 (compiler, build time, with its platform binary), `parse5` 8.1.1 and `entities` 9.0.0 (check).
- SBOM regenerated (`node scripts/sbom.mjs`): 75 components (9 workspace, 29 third-party required,
  37 development); the only difference is the two components above.
- `examples/package-lock.json` is unchanged: it does not record `@luxel-framework/check`'s dependencies (the lab
  resolves the framework's packages from the root `node_modules`).

## RT3B-1-R2 update

- **Added:** `acorn` **8.17.0** (MIT, pinned exactly in `packages/check/package.json`, no dependencies).
  It resolves to `registry.npmjs.org` with sha512 integrity. `@luxel-framework/check` uses it to parse
  bundled handler code for the dynamic surface proof.
- **Where it runs:** Node.js during `luxel check` and luxel-host start-up, outside request handling and browser execution.
- The regenerated SBOM includes `acorn@8.17.0`. The npm audit results below are historical.

## Commands

```sh
# repository root (framework workspace: packages/*)
npm audit --json
npm ls --all --omit=dev

# examples/ (comparison lab, its own workspace and lockfile)
cd examples && npm audit --json

# integrity check, run once per lockfile (package-lock.json, examples/package-lock.json)
node -e 'const l=require(require("path").resolve(process.argv[1]));let reg=0,ok=0,links=0;
  for (const [k,v] of Object.entries(l.packages)) { if (k==="") continue; if (v.link) { links++; continue }
    if (!k.includes("node_modules/")) continue; reg++; if (v.integrity) ok++; }
  console.log({links, reg, ok, missing: reg-ok})' <lockfile>
```

`npm audit` audits the full tree of each workspace (production, dev and optional dependencies).

## npm audit results

| Workspace | Critical | High | Moderate | Low | Info | Total | Dependencies audited (prod / dev / optional / total) |
|---|---:|---:|---:|---:|---:|---:|---|
| Root (`packages/*`, framework) | 0 | 0 | 0 | 0 | 0 | 0 | 22 / 37 / 56 / 84 |
| `examples/` (lab) | 0 | 0 | 0 | 0 | 0 | 0 | 247 / 47 / 155 / 428 |

High/critical advisories: **none** in either workspace, so none reaches the runtime, the framework
packages or the lab tooling. This is a point-in-time result against the advisory database on
2026-12-01; it says nothing about advisories published later.

## Production dependency tree of the framework (`npm ls --all --omit=dev`, root)

Exit 0, no missing or invalid packages. The tree contains the ten workspace packages
(`@luxel-framework/check`, `cli`, `compiler`, `gateway`, `postgres`, `protocol`, `runtime`, `server`, `ui`,
`create-luxel`), linked to `./packages/*`, and exactly **one third-party production dependency**:
`esbuild@0.28.2`, required by `@luxel-framework/compiler` (build time), with its platform binary
`@esbuild/darwin-arm64@0.28.2` installed and the 25 other platform binaries listed as
`UNMET OPTIONAL DEPENDENCY` (expected: optional, per platform). Later additions to
`@luxel-framework/check` are `parse5` and `entities` (Sprint 12), and `acorn` (RT3B-1-R2).

Declared `dependencies` per package (from each `packages/*/package.json`; none declares
`peerDependencies` or `optionalDependencies`):

| Package | Workspace dependencies | Third-party dependencies |
|---|---|---|
| `@luxel-framework/protocol` | — | — |
| `@luxel-framework/runtime` | `@luxel-framework/protocol` | — |
| `@luxel-framework/server` | `@luxel-framework/protocol` | — |
| `@luxel-framework/ui` | — | — |
| `@luxel-framework/check` | `@luxel-framework/protocol` | `parse5 8.1.1` (Sprint 12, exact), `acorn 8.17.0` (RT3B-1-R2, exact) |
| `@luxel-framework/gateway` | `@luxel-framework/protocol`, `@luxel-framework/server`, `@luxel-framework/check` | — |
| `@luxel-framework/postgres` | `@luxel-framework/gateway` | — |
| `@luxel-framework/compiler` | `@luxel-framework/protocol`, `@luxel-framework/ui`, `@luxel-framework/check` | `esbuild ^0.28.2` |
| `@luxel-framework/cli` | `@luxel-framework/compiler`, `@luxel-framework/gateway`, `@luxel-framework/check`, `@luxel-framework/protocol` | — (esbuild transitively, via the compiler) |
| `create-luxel` | — | — |

### `@luxel-framework/runtime`

- `packages/runtime/package.json` declares one dependency, `@luxel-framework/protocol` (`file:../protocol`), and
  no dev, peer or optional dependencies. Its description states "Zero runtime dependencies besides
  @luxel-framework/protocol, bundled into one hashed file".
- Lockfile: `packages["packages/runtime"]` lists only `@luxel-framework/protocol: file:../protocol`;
  `node_modules/@luxel-framework/runtime` is a link to `packages/runtime`. `@luxel-framework/protocol` declares no
  dependencies.
- Source imports outside `node:` and relative paths are `@luxel-framework/protocol` (types and validation) and the
  build-time virtual module ids `luxel:*` resolved by the runtime's own bundler.
- **Result: 0 third-party dependencies, direct or transitive.** Strictly, the runtime has one
  first-party workspace dependency (`@luxel-framework/protocol`), so "0 runtime dependencies" is accurate only
  in the sense of "no third-party code".

## Lockfile integrity

| Lockfile | lockfileVersion | Entries | Root | Links | Workspace folders | Registry packages | With `integrity` | Missing | Resolved hosts | Algorithm |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| `package-lock.json` | 3 | 85 | 1 | 10 | 10 | 64 | 64 | **0** | `registry.npmjs.org` only | sha512 (64) |
| `examples/package-lock.json` | 3 | 429 | 1 | 13 | 13 | 402 | 402 | **0** | `registry.npmjs.org` only | sha512 (402) |

"Links" are workspace symlinks (`link: true`): in the root, the ten `@luxel-framework/*` / `create-luxel` packages;
in `examples/`, the five example apps, `@luxel-examples/app-template` and seven `@luxel-framework/*` packages
linked from `../packages`. "Workspace folders" are the link targets' own entries (no `integrity` by
design). Every non-link package entry installed under `node_modules/` carries an `integrity` hash, and
no package resolves to a git URL, tarball URL or other registry.

## Reach of the result

| Layer | Third-party code | Advisories (high/critical) |
|---|---|---|
| Runtime shipped to browsers (`@luxel-framework/runtime` bundle) | none | none possible from dependencies |
| Framework packages (server side and build) | `esbuild` (compiler, build time); `parse5`, `entities` (check: build, `luxel check`, luxel-host start-up; Sprint 12); `acorn` (`luxel check`, luxel-host start-up; RT3B-1-R2) | 0 (historical audit, before `acorn` was added) |
| Framework dev tooling (root devDependencies: biome, Playwright, TypeScript, esbuild, @types/node) | yes | 0 |
| Lab (`examples/`: React, Astro, htmx baselines, `pg`, purgecss, …) | yes (428 packages) | 0 |

## Not covered

- License review of dependencies: NOT TESTED.
- Signature/provenance verification (`npm audit signatures`): NOT TESTED.
- Advisories in packages that are not on npm (e.g. container base images used by the bench, Caddy,
  nginx, PostgreSQL images): NOT MEASURED.

## The dependency list, justified (Sprint 11, H-SUPPLY)

`docs/security/sbom.cdx.json` (CycloneDX 1.5, from `node scripts/sbom.mjs`) lists every component
with its version, integrity hash and scope. What each published package needs at run time:

| Package | Third-party run-time dependencies | Why |
|---|---|---|
| `@luxel-framework/runtime` (the browser) | **none** | Universal modules with no dependency, bundled at build time; its only package dependency is `@luxel-framework/protocol`, part of the framework |
| `@luxel-framework/protocol` | none | The grammar and codecs |
| `@luxel-framework/gateway` (`luxel-host`) | `parse5` 8.1.1 and `entities` 9.0.0 (Sprint 12), `acorn` 8.17.0 (RT3B-1-R2), through `@luxel-framework/check` | Node's `http`, `crypto`, `zlib`; framework packages `@luxel-framework/protocol`, `@luxel-framework/server`, `@luxel-framework/check`. The parsers run at start-up for structural markup (ADR-054) and the surface handler proof. |
| `@luxel-framework/check` | `parse5` 8.1.1 (pinned), `entities` 9.0.0 (Sprint 12), `acorn` 8.17.0 (pinned, RT3B-1-R2) | `parse5` parses HTML5 for the structural markup check (ADR-054). `acorn` parses JavaScript for the surface handler proof. |
| `@luxel-framework/server`, `@luxel-framework/ui` | none | — |
| `@luxel-framework/postgres` | none | The app passes its own `pg` pool (`PgPoolLike`); the framework does not pin a driver |
| `@luxel-framework/compiler` (build time only) | `esbuild` 0.28.2 (and its platform binary); `parse5` and `acorn` through `@luxel-framework/check` | `esbuild` bundles views and handlers at build time. `parse5` checks compiled markup. |
| `@luxel-framework/cli` | none beyond the framework (`parse5` and `acorn` through `@luxel-framework/check`) | `luxel check` checks compiled markup and surface handlers. |

Development only (scope `optional`): Biome, Playwright, TypeScript, `@types/node`, esbuild for the
runtime bundle. The comparison lab (`examples/`) has its own lockfile and is not published.

## Test-only tools outside the lockfiles (added later in Sprint 11)

Neither is a dependency of any package, the runtime or the SBOM; both run only in the fuzzing and
mutation containers on the benchmark machine.

| Tool | Version | How it is installed | Audit |
|---|---|---|---|
| Jazzer.js (`@jazzer.js/core`, coverage-guided fuzzing) | 4.0.0, pinned in `tests/fuzz/package.json` | `npm install` in `tests/fuzz/` (its own lockfile, not committed) | `npm audit` in that install, 2026-12-01 ~11:20 CET: 0 critical, 0 high, 0 moderate, 0 low, 0 info; 105 dependencies (1 prod, 105 dev) |
| Stryker (`@stryker-mutator/core`, mutation testing) | 10.1.1, pinned in the `npx` call (`tests/mutation/run.mjs`) | `npx --package=@stryker-mutator/core@10.1.1` | Not audited (npx has no lockfile to audit); it reads the compiled framework and runs its tests, it is never installed in a workspace |
