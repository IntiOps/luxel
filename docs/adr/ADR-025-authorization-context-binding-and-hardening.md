# ADR-025 — Mandatory policies, object scopes, context binding and the Sprint 7 hardening

- Status: accepted (Sprint 7, 2026-11-30).
- Changes:
  - `@aegis/compiler/config`: events are `{ "<event>": allow([...roles], { effect?, refs? }) |
    publicEvent() }`; `LOCAL`; `AEGIS-E044` (event without policy), `AEGIS-E045` (an id without a
    scope);
  - `@aegis/server`: deny by default; role policies; scope functions per resource kind; input
    kinds re-validated; framework refusals as message keys when the contract declares `aegis.*`;
  - `packages/gateway`: Fetch Metadata; FORBIDDEN/UNAUTHENTICATED/NOT_FOUND keep their HTTP status;
    the strict self-check of answers (`checkEventAnswer`);
  - `packages/protocol`: `parseJson` refuses `__proto__`, `constructor` and `prototype` at any
    depth and returns null-prototype objects (runtime and gateway);
  - `@aegis/check`: untrusted content in diagnostics only as escaped `data`;
  - the lab: `examples/shared/server/roles.mjs` (demo: customer + operator, zone norte; demo2:
    customer + reader, zone sur), `bindings.scopes` (device, agency, product);
  - tests: `tests/security/sprint7.test.mjs`, `authz-matrix.test.mjs`, `mxss.test.mjs`,
    `tests/security/forbidden-slots/`.

## Decision

1. **A policy per event, deny by default.** The contract names who may send each event: one or
   more roles, or `publicEvent()`. A list of events (the Sprint 6 form), an empty object or an
   empty role list does not compile (E044). At run time, an event whose compiled contract has no
   policy is refused whatever the session's roles (FORBIDDEN), and a role the policy does not name
   is FORBIDDEN with the same generic message.
2. **Object authorization.** Every id an event carries (its param, a select, a select column of a
   rows input) has a resource kind in `refs`, or `LOCAL` for an id that names no resource (a row
   key of a form being filled); a missing one does not compile (E045), and a host whose bindings
   lack the scope function of a kind does not start. Before the handler, in the event's
   transaction, the framework asks the scope function which of the ids the session may use; any
   other id refuses the event with a generic VALIDATION — the same answer as an id that does not
   exist, so a probe learns nothing about other scopes. (The existing security tests already
   required 400 for an unknown device; the answer for another scope is the same by design.)
3. **Context binding.** Each event carries its view in clear and the view token, whose MAC binds the
   view, the session and the build of the view: the hash of its manifest, which covers the manifest
   version and the hashed URL of its compiled template. The gateway decodes event, field and row
   indices against the manifest of that build only; an index out of range, a token of another view,
   build or session, a param on an event that takes none, rows over the collection's bound, rows
   with a repeated key, an extra cell or a deeper nesting are refused. **Interpretation:** the brief
   says each event "lleva viewId, hash de plantilla y versión de manifiesto". The view id travels in
   clear; the template hash and the manifest version travel inside the token's MAC, not in clear.
   Sending them in clear would add about 30 B per event, against a 6 B margin in H-WIRE-A, and
   would add nothing: the gateway must compare them with its own state anyway, and the MAC already
   makes a token of another build fail. This is listed under "Criterios cuestionados".
4. **Fetch Metadata** in addition to Origin and CSRF. When a browser sends the headers, an event must
   be `Sec-Fetch-Site: same-origin`, mode `cors` or `same-origin`, destination `empty`; a state read
   too. A request without them (a non-browser client) is left to Origin and CSRF.
5. **Prototype-free parsing** in the runtime (resume block, HTTP bodies) and the gateway.
6. **Diagnostics safe for agents.** Anything a diagnostic takes from untrusted input (an agent's
   surface) is never written into the message or suggestion; it travels in `data` as an escaped
   JSON string literal (controls, bidi overrides, `<`, `>` and backticks escaped) and the message
   names it as `[data N]`, in the text output and in the JSON. Exposure matches (secrets) are not
   repeated at all.
7. **Generic errors.** Framework refusals say what to do, not which rule refused; an authorization
   refusal names no role, id or zone.

## Results (local; the benchmark machine run is in the Sprint 7 report)

- SEC-S7 suite 9/9: 14 forbidden-slot views refused (13 × E043, 1 × E028), events without policy
  (compiler E044/E045; framework FORBIDDEN, handler never run), 15 context-binding cases, scopes,
  limits and linear cost, 20 parallel submits → 1 guide, expiry, Fetch Metadata, parsers,
  diagnostics.
- H-AUTHZ-MATRIX: 84 combinations generated from the contract, sent by a raw HTTP client: 24
  allowed and done, 3 allowed and refused by a business rule, 57 denied with no database change
  and no data of another zone in the answer; plus the page loads of each principal.
- mXSS: 26 hostile values in every slot kind of 4 views, 104 comparisons per engine, 0
  differences in Chromium 159, Firefox 159 and WebKit 27.2, with a control that does differ.

## Defects these tests found (and fixed)

See `docs/security/CHANGELOG.md`: a not-newer check that a claimed version above any issued one
passed; the gateway sending authorization refusals with HTTP 400; the agency lock locking a
sequence (a server error on every toggle); a search with no results answering 500.

## Consequences

- A role or scope mistake is a build error or a startup error, not a silent hole.
- Scope checks cost one query per event that carries ids (inside the event's transaction).
- The lab's roles live apart from the user records, so the baselines' session answers are
  byte-for-byte what they were.
- Nothing here protects data from whoever controls the browser (decision 4); it protects the
  server's decisions from requests the person is not allowed to make.
