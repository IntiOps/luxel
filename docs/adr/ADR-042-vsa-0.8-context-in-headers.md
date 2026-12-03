# ADR-042 — VSA 0.8.0: the page's context in request headers

- Status: accepted (Sprint 9, 2026-11-30). The design is reviewed again in the security sprint
  (Gate 2 §5, Sprint 11).
- Changes: `packages/protocol/src/wire.ts`, `messages.ts` (0.8.0), `packages/runtime/src/transport/http.ts`,
  `packages/gateway/src/gateway.ts`, `specs/fixtures/wire/requests/*`, tests' encoders.

## Decision

1. **Request:** body `[vsa, viewId, event, eventId, stateVersion, inputs, param?]`; the view token in
   `X-Aegis-View`; the CSRF token stays in `X-CSRF-Token`. Both are stable for the page, so HTTP/2's
   HPACK indexes them after the first request; the body carries what changes.
2. **Security equal or better:** a custom header forces a CORS preflight that the gateway never
   grants; Origin, Fetch Metadata and CSRF are unchanged; an event with a query string is refused (a
   token is never read from a URL); the token is never logged (not even a prefix) and no answer
   reflects either header. SEC-S9 (`tests/security/sprint9.test.mjs`) is the attack matrix.
3. **Compatibility:** a 0.7 request (one element more) reaches the version check and gets
   INCOMPATIBLE (`full-sync`); the head reader accepts 6–8 elements for that reason, the decoder only
   6–7.
4. **The event id stays whole in the body.** It changes with every intent, so HPACK cannot index it;
   splitting it (a stable page part in a header, a counter in the body) would need the browser to
   count, which the rule "no computation in the browser" forbids (the shipped modules contain no
   arithmetic operator). Its share is measured (H-READ-H2: `eventIdBytes`).
5. **Core:** 8 139 B (budget 8 144 B). The header costs bytes; two same-behaviour simplifications in
   the transport pay for it: the decoder's view object takes the manifest's tables as they are
   (absent = undefined either way), and the CSRF header is always sent (empty when there is none,
   refused by the gateway exactly like a missing one). No check was removed (ADR-037).
6. **Reads stay events (POST).** The GET read path is not implemented (security sprint).
