# ADR-005 — App D-mini on the shared backend, and the same dynamic compression everywhere

- Status: accepted (Sprint 3, 2026-11-29)
- Changes `examples/shared` (CLAUDE.md: a change to shared/ is recorded in an ADR) and the
  gateway's JSON responses.

## 1. App D-mini ("Panel de dispositivos")

The proposal's Scenario D-mini is a second app with the same runtime: 30 devices with
connectivity and alerts, a selection and one authorized action. In Phase 0 it exists only in
`examples/03-aegis`. The proposal compares its bytes against baselines in Phase 1.

- **`examples/shared/server/devices.mjs`** owns the rules and the PostgreSQL store, in the
  same schema as the transfer store.
  - **Tables:**
    - `aegis_device_panels`: the selection and the stateVersion, per user;
    - `aegis_devices`: 30 per user, seeded deterministically on first use;
    - `aegis_device_actions`: the log of authorized actions;
    - `aegis_device_idempotency`.
  - **One transaction per command, like ADR-002:**
    1. claim the idempotency key;
    2. lock the user's panel row;
    3. check the expected stateVersion;
    4. apply the command;
    5. store the result.
  - **The rule:** only the selected device can be restarted, and only if it is offline or
    degraded. A restart sets it online with no alerts and writes one row to
    `aegis_device_actions`.
- **`examples/shared/server/vsa/device-panel-view.mjs`** maps the store to VSA. It holds no
  rule.
- **`bindings.mjs`** exposes the third view.

What changes for 01, 02, 04 and 05: nothing. They never call these modules. The new tables
only exist in schemas where the device panel was used.

### A VSA limit found while building it

VSA 0.3 has no collection zones and no event parameters. Each device is therefore an
`action` zone (`d01`…`d30`) with its own event (`device.select.d01`…). The cost is 31 events
and 36 zones in one manifest, all inside the protocol limits (64 events, 256 zones). A real
inventory of hundreds of devices would not fit this model. This is input for Phase 1.

## 2. The gateway compresses dynamic JSON with the baselines' rule

The shared server compresses per-request HTML and JSON (SSR pages, API) of 1 KiB or more:
Brotli quality 4, or gzip level 6 (`compressDynamic` in `examples/shared/server/server.mjs`).
The Aegis gateway compressed nothing. The proposal's fairness rules ask for the same
conditions everywhere, so `sendJson` (`packages/gateway/src/support.ts`) now applies
**exactly** the same rule:
- only to 200 responses;
- only from 1 KiB up;
- Brotli quality 4 if the client accepts it, otherwise gzip level 6.

In Scenario A, the DynamicState and the event responses are below 1 KiB, so neither side
compresses them. The device panel's DynamicState is above it. This change was made **before**
the first Phase 0 measurement, not as a reaction to it.

The security matrix (60/60) and the unit tests (35/35) passed after the change. That is a
regression check, not a new H-SEC-EQ verdict.

## 3. The 03-aegis host

- A view can declare its own stylesheets (`styles`).
- A page can mount several views as separate contexts (`contexts`, used by `/<variant>/multi`
  for the H-MULTICONTEXT smoke test).
- `examples/03-aegis` may contain `.css`. Stylesheets execute nothing, and the conformance test
  rejects `@import`, `url(`, `expression(` and `behavior:` in them.
