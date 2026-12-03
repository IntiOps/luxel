# ADR-052 — The CSRF token in the page (decision recorded)

- Status: accepted (Sprint 11, 2026-12-01). Gate 2 §5 asked for this ADR ("ADR del CSRF en el
  HTML"). It records a decision taken in Sprints 5–8 and checks it against the threat model. No code
  changes.

## What happens today

- The CSRF token of a session is **derived**, not stored:
  `csrfFor(id) = base64url(SHA-256("luxel-csrf:" + sessionId))`
  (`packages/gateway/src/session-store.ts`). No store keeps it (ADR-039).
- A **filled page** carries it in its resume block (`{"v":…,"t":…,"c":"<csrf>"}`, `projector.ts`). The
  runtime reads it once at mount and sends it in `X-CSRF-Token` with every event.
- The **state endpoint** (`GET /_luxel/view/<id>`, used on resync) returns it in the `X-Luxel-CSRF`
  response header, never in a public resource.
- A **static page** carries an empty token. Its form uses a single-use form token instead (ADR-046).

## Options considered

| Option | For | Against |
|---|---|---|
| **A. Token in the private page** (today) | No round trip before the first event (the page is interactive as soon as it is painted, H-INTERACTIVE); the page is already private (`no-store`, `Vary: Cookie`) because it holds the person's data | Whoever can read the page can read the token, but they can then read the data too. A cache that ignores every standard header leaks it with the page (SEC-CACHE, recorded) |
| B. Token only in a header of the state endpoint | The page's bytes hold no token | Every interactive page pays a state request before its first event, or a preload. It only moves the token: the state answer is just as private and just as cacheable by a broken cache |
| C. Double-submit cookie (a cookie readable by script, echoed in a header) | No server state | The token must be readable by script, so a non-HttpOnly cookie. It is also sent on every request, including to static files. A sibling subdomain can set cookies for the parent domain (cookie tossing). Weaker than A |
| D. A token per page (stored or signed per request) | Leaks expire with the page | Needs per-request storage or another MAC. It doesn't change what an attacker who reads the page gets (the data) |

## Decision

**Keep A.** The token travels in the private page and in the private state answer, never in a public
resource, a URL or a cookie that script can read. A leaked token alone is not enough:

1. it is bound to one session (an event needs that session's cookie, which is HttpOnly, `__Host-`
   and `SameSite=Strict`);
2. an event also needs Origin (and Fetch Metadata when the browser sends it), the `Avt` view token
   bound to view, build and session, and a JSON body (a preflight a cross-origin page cannot pass);
3. logging in or out rotates the session, and the token with it.

SEC-CACHE (Sprint 8) leaked a page through a cache configured to ignore every standard header. The
leaked CSRF token was refused for another session (403), and the leaked view token too.

## Consequences and limits

- The derivation is an unkeyed hash of the session id. Knowing the token reveals nothing about the
  id: the id has 256 bits of entropy and SHA-256 has no known preimage attack. Knowing the id already
  means owning the session.
- If a future feature makes a filled page cacheable or shareable, this decision must be revisited:
  the token would then have to leave the page (option B or D).
- The external review (review pack) should look at it.
