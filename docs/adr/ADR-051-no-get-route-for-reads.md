# ADR-051 — Reads stay POST: no GET route (not implemented)

- Status: accepted (Sprint 11, 2026-12-01). Decision: **do not implement** a GET route for reads.
- Context: GAPS.md (Sprint 8) asked whether "a read path that a GET could carry safely
  (same-origin, no side effect)" would remove the security context's bytes from reads. Gate 2 and
  the Sprint 11 brief require an ADR first, with the route built only if the ADR finds it safe.

## What a GET read would look like

`GET /_luxel/read/<view>/<event>?…`, answered with the same compact answer. Its inputs (the search
text, the category, the sort, the page) would have to travel in the URL: a GET has no body. They
could also travel in headers, which is not a GET in any useful sense (no cache can key on them,
and every header is sent anyway).

## Analysis

| Concern | GET | POST (today, 0.9) |
|---|---|---|
| CSRF | Safe only with the same checks: a cross-site `<img>`, link or prefetch sends a GET with the cookie (SameSite=Strict stops most of it). The CSRF header and `Avt` still require a preflight. So the GET would keep the CSRF token and the view token, and save nothing on the security context | Origin + CSRF header + `Avt`: refused cross-site, preflight never granted |
| Data in the URL | **The inputs are user data** (what a person searched for, the filter of their own movements). URLs land in the access logs of every proxy and of the host, in browser history and session restore, in `Referer` (an outbound link from the page), in crash reports and in analytics | The body is never logged (production.md §5); the URL carries no data |
| Caching | A GET invites caches. The answer is private (per user), so it must be `no-store` and `Vary: Cookie` anyway: no cache can serve it, and a misconfigured one could serve it to another person (SEC-CACHE, S8-1) | `no-store`; POST answers are not cached by default |
| Logs | The host would have to strip the query string from its own log lines, and cannot strip it from the logs of proxies in front | Nothing to strip |
| Bytes | The request line carries the inputs instead of the body. On HTTP/2 the CSRF and view tokens are already HPACK-indexed headers in a POST. The method and path differ by a few bytes | 0.9 already removed the event id, the only part that grew per request |
| Decision 11 | "One endpoint for business events: POST /_luxel/event" would get a second, read-only endpoint, and a second surface to protect | One endpoint |

The criterion SEC-READ says: "if GET is implemented: no CSRF, no shared cache of data, **no data
in the URL nor in the logs**". A GET read with its inputs in the URL breaks the last condition for
every read that has inputs, and that is every read on /transactions. With its inputs elsewhere, it
is not a GET.

## Decision

- No GET route. Reads stay `POST /_luxel/event`, with the 0.9 read shape (ADR-050): no event id,
  the security context in headers.
- The bytes GET was meant to save are measured with 0.9 (H-READ-H2 v2). If a later measurement
  shows that what remains matters, the next step is a smaller read body, not a URL.
- GAPS.md: the Sprint 8 entry "Reads are POST events with their security context" is closed by
  ADR-050 and this ADR. Reads keep the context, and they no longer carry the event id.
