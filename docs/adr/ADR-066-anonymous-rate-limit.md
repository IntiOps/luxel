# ADR-066 — Every dynamic answer without a session spends from the address's bucket first

- Status: **PROPOSED** (Sprint 13.5, item A8; criterion SEC-ANON-LIMIT; owner decisions
  `docs/sprints/13.5-owner-decisions-2026-12-03a.md` and `13.5-owner-decisions-2026-12-04.md` §3).
- Reported by a black-box audit of an app in production: 150 state loads without a session in 1.2 s, all answered
  401, none 429.
- Package: `@luxel-framework/gateway` (gateway and luxel-host). No runtime module, protocol, manifest or wire change.

## What the reproduction showed (on `main`, before the fix)

`tests/security/s13-5-anon-limit.test.mjs`, the branch's first commit, 3 tests, all failing on `main`:

- **Reproduced: the audit's case.** 50 state loads without a session to a view that is not public (the
  create-luxel template's `contacts`), from one address: `401` × 50, no `429`.
- **The budget was not shared.** From one address, 30 requests of one kind then 5 of another: events after state
  loads `401` × 5; state loads after events `401` × 5; pages after state loads `302` × 5; state loads after pages
  `401` × 5.
- **The same gap in every early refusal** (a gateway with a bucket of 5, 8 requests each): an anonymous session on
  a view that is not public (`401` × 8), a state read with another method (`405` × 8) or cross-site (`403` × 8), an
  unknown `/_luxel/` path (`404` × 8), the event route with another method (`405` × 8) or with a query string
  (`400` × 8), the sign-out route with another method (`405` × 8). None answered `429`.

Pages were already limited by their own address bucket (RT-6: 30, then `429`).

## Decision

1. **One address budget.** A request that has no session (none, expired or invalid) spends one token of its
   address's bucket before any answer: the event limiter (`rateLimiter`), key `a:<address>`, the key the event
   path already used. State loads, events, sign-out requests and pages without a session draw from it, so one
   address shares one budget whatever path it hits. No session id is in any key.
2. **Every dynamic path, every answer.** In the gateway:
   - the state load (`GET /_luxel/view/<id>`): the address's bucket before the 401, before an anonymous session
     is started (which keeps its own limit, `sessionStartLimiter`), and before a refusal that reads no session (another
     method: 405; a cross-site read: 403). An anonymous session on a view that is not public takes its session's
     load bucket (`l:s:<binding>`) before its 401, as a signed-in session already did before its load;
   - the event route: the bucket (`s:<binding>` or `a:<address>`) before every answer, the 405 of another method and
     the 400 of a query string included (they came first before);
   - the sign-out route: the bucket before its 405 and before its 404 when the host has no session store;
   - an unknown `/_luxel/` path: the address's bucket before its 404.
   In luxel-host, pages already took a load token (RT-6: the session's `l:s:`, or the address's `l:a:` on the load
   limiter) before their redirect to the sign-in page; without a session they now take the address's `a:` token
   too (`takeLoad`). The two pages that took none take one now: a surface page (before its redirect) and a
   surface's private manifest (`/_luxel/m/…`, before its 404).
3. **What is not limited** (no data, no session read, the same bytes for everyone): public files (hashed,
   immutable), `/healthz` (a balancer probes it), `/favicon.ico`, the 421 of a host name not in `LUXEL_HOSTS`, the
   503 of a revoked build, the measurement endpoint (`/__luxel_timing`, only with timing enabled), and the 404 of
   an address that is no route (decision 5).
4. **Behind a proxy.** The address is the socket's peer, or with `LUXEL_TRUST_PROXY=1` the last entry of
   `X-Forwarded-For`. (Amended by Sprint 12.6, E1: `LUXEL_TRUST_PROXY` lists the trusted hops as addresses or
   CIDRs; only a listed peer's `X-Forwarded-For` is read, from the right, skipping listed hops; `1`, a CIDR wider than /8 (IPv4) or /16 (IPv6) and
   entries that together cover more than a /6 (IPv4) or /14 (IPv6) are refused at start.) Without it every request behind a proxy has the proxy's address: one bucket for every client
   without a session (30, then 10 a second by default), so a burst from one client limits all of them. The guide
   says so.
5. **Second review (A8, Codex).** luxel-host's own answers that read no session spend a token too
   (`takeAddress`): a page address with another method (`405`) from the shared address bucket (`a:`); a route
   redirect (an id address's `302`, a trailing slash's `308`) from a bucket of its own per address (`r:`, same
   limiter, same size). **Not the shared bucket, for a protected assertion:** with redirects on `a:`,
   `tests/security/s12-3-route-table.test.mjs` test 2 (about 70 sessionless requests from one address in under
   50 ms, many of them redirects, each expected 30x or 404) gets 429; it passes with the redirects' own bucket. Left
   to the coordinator. For the same reason the 404 of an address that is no route is not limited (tests 1 and 2 of
   that file and `tests/conformance/routes.test.mjs` send bursts of unknown spellings). A malformed event (another method, a query string) or sign-out request (another method, no session store)
   reads no session: the address's token, then the refusal, so a spent budget stops
   it before any store work; a well-formed one keeps the lookup first (its bucket is the session's). A failing
   limiter or session lookup on an in-memory surface manifest is answered 500 (as on the stored path). The default
   memory limiters keep at most `DEFAULT_LIMITER_KEYS` (100 000) buckets each, the least recently used dropped first
   (`maxKeys`, the same option as on S1's branch). The PostgreSQL limiter keeps its idle sweep and no hard bound
   (GAPS).
6. **Third review (A8b, Codex).** The redirects' own bucket and the unlimited no-route 404 stay as decision 5 has
   them: a conflict with the protected route tests, open for the owner. A request without a `Cookie` header carries
   no session cookie: it takes its address token (on luxel-host's pages, surface page and manifests, its `a:` and
   `l:a:` tokens) **before** the session lookup, so an address over its budget causes no lookup at all. A request with
   a cookie is looked up first (its bucket is its session's) and spends the address token when no session matches: a
   cookie that matches no session still costs one lookup per request (GAPS). A limiter or resolver that throws
   synchronously is called inside the promise chain (`byAddress`, the in-memory surface manifest), so it is
   answered `500` like a rejection.
7. **Owner ruling (2026-12-04, third set §3; criteria note of 2026-12-04).** The conflict in decisions 5 and 6 is
   settled as the branch has it: route-table redirects (`302`, `308`) spend from their own per-address bucket
   (`r:<address>`); the `404` for an address that matches no route stays unlimited, because it reads nothing and is
   the same bytes for everyone; an oversize body answered `413` before any limiter (A5) spends no token. The
   protected tests (`tests/security/s12-3-route-table.test.mjs` tests 1–2, `tests/conformance/routes.test.mjs`) and
   the default burst are not changed. None of these refutes SEC-ANON-LIMIT under that note.

## Options considered

- **Only the state load's 401** (the audit's case). Rejected: the criterion asks that no dynamic path answers a
  burst without spending from a bucket, and the same gap was in the refusals that come before the session lookup.
- **A new limiter for anonymous loads.** Rejected: one address would have two budgets; the owner asked for the
  event path's limiter and key.
- **Replacing the pages' `l:a:` bucket by `a:`.** Rejected: `l:a:` is the RT-6 page budget (a protected assertion in
  `tests/security/s12-debt.test.mjs` names that key). Pages take both.

## Tests

`tests/security/s13-5-anon-limit.test.mjs`, committed first (it fails on `main`). After the fix all 3 pass: the state-load burst gets `429` with
`Retry-After` after the budget (and another address is not limited by it); each of the four mixes above gets `429`
within its 5 requests; pages alone get `302` then `429`; each early refusal gets `429` with `Retry-After` within 8
requests; the keys are `a:<address>` without a session and `l:s:<binding>` with one, never a session id. The existing
RT-6 assertions (`tests/security/s12-debt.test.mjs`: the keys `l:s:…` and `l:a:…`, a static page 30 then `429`)
are unchanged and pass.

Second review (same file; before its fix tests 5, 6, 7 and 10 fail, 8 and 9 pass as guards): the page's 405 gives
its own answer for the shared budget, the redirects (302, 308) for their own bucket, then 429, and the no-route 404
is never limited (5); a template app with a dynamic surface and a
shared surface store on two hosts: the surface page and both manifest routes give their answer for the budget,
then 429, and a failing limiter on either manifest route is answered 500 with no unhandled rejection (6);
malformed event and sign-out requests cost no session lookup, also once the budget is spent (7); every gateway
route answers exactly its own refusal for the budget, then 429 with Retry-After, and the mixes have Retry-After and
15 requests of headroom (8); a normal visit and sign-in from one address work, and without `LUXEL_TRUST_PROXY`
forwarded addresses share the peer's bucket (9); `maxKeys` (10).

Third review (same file; before its fix 11 and both 12s fail, 13 and 14 pass as guards): a limiter that throws
synchronously (a page POST, a redirect, both manifest routes), a resolver that throws and one that rejects (both
manifest routes, a page, the surface page, a state load) are all answered 500, with no uncaught exception or
unhandled rejection (11); well-formed requests without a cookie over the budget cost no session lookup: at most the
budget's lookups, on the gateway (state read, event, sign-out) and on luxel-host (pages, the surface page, both
manifest routes, state reads, events, sign-outs) (12); every kind, surfaces, manifests and a sign-out included,
spends the budget and is then refused by every other kind, and a rotating mix gets exactly the budget (13); a
sign-in after a spent budget gets 429 with Retry-After and works after that wait (14); createGateway's defaults,
the clock frozen, drop a spent bucket after `DEFAULT_LIMITER_KEYS` other keys, on the address and the load limiter
(10; it fails when the default cap is removed). Test 3's anonymous session now sends its cookie.
