# ADR-001 — Repository layout: the framework at the root, the lab in `examples/`

- Status: accepted (Sprint 1, 2026-11-29)
- Context: `CLAUDE.md` § "Estructura del repositorio" and "Reglas del laboratorio".

## Decision

1. **Two independent npm workspaces.**
   - `Aegis/package.json` is the framework, with `workspaces: ["packages/*"]`.
   - `examples/package.json` is the comparison lab, with its own workspaces (`shared/app-template`,
     `01-react-spa`, `02-react-astro`, `04-vanilla`, `05-htmx`).
   - `examples/` is **not** a workspace of the root, and the root never installs or hoists the
     lab's dependencies.
2. **Direction of dependencies.**
   - `packages/*` never import anything from `examples/`.
   - `examples/03-aegis` (Sprint 2+) will depend on the packages the way an external user would:
     `"@aegis/gateway": "file:../../packages/gateway"`, and so on, consuming their build output
     (`dist/`, through `exports`). No framework code is copied.
   - Before installing 03, the root must be built (`npm run build` at the root does it).
3. **The root's tests may compose both sides.** `tests/security/` drives the lab's servers as
   black boxes. `tests/security/hosts/gateway-host.mjs` composes three things in one process,
   because the gateway must share the examples' login (same cookie, same in-memory session
   store):
   - `@aegis/gateway`;
   - the examples' auth API;
   - the shared business service.

   This is test wiring, not framework code.
4. **Root scripts:**
   - `build` runs `tsc -b`, then the lab's build (`npm --prefix examples run build`);
   - `test` runs the unit tests (packages plus `specs/fixtures`) and then `tests/security`;
   - `lint` runs Biome plus `scripts/lint-rules.mjs`;
   - `db:up` / `db:down` manage PostgreSQL through `docker compose`.
5. **TypeScript:** strict (`tsconfig.base.json`), project references, one `tsconfig.json` per
   package, `dist/` output with declarations.

## Isolation constraint found while doing it

Vite and Astro discover `tsconfig.json` files by walking up from each file, including files
under `examples/node_modules`. Without a boundary, they reached `Aegis/tsconfig.json`. The
examples build then failed as soon as the root referenced a package that didn't exist yet:
"Tsconfig not found …/packages/gateway". Two measures follow:

- `examples/tsconfig.json` exists and covers the whole lab (`shared/**`, `0*/…`, `bench/**`,
  `tests/**`), so every lookup ends inside `examples/`. It is not used to typecheck; each example
  keeps its own.
- **The root `tsconfig.json` must stay solution-only** (`"files": []` plus `references`). Any
  compiler option placed there could leak into the lab's builds through that lookup.

## Consequences

- `cd examples && npm install && npm run build` keeps working with no root install, and the
  reverse holds too.
- Changing a package does not rebuild the lab; changing the lab never touches the framework.
- The root's tests need the lab built and PostgreSQL running (see ADR-002).
