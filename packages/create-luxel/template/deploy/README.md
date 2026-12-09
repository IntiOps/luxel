# Reverse proxy for Luxel

Choose `Caddyfile` or `nginx.conf` and replace `app.example.com` with the app's public hostname.
Add that hostname to `LUXEL_HOSTS` on the Luxel host. Caddy provisions TLS for the hostname.
For nginx, set the certificate and key paths to the files for your hostname. The example is a
complete `nginx.conf`. Use it to replace your main configuration. It belongs outside `conf.d`.

The examples assume a public-facing proxy on the same machine as Luxel. The proxy connects to
`127.0.0.1:8080` and sets `X-Forwarded-For` to the address of its client. `luxel-host` listens on every interface.
Use a firewall to restrict its port to the proxy. Set `LUXEL_TRUST_PROXY=127.0.0.1` so the host's
per-address limits use each client's address. With that setting, any local process can choose the client address
by connecting over loopback and setting `X-Forwarded-For`. If the proxy connects from a different address,
use that address in `LUXEL_TRUST_PROXY` and update the proxy's upstream address as needed.

Keep the proxy's body limit at or below the host's 16 KiB event limit, so the proxy refuses an oversized
body first with a clean `413`. Caddy's `16KB` is 16 000 bytes; nginx's `16k` is 16 384 bytes. `luxel-host`'s
limit is fixed at 16 KiB in this release; never set the proxy above it. Both examples also cap request headers.

Core Caddy has no rate limiter, so the Caddy example leaves page fills and view-state reads without a per-address
limit at the proxy. The host limits anonymous loads and state reads per address and signed-in reads per session,
but some read routes are not limited (see "Known limitations" in the production guide). If you need a per-address
read limit at the edge, use the nginx example or a Caddy rate-limit plugin.

nginx shares a limit of 10 requests per second per IPv4 address or IPv6 /64 across page routes and
`/_luxel/view/`, with a burst of 20 and a `429` response when the limit is exceeded. Framework
assets and events, `/healthz`, and `/favicon.ico` are exempt from this nginx limit.
