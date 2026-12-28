# Production

This page is the short version: the commands and the environment variables. The full checklist,
with the balancer, rolling restarts, key rotation, logout and logs, is in
[docs/production.md](../production.md). Read it before your first deploy.

Nothing here claims that Luxel is production ready. It lists what luxel-host needs and what it refuses.

## Build and verify

Build with `LUXEL_SIGNING_KEY` unset. The starter's build script compiles the app, checks policies,
and runs `luxel sign --prepare`. Preparation runs app code to fill static pages and writes unsigned
metadata with their hashes. A custom build script should call it after building and checking.

```sh
npm run build
npx luxel-host luxel.config.json --check
```

Assemble a standalone deploy directory whose root holds `luxel.config.json`. Include the prepared
build, its local lockfile, server modules and installed production dependencies. For an independent
npm package, install into the assembled directory with `npm ci --omit=dev --install-links` using a
lockfile created with the same install flags. For a workspace build, put shared app code inside a
standalone package before building and prepare against the production dependencies for that package.
You can copy a prepared staging tree with its production install already in place.

```sh
release=/srv/luxel/releases/2026-12-07
mkdir -p "$release"
rsync -aL --exclude=.git /path/to/prepared-staging/ "$release/"
```

The staging directory should contain only deployable files. Keep credentials, runtime data and
logs outside the tree. The copy dereferences symlinks. An ancestor of the resolved release
directory may contain neither `package.json` nor a `node_modules` directory. Workspace members and
Yarn Plug'n'Play deployments are refused. A release symlink such as `/srv/luxel/current` can point
at a standalone release. The host checks the release's real path.

Transfer the assembled directory to a **clean, separate signing job, container or user account**.
Use a trusted Luxel CLI installation outside the app, either from a pinned signing image or from
`npm ci --ignore-scripts` in a separate signing package with a trusted lockfile. Pin the Luxel and
runtime versions used for preparation. Make the signing key pair with that CLI's `keygen` command.

Unset `NODE_OPTIONS`, `NODE_PATH` and `ESBUILD_BINARY_PATH` before starting Node and avoid preload or
loader flags. Preloads can run before the CLI can refuse. In GitHub Actions, use a fresh signing job
and keep build-provided values and the key out of its `$GITHUB_ENV`. Inject `LUXEL_SIGNING_KEY` only
for signing. Run Node directly in the signing environment.

```sh
node /path/to/signing-tools/node_modules/@luxel-framework/cli/dist/src/cli.js sign --root "$release"
# Unset LUXEL_SIGNING_KEY and provide LUXEL_PROVENANCE_KEYS before verification.
node /path/to/signing-tools/node_modules/@luxel-framework/cli/dist/src/cli.js verify --root "$release"
```

Signing rechecks the prepared metadata, records the whole assembled tree by path and writes
`.luxel/provenance.json` and `.luxel/provenance.sig`. These are the only entries omitted from the
tree inventory. Files under `node_modules/.cache` are signed. Internal symlinks are recorded and
their targets must stay inside the tree and outside the signature paths. A `.git` entry, an
external link, an unsupported file type or a name that does not round trip through UTF-8 stops
signing and verification.

Use verification from the trusted CLI as the deploy gate. It checks the signature and tree
without assessing the signing machine's environment and permissions. `luxel verify` loads no app
code, so served bytes that depend on the start environment (such as static pages filled at start)
are checked only by the host at start (`LUXEL-S063`). The digest printed by signing identifies
the build in logs and revocations. Successful verification prints `ok (level strict)` and the
build digest. Re-prepare and re-sign older builds when upgrading.

## Provenance levels

| `LUXEL_PROVENANCE_LEVEL` | Behavior | Where it is allowed |
| --- | --- | --- |
| `strict` (default) | Verify the signed tree and start environment when `LUXEL_ENV=production` or `LUXEL_PROVENANCE_KEYS` is set. | Every environment. |
| `off` | Skip signature, tree and start-environment verification. | Development. If `NODE_ENV=production` or `LUXEL_ENV=production`, start requires `LUXEL_PROVENANCE_FORCE_OFF=1`. |

An unset level selects `strict`. Any other value, including an empty string, refuses start with
`LUXEL-S065 reason=provenance-level`. The `workspace` level is unavailable in 0.2.0.

The start-up line displays `provenance: strict`, `provenance: off` or `provenance: off (forced)`.
`/healthz` carries the same level label in `provenance`, and the `luxel.start` event carries it in
`provenance_level`. The `strict` label describes the selected level. The verification triggers are
listed in the table. `luxel verify` always applies the strict tree checks.

Any `.git` entry anywhere in a deployed app tree, including a directory or a worktree pointer file,
refuses start with `LUXEL-S061 reason=git` at every level, including `off (forced)`. The bootstrap
treats an app as deployed when `NODE_ENV=production`, `LUXEL_ENV=production` or
`LUXEL_PROVENANCE_KEYS` is set. With all three triggers absent, a development checkout can start.

## Run

The production provenance guarantee is supported on Linux. macOS and Windows are untested.
Set `LUXEL_ENV=production`, `LUXEL_HOSTS` to the public hostnames, `LUXEL_PROVENANCE_KEYS` to the
public key from `luxel keygen` and `LUXEL_VIEW_KEYS` to the view keys from your secret store. Use the
same view keys on every node. The host refuses the signing key.

From the release directory, start Node directly.

```sh
node --disable-sigusr1 node_modules/@luxel-framework/gateway/dist/src/cli.js luxel.config.json
```

Use `--disable-sigusr1` on Node releases that support it. The starter's `npm start` is a convenience launcher. Use the direct command in production and `npm run dev` for local development.

Keep the real release directory, every entry in it, its ancestors and the service's `HOME`
unwritable by the service process. Luxel tests writability with `access(W_OK)`, which accounts for ACLs. A root process needs a read-only filesystem for checked
paths. A typical deployment uses root-owned directories and files, a non-root service account
and `HOME=/nonexistent`. Keep mutable state outside the release and its module resolution paths.

For a container, place the signed tree at `/opt/luxel` with no package or install above it. Set
`WORKDIR /opt/luxel`, `USER 65534:65534`, and `ENV LUXEL_ENV=production HOME=/nonexistent` in the
image. Set the container's root filesystem read-only and supply service secrets at launch.

```dockerfile
CMD ["node", "--disable-sigusr1", "node_modules/@luxel-framework/gateway/dist/src/cli.js", "luxel.config.json"]
```

For systemd, deploy root-owned releases below `/srv/luxel/releases` and point `current` at the
active release. Keep the service's environment file outside the release.

```ini
[Service]
User=luxel
Group=luxel
WorkingDirectory=/srv/luxel/current
Environment=LUXEL_ENV=production HOME=/nonexistent
EnvironmentFile=/etc/luxel/host.env
ExecStart=/usr/bin/node --disable-sigusr1 /srv/luxel/current/node_modules/@luxel-framework/gateway/dist/src/cli.js luxel.config.json
ProtectSystem=strict
```

The trusted base includes the host bootstrap, Node and the OS, the verification key, and the
operator's environment and command line. The bootstrap checks the environment and signed tree
before it imports the gateway. Known preload and resolution settings trigger a refusal to serve.
Preloads can run earlier and can hide themselves. Deploy-time verification checks the release
at that point in time. Read-only deployment is required to keep that check valid afterwards.

Signed app code runs with the service account's privileges. The check covers files in the release
tree. It does not restrict files reached by explicit paths outside it, native addons' system
libraries, or the binaries and environments of child processes. A process with the service
user's tracing privileges or root with remount privileges can alter a running process. Node's
single-executable applications and the OS, including its OpenSSL configuration, are outside the
guarantee.

Put TLS in front because the session cookie is `__Host-…; Secure`. HTTP/2 is recommended.
`luxel-host` answers only the host names in `LUXEL_HOSTS` in production. Other `Host` values get
421. `/healthz` accepts any `Host` so a balancer can probe a node by its IP.

## Request-body limits

luxel-host refuses an event body above the host's event-body limit (`maxEventBytes` in the gateway,
fixed at 16 KiB in luxel-host). An oversized upload is not always drained or closed cleanly by the host, so a
reverse proxy in front of it can report `502` for that request.

Set the reverse proxy's request-body limit at or below the host's event-body limit
(`maxEventBytes`, 16 KiB). The proxy then cuts first: it refuses an oversized body itself
with a clean `413`, before the host reads it. Never set the proxy limit above the host limit. Apply
the same proxy limit to every route of the app: routes other than events (logout, auxiliary routes)
do not refuse an oversized declared body early. luxel-host's limit is fixed at 16 KiB in this release:
per-route configuration of the host limit is planned for a later 0.2.x release; until then, never set the
proxy above 16 KiB.

In Caddy, inside the site block (Caddy's `KB` is 1000 bytes, so 16 KB is 16 000 bytes, below the
host's 16 384):

```caddy
app.example.com {
    request_body {
        max_size 16KB
    }
    reverse_proxy 127.0.0.1:8080
}
```

In nginx, in the `server` block (`16k` is 16 384 bytes, equal to the host limit):

```nginx
client_max_body_size 16k;
```

Measured on `0.2.0-beta.2` behind Caddy without a proxy body limit: 12 of 60 oversized uploads
(2 MB and 8 MB) got a `502`. Measured on the `0.2.0` release branch behind Caddy with a 16 KB proxy
limit (2026-12-07): 160 oversized requests (bodies of 20 KiB, 60 KiB, 2 MB and 8 MB, to
`/_luxel/event` and `/_luxel/logout`, with `Content-Length` and chunked) got 157 × `413` from the
proxy and 3 early answers from the host (2 × `401`, 1 × `429`); 0 of 160 got a `502`. nginx with
`client_max_body_size` is NOT MEASURED. A clean host-side `413` is planned for a later 0.2.x
release. See the [known limitations](#known-limitations).

## Read-route rate limits

The framework limits anonymous page loads and view state reads per client address: each address
gets a burst of 30, then 10 per second (the `a:` key of `rateLimiter`, or
`loadRateLimiter` when you set one). Signed-in page loads and state reads are limited per session.
In gateway-jwt mode, the identity gate also charges a per-address budget before checking the token,
including for signed-in requests. Above the limit the host answers `429`. Set `LUXEL_TRUST_PROXY`
so the host sees the client's address. Address-based limits use one bucket per IPv4 address and
one per native IPv6 `/64`.
IPv4-mapped, IPv4-compatible, SIIT, Teredo, and 6to4 addresses use their embedded IPv4 address.
NAT64 uses the embedded IPv4 address for `64:ff9b::/96` and `64:ff9b:1::/96`. Other addresses within
the local-use `64:ff9b:1::/48` prefix use IPv6 `/64` buckets. Network-specific NAT64 prefixes such as
`2001:db8:64::/96` also use IPv6 `/64` buckets.

A trusted proxy must overwrite or strip both client-supplied `X-Forwarded-For` and `Forwarded` headers.
The host reads `Forwarded` only when `X-Forwarded-For` is absent. A proxy that writes only `Forwarded`
and passes through the client's `X-Forwarded-For` lets the client choose its address.
The host reads the selected header from right to left, skips listed hops, and uses the first
unlisted address. It accepts bare IPs, IPv4 with a port, and bracketed IPv6 with or without a
port, including quoted `for=` values in `Forwarded`. A malformed entry stops the walk and spends
from a separate unparseable bucket for the last trusted hop. An absent or blank selected header
uses the socket peer. For an unlisted peer the host always uses the socket address. See
[Behind a gateway](behind-a-gateway.md#the-client-address) for proxy setup.

The framework does not limit:

- compiled manifests (`/_luxel/m/…`) and other build files, which are public and cacheable;
- requests that end in `404`;
- `/healthz`;
- the favicon.

Measured on `0.2.0-beta.2` (the starter template on luxel-host, one client address, 150 rapid
anonymous requests to each route):

| Route | Result |
|---|---|
| `GET /` | 39 × `302`, then `429` |
| `GET /sign-in` | 38 × `200`, then `429` |
| `GET /_luxel/view/<id>` | 38 × `200`, then `429` |
| `GET /_luxel/m/…` (compiled manifest) | 150 × `200`, not limited |

Also set a per-client-address limit in the reverse proxy for page fills and view state reads. It
stops floods before they reach the host and covers the routes the framework does not limit. If
another trusted proxy is in front, configure nginx to recover the client address from that proxy
before applying the limit.

In nginx, declare the zone in the `http` block and add the locations to your existing TLS server.
The rate and burst below are example settings.

```nginx
limit_req_zone $binary_remote_addr zone=luxel_reads:10m rate=10r/s;

server {
    limit_req_status 429;
    client_max_body_size 16k;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header Forwarded "";

    location / {
        limit_req zone=luxel_reads burst=20 nodelay;
        proxy_pass http://127.0.0.1:8080;
    }

    location ^~ /_luxel/view/ {
        limit_req zone=luxel_reads burst=20 nodelay;
        proxy_pass http://127.0.0.1:8080;
    }

    location /_luxel/ {
        proxy_pass http://127.0.0.1:8080;
    }
}
```

Measured on `0.2.0-beta.2` behind nginx with `limit_req` at 10r/s and a burst of 20 (one address,
rapid requests): 29 requests passed, then `429`.

Caddy's standard distribution has no rate limiter. Use a third-party module to apply this limit.

## Caching

Every manifest at `/_luxel/m/<viewId>.<hash>.json` uses `Cache-Control: private, no-cache` and an
ETag. Browsers may store a private copy and must revalidate it on reuse. A matching `If-None-Match`
gets a `304` with the same `Cache-Control`, `ETag` and `Vary` headers. Compiled manifests vary by
`Accept-Encoding`, and an unknown or missing `dataClass` still makes startup fail. Session-owned
surface manifests vary by `Cookie`, with `Accept-Encoding` on compressed responses. Runtime modules,
templates and public assets retain immutable caching.

Manifest entries stored in a shared cache by an earlier release can survive the upgrade because
unchanged manifest bytes keep the same URL. Purge `/_luxel/m/` entries from your CDN and other
shared caches when upgrading.

## When a page's runtime does not start

Since `0.6.0` a page says so when its runtime does not start, without any script (ADR-078). The cases: a module
file the start needs does not arrive or is refused (a document still open or cached across a deploy names the
module files of the previous build; the network changed; a proxy rewrote a file and its integrity check fails;
a blocker), or the manifest or the first state of a view fails.

- Every document carries, after its views, one link to its own address: "Reload the page", or "Volver a cargar
  la página" on a page whose `<html lang>` is Spanish. The text is the framework's; you declare nothing for it
  and cannot change it. It has no class of its own and takes the page's link style.
- **It is never rendered on a page that starts**, and it is out of the accessibility tree until it is shown.
- **A view that never starts** (no script of the framework ran): the link appears 8 seconds after the document,
  below the views. On a Luxel DOM page the person sees the complete page, whose controls do nothing, and then
  the link; on a Luxel Visual page (the experimental Canvas renderer), a blank page and then the link.
- **A view whose start fails** (the manifest or the state is refused): the failure text and, at once, the link
  under it.
- **Without JavaScript** the link is not rendered: reloading would change nothing.
- The 8 seconds are a constant of the framework, the one of the link of a load in parts
  ([Server](server.md#a-load-may-leave-values-pending)), and hold under `prefers-reduced-motion` too. **A healthy
  page that needs more than 8 seconds to start shows the link until it has started.**
- Until a view has started, the link sits where the element that holds it would be in the flow, without taking
  room: below a view taller than the screen it is under the first screen, and in a `body` that centres its
  children it can overlap them. Do not style `[aria-live]` elements that follow a view's element.
- **The page policy.** `style-src` of every document has two more source expressions than in `0.5.0`: the hash
  of the constant style that decides when the link is seen (`'sha256-XP7QbS844RMRTkzQQFvRvzFYAlwpl5rpjut/9C3rXdg='` in this version) and the
  hash of the one inside `<noscript>` (`'sha256-SDTN8jLm2gHZ1hzphvVWxge1lu1Zznt2yyuqBVeCzmU='`; on a document with pending
  values `'sha256-db66oBFkuXnG35EK3xYcNHy5vlwq1iJvNrK4+mIZjZo='`). They are the same for every app, page and request
  of a framework version. No directive is added or removed, `script-src` is the same, and there is no
  `'unsafe-inline'`. If a proxy or a test of yours pins a page's policy or its bytes, review it.

Nothing is retried and no script was added: the runtime's module files are those of `0.5.0`.

## Environment variables

| Variable | Meaning |
|---|---|
| `LUXEL_ENV` | `production`, `development` or `test`. With `production` the host refuses to start with an unsafe setup |
| `LUXEL_VIEW_KEYS` | `kid:base64secret[,kid:base64secret…]`, 32 random bytes or more each. Required to serve; never generated by luxel-host |
| `LUXEL_HOSTS` | The host names this app answers to, separated by commas (no scheme, port or wildcard), e.g. `app.example.com,www.example.com`. Required in production; elsewhere checked only when set (Sprint 12) |
| `LUXEL_PROVENANCE_KEYS` | `kid:<base64url public key>[,…]` (from `luxel keygen`). Required with `LUXEL_ENV=production` at level `strict`. The build must be signed by one of them |
| `LUXEL_PROVENANCE_LEVEL` | `strict` (default) or `off`. See [Provenance levels](#provenance-levels) |
| `LUXEL_PROVENANCE_FORCE_OFF` | `1` permits level `off` when `NODE_ENV=production` or `LUXEL_ENV=production` and labels it `off (forced)` |
| `LUXEL_REVOCATION_POLL_MS` | How often a node reads the revocation list (default 5000) |
| `LUXEL_CONTROL_STALE_MAX_MS` | How long a node that cannot read the revocation or containment list keeps accepting writes with the last list it read (default 300000; at least twice `LUXEL_REVOCATION_POLL_MS`). After it, declared writes get 403 `CONTAINED` until the list is readable. `0` is refused in production; elsewhere it means no ceiling |
| `LUXEL_REVOKED_BUILDS` | One node without a shared list: build digests that must not start |
| `LUXEL_OPEN_DELIVERY_MS` | Under `identity.mode: "gateway-jwt"`: how long a session opened for a request lives without the confirmation that its cookie was delivered (default 30000; 100 to 300000). It is also the delivery cutoff: the confirmation and the final read of the session must both answer before it, or the request gets the generic 503 (the PostgreSQL store cancels a read still waiting then). See [Behind a gateway](behind-a-gateway.md) |
| `LUXEL_OPEN_CLOCK_MARGIN_MS` | How far the clocks of the hosts and of a delegated session backend may differ (default 5000; 0 to 60000). Under `identity.mode: "gateway-jwt"` it bounds the deadlines of a session open; in every mode it is what the start-up clock check compares against ([Clock margin](#clock-margin)) |
| `LUXEL_OPEN_CONFIRM_MS` | Under `identity.mode: "gateway-jwt"`: how long the response that delivers a new session waits for the store's confirmation of that session; after it the request is refused (503, no cookie) and the session is closed (default 5000; 50 to 60000) |
| `PORT` | Listening port (default 8080) |
| `LUXEL_NODES` | How many nodes run. Above 1, production requires shared stores ([Sessions](sessions.md#several-nodes)) |
| `LUXEL_TRUST_PROXY` | The proxies in front of the host, as comma-separated addresses or CIDRs (`10.0.4.17`, `10.0.4.0/24,2001:db8::/48`). IPv4-mapped addresses count as IPv4, and mapped CIDRs `/104` through `/128` count as IPv4 `/8` through `/32`. The host refuses entries with IPv6 zone identifiers at start-up and treats hops with a zone identifier as untrusted. Unset or `0` trusts nothing. The host refuses `1`, malformed lists, CIDRs wider than `/8` (IPv4) or `/16` (IPv6), native IPv6 CIDRs covering the IPv4-mapped range, and lists whose union exceeds a `/6` (IPv4) or `/14` (IPv6). See [Read-route rate limits](#read-route-rate-limits) for header selection. |
| `LUXEL_VIEW_TOKEN_TTL_MS` | View token lifetime (default 15 minutes) |
| `LUXEL_SHUTDOWN_DELAY_MS` | On SIGTERM, how long `/healthz` answers 503 before the listener closes (default: no delay; a positive whole number of milliseconds when set); longer than your balancer needs to see the node as down |
| `LUXEL_SHUTDOWN_GRACE_MS` | How long requests in flight may finish (default 10 s) |
| `LUXEL_GATEWAY_LOG` | `0` silences the per-request log lines |
| `LUXEL_ACCESS_LOG` | `1` prints one line per request that reaches the router (early refusals write none) (which node served what); `0` or unset: none. Meant for cluster tests |
| `LUXEL_CSS` | `inline`, `link` or `auto`: overrides `css.mode` of luxel.config, the mode of the per-view CSS of filled pages (measurements; see [Views](views.md)). |
| `LUXEL_BOOT_PRELOAD` | `0` or `1`: overrides `preload` of luxel.config, for pages the runtime renders (filled pages never preload at high priority). |
| `LUXEL_PARTS_MAX` | Answers in parts: most pending values in one read's answer (default 8, at most 64). More fails the event |
| `LUXEL_PART_MS` | Answers in parts: most time one pending value may take, in milliseconds (default 10 000) |
| `LUXEL_PARTS_TOTAL_MS` | Answers in parts: most time from the first part to the last (default 12 000; not below `LUXEL_PART_MS`). Keep it below the page's transport timeout (15 s by default), which covers the whole response |
| `LUXEL_PARTS` | Answers in parts: `0` sends every read's answer whole, waiting for its pending values (the behaviour of 0.2.3) |
| `DATABASE_URL` | Not read by luxel-host itself; your bindings read it (for example for `@luxel-framework/postgres`) |

Do not set `LUXEL_STREAM` in production: it is a measurement override, and the host refuses to start
with it. Early send is configured per view with `views.<id>.stream` (off by default).

## Answers in parts

A read may answer in parts ([Server](server.md#a-read-may-answer-in-parts)):
one `200` response of type `application/x-ndjson` with the header `X-Luxel-Parts`, one line per part, sent as
each part is ready. It is one response of one node: nothing is shared between nodes and no affinity is needed.

- The response is **not compressed** and has no `Content-Length`. Do not compress it in the proxy either, or
  turn its buffering off there too.
- A proxy that holds whole bodies delivers every part together: correct, and no faster than 0.2.3. The host
  sends `X-Accel-Buffering: no` on these responses (nginx honours it; otherwise `proxy_buffering off` for
  `/_luxel/event`).
- To tell whether a front buffers: the host logs each such response as `luxel.parts` with `firstMs` and
  `lastMs`; the page records a User Timing measure named `luxel-parts` (first line to last line as received).
  A measure near zero while `lastMs - firstMs` is large means the body was held on the way.
- The proxy's read timeout for `/_luxel/event` must be above `LUXEL_PARTS_TOTAL_MS`.
- **Each pending value of a read in parts costs one rate-limit token** (since 0.3.1), from a bucket of its
  own: the key `p:<session>` of `rateLimiter`, beside the `s:<session>` key every event takes from. It has the
  limiter's burst and refill (by default 30 pending values, then 10 per second, per session). When the tokens
  are not there the read is answered whole, waiting for its values, as with `LUXEL_PARTS=0`, and the host logs
  `luxel.parts` with reason `part-whole`. **This never refuses a request**: the parts bucket is not the one
  that admits requests, so no read or write gets a `429` because of it. Parts tokens taken before one was
  missing are not returned. No setting is added; to give a session more or fewer reads in parts, size
  `rateLimiter` in your bindings.
- **Keep `LUXEL_PARTS_MAX` well below the limiter's burst.** A read with more pending values than the burst
  (30 by default) can never be answered in parts. Reads of one session sent at the same moment can also both be
  answered whole where one would have fitted. A page that logs `part-whole` in normal use asks for more
  pending values per second than its parts bucket holds.
- **A whole answer is all or nothing.** If one pending value fails, or is not there within
  `LUXEL_PARTS_TOTAL_MS`, the event fails (500) and the settled values are not sent either; in parts, the
  settled values would have been painted and only the failure announced. This holds for every answer made
  whole: by admission, by `LUXEL_PARTS=0`, and for a response that delivers a session.
- **A page whose load leaves values pending** (since 0.4.0, [Server](server.md#a-load-may-leave-values-pending))
  sends one more request right after the document: a `POST /_luxel/event` answered in parts, admitted and
  budgeted like any read in parts. Everything in this section applies to it. The document itself stays one
  whole response, `no-store`. Such a page loads the module `late` at start, so it counts in the page's
  `jsBudgetKiB`: when it does not fit, the host answers the document whole and logs `luxel.parts` with reason
  `part-budget` once (the first request of such a page runs its load twice; raise the budget or remove the pending
  values). `luxel check` warns about a page whose load declares a pending value and that has no room (`LUXEL-W006`). A browser
  without JavaScript is sent to the same address with `?whole` and gets the whole page, which holds its request
  at most `LUXEL_PARTS_TOTAL_MS`.
- **There is still no limit on how many answers are open at once.** The parts bucket is a budget per session,
  not a concurrency limit, and a read answered whole holds its connection until its values settle (at most
  `LUXEL_PARTS_TOTAL_MS`). Size the connection limits of the proxy, the host and the data source for that,
  lower the settings, or set `LUXEL_PARTS=0`: it turns the feature off, and every read answers whole.
- An answer in parts is not compressed; a whole answer is. What that costs on a slow link, measured:
  [ADR-072, first-line measurement](../adr/ADR-072-first-line-measurement.md).
- Tested fronts (`npm run test:e2e:fronts`, in Chromium, Firefox and WebKit, over TLS): Caddy's
  `reverse_proxy` and nginx with its default buffering pass each part on as it is written (nginx because of the
  header above); nginx told to ignore that header delivers every part together, complete and correct. Three
  hosts behind Caddy without affinity answer the same. Other fronts are not tested: measure yours.
- Under `identity.mode: "gateway-jwt"` the response gate checks the token and the session again before every
  part; the response that delivers a new session is always sent whole.

## What the host refuses in production

With `LUXEL_ENV=production`, luxel-host exits with `luxel-host: not starting: <code> …`, a
[start-up code](reference/start-up-codes.md) that never contains a value, when:

- `LUXEL_VIEW_KEYS` is missing, or a key is malformed or shorter than 32 bytes;
- At level `strict`, `LUXEL_PROVENANCE_KEYS` is missing in production, or the bootstrap finds an
  invalid signature, a changed app or install tree, an unsafe start environment or writable
  resolution paths. The host checks signed served bytes and refuses revoked builds. See
  `LUXEL-S060` through `LUXEL-S065` in the start-up reference. `luxel-host --check` applies the
  same bootstrap checks for the selected level;
- `LUXEL_HOSTS` is missing (Sprint 12);
- `LUXEL_NODES` is above 1 and a binding fails the [shared-store requirements](sessions.md#several-nodes),
  or a bound `eventStore` lacks a `shared: true` declaration (`LUXEL-S004 binding=eventStore`);
- the configuration is invalid (unknown field, bad JSON, a bad value of an `LUXEL_*` setting);
- `LUXEL_STREAM` or `LUXEL_SERVER_TIMING` is set (both are measurement switches).

In every environment, with `identity.mode: "gateway-jwt"`, it also refuses the combinations stage S1-A does not
support, each with a stable code: streamed pages (`LUXEL-M001`, stage S1-B) and a delegated or third-party
session store (`LUXEL-M002`, stage S1-C). See the [support matrix](support-matrix.md).

## Operator responsibilities

- [ ] **Application authentication and authorization.** Provide sign-in and account recovery, and
  define the roles and scopes that govern loads and events. At build time, `LUXEL-E058` refuses a
  protected load declaration without a valid role policy. Public loads require an explicit
  `publicLoad()` declaration. See [load policies](server.md#policies-who-may-load-a-view-sprint-12).
- [ ] **Compromised host.** Secure the hosts and plan how to detect and recover from a compromise of
  the running process or host.
- [ ] **Volumetric DoS.** Provide flood protection at the network edge or load balancer.
- [ ] **TLS termination.** Terminate TLS in front of luxel-host and restrict direct access to the host.

See the threat model's [trust boundaries](../security/threat-model.md#4-trust-boundaries) and
[what Luxel does not protect](../security/threat-model.md#6-what-luxel-does-not-protect).

## When something is compromised

Rotate view keys, end sessions, revoke a build (`npx luxel revoke <digest>`: every node of that
build stops serving within seconds) or rotate the signing key: `docs/security/incident-response.md`.

## Containment

From 0.6.0 an operator can refuse part of the app on every node without a deploy:
`luxel contain read-only`, `luxel contain event <view> <event>`, `luxel contain view <view>`, and
`luxel release`. The procedure is in `docs/security/incident-response.md`, section 5. To set it up:

1. Export the list from the bindings: `export const containment = createPgContainmentList({ pool });`
   (`@luxel-framework/postgres`). With `LUXEL_NODES` above 1 it must be shared (`LUXEL-S004`).
   Without the binding nothing is contained and nothing else changes.
2. Create the tables **as an operator role, not the host's role**:
   `DATABASE_URL=<operator> npx luxel contain --init --host-role <host_role>`. It creates
   `luxel_containment`, `luxel_containment_log`, `luxel_containment_ack` and prints the two grants
   the host needs: `SELECT` on the list, and `SELECT, INSERT, UPDATE` on the confirmations table.
   The host never creates these tables; a host that does not find them does not start
   (`LUXEL-S067 containment-tables-missing-run-luxel-contain-init`). The command also puts two
   constraints on the list's table, so a malformed target cannot be saved; run it again after an
   upgrade (it is harmless to repeat).
3. In production the host refuses to start when its role can write the list
   (`LUXEL-S066 containment-writable`).
4. Run `luxel contain`, `luxel release` and `luxel revoke` with the operator's `DATABASE_URL`.
   `--actor` is required for `contain` and `release`, and recommended for `revoke` (it will become
   required). If the operator role is not the owner of the revocation table (the host's role
   creates it), grant it `SELECT, INSERT, UPDATE` on `luxel_revoked_build`.

A node reads both lists in one poll (`LUXEL_REVOCATION_POLL_MS`) and checks requests against a
copy in memory: no request reads the store for this. Each node writes one confirmation row per
change of the list, which is what `nodes: …` in the command's answer counts; a node that stops in
order marks its row, so it stops counting at once. The command's exit code is 0 only when at
least one node was seen and every node seen applied the change; 5 means written and confirmed by
no node (`docs/security/incident-response.md`, section 5, has the table).

Read-only refuses the events the app declares writes. It does not stop sign-ins the app declares
reads (the starter's): to stop new sign-ins, contain the sign-in event.

**Behaviour change for build revocation.** A node that cannot read the revocation list used to
keep serving without limit. It now keeps serving reads and pages, and past
`LUXEL_CONTROL_STALE_MAX_MS` refuses declared writes (403 `CONTAINED`) until it reads the list
again. A store outage longer than that stops writes on every node.

## Health and shutdown

- `GET /healthz` returns JSON with `status` and `provenance` (`{status, provenance}`).
  HTTP status codes are unchanged. A ready host returns HTTP 200 with status `ok`.
  It returns HTTP 503 with status `draining` during shutdown, or `clock-skew` or
  `clock-unmeasured` when a reference clock check prevents readiness (see [Clock margin](#clock-margin)).
  The `provenance` field contains only the [level label](#provenance-levels). Fields may be added.
  From 0.6.0 the JSON also includes `controls`: `ok`, or `stale` while the node cannot read the
  revocation or containment list. `stale` does not change the HTTP status: alert on it, do not
  drain on it (every node goes stale together when the store is down).
  Whole-host refusals such as build revocation still return their existing plain-text 503 response,
  including on `/healthz`.
- In gateway-jwt mode the JSON also includes `jwks` with `ok`, `stale` or `failing`. A provider failure
  on a ready node leaves the health response at HTTP 200, even when signed-in requests get 503.
- On SIGTERM or SIGINT the node turns `/healthz` to 503 and answers with `Connection: close` for
  `LUXEL_SHUTDOWN_DELAY_MS`, then stops accepting connections and lets requests in flight finish.
- Restart one node at a time.

### Alerting on the identity provider

Make `/healthz` reachable only from the balancer and monitoring systems. Probe each gateway-jwt node
directly so the balancer cannot hide a node's key-set state. Raise a **warning** when any node reports
`jwks: "stale"` and **page** when any node reports `jwks: "failing"`. Use the HTTP code for readiness.
Health probes report the state already held and can start a due refresh in the background.

For a generic HTTP check, parse the response as JSON for each node. Match the JSON field `$.jwks`
against the exact string `stale` for the warning and against `failing` for the page. Evaluate this
field on HTTP 200 and 503 responses so the check also works while a node is draining.

For a Prometheus-style blackbox probe, use the following HTTP modules. Accepting 503 lets the
probe read the JWKS field during a clock failure or drain.

```yaml
modules:
  luxel_health_reachable:
    prober: http
    http:
      valid_status_codes: [200, 503]
  luxel_jwks_stale:
    prober: http
    http:
      valid_status_codes: [200, 503]
      fail_if_body_matches_regexp: ['"jwks"[[:space:]]*:[[:space:]]*"stale"']
  luxel_jwks_failing:
    prober: http
    http:
      valid_status_codes: [200, 503]
      fail_if_body_matches_regexp: ['"jwks"[[:space:]]*:[[:space:]]*"failing"']
```

Scrape one job per module, using the module name as the job name and the same node address as the
`instance` label in all three jobs. Warn on the first expression and page on the second. The reachability
probe keeps connection failures in the separate availability check.

```promql
probe_success{job="luxel_jwks_stale"} == 0
  and on (instance) probe_success{job="luxel_health_reachable"} == 1

probe_success{job="luxel_jwks_failing"} == 0
  and on (instance) probe_success{job="luxel_health_reachable"} == 1
```

## Clock margin

The hosts of a deployment and, with a delegated session store, its backend must keep their clocks within the clock
margin (`LUXEL_OPEN_CLOCK_MARGIN_MS`, 5 s by default): under `identity.mode: "gateway-jwt"` the deadline of a session
open is chosen by the host that opens it and judged by whoever reads it (the PostgreSQL store with the reading host's
clock, a delegated backend with its own). Run NTP (or your platform's time sync) on every host and on the backend.

At start, when the session store offers a reference clock (`SessionStore.now()`: the PostgreSQL store reads the
database's clock; a delegated store, its backend's when the delegate has `now`), the host compares its own clock with
it. The reference was read at some moment of the call, so each call places the skew (the reference minus the host) in
an interval as wide as its round trip, measured on the monotonic clock; if the host's wall clock steps during a call,
the interval widens to cover both readings. Nothing is rounded before it is compared. Up to three calls are made in a
round, each judged on its own (never combined: the host's clock may step between two calls). The start waits up to 3 s for the first round; the host then serves either way.

| Result | Log line | `/healthz` HTTP code and JSON `status` |
|---|---|---|
| The whole interval is within the margin | none (`luxel.clock.measured`, info, after an unmeasured round) | 200 `ok`; the check is done |
| The whole interval is beyond the margin | `luxel.clock.skew` (warn), code `LUXEL-C001`, with `skewMs` (the middle of the interval), `skewLowMs`, `skewHighMs`, `marginMs`, `roundTripMs` | 503 `clock-skew` for as long as the host runs, so a balancer keeps it out. Synchronize the clocks and restart it |
| Not decided: the reference clock fails, does not answer within 3 s, answers no time, or the interval straddles the margin (a round trip too long for it, a clock step) | `luxel.clock.unmeasured` (warn), code `LUXEL-C002`, with `attempt` and `retryMs` | 503 `clock-unmeasured`: an unmeasured skew is not taken for one within the margin. Retried after 1, 2, 5, 10 and then every 30 s until it decides; a call that answers after its 3 s is still judged, and no new call is made while it hangs |

The memory store has no reference clock (it is the host's own) and is not checked. Once decided, the check is not
repeated: a clock that drifts later is not seen. The round trip to the reference must be well under the margin for the
check to decide; with `LUXEL_OPEN_CLOCK_MARGIN_MS=0` it can decide only a skew of exactly zero. With PostgreSQL, the database's clock is a common reference, not the
clock that judges: two hosts each within the margin of it may differ from each other by up to twice the margin. The
PostgreSQL store's sweep of sessions never read after their confirmation (`purgeExpired`, `unusedMs`) allows for that:
a session opened under gateway-jwt keeps its unused mark twice the opening host's margin longer, so a host up to twice
the margin ahead never sweeps a session another host is still delivering. Since 0.2.0-beta.1 the same holds before the
confirmation (ADR-065 §25): a provisional session not yet confirmed is swept only once the sweeping host's clock has
passed its delivery deadline plus twice the opening host's margin (`pending_purge_at`), while the opening host still
confirms it only before the deadline itself by its own clock. So a host up to twice the margin ahead never sweeps a
sign-in its opener can still confirm. Give every host the same margin, and run the scheduled `purgeExpired()` on a host
whose clock is within it (a host never checked can be ahead by more, and then sweep early: the sign-in fails closed).
During a rolling upgrade from 0.2.0-alpha.1, an alpha.1 sweeper can still delete a provisional row at the opener's
delivery cutoff, including a row written by beta.1. Run `purgeExpired()` only on hosts running beta.1 or later for
the B4 guarantee.
See [Upgrading to 0.2.0-beta.1](upgrading-0.2.0-beta.1.md).

## Known limitations

These limitations apply to 0.2.0, which ships the code of 0.2.0-beta.2. Follow-ups are planned for later 0.2.x
releases.

- App or adapter refusals can expose another request's short custom session ID. Use fixed refusal messages that
  omit request data and identifiers (refusal codes are planned for a later 0.2.x release).
- With gateway identity and PostgreSQL, if a database driver drops a queued `ROLLBACK` on timeout and the pool ignores
  `release(error)`, a connection that held an uncommitted unseal could be reused. Use node-postgres with its default
  pool, which destroys a connection released with an error.
- The exposure check (`LUXEL-E027`, `luxel check`) does not cover every encoding or a value split across a file.
  Keep server-only names and secrets out of stylesheets, templates and asset names, and review public output.
- Until host-enforced policies land (planned for a later 0.2.x release), per-event authorization, idempotency and
  parameter-key validation depend on the app's bindings when the bindings are hand-written; adapters built by
  the framework enforce them.
- The framework limits anonymous page loads and view state reads per client address (a burst of 30, then 10 per
  second) and signed-in loads per session. It does not limit compiled manifests and other build files, `404`
  answers, `/healthz` or the favicon. Add a per-address limit in the reverse proxy as well
  ([read-route rate limits](#read-route-rate-limits)).
- The host refuses event bodies above 16 KiB (`maxEventBytes`), but an oversized upload is not always drained or
  closed cleanly, so a proxy in front can report `502`. Routes other than events (logout, auxiliary routes) do not
  refuse an oversized declared body early. Set the proxy's body limit at or below the host limit, on every route
  ([request-body limits](#request-body-limits)), so the proxy cuts first with a clean `413`. A clean host-side `413` is planned for a later 0.2.x release.
- A few valid conditional requests for surface manifests are answered in full instead of `304` (performance only).
<!-- OWNER-CONFIRM manifest-signing START -->
- Manifest delivery is not signed end to end. Compiled manifests are hashed into the build's list of served files,
  which is signed (ed25519 provenance) and verified when the host starts in production (a mismatch stops the start
  with `LUXEL-S063`), and the page loads them with subresource integrity hashes. No signature is delivered to the
  browser with a manifest, and surface manifests, which are generated at run time, are not covered by the build
  signature. Mitigation: production verifies the build provenance at start, pages load compiled manifests with
  subresource integrity, and manifests are served with `Cache-Control: private, no-cache`
  ([caching](#caching)); serve the app only over TLS.
<!-- OWNER-CONFIRM manifest-signing END -->

See the [release notes](../release/notes-0.2.0.md#known-limitations).

| 0.2.0 known limitation | Severity | Follow-up |
|---|---|---|
| In both identity modes, same-site sibling origins, browsers without Fetch Metadata, attacker-driven top-level navigations and other clients sharing an address can still spend the same address-based budget. Proxies that strip `Sec-Fetch-*` disable cross-site embed detection. Prefetch detection needs the `Sec-Purpose` or `Purpose` header to reach the host (a proxy that strips it disables the check), and older vendor-specific prefetch markers are not recognised. Servers calling `gateway.handle()` directly keep the original check order, without the host's early cross-site or prefetch refusal. | Low | a later release |

See [Fetch Metadata](security.md#cross-site-embedded-requests).

## Before more than one node

With `LUXEL_ENV=production` and `LUXEL_NODES` above 1, each required binding must declare
`shared: true` and use the same backend across nodes. A missing or process-local binding fails startup
with `LUXEL-S004`, which names the binding. [Start-up codes](reference/start-up-codes.md#a measurement container)

- Share `sessionStore`, `rateLimiter`, and `revocations`. Share `loadRateLimiter` if you supply it.
- Share `containment` if you supply it.
- Share `publicRateLimiter` for static views or public sign-in views that name an `identity`.
  Static views also need a shared `replayGuard`.
- Share `anonymousRateLimiter` and `sessionStartLimiter` for public non-static views, including
  public dynamic surfaces, or when supplying either binding. [Sessions](sessions.md#several-nodes)
- Share `surfaceStore` for apps with dynamic surfaces or an explicit surface store. Every node must be
  able to load the projected surface and check its session ownership.
- Share a bound `eventStore` so idempotency and versions hold across nodes. [Server](server.md#the-eventstore-contract)
- The same `LUXEL_VIEW_KEYS` on every node.

Then go through the [full checklist](../production.md).
