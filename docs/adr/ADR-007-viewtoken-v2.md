# ADR-007 — viewToken v2: no stateVersion, bindings in the MAC, 128-bit tag

- Status: accepted (Sprint 4, 2026-11-29). Protocol 0.4.0.
- Changes `packages/gateway/src/view-token.ts` and `gateway.ts`, the runtime (it keeps its token),
  VSA-0001 §8 and the security matrix's token tests.

## Context

In Phase 0 the token was `v1.<kid>.<base64url(JSON)>.<HMAC-SHA256>`. The JSON carried the view,
the session binding, the stateVersion, `iat` and `exp`, all in milliseconds. Because it held
the stateVersion:
- the gateway had to issue a **new token in every response**;
- the client sent it back in every request.

Measured in the Phase 0 HAR: 188 characters with `kid` `bench`, about 376 bytes per update on
the two legs together. The gateway also checked the token's version against the event's
version, even though the store checks it again, in the transaction.

## Decision

1. **Format:** `v2.<kid>.<iat>.<exp>.<mac>`.
   - `iat` and `exp` are seconds, in base36.
   - `mac` is HMAC-SHA256 over `"v2|kid|viewId|buildId|sessionBinding|iat|exp"`, **truncated to
     128 bits** and encoded in base64url (22 characters).
2. **The bindings are in the MAC, not in the token.** The verifier knows the view (from the
   event), the build of that view and the session (from the cookie). A token presented for
   another view, build or session fails its signature.
   - **The build** is the manifest's content hash (`aegis-host`). A redeploy with a new
     manifest invalidates the old tokens, which leads to TOKEN_INVALID and then a refresh.
3. **The stateVersion leaves the token.** It travels as the integer `EventRequest.stateVersion`,
   and the adapter checks it against PostgreSQL in the same transaction as the change. A
   mismatch gives `STATE_CONFLICT` and a refresh, with no effect.
4. **Re-issue only when needed:**
   - a DynamicState always carries a token;
   - an EventResponse carries one only in the last third of the token's lifetime (15 min by
     default);
   - otherwise the client keeps the token it has (`EventResponse.viewToken` is optional).

## Alternatives considered

| Option | Size (with `kid` `bench`) | Kept? | Why |
|---|---|---|---|
| v1 (Phase 0) | 188 characters | no | JSON in base64 and a version inside, so re-issued per response |
| v1 without `sv`, same encoding | 176 characters (same fields as the Phase 0 token) | no | still JSON, and the bindings are carried instead of authenticated |
| Opaque random id + server table | 22 characters | no | the gateway becomes stateful per view, against decision 11 and H-SCALE |
| **v2 (kept)** | **45 characters** | yes | bindings in the MAC, second-resolution times in base36, a 128-bit tag |
| v2 with a 64-bit tag | 34 characters | no | below the 128-bit floor the sprint set; NIST SP 800-107 allows it, but the saving is 11 characters |

The `kid` is chosen by configuration. A one-character `kid` gives 41 characters.

## Why security does not go down

- **Forgery:** a 128-bit HMAC-SHA256 tag means a forger must guess a 128-bit value per attempt.
  The rate limit (30 burst, 10/s per session) caps attempts far below that.
- **Replay across views, builds or sessions:** the MAC refuses it, as v1's explicit checks did.
- **Replay at another version:** v1 refused it with a 403 from the token. v2 refuses it with a
  409 from the store, in the transaction, and with no effect.
  - The matrix test "stateVersion mismatch with a valid token" now expects **409**. That is the
    only expectation that changed, and the reason is this ADR. The charge count is still 0.
- **Window of use:** within its 15 minutes, a token no longer pins one version. Using it still
  takes the session cookie and the CSRF token, and the request still has to match the current
  version in the store. The matrix covers replay, idempotency mismatch, expired and foreign
  tokens; all are still refused.
- **Measured:** the full matrix passes on v2, 60/60 with charges counted in PostgreSQL, and
  the gateway unit tests cover tampered expiry, tag, `kid`, view, build, session, expiry and
  the v1 format.

## Consequences

- **Fewer bytes per update:** the response no longer carries a token, and the request carries
  45 characters instead of 188. The measured effect is in the Sprint 4 report (H-DELTA-REL v2,
  H-AMORTIZATION v2).
- **Second resolution:** expiry is checked to the second, not to the millisecond.
- **Client:** it keeps its token unless a new one arrives, and it refreshes on TOKEN_EXPIRED as
  before.
