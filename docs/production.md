# Deploying luxel-host — checklist

What luxel-host needs to run for real people, and what it refuses. Sprint 9 (ADR-039, ADR-040,
ADR-041); Sprint 10 (ADR-046: static public views, the `Avt` header). This is a checklist, not a claim that Luxel is "production ready": nothing here proves that
(CLAUDE.md).

## 1. Before the first deploy

- [ ] **Build** with `luxel build`, then `luxel-host luxel.config.json --check` and `luxel check`.
      Build artifacts (manifests, slot maps, templates) come from the build: never edit them by hand,
      never commit them. Run `luxel sign --prepare` with the signing key unset.
- [ ] **Sign the prepared build** (Sprint 11, ADR-048). Transfer the build, its lockfile and its
      installed production dependencies to a clean signing job, container or user account. The signer
      reads and hashes the app's `node_modules` as data. Use a fresh Luxel CLI installation outside the
      build tree from a pinned signing image or run `npm ci --ignore-scripts` in a separate signing
      package with a trusted lockfile. Pin the same Luxel and runtime versions used to prepare the build.

      Start Node with `NODE_OPTIONS`, `NODE_PATH` and `ESBUILD_BINARY_PATH` unset and without preload or
      loader flags. In GitHub Actions run signing in a fresh job. Keep build-provided values and the
      signing key out of that job's `$GITHUB_ENV`. Any code loaded into the signer can read the key.
      Deleting it from `process.env` protects only child processes. Code preloaded by Node can run
      before the CLI can refuse, and processes sharing the signer's user account can read its environment.
      If the CLI refuses a preload or loader flag, treat the signing key as exposed and rotate it.

      Generate the key once with `keygen` from the trusted CLI and keep it in the pipeline's secret
      store. Inject `LUXEL_SIGNING_KEY` only into the direct Node invocation. Avoid `npm run` and `npx`
      in the signing environment.

      ```sh
      node /path/to/signing-tools/node_modules/@luxel-framework/cli/dist/src/cli.js sign --root /path/to/prepared-build
      ```

      Every host gets the public key in `LUXEL_PROVENANCE_KEYS`. Production refuses an unsigned build,
      a build signed by another key, and any build file or served byte that differs from the signed
      provenance. Keep the build digest `luxel sign` prints for logs and revocations.
- [ ] **`LUXEL_ENV=production`.** With it, the host refuses to start (exit 1, a line
      `luxel-host: not starting: <code> …`, a [start-up code](guide/reference/start-up-codes.md) that names the
      problem and never a value) when:
  - `LUXEL_VIEW_KEYS` is missing (no key is ever generated at start-up; only `luxel dev` does);
  - `LUXEL_PROVENANCE_KEYS` is missing (`LUXEL-S002`);
  - the build's provenance fails verification, build or dependency files or served bytes differ from the signed
    record, or the build is revoked (`LUXEL-S060` through `LUXEL-S064`);
  - a view key is malformed or shorter than 32 bytes;
  - `LUXEL_NODES` is above 1 and the bindings' `sessionStore` or `rateLimiter` is not shared;
  - the configuration is invalid (unknown field, bad JSON, a bad value of an `LUXEL_*` setting);
  - `LUXEL_STREAM` is set (a measurement override; early send is configured per view).
- [ ] **View keys:** `LUXEL_VIEW_KEYS=kid:base64secret[,kid:base64secret…]`, at least 32 random
      bytes each (`head -c 32 /dev/urandom | base64`), from a secret store, the same on every node.
- [ ] **Sessions:** choose the store in the bindings (`export const sessionStore`):
  - one node: `createMemorySessionStore()` (a restart signs everyone out);
  - several nodes, or restarts that keep sessions: `createPgSessionStore({ pool })` from
    `@luxel-framework/postgres`;
  - the app's backend owns sessions (the pilot application: FastAPI keeps its JWT): `createDelegatedSessionStore(
    httpSessionDelegate({ url, secret }))`; the backend implements `open`, `validate`, `revoke`,
    `revoke-user`, `purge` (and, under `identity.mode: "gateway-jwt"`, `revocation-epoch`, `abandon`, `confirm`
    and the conditional `open`: 409 on a changed counter or an abandoned key, and a `pendingUntil` after which
    an unconfirmed session ends by itself; see the guide behind-a-gateway.md),
    keyed by the hash luxel-host sends (it never sees the session id).
  No store keeps a session id or a CSRF token: the key is a hash, the CSRF token is derived.
- [ ] **Rate limit:** one node: the default (memory). Several nodes: `createPgRateLimiter({ pool,
      capacity, refillPerSecond })` so the limit is global (`LUXEL_NODES` declares the count).
- [ ] **TLS** in front (the session cookie is `__Host-…; Secure`); HTTP/2 recommended (the page's
      context travels in headers that HPACK compresses after the first request, ADR-042).
- [ ] **Static public views** (Sprint 10, ADR-046; `views.<id>: { public: true, static: true,
      identity: '<the username field>' }`): the login page is the same for everyone and opens no
      session. With `LUXEL_NODES > 1` production refuses to start unless the bindings export a
      shared `replayGuard` (`createPgReplayGuard({ pool })`) and a shared `publicRateLimiter`
      (`createPgRateLimiter({ pool, capacity: 10, refillPerSecond: 1 / 6, table: 'luxel_login_bucket' })`). With `LUXEL_NODES > 1` it also needs a shared `revocations` list (Sprint 11).
      A static view's load runs once, without a session: it must not read anyone's data.
- [ ] **Behind a proxy** (Caddy, nginx, Envoy, a load balancer): `LUXEL_TRUST_PROXY=<the proxy's
      address or CIDR>`, so rate limits key on the client's address (the first X-Forwarded-For entry,
      from the right, that is not a listed proxy) and not on the proxy's. List only your proxies: a
      request from any other peer keeps its socket address, whatever its X-Forwarded-For says. There is
      no trust-all value (`1`, a CIDR wider than /8 (IPv4) or /16 (IPv6) and entries that
      together cover more than a /6 (IPv4) or /14 (IPv6) refuse to start).
- [ ] **Never `luxel dev` in production:** it refuses `LUXEL_ENV=production` (it generates a key,
      injects a reload script and shows source code). Production runs `luxel build` and `luxel-host`.
- [ ] **Early send** (`views.<id>.stream` in `luxel.config`) is off by default. Turn it on only for
      a view whose monitors read the page, not the status: a failure after the first byte answers
      200 with the generic error state (it is logged as `luxel.page.stream`).

## 2. Balancer and deploys

- [ ] Check `GET /healthz` every few hundred ms. The JSON `status` is `ok` with HTTP 200 and
      `draining`, `clock-skew` or `clock-unmeasured` with HTTP 503. For gateway-jwt, monitor the
      JSON `jwks` field separately using the [identity provider alert recipe](guide/production.md#alerting-on-the-identity-provider).
- [ ] `LUXEL_SHUTDOWN_DELAY_MS` longer than the balancer needs to see a node as down (interval ×
      failures); `LUXEL_SHUTDOWN_GRACE_MS` longer than the slowest request. On SIGTERM the node
      answers 503 on /healthz and `Connection: close` on every answer during the delay, then stops
      accepting and lets requests in flight finish. Without the delay a rolling restart behind Caddy
      failed 3 of 39 events (Sprint 9, H-RESTART); with 1 s of delay and a 250 ms check, 0 of 191.
- [ ] Restart one node at a time; wait until the balancer sees it healthy before the next.
- [ ] No sticky sessions are needed with a shared store (Sprint 8, ADR-035).

## 3. Rotating view keys

1. Generate `k2`. Deploy node by node with `LUXEL_VIEW_KEYS=k2,k1` (k2 signs, both verify).
2. When every node runs it, wait the view-token lifetime (`LUXEL_VIEW_TOKEN_TTL_MS`, 15 min by
   default): tokens signed with k1 expire or are re-issued with k2.
3. Deploy node by node with `LUXEL_VIEW_KEYS=k2`. A page still holding a k1 token gets
   TOKEN_INVALID and reloads its state with the same session (no one is signed out).

## 4. Logout and revocation

Incidents (a leaked key, a bad build, sessions to end): `docs/security/incident-response.md`.
Revoking a build: `luxel revoke <digest>` with a shared `revocations` list in the bindings
(`createPgRevocationList({ pool })`, required by production with `LUXEL_NODES > 1`).

- `POST /_luxel/logout` (same origin, CSRF header) ends the session in the store and clears the
  cookie; with a shared store every node refuses it on the next request.
- An administrator ends every session of a user with `sessionStore.revokeUser(userId)`.
- Expired sessions: `sessionStore.purgeExpired()` on a schedule (the memory store sweeps itself).

## 5. Logs

- One JSON line per request (`luxel.request`), plus `luxel.start`, `luxel.shutdown`, `luxel.logout`,
  `luxel.failure`, `luxel.page.stream`. They never carry a token (view or CSRF), a session id, a
  cookie or a body; a session appears as a prefix of a hash of it. `LUXEL_GATEWAY_LOG=0` silences the
  per-request lines.

## 6. What this checklist does not cover

Backups and migrations of the app's database (the pilot application: Alembic downgrade tested, staging first), the
app's own authorization (the backend stays the authority), push (there is none: views poll), a
security review by someone outside the project (Sprint 12).
