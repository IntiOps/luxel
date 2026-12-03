# ADR-060 — Push: an optional stream of answers in the Server-Sent Events format

- Status: **accepted in direction by the owner** (Sprint 12.3, 2026-12-02: "push con SSE, sí"); the design below is
  built and verified in Sprint 12.3's Phase 3 (criterion C1 of `docs/criteria-12.3.md`). Anything the verification
  refutes is changed here before the code ships.
- Revises decision 11 ("operations by HTTP request/response; no mandatory persistent connections; one endpoint for
  business events: POST /_luxel/event") as stated below. Keeps ADR-033 (polling) as the fallback and ADR-051 (no
  GET route for reads).
- Inventory rows: C1 (no push), P16 (idle polling cost).

## Context

Data that changes on the server is polled: `<Action poll>` presses a hidden refresh every `pollMs` (5 s in
Scenario B). A change waits up to one interval, and every interval costs a request even when nothing changed
(about 1 KB on HTTP/1.1, about 340 B behind HTTP/2; GAPS.md). Dashboards, queues and operations screens (the
apps Luxel is for) want a change on screen within a second, at no cost while nothing happens.

Luxel's identity constrains the design: the browser receives no app code (ASEF = 0), computes and decides nothing,
and the server is the only authority. Push must not add a decision in the browser: it is another way for the
server's answers to arrive, nothing more.

## Decision

1. **What travels.** The server sends, on a stream, the **same answers** a poll would receive: versioned slot
   operations for the view the page shows, produced by the same projector, with the same version check. The
   runtime applies them exactly as it applies an answer to a refresh. No new kind of operation, no HTML, no code.
2. **How it travels: the Server-Sent Events format over a POST.** The `push` module opens the stream with
   `fetch('/_luxel/stream', { method: 'POST' })` and reads the response body (`text/event-stream` framing:
   `id:` = the answer's version, `data:` = the answer). It does **not** use `EventSource`, because `EventSource`
   only makes GET requests: a GET would put the view and its context in the URL and send the cookie on a cross-site
   navigation (the reasons of ADR-051). A POST carries the same security context as an event: Origin, the CSRF
   header, `Avt` (the view token), the session cookie (`__Host-`, SameSite).
3. **Decision 11, revised.** Operations stay request/response; **business events keep one endpoint, POST
   /_luxel/event**. `POST /_luxel/stream` is a second endpoint that **only reads**: it accepts no input besides the
   view's security context and the last version the page shows, has no handler of the app, and cannot cause an
   effect. A persistent connection stays **optional**: a page without the `push` module, a browser or proxy that
   cuts streams, or a host with push disabled falls back to polling (ADR-033) with no change in behaviour.
4. **Authorization per stream and per answer.** Opening a stream runs the view's load policy (role, scope) like a
   state load. **Every answer sent on it is authorized again** against the session at send time: a session that
   ends, a role that changes, a revoked build or view key, or a scope the user lost closes the stream; nothing is
   sent after.
5. **Which changes wake a stream.** The app declares, per view, the change channels its state depends on (in the
   contract, checked at build, like the view's load). When a write commits, the framework publishes the channel; on
   several nodes it goes through the shared store (PostgreSQL `LISTEN/NOTIFY` in `@luxel-framework/postgres`; the memory
   adapter for one node). A node with streams on that channel recomputes the view's state for each stream and sends
   only what changed since the stream's version (as a poll answer would). A notification carries no data, only the
   channel: a stream never receives another user's data because of what woke it.
6. **Resumption.** On reconnection the page sends the last version it applied; the server answers from there (or a
   full refresh of the view's slots when the version is too old), so no change is lost and none is applied twice.
7. **Bounds.** Streams per session and per node are limited (configurable, with safe defaults); a stream is closed
   after a maximum lifetime and re-opened by the module; an idle stream sends a comment line every 25 s (proxies'
   idle timeouts); answers on a stream obey the message size bounds of VSA. The rate limiter counts stream openings.
8. **Caching and proxies.** `Cache-Control: no-store`, `Vary: Cookie`; the host flushes each event and sends the
   header that disables proxy buffering; the production guide states what Caddy, nginx and the tunnel in front need.
9. **Budgets.** The core does not grow (8 106 B; ≤ 8 144 B). The `push` module is ≤ 2 KiB (Brotli), built like
   every module (its hash is the same in every app, decision 7).
10. **Off unless a view asks.** `views.<id>.push: true` (and `pollMs` as the fallback interval). The default stays
    polling; production hosts can disable push globally.

## What this does not change

The browser still sends nothing but events (and, for push, the request that opens the stream); it computes no
value and chooses nothing. The server's answers are the only source of what the page shows. No GET route exists.

## Verification (Phase 3, criterion C1)

- A server change visible on the page: up to 5 s with polling → **≤ 1 s p95** with push (the benchmark machine, 3 nodes,
  the change committed by another session).
- Idle cost per minute behind HTTP/2: ~4 KB of polls → **≤ 0.5 KB** (keep-alive comments only).
- Security tests (new, `tests/security`): a stream opened cross-site, without CSRF or `Avt`, with another user's
  view token, for a view outside the role, or with a scope the user does not have is refused; a session ended or a
  key revoked during a stream closes it and nothing more is sent; a channel notification never makes a stream
  receive data outside its scope; resumption from an old or a future version; stream limits per session and per
  node; message bounds on stream answers.
- Fallback: with the stream cut by a proxy, the page keeps working by polling (E2E).
- Budgets: core unchanged, `push` ≤ 2 KiB, ASEF = 0.
- Claims (rule 7 of the criteria): the specification (VSA) gains the stream; its MUST matrix, the differential
  fuzzing of the decoders that read stream frames and the mutation testing of the new authorization code are run
  before any claim mentions push.

## Alternatives not taken

- **`EventSource` (GET).** Context in the URL, the cookie on cross-site navigation, logs and caches (ADR-051).
- **WebSocket.** A second protocol with its own framing, origin and authentication rules, and a heavier module, for
  a need that is one-way (server to page): events already go up by POST.
- **Long polling.** One request per change and per timeout; more bytes and more server work than a stream for the
  same latency.
- **Shorter `pollMs`.** Cost grows with the frequency whether anything changed or not.
