# ADR-031 — Injected data latency, and compression that lets streamed pages out

- Status: accepted (Sprint 8, 2026-11-30). A change in `examples/shared/` (CLAUDE.md lab rules).
- Changes:
  - `examples/shared/server/store/pg-latency.mjs` (new): `createPool`; every pool of the lab
    (`store/postgres.mjs`, `devices.mjs`, `vsa/event-store.mjs`, `ledger.mjs`, `session-pg.mjs`)
    is created through it;
  - `examples/shared/server/server.mjs` (`compressDynamic`): flushes the compressor when the page
    pauses, and `res.flushEarly()`.

## Decision

1. **The same latency for every implementation.** `AEGIS_DATA_LATENCY_MS=<n>` (0 by default)
   delays every read statement (text starting with SELECT or WITH, locking reads included) by n ms
   before it is sent, on the connection, inside transactions too. It models data behind a slower
   service (the pilot application: FastAPI + PostgreSQL). Writes are not delayed. An implementation that reads more
   often pays it more often, as it would against a real backend. The bench runs 0, 30 and 100 ms.
2. **Streaming through the CDN-like compressor.** Writes made in one turn of the event loop are
   compressed together; when the writer pauses (a `setImmediate` runs only after pending I/O), the
   compressor is flushed. A response written without a pause is compressed exactly as before; a
   page that writes its head and then awaits its data sends the head at once (Astro streaming, the
   HTMX control's early flush).

## Consequences

- 02-react-astro's original Scenario A document went from 2 837 to 2 839 B encoded: Astro writes it
  in more than one turn, and a flush between them costs a 2-byte empty block. Recorded; the
  regression numbers are re-measured in this sprint.
- aegis-host has its own compression (`sendDynamic` and, since ADR-033, a streamed Brotli).
