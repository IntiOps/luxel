# Luxel 0.6.0 release notes

Release date 2026-12-28. `0.6.0` is a minor release: the code of `0.5.0` with **graded containment**, first
delivery ([ADR-075](../adr/ADR-075-graded-containment.md): an operator refuses part of a running app on every
node, without a deploy or a restart), **a link in every document for a page whose runtime does not start**
([ADR-078](../adr/ADR-078-start-again-link.md); no script), and **one fix** for a page left open across a
deploy that changed its view. **It has source-breaking changes, types only**, listed by name under "Upgrading",
and it changes what a node does when it cannot read the build revocation list. **Every document changes**: it
is larger and its `style-src` has two more source expressions. The ten runtime module files are byte-identical
to `0.5.0`. The authoring API remains a draft. There is no external security review, and Luxel is not
"production ready"; nothing here claims WCAG or OWASP conformance. What the
[0.2.0 release notes](notes-0.2.0.md), the [0.3.0 release notes](notes-0.3.0.md), the
[0.3.1 release notes](notes-0.3.1.md), the [0.4.0 release notes](notes-0.4.0.md), the
[0.4.1 release notes](notes-0.4.1.md) and the [0.5.0 release notes](notes-0.5.0.md) say about the release
gates, what is not done yet and the known limitations still applies, with the changes below.

| npm dist-tag | Before 0.6.0 | After publication (expected) |
|---|---|---|
| `latest` | `0.5.0` | `0.6.0` |
| `beta` | `0.2.0-beta.2` | `0.2.0-beta.2` |
| `alpha` | `0.2.0-alpha.1` | `0.2.0-alpha.1` |

The tags after publication are expected, not verified until the packages are published: read them with
`npm view <package> dist-tags`. Install this release with `npm create luxel@0.6.0`.

## What changed since 0.5.0

All published Luxel packages and the starter's generated framework dependency pins move to `0.6.0`. The full
list is in the [CHANGELOG](../../CHANGELOG.md).

### Graded containment (ADR-075, first delivery)

An operator can refuse part of a running app on every node,
without a deploy and without a restart, and restore it the same way:

| Level | Command | Refused |
|---|---|---|
| Read-only | `luxel contain read-only --actor <label>` | Every event the manifest declares a write |
| One event | `luxel contain event <view> <event> --actor <label>` | That event of that view |
| One view | `luxel contain view <view> --actor <label>` | The view's page, state, events and parts |

Read-only goes by each event's declaration: it does not stop a sign-in the app declares a read (the starter's).
To stop new sign-ins while the sessions that exist keep working, contain the sign-in event
(`luxel contain event <view> <event>`): it is refused on every node, also as a static form.

`luxel release <entry-id> | --all --actor <label>` reverts. A node applies a change at its next read of the list
(`LUXEL_REVOCATION_POLL_MS`, default 5 s) and writes a confirmation; the command reports how many nodes applied
it. What is refused answers HTTP 403, code `CONTAINED`, with a fixed text. Nothing is computed or decided in the
browser, and this change adds no byte to it: the ten runtime module files are those of `0.5.0`, byte for byte
(below), and the starter's heaviest page is the same size.

The levels "one user" and "no new sessions" of ADR-075 are not in this release.

Containment is opt-in: an app that does not export `containment` from its bindings has none, and the commands
have nothing to write to. What it does not do is under "Known gaps".

### What is new on the wire, at start and in the logs, exactly

| Where | Before | In `0.6.0` |
|---|---|---|
| An event or a state request that is contained | (did not exist) | HTTP 403, `Content-Type: application/json; charset=utf-8`, body `{"e":"CONTAINED","m":"Esta acción no está disponible temporalmente.","r":"retry"}`. No `Retry-After`. The other headers are those of every event answer |
| The page of a contained view | (did not exist) | HTTP 403, `Content-Type: text/plain; charset=utf-8`, `Cache-Control: no-store`, the same sentence as the body, with the host's security headers |
| An answer in parts whose view or event is contained while it is being sent | (did not exist) | The answer (already 200) ends with one line holding the same refusal; the remaining parts are not sent |
| Protocol error codes | 14 codes | 15: `CONTAINED` is added, with recovery `retry`. The `vsa` field of every message stays `"0.9.0"` |
| `GET /healthz` body | `{"status","provenance"[,"jwks"]}` | `{"status","provenance","controls"[,"jwks"]}`; `controls` is `ok` or `stale`. The HTTP status rule is the one it was |
| A revocation list that cannot be read after start | Nothing was logged; the node served everything with the last list, without limit | `luxel.control.list` (warn, `reason: list-unreadable`, `list: revocations`, `staleMs`), repeated once a minute; `list-readable` at the first good read; past the ceiling `list-stale-ceiling` (error, once a minute) and every declared write answers 403 `CONTAINED` |
| `LUXEL_CONTROL_STALE_MAX_MS` | (did not exist) | Default `300000`. Refused at start (`LUXEL-S001`) when it is not a whole number, when it is under twice `LUXEL_REVOCATION_POLL_MS`, and when it is `0` under `LUXEL_ENV=production` (elsewhere `0` means no ceiling) |
| `LUXEL_REVOCATION_POLL_MS` | Default `5000`: the revocation list | The same default; the same timer now reads the containment list too |
| Start codes | — | `LUXEL-S066 (containment-writable)` and `LUXEL-S067 (containment-tables-missing-run-luxel-contain-init)` are new: the second is a host that binds a containment list whose tables do not exist, in any environment. `LUXEL-S004` gains the binding `containment` (several nodes, a list that is not shared) |
| The line `luxel.start` | `…, revocations` | gains `containment`: the list's kind, or `none` |
| Log events and reasons | — | Events `luxel.containment` and `luxel.control.list`. Reasons `containment-applied`, `containment-released`, `containment-expired`, `unknown-level`, `unknown-target`, `list-unreadable`, `list-readable`, `list-stale-ceiling`, `list-writable`, `ack-failed`, and on the refused request's own line `contained-read-only`, `contained-event`, `contained-view`, `contained-stale`. Fields `control` (the entry's level: `read-only`, `event`, `view`), `entry`, `active`, `staleMs`, `list`, `containment`. A line's `level` is its severity, as on every other line. No line carries a view, an event or a user |
| `luxel revoke <digest>` | Prints one line; records the digest and a time | Also takes `--actor <label>` and `--json` (`{"digest","store","actor"}`). Without `--actor` it still revokes, writes a warning to stderr and records `unset` |
| `luxel contain`, `luxel release` | (did not exist) | Exit 0: written, at least one node seen and every node seen applied it; 1: failed, nothing written; 2: usage, `--actor` missing included; 3: nothing to change; 4: written, not applied everywhere within `--wait` (default 15 000 ms); 5: written, not confirmed (no node was seen). `luxel contain --list` uses 0, 4 and 5 the same way. The command refuses a name outside the grammar and the reserved name `luxel.load` |
| The containment tables | (did not exist) | Created by `luxel contain --init` under an operator role. The list's table carries two constraints (`luxel_containment_id`, `luxel_containment_target`): a malformed target cannot be saved. A node that reads a malformed row applies nothing of that read and treats the list as unreadable |

### A page whose runtime does not start says so (ADR-078)

In `0.5.0`, when a module file the start needs did not arrive or was refused (a document still open across a
deploy, the network, an integrity refusal, a blocker), a Luxel DOM page stayed complete but inert and a Luxel
Visual page stayed blank, both without a word. Now the host (`@luxel-framework/gateway`) writes into every
document, after its views, one link to the page's own address, and one constant style that decides when it is
seen:

- **never on a page that starts**: the link is not rendered, and it is out of the accessibility tree;
- **8 seconds after the document** when a view never started (the core, the Canvas module or the semantic
  bridge did not arrive or was refused);
- **at once**, under the failure text, when a view's start failed (the manifest or the first state was
  refused);
- **not at all without JavaScript**: reloading would change nothing.

Its text is the framework's: `Reload the page`, or `Volver a cargar la página` on a page whose language is
Spanish. An app declares nothing for it and cannot change it. Its address is the page's address in the route
table; nothing of the request is written into it. **No script**: the link is plain markup and the rule is a
style keyed on the attribute `data-luxel-phase`, which the runtime already wrote in `0.5.0`. Nothing is
retried. The owner accepted the ADR as built on 2026-12-26.

Together with containment: an entry changes neither a document nor its policy, so a page under `read-only` or
an `event` entry carries the link like any other; the address the link asks for is refused like any other
request when its view is contained.

### What every document gains, measured

Every document of every app changes, whether or not the app uses a load in parts or containment. Measured with
the same request to a host of the `0.5.0` code and of this release (Brotli quality 11 of the body):

| Document | Raw | Brotli | Policy header | `style-src` hashes |
|---|---|---|---|---|
| Lab: static sign-in page (Luxel DOM) | 5 202 → 5 839 B (+637) | 1 798 → 1 935 B (+137) | +108 B | 1 → 3 |
| Lab: filled page of a session (Luxel DOM) | 5 006 → 5 653 B (+647) | 1 776 → 1 909 B (+133) | +108 B | 1 → 3 |
| Lab: composite page, two views (Luxel DOM) | 11 444 → 12 081 B (+637) | 2 546 → 2 685 B (+139) | +108 B | 1 → 3 |
| Lab: Luxel Visual shell, accessible | 1 777 → 2 427 B (+650) | 644 → 805 B (+161) | +108 B | 0 → 2 |
| Lab: Luxel Visual shell, pure | 1 485 → 2 140 B (+655) | 578 → 770 B (+192) | +108 B | 0 → 2 |
| Starter: sign-in page | 3 136 → 3 760 B (+624) | 1 192 → 1 339 B (+147) | +108 B | 1 → 3 |
| Test fixture: static sign-in page | 2 874 → 3 500 B (+626) | 1 109 → 1 257 B (+148) | +108 B | 1 → 3 |
| Test fixture: the page with pending values, answered whole | 1 851 → 2 478 B (+627) | 774 → 933 B (+159) | +108 B | 1 → 3 |
| Test fixture: document with pending values | 2 658 → 3 513 B (+855) | 1 022 → 1 132 B (+110) | +108 B | 2 → 4 |

Per document: +624 to +655 B raw and +133 to +192 B Brotli (+855 B raw and +110 B Brotli on a document with
pending values, whose two styles share text), and +108 B in the `Content-Security-Policy` header. Script: 0 B.
The Brotli size of a document that holds a session's tokens moves by a few bytes from one request to the next;
the two columns are two requests. The starter's other pages were not measured.

### Content-Security-Policy: what changes, exactly

`style-src` of **every** document has **two more source expressions** than in `0.5.0`:

- `'sha256-XP7QbS844RMRTkzQQFvRvzFYAlwpl5rpjut/9C3rXdg='`, the constant style that decides when the link is seen;
- the constant style inside `<noscript>`, which keeps the link unrendered without JavaScript:
  `'sha256-SDTN8jLm2gHZ1hzphvVWxge1lu1Zznt2yyuqBVeCzmU='`, or
  `'sha256-db66oBFkuXnG35EK3xYcNHy5vlwq1iJvNrK4+mIZjZo='` on a document with pending values.

On a document with pending values, the hash of the style that `0.5.0` added changes, from
`'sha256-YK0XaWSg8CbdDXBRfPu5U9y9ZJy6KNBU/YTY8Qigp54='` to
`'sha256-XwKHSYfQXj8Lbffd69grCCt96lDANrvVtGhkSz5WxUo='`: that style gained one rule.

Each value is the same for every app, page, session and request of this version. No directive is added or
removed, `script-src` is the same, and there is no `'unsafe-inline'` or `'unsafe-hashes'`. Containment adds
nothing to a document or to its policy. If you pin or compare the policy of your pages (a proxy rule, a monitor,
a snapshot test), expect these values on every document.

### Fixed: a page left open across a deploy that changed its view

**Before.** `luxel-host` read an event's input against the manifest of the build that is running before it
verified the page's view token. When a deploy had changed the shape of an event (a field added to its form, for
example), the request of a page still open from the earlier build was answered HTTP 400 `VALIDATION` with
recovery `none`: the page showed "Mensaje inválido ($[5])." and stayed as it was, on every further press.

**Now.** A request whose token does not verify is answered about its token, whatever its input is: HTTP 403
`TOKEN_INVALID` (401 `TOKEN_EXPIRED` for an expired one) with recovery `refresh`, the answer the protocol
gives for a page of an older build, and the page reads its state again. The same holds for the single-use form
token of a static view (a sign-in page left open); verifying it spends nothing.

Unchanged: a request whose token verifies and whose input the manifest refuses is `VALIDATION`, with the same
place in its text; a request with no token, or with a value that is not a token, is refused as before and no
key is used for it; an anonymous session on a private view is told `UNAUTHENTICATED` first. No check was
removed, and the wire format and the error codes of this fix are those of `0.5.0`. Its limit is under "Known
gaps".

### Runtime modules and sizes

- The ten runtime module files are byte-identical to `0.5.0`: the core is still `luxel-core.915e99a189c8.js`,
  23 977 B raw and 8 445 B Brotli, and `late` is `luxel-late.8fdbde6ae0c2.js`, 654 B raw and 372 B Brotli.
  Containment, the link and the fix are in the host; an unknown error code already showed the server's text.
- The starter's heaviest page with `late` is 9 573 B of its 9 574 B budget, as in `0.5.0`: 1 B to spare. No
  budget or ceiling changed.

### Tests of this repository only

A test that talks to a running host no longer blocks its own process on a synchronous child
(`tests/helpers/run-child.mjs`), and `scripts/lint-rules.mjs` has an eighth rule for it. Nothing in the
published packages changed for it.

## Measured and tested for this release

- The document sizes above, and the SHA-256 of the ten runtime module files against the packages of `0.5.0` on
  npm.
- The public types: the release gate's comparison of every export of the ten packages with the `0.5.0`
  packages on npm computes 26 breaks, the 26 exports named under "Source-breaking changes", each approved by
  the owner, and no other. Consumer programs written from the `0.5.0` documentation are frozen in
  `tests/types-compat/programs/0.5.0/` and compile against this release.
- Containment: every level and the order of its checks in process; a host with a list it cannot write; three
  nodes behind one PostgreSQL list (an entry and its release hold on every node within one poll, the command's
  counts, a node cut off from the list, an expiry with skewed clocks, the audit); pages in Chromium. Its
  mutation controls and its cost bench are not part of the release gate.
- The link: the address rule, the markup and the exact styles; every page of the lab and of the starter; the
  exact `style-src` and `script-src`; in Chromium, Firefox and WebKit a page that starts never shows it, through
  a load slower than the delay, and a page whose core, Canvas module, semantic bridge or manifest is missing or
  refused shows it when stated above.
- Containment and the link on one document: the same document and the same policy with and without an entry,
  the write of that page refused, and a contained page carrying no link.
- The fix: the deploy scenario on a host, for a session's page and for a sign-in page, and every kind of bad
  input against every kind of token in process, with the cases that did not change.
- The suites of the release gate ran on the release tree on Linux, as for `0.5.0`.
- No timing figure was re-measured: the measurement lab (`examples/bench`) was not run with the larger
  documents.
- NOT TESTED: what the browser shows a person whose page was told `TOKEN_INVALID` after a deploy (read in the
  runtime's source); a deploy that changes an event in another way than a field added to its form; a rolling
  deploy, or several nodes, for the fix; what a screen reader says when the link appears; a physical slow
  network (the delay is tested with requests held or aborted); the effect of the added bytes on paint timings;
  browsers other than the three engines of the release gate; a dynamic surface produced from query-string
  parameters; a composite page where one view shows the link of its load in parts and another never started;
  containment in front of a real incident, or with a store other than PostgreSQL and the list in memory; an
  application outside this repository compiled or run against `0.6.0`; the opt-in specs of reverse proxies in
  front of a load in parts (`npm run test:e2e:fronts`); everything the [0.4.0 release notes](notes-0.4.0.md)
  and the [0.5.0 release notes](notes-0.5.0.md) list as not tested.

## Upgrading

From `0.5.0`, pin every `@luxel-framework/*` package your app uses to `0.6.0`, re-run `npm install`, rebuild the
app, and run its tests. From `0.4.1` or earlier, read the [0.5.0 release notes](notes-0.5.0.md#upgrading) first.

**Read this before upgrading a deployment that uses build revocation:**

- **A node that cannot read the revocation list no longer accepts writes forever.** It keeps serving reads and
  pages with the last list it read. After `LUXEL_CONTROL_STALE_MAX_MS` (default 300000 ms) it answers 403
  `CONTAINED` to every declared write until it can read the list again (a sign-in the app declares a write
  included; one it declares a read is still accepted). A
  store outage longer than the ceiling therefore stops writes on every node at once. Raise the variable if your
  store's outages are longer and you prefer to keep writing; `0` (no ceiling) is refused in production.
- **`/healthz` gains the field `controls`** (`ok` or `stale`). The HTTP status does not change. A check that
  compares the whole body must admit the new field.
- **`luxel revoke` will require `--actor`.** In `0.6.0` a revocation without it works, warns on stderr and records
  `unset`. Add `--actor <label>` to your runbooks and jobs now. `luxel contain` and `luxel release` already
  require it.
- The revocation table gains three columns (`revoked_at_store`, `db_role`, `actor`), added by the table's owner
  on first use. A role that cannot alter the table still revokes, without those values.
- Containment is opt-in: export `containment` from the bindings and run `luxel contain --init` as an operator
  role. In production the host refuses to start if its own role can write the list (`LUXEL-S066`). See the
  [production guide](../guide/production.md#containment) and
  [incident response](../security/incident-response.md).

### Source-breaking changes

This repeats "Behaviour to review in an existing app" of the [CHANGELOG](../../CHANGELOG.md). A program written
for `0.5.0` can stop compiling at these two points, both types only; with both unions as they were in `0.5.0`,
the types gate computes no break in this release. Nothing else in the public types breaks one.

- **`ErrorCode` gains `'CONTAINED'`** (`@luxel-framework/protocol`; `ERROR_CODES` gains the same element). A
  program that has to name every code no longer compiles: an exhaustive `switch` over an `ErrorCode`, whose
  `default` assigns the code to `never` (TS2322, `Type '"CONTAINED"' is not assignable to type 'never'`), or a
  `Record<ErrorCode, …>` or another object type keyed by every code (TS2741, `Property 'CONTAINED' is missing`).
  Code that only reads a code, compares it (`code === 'STALE_VIEW'`), passes it on or calls `isErrorCode` is not
  affected. **Change:** add the `CONTAINED` case (or key). The code means that the action was refused because an
  operator has contained it (`luxel contain`), or because the node is past `LUXEL_CONTROL_STALE_MAX_MS` and
  refuses declared writes: HTTP 403 with a fixed text for the person. Its recovery is always `retry`: nothing is
  sent again by itself and no time is promised (no `Retry-After`); the person can send the same action again,
  and it is accepted once the entry is released.

  The exports whose type carries the union:

  | Package | Exports |
  |---|---|
  | `@luxel-framework/protocol` | `ErrorCode`, `ERROR_CODES`, `ErrorResponse`, `WireError`, `DecodedAnswer`, `isErrorCode`, `validateErrorResponse`, `checkEventAnswer`, `decodeEventAnswer` |
  | `@luxel-framework/runtime` (a hand-written transport's answers) | `Answer`, `Transport`, `TransportFactory`, `RuntimeOptions`, `createHttpTransport` |
  | `@luxel-framework/gateway` | `ViewAdapter`, `ViewEvent`, `ViewEventResult`, and with the same union `Bindings`, `GatewayOptions`, `loadViews` |
  | `@luxel-framework/server` | `ServerViewAdapter`, `createAdapterFactory`, `createViewAdapters` |
- **`LogEvent` gains `'luxel.containment'` and `'luxel.control.list'`** (`@luxel-framework/gateway`). A
  hand-written `Logger` that is exhaustive over `LogEvent` (a `switch` with a `never` check, a
  `Record<LogEvent, …>`) no longer compiles. **Change:** add the two cases. A logger that accepts any event is
  not affected. Carried by `LogEvent`, `Logger`, `GatewayOptions` and `createGateway`.

### Behaviour to review in an existing app

- **A node that cannot read the revocation list stops accepting writes** after `LUXEL_CONTROL_STALE_MAX_MS`
  (above). It applies to every deployment that binds a revocation list, with or without containment.
- **`/healthz` gains the field `controls`**, and the line `luxel.start` gains `containment` (above).
- **Every document changes**: it is larger (the link, two `<style>` elements, one of them inside `<noscript>`),
  so a test or a proxy that pins a page's bytes or its hash needs review. In `0.5.0` a page that did not use a
  load in parts had the document of the previous release; that now holds for manifests and runtime modules
  only.
- **Two more source expressions in `style-src` of every document** (above). The same for every app, page and
  request.
- **The hash of the style of a document with pending values changed** (above). On such a document whose
  runtime never started, the link shown after 8 seconds is now the page's own, not the link to `?whole`; once
  the runtime has started, the link to `?whole` behaves as in `0.5.0`.
- An app rule that matches an `[aria-live]` element following a view's element now also matches the element
  that holds the link. Do not style such elements.
- **A request whose view token does not verify is answered `TOKEN_INVALID` or `TOKEN_EXPIRED` even when its
  input is malformed** (it was `VALIDATION`). A client or a test that sent a malformed event with a stale or
  forged token and expected HTTP 400 now gets 403 or 401.

## Known gaps

**Graded containment.** The owner accepted the first delivery on 2026-12-26 as built, with three consequences
stated: a malformed row left in the store stops writes on every node past the ceiling; only the command
refuses a reserved name such as `luxel.load`, the lists do not; exit 5 means "written, not confirmed".
See "Graded containment" in [GAPS.md](../../GAPS.md). In short: controls are not disabled beforehand; a write
admitted before a node applied an entry commits; "no new sessions" is not a level yet (contain the sign-in
event); an isolated node of a revoked build still serves reads and pages; a node's confirmation is its own
statement, and a node killed without an orderly stop reads as pending for a minute; a node that keeps its list
because of a malformed row says only that the list is unreadable; the host's role still owns the revocation
table.

**The link of a page that does not start.**

- **The person waits 8 seconds, and the link cannot say what failed.** The 8 seconds are a constant, not a
  setting. A healthy page that needs more than 8 seconds to start shows the link until it has started.
- **Where the link sits before a view has started**: at the place its holder would have in the flow, without
  taking room. Below a view taller than the screen it is under the first screen, and in a `body` that centres
  its children it can overlap them.
- **On a dynamic surface produced from query-string parameters, the link asks for the surface's address without
  them.** Pages of views ignore the query string and are not affected.
- The text is English or Spanish only.
- **F-1. A failure after the first paint still replaces a page that was readable**: when the manifest, a part
  module, the resume block or the state is refused, the painted content is replaced by one line of text.
- **F-2. That failure text is not announced**: it has no `role="alert"` and is not inside a live region. The
  link under it is inside a polite live region.
- **F-3. That text is English for every app when the manifest or the first state fails** ("Unexpected error.").
  The link under it is in the page's language.
- **F-4. The transport cannot tell a network failure from an integrity refusal**, so a retry "only when the
  network failed" cannot be built as written. Nothing is retried.
- F-1 to F-3 need a change in the core, and the starter's heaviest page has 1 B left in its JavaScript budget.
  All of the above are in [GAPS.md](../../GAPS.md), "Open with a start that fails".

**The fix for a page left open across a deploy.**

- **The page is told to read its state again; it is not loaded again.** It keeps the manifest it was loaded
  with, so after reading its state it still sends the earlier form of the event the deploy changed, and that
  request, now with a token that verifies, is refused (`VALIDATION`, as any input the manifest refuses) until
  the person loads the page again.

**Earlier releases.**

- The known gaps of `0.5.0` still apply: see the [0.5.0 release notes](notes-0.5.0.md#known-gaps). On a
  document with pending values whose runtime never started, the link shown is now the page's own.
- The known limitations of `0.4.0` still apply, as the `0.5.0` notes changed them: see the
  [0.4.0 release notes](notes-0.4.0.md#known-limitations).

The known limitations of `0.2.0` still apply: see the
[0.2.0 release notes](notes-0.2.0.md#known-limitations).
