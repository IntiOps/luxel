// API response header policy (ADR-006), the same for every implementation: JSON answers of the
// shared API (01, 02, 04), HTML fragments of 05-htmx, and the Luxel gateway's JSON
// (packages/gateway/src/support.ts → API_HEADERS, the same set).
//
// Documents keep the full CSP and every security header (server.mjs BASE_HEADERS + CSP). API
// responses are never rendered as documents, so the document-only policies are dropped and
// they carry the minimal common set:
//   Content-Type                              (set by each sender)
//   X-Content-Type-Options: nosniff           (no MIME sniffing into something renderable)
//   Cache-Control: no-store                   (user data, never stored)
//   Cross-Origin-Resource-Policy: same-origin (user data: no cross-origin no-cors reads)
// plus what the transport itself needs (Content-Length, Content-Encoding and Vary when
// compressed, Set-Cookie, Retry-After, Allow, X-Luxel-CSRF on the gateway's state).

export const API_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
});

/** Policies that only mean something for a rendered document. */
export const DOCUMENT_ONLY_HEADERS = Object.freeze([
  'Content-Security-Policy',
  'Referrer-Policy',
  'X-Frame-Options',
  'Permissions-Policy',
  'Cross-Origin-Opener-Policy',
]);

/** Turns a response the server pre-filled with document headers into an API response. */
export function useApiHeaders(res) {
  for (const name of DOCUMENT_ONLY_HEADERS) res.removeHeader(name);
  for (const [name, value] of Object.entries(API_HEADERS)) res.setHeader(name, value);
}
