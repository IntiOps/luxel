# Luxel app

Created with `create-luxel`. Each screen is one file, compiled once; the server fills it and is the
only authority; the browser runs one shared runtime and none of your code.

| Command | What it does |
|---|---|
| `npm run dev` | Builds, serves on http://localhost:4321, rebuilds what changed on save and reloads the page |
| `npm run build` | `luxel build` (compile) and `luxel check` (policies, exposure, ASEF = 0) |
| `npm start` | `luxel-host` on the build (needs `LUXEL_VIEW_KEYS`; see below) |
| `npm test` | Builds, then `luxel test`: the screen tests (`tests/*.test.mjs`), without a browser |
| `npm run test:e2e` | The end-to-end test (first `npx playwright install chromium`) |

Development user: `demo` / `demo-password` (none when `LUXEL_ENV=production`).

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

Production: build, then sign the build (`npx luxel keygen` once; `LUXEL_SIGNING_KEY=… npm run sign`),
then `LUXEL_ENV=production LUXEL_VIEW_KEYS=k1:$(head -c 32 /dev/urandom | base64) LUXEL_PROVENANCE_KEYS=<public key> npm start`
behind TLS. Read the guide's production chapter before deploying more than one node.
