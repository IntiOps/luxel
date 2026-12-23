# ADR-072, measurement: the uncompressed first line of an answer in parts

Date: 2026-12-22 (Luxel 0.3.1). Status: a measurement, not a decision. It exists so that the owner can decide
later whether compressing answers in parts is worth an ADR (ADR-072 decision 4 leaves them uncompressed).
Nothing was implemented.

## Question

A whole answer of 1 KiB or more is compressed (Brotli 4, else gzip 6). An answer in parts is sent as it is.
Its first line holds the settled values, so a read whose settled value is a long list sends that list raw. How
many bytes is that, and how much later does the first line arrive on a slow link than it would compressed?

## What was measured

Script: `examples/bench/parts-first-line.mjs` (`node examples/bench/parts-first-line.mjs --runs 7`). Raw output
of the run below: not kept in the repository; the script prints these tables.

- **The page.** There is no page in the lab (`examples/03-luxel`) or in the starter that answers in parts, so
  none of them could be measured. The script adds one screen to a copy of the test fixture app
  (`tests/fixtures/screen-app`): a read returns N rows settled (three text fields per row: a name, a status, an
  amount; about 72 B a row on the wire) and one text that is pending for 400 ms.
- **The hosts.** The built `luxel-host`, twice: as it is, and with `LUXEL_PARTS=0` (the same read answered
  whole). Plain HTTP/1.1 on loopback, one request at a time, a new connection per request.
- **The client.** Chromium opens the page and sends each read once; that request (headers, cookie, body) is
  then repeated from Node with `Accept-Encoding: br`, so bytes and arrival times are read on the socket. Body
  bytes are counted as received, before any decoding.
- **The link.** Direct, and through the repository's relay (`examples/bench/net-relay.mjs`, the "4G" of
  ADR-036: 150 ms round trip, 1.6 Mbit/s down, 750 kbit/s up).
- macOS 27.3 (arm64, Apple M5 Max), Node 26.13.1, 7 runs per cell, median (minimum to maximum).

## Bytes

| Rows | Line 1 as sent (raw) | Line 1 if Brotli 4 (computed) | Line 1 if gzip 6 (computed) | Whole answer, raw | Whole answer as sent, Brotli 4 | Whole answer as sent, gzip 6 |
|---|---|---|---|---|---|---|
| 25 | 1 839 B | 453 B | 509 B | 1 845 B | 457 B | 511 B |
| 100 | 7 262 B | 1 322 B | 1 535 B | 7 269 B | 1 326 B | 1 538 B |
| 500 | 36 166 B | 5 568 B | 6 660 B | 36 173 B | 5 573 B | 6 663 B |

The first line of an answer in parts is 4.0, 5.5 and 6.5 times the bytes of the same answer sent whole with
Brotli. "Computed" columns compress the received line in one shot with the host's parameters; they were not
sent by any host.

## Time to the first line

Milliseconds from the request to the last byte named, median (minimum to maximum).

| Rows | Link | Line 1 received (raw, in parts) | The same rows with nothing pending (whole, Brotli) | In parts: last byte | `LUXEL_PARTS=0`: last byte (whole, Brotli) |
|---|---|---|---|---|---|
| 25 | loopback | 2 (1 to 4) | 2 (2 to 3) | 403 (402 to 404) | 403 (403 to 404) |
| 25 | 4G | 173 (171 to 173) | 165 (164 to 166) | 563 (562 to 563) | 565 (564 to 567) |
| 100 | loopback | 3 (2 to 4) | 3 (3 to 4) | 403 (403 to 404) | 404 (403 to 404) |
| 100 | 4G | 199 (198 to 201) | 170 (170 to 171) | 563 (561 to 564) | 570 (570 to 571) |
| 500 | loopback | 7 (5 to 8) | 8 (7 to 10) | 403 (402 to 403) | 406 (405 to 407) |
| 500 | 4G | 340 (338 to 341) | 194 (191 to 195) | 563 (562 to 564) | 592 (591 to 593) |

The third column is the closest measured stand-in for "line 1, compressed": the same rows in an ordinary
answer, compressed by the host and sent at once. It is a whole response, not a first line of a stream.

## Reading

- On the 4G link the raw first line arrives **8 ms, 29 ms and 146 ms later** (25, 100, 500 rows) than the same
  rows compressed. On loopback there is no difference to see.
- Against what parts replace, the answer that waits for the pending value, the raw first line is still
  **392, 371 and 252 ms earlier** when the pending value takes 400 ms. The whole answer in parts ends no later
  than the compressed whole answer (563 against 565 to 592 ms): the list has left before the pending value is
  ready.
- The advantage of parts shrinks as the pending value gets faster. From these figures, on this link, for 500
  rows of this shape, a pending value that settles in less than about 150 ms would be painted no earlier in
  parts than whole. That threshold is derived (146 ms of extra transfer), not measured at other delays.
- Compression would matter for long settled lists on slow links, and little for lists of 100 rows or fewer
  (29 ms on 4G).

## Not measured

- **Any lab or starter page**: none answers in parts.
- **Paint.** Times are bytes arriving at a Node client, not pixels: no parsing, no rendering, no CPU
  throttling (the repository's "4G + CPU ×4" profile throttles the CPU too; only the link was emulated).
- **A real network, TLS, HTTP/2 or HTTP/3.** The relay delays and paces bytes; it has no loss, no slow start
  of its own and no congestion.
- **nginx, Caddy or any proxy**, and whether a proxy in front compresses or buffers the stream by itself.
- Other row shapes, other compression levels, slower links, the cost of compressing in the host (CPU), many
  requests at once, the PostgreSQL bindings.
- Compressing a stream line by line (design options C1 to C3 of the plan after 0.3.0): nothing was built, so
  the "computed" sizes are one-shot sizes of line 1 alone; a flushed stream would be a little larger.
