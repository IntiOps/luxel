# Sprint 11 — mutation survivors, one by one (H-MUTATION)

Final scores in `summary.json` (4 045 / 4 211 killed, 96.06 %): gateway, tokens, support, provenance and
protocol from the run at `61cf0fc`; policies, sessions and projector rerun at `326bfe2` after their last
tests were added (the packages did not change after `61cf0fc`). Line numbers are those of the compiled
file in each group's report (`<group>.json`); for projector.js, Stryker counts the U+2028/U+2029 characters
of `scriptJson` as line breaks, so its lines after 25 are 2 higher than in the file.

An **equivalent** mutant is one no input can tell apart from the original; each class says why. Survivors
that sat in a check got a test (listed under "killed by tests added this sprint") or are argued here.

## tokens — 181 / 185 (97.84 %), 4 survivors, all equivalent

- view-token.js:30 `.trim()` on the secret: Node's base64 decoder skips whitespace.
- view-token.js:31 `at < 1 ||` → false: the key-id grammar (1–16 of `[A-Za-z0-9_-]`) already refuses a spec
  without a colon or with an empty id.
- view-token.js:70 and :103, the MAC length check → false: the token grammars fix the MAC at 22 characters.

## support — 324 / 358 (90.5 %), 34 survivors, all equivalent

- isSameOrigin `!origin || !host` → false / `&&`: without Origin `new URL` throws (false); without Host
  `url.host !== undefined` (false).
- `.pop()?.trim` and the `?? ''` defaults (X-Forwarded-Proto, X-Forwarded-For): `split()` never returns an
  empty array; "Stryker was here!" is neither http/https nor an address, so the same fallback applies.
- readBody's `done` flags (3): the promise resolves once; after a too-large refusal no chunk is kept either way.
- The rate limiter's sweep (10): memory only; a bucket untouched for capacity/refill seconds is full, so
  deleting and recreating it gives the same answers.
- Replay guard `at !== undefined` → true: `undefined > now` is false.
- addressGroup's split defaults, the `right` default, `fill('')` / `(h || '')`: only the first four groups are
  kept and every group is non-empty.
- sendDynamic: the Accept-Encoding default and optional chaining, the Brotli quality parameters (speed and size
  only, the same bytes after decompression), HEAD's optional chaining.
- createMemoryRevocationList's default `['Stryker was here']`: filtered by the digest grammar.
- Killed by tests added this sprint: address groups with five or more groups after `::` and unanchored mapped
  forms (`e4713aa`).

## provenance — 309 / 325 (95.08 %), 16 survivors, all equivalent

- canonicalJson and SBOM comparators: keys and purls are unique, and V8's sort only tests `compare(x, y) < 0`,
  so returning 0 or 1 for `a > b` sorts the same way (the first ternary is killed by the reversed-input test).
- keyPart `at < 1 ||` and `.trim()`: as in tokens. `sig.length === 64 &&` → true: ed25519 verification is
  false for another length. readFileSync's encoding `''` (a Buffer; JSON.parse accepts it), the integrity
  regex's `$` (the greedy `.+` reaches the end anyway) and its default (no algorithm prefix, no hash).

## gateway — 841 / 896 (93.86 %), 55 survivors

Killed by tests added this sprint (`critical/gateway-exact.test.mjs`): every refusal's whole body, content
type, headers and log line; the key of every rate-limit bucket; the limits that apply only to anonymous
sessions on public views; accountLimit at 6 000 / 6 001 ms; the static form's adapter refusals, write events
and parameters; adapter mistakes logged as failures; a view resolved on demand; register/unregister;
pageSession and viewState; the version path (0 and −1); a malformed head naming its field.

Equivalent, by class:

- Log level for ≥ 500 in `respond()`/`error()`: neither is ever called with a 5xx (the catch in `handle()`
  writes the 500).
- Fetch Metadata's `event` argument and its last line: every request reaching it already passed
  `site === undefined || site === 'same-origin'`.
- **The static form's own Origin and Fetch Metadata check (343, 344).** `handleEvent` refuses the same
  requests first (Fetch Metadata with `event = true` and `isSameOrigin`; a missing `Sec-Fetch-Site` is
  refused at 342 with its own message). It is a duplicate kept for the day the two paths split: no request
  can reach it with a failing value, so no test can kill these mutants. The refusals themselves are tested
  (`critical/gateway.test.mjs`, "static form: Fetch Metadata and Origin both required").
- `req.resume()` removed: Node drains an unread request body when the response finishes.
- Defaults of values that are always present (`req.url`, `content-type`, `errors[0]?.path ?? '$'`).
- The view-id regex before `resolveView`: identical to the protocol's ID grammar, already enforced.
- `?? ''` for the event id given to `checkEventAnswer`: a success answer's event id is not validated.
- `stateVersion` / `navigate` spread when undefined: JSON drops an undefined value.
- signInLimits: `{ throttled: false }` → `{}` (undefined is falsy), `throttled: true` on a refusal (unused),
  `spec?.` (defined whenever an identity was read).
- The timing label, the replay key's hash label, `dynamic.delete` in unregister (every path looks in `views`
  first), `v?.public`, the `else { res.end() }` after headers were sent, `i <= left.length` in
  constantTimeEqual (`undefined ^ undefined` is 0).
- Kills are not perfectly deterministic: the Mac and the benchmark machine disagreed on 4 of 896 gateway mutants, all
  of them equivalent (a hosted suite failing spuriously under load counts as a kill).

## policies (server authorization) — 434 / 450 (96.44 %), 16 survivors, all equivalent

Killed by tests added this sprint (`critical/policies-exact.test.mjs`): not-newer lock boundaries and a
number lock, the request hash's parameter, row shapes (not a list, key type and grammar, rows without
columns, a cell failing its column rule), what scope and lock functions receive, empty and local ids, the
load's version, undefined values and select options, a contract event without a definition, a handler that
returns neither changes nor a rejection, the version an answer carries, an authorize refusal, whole results.

Equivalent: the integer bound's `min !== undefined` → true (`n < undefined` is false); the empty `default:`
of inputProblem (falls through to `undefined`, falsy like `false`); `roles ?? []`; `policy?.` and `scopes?.`
(allowedBy refuses a missing policy first); `field.columns ?? []` in the scope walk (a rows field without
columns names no ref); the initial `changes([])` list; a refusal's `stateVersion` spread (only a conflict
carries a version); "no ops → clear the status zones" (toOps already clears every status zone unless a
success message set it).

## protocol — 1 215 / 1 239 (98.06 %), 24 survivors, all equivalent

- The encoders' `if (x !== undefined)` → true and encodeErrorResponse's optional members: JSON.stringify
  drops an undefined value.
- urlProblem's `value !== value.trim()`: whatever trim removes is `\s`, already refused.
- `typeof v === 'number' &&` → true in isInt/num: Number.isSafeInteger / isFinite never coerce.
- list's element path `''`: no element rule reads it. composeMessage's `ref.length < 1` (`ref[0]` undefined
  fails isInt) and its filler text (discarded when an argument is missing).
- decodeRows' optional chaining: reached only after the row, the zone and the cell count were checked.
- Observations (fail closed, not changed): errorRecoveryProblem reads inherited keys (`toString` gives an odd
  message; callers pass closed-list codes); a rows cell's length limit is its row input's `maxLength`, without
  its own 512 cap, safe because the manifest validator bounds `maxLength` to 1..512.

## projector — 451 / 460 (98.04 %), 9 survivors

Found while killing these mutants and fixed as **S11-8** (`61cf0fc`): a handler attribute after "/", a
`javascript:` scheme split by whitespace or hidden by character references, and a non-string item key.

Equivalent: the static list for other slot kinds → `['Stryker was here']` (never a forbidden pattern);
`tagEnd < 0` / `close < 0` → `<= 0` (both ≥ 1 by construction); `typeof value !== 'number'` in finite
(Number.isFinite is false for every non-number); itemLeftovers' typeof guard and `'string'` → `''` (`'x'.h`
is undefined); `zone.items ?? []` → `['Stryker was here']` (a string has no `disabled`); the last
`else if (kind === 'select')` → true (content parts exist only for the content kinds, all handled earlier).
Practically equivalent, not strictly: the status slot's "covers nothing" `[]` → `['Stryker was here']` (only
a zone property literally named "Stryker was here" would differ).

## sessions — 290 / 298 (97.32 %), 8 survivors, all equivalent

Killed by tests added this sprint (`critical/sessions-exact.test.mjs`): every expired row purged before an
eviction at both caps, and no purge below them; a sign-in never takes an anonymous session's room while
there is room; preloaded rows counted by kind; the cookie search past a part without "="; the store's kind;
the HTTP delegate's missing principal.

Equivalent: the `isSessionId` guards before a hash lookup or delete (no row has an invalid id's hash);
`sweeper.unref()` and `close()` (timer housekeeping).
