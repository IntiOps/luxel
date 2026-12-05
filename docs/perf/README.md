# Performance measurements (Sprint 12.6, E7)

These measurements cover items 5 and 22 of the Sprint 12.6 inventory. They change no behaviour: the scripts start
the real luxel-host with the packages as built, and nothing in `packages/` was changed for them. Their numbers are
input for phase 4's decision on the double copy (item 5).

| File | What it is |
|---|---|
| [`heap-second-copy.mjs`](heap-second-copy.mjs) | Item 5: heap per request, with and without the second copy of a load answer |
| [`confirm-latency.mjs`](confirm-latency.mjs) | Item 22: the latency `confirm` adds to the first request of a session (p50, p95) |
| [`a4-plain-copy.mjs`](a4-plain-copy.mjs) | The second copy as A4 takes it, transcribed from `claude/a4-integrated` (bd6cb24) |
| [`lab.mjs`](lab.mjs) | What both share: the view, its build, the identity (keys, JWKS) and the host start |
| [`results-2026-12-05.md`](results-2026-12-05.md) | A full run of both, with the machine and the conditions |

The test `tests/conformance/perf-measurements.test.mjs` runs both scripts in their quick mode. It checks what they
report, not the numbers.

## Running them

Both need the built packages (`npm run build`, or `npx tsc -b` and `npm run bundle -w @luxel-framework/runtime`).
The PostgreSQL run also needs `examples/node_modules` (`npm --prefix examples ci`) and a database.

```sh
node --expose-gc docs/perf/heap-second-copy.mjs --rows 50     # and --rows 5; --json for a machine-readable line
DATABASE_URL=postgres://user@127.0.0.1:5432/db node docs/perf/confirm-latency.mjs --store both
```

Options: `--quick` for a short run (the test uses it), `--json` for one JSON line. The heap script also takes
`--requests` (default 400 per kind) and `--loads` (default 3,000). The latency script also takes `--sessions`
(default 300), `--warmup` (default 30) and `--store memory|postgres|both`. Each script builds its app under
`docs/perf/.tmp-*` (ignored by git) and removes it when it ends. The PostgreSQL run drops its own tables.

## The view

Both scripts use the contacts screen of the tests' screen-app fixture. It has a table of contacts with an action per
row, a pager and a summary, and its identity mode is `gateway-jwt`. The page holds 50 contacts instead of 5 (the
fixture's `maxCollectionItems`), and every field is filled. That is the size of a list page in an operations console.
The heap script also runs with 5 rows, the fixture's own size.

## Item 5: what "the second copy" is

There are two copies of a load answer:

1. **The first copy** is made by the framework adapter of `@luxel-framework/server`. The screen's values are flattened
   to state paths, and messages are made wire messages. Then the zones are built. This is the view adapter's `load`.
2. **The second copy** is made by the A4 hardening (on `claude/a4-integrated`, not merged here). The gateway takes it of
   every load answer, from any adapter, before it validates or projects anything. It calls `loadedState(viewId,
   answer)`, which takes `plainCopy(zones, true, ANSWER_COPY_BOUNDS)` and the same of `fill`. The copy is deep and
   frozen at every depth, and it refuses accessors and Proxies. Whether it is still needed depends on decision E0
   (whether the app's own code is trusted).

This branch has no second copy, so the request runs without it. The script measures:

- **Part A, on the real answer.** It measures the bytes allocated by one `load` of the real view adapter (the one
  luxel-host builds: `loadViews`), and by one `secondCopy` of its answer. It also measures the bytes each one keeps
  alive while a request holds it (retained after a full GC).
- **Part B, the whole request.** It measures the bytes the host allocates per page request (`GET /dom/contacts`) and per
  state request (`GET /_luxel/view/contacts`) of a signed-in session. A child process sends the requests, so only the
  host's allocations are counted. The cost of a client run with no requests is subtracted. "With the second copy" adds
  Part A's copy once, because each of these requests calls the load once. That figure is a sum; it was not measured
  in a single run.

Allocation is V8's counter, `v8.getHeapStatistics().total_allocated_bytes`. It counts every byte allocated on the JS
heap, whether or not it is collected. Allocation drives GC work. Retained bytes measure how much memory each in-flight
request holds.

**How faithful the transcription is.** The check was run on a checkout of `claude/a4-integrated` (bd6cb24) with its
built gateway. On a 50-row answer, the transcribed `plainCopy` and A4's own `plainCopy` give deep-equal output, with
equal bounds. They allocate 126,365 and 126,366 bytes per call, and `secondCopy` and A4's `loadedState` allocate
126,423 and 126,999. Part B could not be run on that branch to measure the copy inside a request: that branch has no
`identity` mode (it predates S1), so the lab's host refuses its configuration there.

## Item 22: what "added by confirm" is

Under `identity.mode: "gateway-jwt"`, the first request of a session has a valid token and no cookie. It opens a
provisional session. luxel-host then confirms it in the store and checks the request once more, before it writes the
response head (ADR-065 §24, M-OPEN and M-GATE; S1u). A later request of the session does neither.

The store is the bundled memory or PostgreSQL store. It is seen through `watchSessionStore`, the one wrapper
luxel-host admits, and the wrapper only reads the clock. Requests are sent one at a time. For each new session the
script reports:

- **confirm**: the store's `confirm` call, from start to answer.
- **confirm step**: from the start of `confirm` to the answer of the last store call before the head (the check after
  it). The head waits this long because of the confirmation, so this is the latency confirm adds.
- **first / later TTFB**: the time to the response head as the client sees it, for context. Besides the confirm step,
  the first request also verifies a token for a new subject and opens the session.

The PostgreSQL in the run is on the loopback interface, so these numbers contain no network time. The confirm step is
two store calls, `confirm` and the `resolve` after it. With a store across a network, each call adds one round trip.
