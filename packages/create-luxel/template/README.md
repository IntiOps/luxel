# Luxel app

Created with `create-luxel`. Each screen is one file, compiled once; the server fills it and is the
only authority; the browser runs one shared runtime and none of your code.

| Command | What it does |
|---|---|
| `npm run dev` | Builds, serves on http://localhost:4321, rebuilds what changed on save and reloads the page |
| `npm run build` | Compiles, checks policies and prepares unsigned provenance with `luxel sign --prepare` |
| `npm start` | Convenience launcher for a signed build in production mode |
| `npm test` | Builds, then `luxel test`: the screen tests (`tests/*.test.mjs`), without a browser |
| `npm run test:e2e` | The end-to-end test (first `npx playwright install chromium`) |

Sign in with `demo` / `demo-password` during development.

```text
luxel.config.ts                  language, styles, variants, policies
src/screens/login.screen.tsx     the sign-in screen, at /sign-in (static, public)
src/screens/contacts.screen.tsx  the contacts screen, at / (signed in)
server/bindings.mjs              sessions, event store, scopes (object authorization)
server/contacts.mjs              the demo data (in memory)
server/users.mjs                 the demo user store
src/styles.css                   your stylesheet
tests/app.test.mjs               screen tests (no browser)
tests/app.spec.mjs               end-to-end test (a browser)
```

A screen file (`src/screens/<view id>.screen.tsx`) declares, once, what the screen shows (state), its
messages, who may load it and send each event, the handlers, the view and its address (`route`). The
build generates the contract from it. See the guide's "Screens" chapter.

## Production

Run `npm run build` with the signing key unset. Transfer the prepared build, its
lockfile and installed production dependencies into a standalone directory, then transfer it to a
clean, separate signing job, container or user account. Use a dereferenced copy or a standalone
npm install with `--install-links`. Keep secrets and runtime data outside the app and deploy it
without a parent `package.json` or `node_modules` directory.

Use a fresh Luxel CLI installation outside the build tree. Use a pinned signing image or run
`npm ci --ignore-scripts` in a separate signing package with a trusted lockfile and the same Luxel
version. Generate a key pair once with that CLI's `keygen` command. Leave `NODE_OPTIONS`, `NODE_PATH`
and `ESBUILD_BINARY_PATH` unset and use no Node preload or loader flags. The CLI's preload check is
a tripwire. A preload can run before the CLI can refuse. If the check fires, treat the signing key
as exposed and rotate it. Inject `LUXEL_SIGNING_KEY` only for the direct Node invocation below.
Avoid `npm run` and `npx` in the signing environment.

```sh
node /path/to/signing-tools/node_modules/@luxel-framework/cli/dist/src/cli.js sign --root /path/to/prepared-build
# Unset LUXEL_SIGNING_KEY and supply the public verification key.
node /path/to/signing-tools/node_modules/@luxel-framework/cli/dist/src/cli.js verify --root /path/to/prepared-build
```

Deploy the signed directory on Linux with its provenance in `.luxel/`. Use a non-root service
account that cannot write to the app, its ancestors or its home. Set `HOME=/nonexistent` if the
service needs no home. Set `LUXEL_HOSTS` to the public hostnames, `LUXEL_PROVENANCE_KEYS` to the
public key from keygen and `LUXEL_VIEW_KEYS` to a key in `kid:base64secret` format with at least 32
random bytes.

Run directly from the release directory behind a TLS reverse proxy.

```sh
LUXEL_ENV=production node --disable-sigusr1 node_modules/@luxel-framework/gateway/dist/src/cli.js luxel.config.json
```

`npm start` is a convenience launcher that also sets production mode. Use `npm run dev` locally. Configure your user store in `server/users.mjs` for production
sign-in. See the [proxy setup](deploy/README.md) and read the guide's production chapter before
deploying more than one node.
