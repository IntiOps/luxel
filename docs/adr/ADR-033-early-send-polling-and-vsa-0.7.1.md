# ADR-033 — Early send of the compiled template, polling without growing the core, VSA 0.7.1

- Status: accepted (Sprint 8, 2026-11-30).
- Changes:
  - `packages/gateway/src/host.ts`: `streamPage`, `pageShape`, config `stream` (default true;
    `AEGIS_STREAM=0|1`); a page request resolves its session once (it may live in PostgreSQL);
  - `packages/compiler`: `<Action poll>` and `views.<id>.pollMs`; the manifest requires
    `refresh.poll@1`; `<Bar vertical>`;
  - `packages/runtime`: module `poll` (≈ 100 B Brotli); the core is unchanged;
  - `packages/check/src/layout.ts`: a required capability may map to a module;
  - `packages/protocol`: VSA 0.7.1 — an event answer may carry no op;
  - `packages/server`: a collection item may be `disabled` by the server;
  - `packages/cli/src/dev.ts`: the dev proxy passes streamed pages through.

## Decision

1. **Early send.** Once the session is validated and the view authorized (redirects included,
   before any byte), aegis-host sends the headers — the CSP with its hashes is fixed by the page's
   modules and inline CSS, never by data — then the page's head (title, critical CSS) up to the
   empty context element, flushes, reads the data, and writes the rest of the SAME document: the
   filled template, the resume block and the runtime last. No script inserts anything. Everything
   before the data is public and identical for every user (`tests/security/sprint8.test.mjs`
   checks it byte for byte).
   **Where the cut is, and why.** The first version also sent the template up to its first slot.
   A centered layout painted that part and moved it when the rest arrived: the device panel measured
   CLS 0.129 (H-RESUME caught it), Scenario A 0.0166 with a 1.5 s read. The cut is now at the start
   of the content: nothing that paints leaves before the data, so nothing can move; the browser
   still parses the head and the critical CSS while the data is read.
2. **A failure after the first byte** closes what is open at the cut and writes the view's
   compiled, generic error state (its `messages.unexpected`, in the view's error class): no detail,
   no resume block, no runtime. The failure is logged (`aegis.page.stream`). The status is already
   200: a client or a monitor must look at the page, not the status (risk, in the report).
3. **Polling (Scenario B) without growing the core.** `<Action poll>` compiles to a hidden button
   with `data-aegis-poll="<pollMs>"`; the `poll` module presses it every pollMs; the core sends it
   as an ordinary read event (version, view token, CSRF token) and applies the answer. While another
   event of the context is in flight, the press is dropped like a double click.
4. **Only what changed.** The refresh handler answers with the zones newer than the page's
   version: each KPI by the version of its rows; the recent movements as insert/remove item ops
   (from what the page showed at its version, ADR-032 §3); the chart's sections whose rows are
   newer, all of them only when the scale moved. Nothing changed → an answer with no op.
5. **VSA 0.7.1.** Until 0.7.0 an answer needed at least one op; 0.7.1 allows none ("nothing
   changed"). The version check of the answer stays. Compatible with 0.7.0 messages (same minor);
   the fixture `wire/answers/invalid/34-delta-empty-ops.json` moved to `valid/32-delta-empty-ops.json`.
   A protocol change for a feature, not a check removed to save bytes (ADR-037); the core shrank by
   1 B as a side effect (8 144 → 8 143 B).

## Consequences

- Filled pages are chunked (no Content-Length); every security header is the same with and
  without early send.
- The template itself is public and compiled before any data, but it is NOT sent before the data:
  sending a partial template made layouts move (above). The structural advantage left is the head and
  the critical CSS going out while the query runs, the same thing a baseline's early flush can do.
- Push (SSE) does not exist in the code: GAPS.md.
