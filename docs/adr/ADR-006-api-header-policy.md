# ADR-006 — One header policy for API responses, in every implementation

- Status: accepted (Sprint 4, 2026-11-29).
- Changes `examples/shared/server/api-headers.mjs` (new), `examples/shared/server/api.mjs` (01, 02
  and 04), `examples/05-htmx/server/routes.mjs` (fragments and plain-text refusals),
  `packages/gateway/src/support.ts` and `gateway.ts` (Aegis), and one assertion of
  `examples/tests/security.test.mjs`.

## Context

In Phase 0 every response carried the **document** headers, including JSON and HTML
fragments: CSP, `Permissions-Policy`, `Referrer-Policy` and `X-Frame-Options`, plus COOP and
`Vary: Cookie` on the gateway. API responses are never rendered as documents, so those policies
did nothing there. They also differed between implementations, which distorted H-DELTA-REL.
Measured in the Phase 0 HAR, the response headers of a valid transfer were:

| | 01 SPA | 02 Astro | 04 Vanilla | 05 HTMX | 03 Aegis |
|---|---|---|---|---|---|
| Response headers (B) | 666 | 498 | 666 | 668 | 844 |

## Decision

- **Documents (HTML pages, the Aegis boot pages and static assets) keep the full set:** CSP with
  Trusted Types, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, `X-Frame-Options`, and COOP
  and CORP where each server had them.
- **API responses carry the minimal common set, identical in every implementation:**
  - `Content-Type`;
  - `X-Content-Type-Options: nosniff`, so a response is never sniffed into something renderable;
  - `Cache-Control: no-store`, since these responses carry user data;
  - `Cross-Origin-Resource-Policy: same-origin`. This header is the one this ADR adds beyond the
    brief's minimum. API responses hold user data, and CORP stops another origin from pulling
    them in with a no-cors request (an `<img>`, a `<script>`, side channels of the Spectre
    class). It costs 43 bytes.
- **Plus only what the transport needs:**
  - `Content-Length`;
  - `Content-Encoding` and `Vary: Accept-Encoding` when the response is compressed (the
    compression rule is ADR-005's, ≥ 1 KiB, the same for everyone);
  - `Set-Cookie`, `Retry-After`, `Allow`, and `X-Aegis-CSRF` on the gateway's state.
- **Who counts as an API response:**
  - the JSON of `/api/*` (01, 02, 04);
  - the fragments and plain-text refusals of `/htmx/*` (05);
  - every gateway answer under `/_aegis/view` and `/_aegis/event` (03).
- **How it is enforced:**
  - the shared server pre-fills every response with the document headers;
  - `useApiHeaders(res)` strips the document-only ones and sets the common set;
  - the gateway uses the constant `API_HEADERS`, which holds the same three headers.

## Why security does not go down

- **CSP, `X-Frame-Options`, `Permissions-Policy`, COOP and `Referrer-Policy` act on rendered
  documents and their navigations.** A JSON body with `nosniff` and a JSON content type is
  never rendered.
- **The one renderable case is HTML fragments,** which a cross-site top-level POST could
  navigate to.
  - The fragment endpoints are POST-only (GET answers 405).
  - They check Origin before anything else, and a cross-site request is refused (403,
    plain text, nosniff).
  - The matrix covers foreign Origin, missing Origin and CSRF: all are still refused.
- **The boot pages and every HTML page keep their CSP**, checked by the E2E tests:
  - 0 violations in every implementation;
  - the CSP header asserted on the Aegis pages.
- **Measured:**
  - the full matrix passes, 60/60, with charges counted in PostgreSQL;
  - the lab's security tests pass, 24/24. One assertion changed: API responses now expect
    `no-store` instead of `private, no-store`, plus `nosniff`, CORP, and no CSP. Documents keep
    `private, no-store`. Both forbid any storage.

## Measurement

Response headers of a valid transfer, HAR, Sprint 4 local series (commit `9917266`):

| | 01 SPA | 02 Astro | 04 Vanilla | 05 HTMX | 03 Aegis |
|---|---|---|---|---|---|
| Phase 0 (B) | 666 | 498 | 666 | 668 | 844 |
| **Sprint 4 (B)** | **272** | **272** | **272** | **318** | **272** |

HTMX's 46 extra bytes are `Content-Encoding: br` and `Vary: Accept-Encoding`. Its fragment
(1,428 B decoded) is above the 1 KiB rule, so it is compressed; the JSON bodies are not.

## Alternatives considered

| Option | Kept? | Why |
|---|---|---|
| Keep the document set on API responses (Phase 0) | no | bytes with no security effect, and different per implementation |
| Strip everything except `Content-Type` | no | `nosniff` and CORP do act on API responses that carry user data |
| Change only Aegis | no | the comparison would be unfair; the brief asks for the same policy everywhere |
