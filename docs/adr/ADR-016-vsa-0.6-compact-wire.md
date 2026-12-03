# ADR-016 — VSA 0.6: compact wire, manifest by integrity, lean checks, negotiation on the host

- Status: accepted (Sprint 6, 2026-11-29).
- Changes:
  - `packages/protocol`: `messages.ts` (0.6.0, `addresses`, `texts`, `TextValue`), `wire.ts`
    (encode/decode of requests, answers and errors), `lean.ts` (compact state and answer
    checks), `codes.ts`, `grammar.ts` (`maxTexts` 256), `ext/projection-slots.ts` (the slot map
    must equal `manifest.addresses`);
  - `packages/gateway`: compact parse and encode, self-decode before sending, legacy 0.5
    requests answered in 0.5 form with `INCOMPATIBLE`;
  - `packages/runtime`: compact send and decode, manifest fetched with `integrity`, no manifest
    grammar in the browser, negotiation reduced to availability and fallback;
  - `packages/compiler`: `addresses` (slot order) and `texts` (message templates) in every
    compiled manifest; `specs/fixtures/wire/` and the core fixtures migrated; VSA-0001 §9 and
    the 0.6 changelog.
- Measurements: `examples/bench/wire-alternatives.mjs` (method below), the bytes-only series
  and the benchmark machine series (`examples/bench/results/sprint6/`).

## Context

H-WIRE (Sprint 5) found an Aegis update in Scenario A heavier than the JSON baselines. The 0.5
answer was a JSON object with the protocol version, type, view id and event id, a nested delta
envelope with the same fields again, zone ids, and fully composed messages. The 0.5 request
carried names: the event name and a payload object with field names. The brief asks for slot
indices on compiled views, paths on dynamic views, message templates, and a compact request,
with the view token v2 unchanged.

## Decision

1. **Request** (a JSON array):
   `[vsa, viewId, eventIndex, eventId, stateVersion, viewToken, inputs, param?]`.
   - `eventIndex` points into `manifest.events`;
   - `inputs` holds the values in the order of that event's `fields`;
   - `param` is present only for an event that declares one.

   The gateway decodes the request against the view's manifest before anything else runs.
   The rest of the checks, in the same order as before, then see the 0.5 `EventRequest`:
   unknown index, wrong arity, extra param → `VALIDATION`. The token v2 is unchanged.
2. **Success** (a JSON array): `[stateVersion, ops, extras?]`.
   - `ops` are `[address, state]` (set), `[address]` (clear) and `[address, key, itemState]`
     (one collection item);
   - the address is the slot index on compiled views (`manifest.addresses`), the zone id on
     dynamic views (no `addresses`);
   - state keys are one letter: `t` text, `d` disabled, `s` status (`i`/`p`/`e`/`s`),
     `v` value, `a` amount cents, `o` overlay, `l` list (`{k, t?, d?}`);
   - `extras`: `t` new token, `n` navigate, `r: 1` replayed.
3. **Failure** (a JSON object): `{e, m, r, v?, w?}`: code, message, recovery, state version,
   retry-after.
4. **Message templates.** `manifest.texts` holds the view's messages with dense placeholders
   `{0}…{9}`. A text value is either a plain string or `[index, ...args]`.
   - The client composes it, and the composed text passes the same plain-text grammar as
     before.
   - Arguments are plain text; a template never carries markup (`grammar.ts`).
   - Handlers refer to messages by key (ADR-018). Keys stay on the server; only indices travel.
5. **The gateway decodes what it sends.** Every encoded answer is decoded again with the view's
   manifest before it leaves (`gateway.ts`). An answer the client could not decode is a server
   error, never a wire message.
6. **Legacy.** A 0.5 object request gets a 0.5-shaped `INCOMPATIBLE` answer (HTTP 400) with
   `recovery: full-sync`, which a 0.5 runtime understands. A page from before the deploy
   resynchronises instead of failing silently.
7. **Manifest by integrity, not by grammar, in the browser.**
   - The page carries `data-aegis-manifest-integrity` (SRI of the manifest file, computed by
     the host at startup); the runtime fetches the manifest with `integrity`.
   - A manifest that is not the one the page was built with does not load.
   - The manifest grammar is enforced where manifests are made (compiler, host startup,
     `aegis check`), and no longer by the browser.
   - State and answers are still checked in the browser with the compact checks of `lean.ts`.
     `scripts/fixtures.test.mjs` proves them equivalent to `validate.ts` on every valid and
     invalid fixture.
8. **Negotiation on the host.**
   - At startup the host checks each manifest's `requires` and `optional` against the
     `provides` of the modules the page will load (`modulesFor`, shared with `aegis check`).
   - The runtime keeps only renderer availability and the declared fallback (Canvas → DOM).

## Alternatives, measured

One Scenario A valid transfer, recorded on Chromium in the delta runs (HAR). Bodies under
1 024 B travel uncompressed for every implementation (the shared dynamic-compression rule,
ADR-005), so these body bytes are wire bytes. Headers are those of the HARs (Sprint 5: request
676 B, response 272 B; Sprint 6: 692 B and 271 B). Method:
`node examples/bench/wire-alternatives.mjs --s5 <S5 HAR> --s6 <S6 HAR>` (local, Mac).

| Id | Encoding | Request body | Answer body | Per update with headers |
|---|---|---:|---:|---:|
| S5 | VSA 0.5: objects, names, full texts, delta envelope | 252 B | 476 B | 1 676 B |
| **S6** | **VSA 0.6 (chosen)** | **123 B** | **93 B** | **1 179 B** |
| A1 | 0.6 with names (event name, named inputs, zone ids) | 160 B | 108 B | 1 231 B |
| A2 | 0.6 without templates (full composed texts) | 123 B | 130 B | 1 216 B |
| A3 | 0.6 with zone ids in answers (indices only in requests) | 123 B | 108 B | 1 194 B |
| A4 | 0.6 without `viewId` in the request | 105 B | 93 B | 1 161 B |

- A4 saves 18 B but is not chosen. The v2 token (unchanged by the brief) does not carry the view
  in clear, and the gateway needs the view to pick the manifest before it verifies the token.
- Headers are about 80 % of an update in every encoding. Below S6, the remaining room is in
  HTTP, not in the body.
- **Validation in the browser.**
  - The manifest grammar validator bundled alone (esbuild, minified) is 9 158 B raw and
    3 222 B Brotli q11.
  - The compact state and answer checks plus the decoder bundled alone are 6 988 B raw and
    2 832 B Brotli; much of that is the decoder, which 0.6 needs anyway.
  - The core is 7.98 KiB Brotli with an 8 KiB criterion (H-RUNTIME-MODULES). Keeping the
    manifest grammar in the browser does not fit; SRI gives a stronger guarantee for the file
    the page was built with.

## Consequences

- An update is 216 B of bodies instead of 728 B. Whether that is at or below the JSON baselines
  per update is H-WIRE-A, measured on the benchmark machine.
- The 0.6 wire is not self-describing: decoding needs the manifest. A tool that reads the wire
  needs the manifest too (as the security tests and the tamper harness do).
- Trust moves: the browser trusts the manifest because its hash is in the page it received from
  the same origin, not because it re-validated it. If an attacker can change the page, they can
  change both, which was already true of the runtime itself. The manifest's grammar is
  re-checked by the host at startup and by `aegis check`.
- Negotiation errors are now startup errors on the host, not runtime errors in a user's browser.
