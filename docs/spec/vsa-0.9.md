# VSA 0.9 — Visual State Atlas

```text
Status:     Draft for external review (Sprint 11, 2026-12-01)
Version:    0.9.0
Replaces:   specs/VSA-0001-core.md (0.8.1) as the normative text; that file keeps the history
Reference:  packages/protocol (TypeScript), tests/fuzz/reference.mjs (an independent reference
            grammar written from this document), specs/fixtures (conformance fixtures)
Matrix:     specs/fixtures/must-matrix.json maps every requirement {M-…} to its fixtures or tests
Schema:     docs/spec/vsa-0.9.schema.json (JSON Schema 2020-12 of the wire messages; §2.1 has the ABNF)
```

## 1. Introduction

VSA is the protocol between a Luxel server (a **host** with its **gateway**) and the **runtime**
that runs in a browser. A view is compiled once into a public template, a slot map and a
**manifest**. Per request, the host fills the template and writes a **dynamic state** into the page.
The runtime resumes that page. It sends **events** and applies the **answers**.

VSA is deliberately not a programming language. It has a closed set of operations, a closed set of
fields, and no way to carry code, markup or URLs that execute (§12).

### 1.1 Conventions

The key words MUST, MUST NOT, REQUIRED, SHALL, SHALL NOT, SHOULD, SHOULD NOT, RECOMMENDED, MAY and
OPTIONAL are to be interpreted as described in BCP 14 (RFC 2119, RFC 8174) when, and only when, they
appear in all capitals. Each requirement carries an identifier in braces, `{M-…}`; the conformance
matrix names at least one fixture or test for each.

**Roles.** *Gateway*: the server side that decodes requests and encodes answers. *Runtime*: the client
side that decodes states and answers and encodes requests. *Compiler*: produces manifests and
templates. A *receiver* is whichever side decodes a message.

### 1.2 Terminology

| Term | Meaning |
|---|---|
| view | One screen, identified by a view id; one manifest |
| zone | A named part of a view that holds state (a text, an input, a list…) |
| slot | A hole of the compiled template, filled by the host from a zone's state |
| event | An intent the runtime sends (a click, a submit, a change of a row) |
| read | An event with no effect on stored data (`read: true` in the manifest) |
| write | Any other event: it has an effect, and an event id for idempotency |
| state version | A non-negative integer, derived by the server from what the view shows |
| view token | A MAC the gateway issues, binding the page to its view, build and session (§9) |
| form token | The view token of a static view: single use, no session (§11) |

## 2. Encoding

- Every message is a JSON text (RFC 8259) of at most 65 536 bytes in UTF-8. A receiver MUST refuse a
  larger one before parsing it. {M-ENC-1}
- A receiver MUST refuse a message whose JSON holds an object member named `__proto__`,
  `constructor` or `prototype` at any depth. {M-ENC-2}
- A receiver MUST refuse a message that is not valid JSON. {M-ENC-3}
- Objects are **closed**: a receiver MUST refuse a member it does not know at the position where it
  appears. {M-ENC-4}
- Numbers that are integers MUST be safe integers (|n| ≤ 2^53 − 1). A receiver MUST refuse a
  non-integer where an integer is required. {M-ENC-5}

### 2.1 Lexical grammar (ABNF, RFC 5234)

```abnf
view-id      = ALPHA-LC *62( ALPHA-LC / DIGIT / "-" )            ; also zone ids
item-key     = ( ALPHA-LC / DIGIT ) *31( ALPHA-LC / DIGIT / "_" / "-" )
event-id     = 16*64( ALPHA / DIGIT / "_" / "-" )
token        = 16*1024( ALPHA / DIGIT / "." / "_" / "-" )         ; view and form tokens
version      = number "." number "." number
number       = "0" / ( %x31-39 *8DIGIT )
error-code   = 1*32( %x41-5A / "_" )                              ; A-Z and "_"
ALPHA-LC     = %x61-7A
```

### 2.2 Plain text

A **plain text** is a JSON string such that:

- its length in UTF-16 code units is at most the field's limit (2048 unless stated);
- it contains no `<` immediately followed by a letter, `!`, `/` or `?`;
- it contains no character in U+0000–U+0008, U+000B–U+001F, U+007F–U+009F, U+202A–U+202E,
  U+2066–U+2069, U+2028 or U+2029.

A receiver MUST refuse a plain-text field that breaks any of these rules. {M-TXT-1} Plain text is
written into a page as text, never as markup (§12). {M-TXT-2}

### 2.3 Message references

A text field MAY be a **message reference** instead of a string: `[index, arg0, arg1, …]`.
`index` is a non-negative integer ≤ 255 into the manifest's `texts`, and each `argN` is a plain text
of at most 512 code units. The receiver composes the text by replacing each `{N}` (one digit, 0–9)
of the template with `argN`.

- A receiver MUST refuse a reference whose index has no template. {M-MSG-1}
- A receiver MUST refuse a reference with an argument whose placeholder `{N}` the template lacks.
  This covers any argument past the tenth: `{10}` is text, not a placeholder. {M-MSG-2}
- A receiver MUST refuse a reference that leaves a placeholder without its argument. {M-MSG-3}
- The composed text MUST be a plain text. Pieces that are plain alone can form markup together, and
  the receiver MUST refuse that result. {M-MSG-4}

## 3. The manifest

A `StaticManifest` describes a view: no user data, cacheable, served with Subresource Integrity.
Its members:

| Member | Required | Value |
|---|---|---|
| `vsa` | yes | `version` |
| `type` | yes | `"StaticManifest"` |
| `manifestVersion` | yes | `version` |
| `viewId` | yes | `view-id` |
| `title` | yes | plain text ≤ 256 |
| `requires`, `optional` | yes | capabilities `{ name, version-range }` (§10) |
| `trustDomain` | yes | `view-id` (reserved) |
| `dataClass` | yes | `public` / `internal` / `confidential` / `restricted` |
| `zones` | yes | 1–256 zone declarations: `zoneId`, `kind` (`text`, `money`, `input`, `action`, `status`, `link`, `collection`, `number`), and the kind's declaration |
| `events` | yes | ≤ 64 event declarations (§3.1) |
| `addresses` | no | the zone id of each slot index (compiled views) |
| `texts` | no | ≤ 256 message templates (placeholders `{0}`…`{9}`, dense from 0) |
| `extensions` | no | `"<capability>@<major>"` → payload, each validated by its capability's grammar |
| `fallbacks`, `messages` | no | renderer fallback; the runtime's own texts |

The full grammar of the manifest and its extensions is `packages/protocol/src/validate.ts` and
`packages/protocol/src/ext/`; its fixtures are `specs/fixtures/{valid,invalid}`.

- A receiver MUST refuse a manifest that is not valid against this grammar. {M-MAN-1}
- A `link` zone's `href` MUST be a same-origin absolute path or an `https:` URL. A receiver MUST
  refuse `javascript:`, `data:`, `vbscript:`, `file:` and `blob:`, also when hidden with case,
  whitespace or control characters. {M-MAN-2}

### 3.1 Event declarations

`{ event, fields, param?, read? }`: `event` is a dotted name; `fields` lists the inputs in order
(`{ name, type: text | money | rows }`); `param` (`{ type: "key", collection }`) says the event
carries an item key; `read: true` says the event is a **read** (§8).

- `read`, when present, MUST be `true`. {M-MAN-3}

## 4. The dynamic state

The host writes the state of each view into its page (the resume block) and answers
`GET /_luxel/view/<view-id>` with it:

```json
{ "vsa": "0.9.0", "type": "DynamicState", "viewId": "…", "stateVersion": 0, "viewToken": "…", "zones": { "<zone-id>": ZoneState } }
```

All six members are REQUIRED and no other member is allowed; `zones` holds at most 256 entries, each
key a `view-id`. A `ZoneState` (decoded form) has at least one of:

| Member | Value |
|---|---|
| `text` | plain text ≤ 2048 |
| `value` | plain text ≤ 512 (an input's value) |
| `overlay` | plain text ≤ 512 |
| `disabled` | boolean |
| `status` | `idle` / `processing` / `error` / `success` |
| `amountCents` | safe integer (money is always integer cents) |
| `number` | a finite number, or a list of ≤ 512 finite numbers |
| `items` | ≤ 512 items (below), keys unique |

An **item** has `key` (`item-key`) and at least one of: `text` (a plain text, or a list of ≤ 16 plain
texts, one per text slot of a row), `disabled`, `values` (≤ 16 plain texts ≤ 512), `numbers` (≤ 16
finite numbers), `enums` (≤ 16 integers 0–7).

- A receiver MUST refuse a dynamic state that breaks this grammar. The runtime and the gateway MUST
  reach the same verdict on every state. {M-STATE-1}
- A state's text is written into the page as text. The host escapes every slot by its kind, and a
  slot never holds an id, a name, a style, an event handler attribute, a URL, `srcdoc` or
  `formaction`. {M-STATE-2}

## 5. Requests

`POST /_luxel/event`, `Content-Type: application/json`, the body a JSON array. The page's stable
context travels in headers:

| Header | Value |
|---|---|
| `Avt` | the page's view token (for a static view, a form token) |
| `X-CSRF-Token` | the session's CSRF token (empty for a static view) |
| `Origin` | set by the browser |

The body has two shapes, and the manifest decides which applies:

```text
write = [ version, view-id, event-index, event-id, state-version, inputs ]
write = [ version, view-id, event-index, event-id, state-version, inputs, item-key ]   ; param
read  = [ version, view-id, event-index, state-version, inputs ]
read  = [ version, view-id, event-index, state-version, inputs, item-key ]             ; param
inputs = [ input* ]   ; one per declared field, in order
input  = plain-text (≤ the field's maxLength, ≤ 512)
       / [ [ item-key, plain-text* ]* ]        ; a rows field: ≤ maxItems rows, keys unique
```

- The gateway MUST read the event index first. It MUST then decode the rest of the body with the
  shape of that event: a read without an event id, a write with one. {M-REQ-1}
- The gateway MUST refuse a read that carries an event id, and a write that carries none. {M-REQ-2}
- The gateway MUST refuse an event index the manifest does not declare, an input count other than
  the declared fields, an input that is not plain text within its limit, a parameter on an event
  that declares none, and a missing or invalid parameter on one that declares it. {M-REQ-3}
- The gateway MUST refuse a request whose `vsa` is not compatible (§10) with `INCOMPATIBLE` and
  recovery `full-sync`. {M-REQ-4}
- The view token MUST travel only in the `Avt` header. The gateway MUST refuse an event whose URL
  has a query string. {M-REQ-5}
- The runtime MUST encode a read without an event id and a write with one, so that the gateway
  decodes exactly the request the runtime meant. {M-REQ-6}

## 6. Answers

### 6.1 Success

```text
success = [ state-version, [ op* ], extras? ]       ; ≤ 256 ops
op      = [ address ]                                ; clear
        / [ address, state ]                         ; set (a wire state, below)
        / [ address, item-key, item-state ]          ; item: update one item
        / [ address, item-key, 0 ]                   ; remove one item
        / [ address, item-key, item-state, after ]   ; insert after `after` ("" = first)
        / [ address, item-key, 0, after ]            ; move after `after`
address = slot index into `addresses` (compiled views) / zone id (views without addresses)
extras  = { "t"?: token, "n"?: view-id, "r"?: 1 }    ; new view token, navigate, replayed
```

A wire state uses short members: `t` text (a text or a message reference), `d` disabled, `s` status
(`i`, `p`, `e`, `s`), `v` value, `a` amountCents, `o` overlay, `n` number, `l` items. A wire item uses
`k` key, `t` text(s), `d`, `v` values, `n` numbers, `e` enums. After decoding, states and items obey
§4.

- A receiver MUST refuse an address the view does not have. {M-ANS-1}
- A receiver MUST refuse two ops on the same zone, or on the same item. It MUST also refuse an item
  op mixed with a `set` or `clear` of the same zone. {M-ANS-2}
- The state of an item op MUST NOT carry `k`: the op names its item. {M-ANS-3}
- A `set` MUST carry a non-empty state, and an item state at least one member besides its key.
  {M-ANS-4}
- A receiver MUST refuse an unknown member of `extras`, a malformed token or navigation target, and
  `r` other than `1`. {M-ANS-5}
- An empty op list is valid: nothing changed (a poll); the version is still checked. {M-ANS-6}

### 6.2 Errors

```text
error = { "e": error-code, "m": text (≤ 512), "r": recovery, "v"?: state-version, "w"?: retry-ms }
recovery = "none" / "retry" / "refresh" / "full-sync";   retry-ms = 0–3 600 000
```

| Code | Recovery it demands |
|---|---|
| `STATE_CONFLICT`, `TOKEN_EXPIRED` | `refresh` |
| `STALE_VIEW` (Luxel 0.2.0) | `none` |
| `CONTAINED` (Luxel 0.6.0) | `retry`, without `w`: the action is contained by an operator; the same send may be repeated later |
| `INCOMPATIBLE` | `full-sync` |
| `RATE_LIMITED` | `retry`, with `w` |
| `TOKEN_INVALID`, `VALIDATION`, `UNAUTHENTICATED`, `FORBIDDEN`, `PAYLOAD_TOO_LARGE`, `INSUFFICIENT_FUNDS`, `IDEMPOTENCY_MISMATCH`, `NOT_FOUND`, `INTERNAL` | any of the four (the gateway sends `none` or `refresh`) |

- A gateway MUST send only the codes of this table, with the recovery each demands. It MUST check
  its own answers against this grammar before sending them. {M-ERR-1}
- A runtime MAY check a code only by its form (`error-code`). It MUST refuse a malformed code, an
  unknown member, a message that is not a plain text ≤ 512, or an invalid recovery. {M-ERR-2}

## 7. The life of a view (runtime state machine)

```text
            mount()                 state ok, page resumed
 created ───────────► loading ─────────────────────────► mounted ◄──────────┐
                         │ invalid state / manifest            │ intent      │ answer applied
                         ▼                                      ▼             │ (or an error shown)
                       failed                                 busy ───────────┘
                                                                │ network error: same event id kept (writes)
 any ──unmount()──► unmounted ──dispose()──► disposed           │ TOKEN_* / STATE_CONFLICT: refresh → mounted
                                                                │ INCOMPATIBLE: full-sync (page reload)
```

- While **busy** the runtime MUST NOT send another event of the same context. A second intent is
  dropped, except a row's change, which waits. {M-SM-1}
- After a network failure, the retry of a **write** MUST carry the same event id, and an edited
  payload MUST get a new id. A read carries none. {M-SM-2}
- On `refresh` the runtime MUST fetch the view's state again (`GET /_luxel/view/<id>`) before the next
  event. On `full-sync` it MUST load the page again. {M-SM-3}
- The runtime MUST NOT re-create, re-render or remove a node of the page the server painted when it
  mounts (it resumes, it does not hydrate). {M-SM-4}

## 8. Reads and writes

- A **write** MUST carry an event id. The gateway MUST claim it, with a hash of the request, in the
  same transaction as the effect: the same id with the same request gets the stored answer
  (`r: 1`), with another request `IDEMPOTENCY_MISMATCH`, never a second effect. {M-RW-1}
- A write MUST compare the version the person saw with the current version under lock, in the same
  transaction (`STATE_CONFLICT`, recovery `refresh`). {M-RW-2}
  (Reference implementation, ADR-068: under the lock scope the view declares; every applied write moves the version.)
- A **read** has no effect. The gateway MUST run it without a claim and on a read-only context.
  Repeating a read MUST NOT change stored data. {M-RW-3}
- A read MUST pass every other check of an event: session, CSRF, Origin, Fetch Metadata, the view
  token, the roles of its policy, the object scopes of its references, the rate limit and the
  grammar. {M-RW-4}

## 9. Context binding

A view token is `v2.<kid>.<iat>.<exp>.<mac>`. The MAC is HMAC-SHA256 over
`v2|kid|viewId|buildId|sessionBinding|iat|exp`, truncated to 128 bits. `buildId` is the hash of the
view's manifest followed by the build digest (ADR-048). `sessionBinding` is derived from the session
id and never reveals it.

- The gateway MUST verify the view token of every event against the event's view, the current build
  and the request's session, and refuse an expired one (`TOKEN_EXPIRED`) or any other mismatch
  (`TOKEN_INVALID`). {M-CTX-1}
- The gateway MUST resolve every index, address, row and version of a request against its own
  manifest and state, never against what the request claims. {M-CTX-2}
- Every id an event carries (its parameter, a select's value, a column of a rows input) that names a
  resource MUST be checked against the session by the app's scope function before the handler runs.
  An id of another scope MUST get exactly the answer of an id that does not exist. {M-CTX-3}
- On a session view, the gateway MUST refuse an event without a valid CSRF token for the session, or
  with an `Origin` that is not the host. When the browser sends Fetch Metadata, it MUST refuse
  anything but `same-origin`. {M-CTX-4}

## 10. Versions and capabilities

Protocol versions are semantic. Two versions are **compatible** when their majors are equal and,
for major 0, their minors are equal too. A manifest `requires` capabilities with version ranges
(`^`, `~`, exact); a runtime `provides` capabilities.

- A view MUST NOT mount when a required capability is missing, or present in a version outside its
  range. {M-VER-1}
- A gateway MUST answer a request of an incompatible version with `INCOMPATIBLE`. This holds for a
  pre-0.6 object request too, in the format that client reads. {M-VER-2}

## 11. Static views and form tokens

A view declared static is served as one page for everyone, without a session. Its resume block holds
an empty CSRF token and a placeholder view token. Before each event the runtime fetches a **form
token**: `f1.<kid>.<nonce>.<iat>.<exp>.<mac>`, a MAC over the view, the build, the nonce and the
times, valid for 2 minutes.

- A static page's answer MUST NOT open a session or set a cookie. {M-ST-1}
- The gateway MUST refuse an event of a static view unless `Sec-Fetch-Site` is `same-origin` and
  `Origin` names the host (both required). {M-ST-2}
- The gateway MUST verify the form token (signature, view, build, key, expiry) and MUST spend its
  nonce once: a second use is refused whatever the first answer was. {M-ST-3}
- The gateway MUST apply a sign-in limit per client address and per account. {M-ST-4}
- A successful sign-in MUST create a new session id and drop any session the request carried.
  {M-ST-5}
- A static view's load MUST NOT receive a session. {M-ST-6}

## 12. The capability budget: VSA is not a language

VSA carries values and a closed set of operations. Nothing in it is evaluated.

- The operations are exactly `set`, `clear`, `item`, `remove`, `insert` and `move` (§6.1). The zone
  state members, the item members and the error codes are exactly those of §4, §6.1 and §6.2. Adding
  one requires a new version of this specification. {M-CAP-1}
- A conforming runtime MUST NOT evaluate code: no `eval`, `Function`, string timers, `innerHTML`,
  `outerHTML`, `insertAdjacentHTML` or `document.write`. It MUST import nothing but the modules its
  page declares, from a closed list. {M-CAP-2}
- A runtime MUST write texts as text (`textContent`, `setAttribute` of non-executing attributes,
  `fillText`), never as markup. {M-CAP-3}

## 13. Security considerations

- **The browser is not trusted.** A user can read and send anything their page can. Every decision
  is the server's. The tokens bind a request to its page and session; they do not authenticate it.
- **Cross-site requests.** Session cookies are `__Host-`, `HttpOnly`, `Secure`, `SameSite=Strict`.
  Events need Origin, the CSRF token (session views) or Fetch Metadata (static views), and two
  things a cross-origin page cannot send without a preflight the gateway never grants: the `Avt`
  header and a JSON body.
- **Injection.** No markup, script or executable URL travels (§2.2, §3, §12). Pages are filled by
  slot kind with escaped text, under a CSP that lists only the runtime's hashes, with Trusted Types
  set to `none`.
- **Replay.** Writes are idempotent by event id in the effect's transaction. Reads have no effect.
  Form tokens are single use, and the store of spent nonces fails closed when full.
- **Caching.** Filled pages, states and answers are private (`no-store`, `Vary: Cookie`). Static
  pages are public, hold no user data, and their loads have no session.
- **Provenance.** A production host serves only a build signed by a trusted key. A build can be
  revoked; its tokens then fail on every node (ADR-048).
- **Resource use.** Every list, text, op count and message size is bounded, so a request's cost
  grows linearly with its declared size. Rate limits apply per session and per address.
- **What VSA does not do:** protect data from the user's own browser, authenticate people (the
  app's), or keep a page fresh without a request (there is no push).

## 14. Changes from 0.8.1

- Reads carry no event id; the manifest marks them `read: true` (ADR-050).
- An item op's state carries no key (§6.1, M-ANS-3); a message reference has at most ten arguments
  (M-MSG-2). Both were accepted before and were found by differential fuzzing (Sprint 11).
- A runtime reports that an answer was refused; the reason text is optional.

## 15. Answers in parts (0.9.1, proposed with ADR-072)

Transport only: the grammar of an answer and of a zone state is unchanged and bodies keep `vsa: "0.9.0"`.
Requirement identifiers and conformance vectors are assigned when ADR-072 is accepted; until then this section
describes what the reference gateway and runtime of the `0.3.0` branch do.

- The answer to a **read** event may be `200` with `Content-Type: application/x-ndjson` and the header
  `X-Luxel-Parts: n` (`n >= 1`). Its body is `n + 1` lines, each one answer in the wire encoding of §2 followed by
  a line feed. It is not compressed and has no `Content-Length`.
- Line 1 is the answer of the event. A zone whose value is still to come is `set` to its empty value with
  status `processing` (**pending**).
- Each later line holds only `set` ops, with the state version of line 1 and status `idle`, for zones line 1
  left pending. A later line may instead be an error answer; nothing follows it.
- A client applies a line only while the read that asked for it is still the one in flight. A body that ends
  before `n` later lines (or an error line) is a failed read. When the read in flight changes, a zone still
  pending is emptied.
- An answer without parts is exactly the 0.9.0 answer. A write's answer and a view's state are never in parts.
- A gateway checks every line as it checks an answer, and checks the session again before each later line.

## 16. The load again (0.10.0, ADR-073)

Reserved names and the meaning of one event; the grammar of every message is unchanged and bodies keep
`vsa: "0.9.0"` (a 0.9 peer and a 0.10 peer exchange the same messages). Conformance vectors:
`specs/fixtures/valid/34-manifest-load-again.json`, `specs/fixtures/invalid/94` to `97`.

- Three names are **reserved** in a manifest: the event `luxel.load`, the zone `luxel-load` and the zone
  `luxel-load-status`. A manifest declares none of them, or all three in exactly this shape: the zone
  `luxel-load` of kind `action` with `action: { event: "luxel.load", statusZone: "luxel-load-status" }` and no
  other member; the zone `luxel-load-status` of kind `status` and no other member; the event
  `{ event: "luxel.load", fields: [], read: true }`. No other zone names the event or the status zone. Any other
  use is an invalid manifest.
- Neither zone has a slot, so neither is in `addresses`: no answer sets them. A client shows the failure of the
  event in the status zone as it does for any action.
- `luxel.load` is a **read** whose handler is the view's load. Its answer is the view's state as `set` ops, and may
  be in parts (§15): line 1 holds the values the load gave settled and marks the others pending; later lines
  set them. A server refuses it for a static view and authorizes it as it authorizes the view's state.
- A **document** of a view may hold a zone whose value the load left pending as its empty value with no status.
  Such a document carries, inside the view's context element, one hidden `button` with `data-zone="luxel-load"`
  and one empty element with `data-zone="luxel-load-status"`; a client presses the button once at start. A
  document without them holds every value.
- A document asked with the query entry `whole` holds every value and none of the above.
- A server may give a client that received a document without pending values the manifest without the three
  declarations (and without a `zone.action` or `zone.status` requirement only they caused).
