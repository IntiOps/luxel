# C3 — route parameters and links to a record: the orchestrator's design draft

- **Status: PROPOSAL, 2026-12-03. Nothing built.** Written before reading Codex's independent proposal
  (`c3-route-parameters-codex.md`), as the scheme's protocol asks. The comparison, the security review and the
  amendment text for the owner come after both exist. Nothing of C3 merges before the owner decides on the
  amendment of ADR-058 point 4 (`docs/sprints/12.3-disagreements.md`, entry 1; owner, 2026-12-03).
- **Row (frozen, `docs/criteria-12.3.md` C3):** "Typed route parameters, checked by the view's policy and scope
  function like event parameters. Opening a pilot record: an `<Action>` that writes a selection → a link, 0
  writes to read a record; SEC: a parameter outside the scope or outside its grammar is refused (tests)."
- Statements about the code marked **TO VERIFY** were read, not run.

## 1. The conflict, stated once

ADR-058 point 4: "Never a slot… The address cannot depend on data or on the request." The security checklist:
"no data in an `href`, `src` or URL". Row C3 asks for a **link** that opens **one record**. An address that
names a record depends on which record it is. So one of three things has to give: the link (keep an action),
the "0 writes" (keep the selection), or the absoluteness of point 4. The criterion fixes the first two. What
remains is to make the exception to point 4 so narrow that what point 4 protects is still protected.

What point 4 protects (ADR-058, context): "a URL is the most dangerous attribute an HTML template can hold
(`javascript:`, another origin, an open redirect, a value taken from data)". The dangers are: a scheme, a host,
a path chosen by data, a query or fragment chosen by data. An address can vary per row without any of these
if the varying part is **one path segment whose grammar cannot express them**.

## 2. The design

### 2.1 Declaring the route (attaches to C5's route table)

```tsx
export default screen('contact', (s) => ({
  route: { path: '/contacts/:id', params: { id: ref('contact') } },
  …
}));
```

- One parameter per route in 0.1, and it is the **last** segment. (More segments multiply the cases of the
  address grammar for no pilot need; the table's shape allows more later.)
- The parameter's type is a scope kind (`ref('<kind>')`), the same declaration an event's `param` uses. A
  route parameter that names no record (`local()`) is refused in 0.1: a page that varies by a free key is a
  query, and queries are state (a search field), not addresses.
- The parameter's **grammar is the protocol's item-key grammar**, `[a-z0-9][a-z0-9_-]{0,31}`
  (`packages/protocol/src/validate.ts`, `ITEM_KEY`), not a grammar the app chooses. Reason: it is the grammar
  the protocol already enforces on every item key, and it contains no `/`, `.`, `:`, `?`, `#`, `%`, `\`,
  uppercase letter or space: no scheme, no host, no dot segment, no query, no fragment, no encoding to decode,
  no case to fold. An app whose record ids do not fit it maps them on the server (as it must already do to use
  them as item keys).

### 2.2 What the host does with `GET /contacts/abc123`

In this order; each refusal says nothing about the others:

1. **Path match against the route table** (exact, C5's normalization). The parameter segment is matched by the
   grammar above, as a whole segment. No match: 404, the same response as any unknown path.
2. **Session**, as for any view: a view that needs a session answers as it does today without one (the
   redirect to the sign-in view; the destination is the fixed sign-in view, the requested path is not carried
   in the redirect unless C5 already defines how, and never as a free URL).
3. **The view's load policy** (roles): refused as today.
4. **The scope function** of the parameter's kind, with the session and the value: the same function the
   gateway calls for an event's `param` before a handler. Refused → **404 with the same body and headers as
   step 1**: a signed-in user of another tenant cannot tell "exists, not yours" from "does not exist" by the
   response. (Timing is not claimed equal: the scope function may query; say so, do not claim.)
5. **The load**, with `ctx.params.id` typed `string`. A load that finds nothing answers "not found" through
   an API of the context (`ctx.notFound()`), which is the same 404.
6. The filled page is private as every filled page is (`Cache-Control: no-store`, `Vary: Cookie`). The
   template of the record's view is the public, hashed one, the same for every record and every user.

No new GET route "for business data" in the sense of the checklist: this is a page load, with the page's
checks, not an API. But it **is** a new kind of GET whose path carries an identifier, and the ADR must say so.

### 2.3 The link in a row: the address is the item's key, in a fixed frame

```tsx
<Collection for={state.contacts.rows} …>
  {(item) => (
    <Row>
      <Link to={contact} param={item.key}>{item.name}</Link>
    </Row>
  )}
</Collection>
```

- `to` is a screen (an import, checked at build), `param` can only be **`item.key`**: the key of the row the
  link is in. Not another field, not a state path, not an expression, not a literal built from data.
  Outside an item template `param` takes a string literal checked against the grammar at build (a fixed link
  to a fixed record: seldom useful, but it is not data).
- The compiler writes, in the item template, a new typed hole: **`link`**. The projector fills it with
  `href="<pre><key>"`, where `<pre>` is fixed markup text written by the compiler (the route's path up to the
  parameter, made relative or absolute as C5 decides for every link) and `<key>` is **the item's key, the same
  value the hole `key` already writes into `data-key`**. The hole has no value of its own: it cannot be bound
  to anything else. This mirrors the existing `number` hole ("a finite number inside its attribute, fixed text
  around it").
- **Nothing new travels in the protocol.** An item's key is already in every item operation
  (`item`, `insert`, `remove`, `move`) and is already validated against `ITEM_KEY` by the decoder. When an
  answer inserts a row, the runtime instantiates the item template as it does today and writes the key where
  the template says: now in two places (`data-key` and the link's `href` after its fixed prefix). **TO
  VERIFY:** how the runtime writes a `number` hole's `pre + value + post` without an arithmetic operator
  (`tests/conformance/no-client-compute.test.mjs`); the link hole must be written the same way. If it cannot
  be, the alternative is that the fixed prefix lives in the template's `href` and the key is appended by the
  same primitive that writes `data-key`: to settle by reading the DOM module, not here.
- The handler does not know about the link. The server decides which rows exist and what their keys are; the
  page shows a link per row because the template says so.

### 2.4 What the static checks can still prove

- **Compiler:** `param` is `item.key` or a literal (new diagnostic for anything else, next to LUXEL-E028 and
  E043); `to` is a screen whose route has a parameter (and a link without `param` to such a screen is an
  error); the kind of the collection's keys is declared and **equals** the kind of the route's parameter
  (`collection({ key: ref('contact') })` ↔ `params: { id: ref('contact') }`): a list of invoices cannot link
  its keys into the contacts route.
- **Structural markup check (ADR-054; protected, the change is a "Changes to security tests" commit):** `href`
  keeps exactly two forms. In static markup: today's rule (a view id, or C5's fixed path). In an item
  template: the `link` hole, whose `pre` must be the path prefix of a route **in the route table** that takes
  one parameter. No other attribute becomes URL-valued; no `target`, `rel`, `ping`, `download`.
- **luxel-host at start:** every `link` hole's prefix names a parameterized route it serves, or it does not
  start (as for links today).
- **Projector:** refuses a key outside `ITEM_KEY` where it becomes markup (it does today for `data-key`); the
  same refusal covers the `href`.

### 2.5 What an attacker can and cannot do

- *Controls a record's data (name, any field):* nothing new. No field reaches an address; only the key does.
- *Controls a record's key:* the key must already satisfy `ITEM_KEY` or the page is refused. Within the
  grammar the worst key is another record's key: the link then points at that record's address, and the
  host's step 4 refuses it if it is outside the reader's scope. The link is an address, not a capability.
- *Edits the link in their own browser, or types an address:* same as above: step 4.
- *Gets a victim to follow a link to a record:* the victim sees a record they are allowed to see, or a 404.
  A GET changes nothing (0 writes: the criterion; a test asserts the event store and the session's state
  are unchanged after the load).
- *Reads the id elsewhere:* an id in a path is in the browser's history, in proxy and server logs, and in the
  `Referer` of requests the page makes. The host sends `Referrer-Policy: no-referrer`
  (`packages/gateway/src/support.ts`), which covers the third; the first two are inherent in having an
  address, which is what C3 asks for. **Ids in addresses must therefore not be secrets**, and the guide says
  so: an id that is a secret (a reset token, an unguessable share key) does not go in a route parameter.

### 2.6 What changes in the rules, and the amendment to propose

ADR-058 point 4, amended text (the narrowest I can write):

> 4. **Never a free slot.** No slot writes an address from state or from the request. One typed hole exists,
>    in item templates only: `link`, which writes `href` as a fixed prefix, written by the compiler and equal
>    to the path of a route of the route table that takes one parameter, followed by **the key of the item
>    the link is in** and nothing else. An item key matches `[a-z0-9][a-z0-9_-]{0,31}`: it cannot hold a
>    scheme, a host, a path separator, a dot segment, a query, a fragment or an escape. The hole carries no
>    value of its own; the address of a link therefore depends on data only through which row it is in.
>    Following the link is a page load with the page's checks: session, the view's policy, and the scope
>    function of the parameter's kind, before the load.

And the checklist line: "no data in an `href`, `src` or URL, **except an item's key as the last path segment
of a link to a route that declares it (ADR-058 point 4)**".

### 2.7 What I would not build

- A slot that writes any other part of an address, a query string, a fragment, or an address on any element
  other than `<a>` in an item template.
- Parameters with an app-chosen grammar or more than one segment, in 0.1.
- A link whose parameter comes from a field other than the row's key: it would be an address chosen by
  arbitrary data, which is what point 4 exists to prevent.
- Links in dynamic surfaces and in Luxel Visual (ADR-058 point 5 stands): a record link exists in compiled
  DOM item templates only. Visual keeps the action. That is a real limit of the Canvas line and goes to
  GAPS.md, not hidden.
- "Return to where I was" by carrying a URL in a parameter (open redirect).

## 3. Alternatives considered

| Alternative | A link? | 0 writes? | Why not |
|---|---|---|---|
| **(b) A fixed `href` and a same-origin GET form per row** (`<form method="get" action="contact"><button name="id" value="…">`) | No: a button. No middle-click, no "copy link address", a crawler does not follow it | Yes | Does not meet "→ a link". The id still ends up in the URL (as a query), so it removes nothing from §2.5 and adds a query grammar |
| **(c) An opaque token issued per session instead of the id** | Yes | Yes if stateless (signed), no if stored | The address stops being an address: it cannot be bookmarked across sessions or shared with a colleague who has access. It is still "data in an href". It hides ids that are not secrets at the price of a new signed-token surface |
| **(d) Keep the action and its write, then redirect to an address** | No | No | Meets neither half |
| **(e) The whole address travels as a typed value** (`href` slot with a URL grammar checked by the decoder and the projector) | Yes | Yes | A value of its own means a second thing to keep in step with the key and a grammar for paths in the protocol. §2.3 gets the same result with no new value in the protocol |
| **(f) The address relative to the list's own path** (`href="abc123"` from `/contacts/`) | Yes | Yes | No prefix at all, so the hole is the key alone, which is the simplest possible; but it forces every record route to be the list's path plus one segment and makes a trailing slash significant. Kept as the fallback if the runtime cannot write a prefix without arithmetic (§2.3, TO VERIFY) |

## 4. Tests to require before this merges

Each with its control (the same request with a valid, in-scope key succeeds).

1. A key of another tenant → 404, byte-identical to an unknown path's 404 (status, headers except date, body).
2. A parameter outside the grammar (uppercase, `.`, `..`, `%2e%2e`, `%2F`, an empty segment, 33 characters, a
   trailing slash, `;x=1`, a NUL, non-ASCII) → the same 404; the scope function and the load are **not called**
   (spied).
3. The scope function is called **before** the load, and the load is not called when it refuses.
4. A role without the view's load policy → refused as for a view without parameters; no scope call.
5. 0 writes: after opening a record, the event store, the idempotency store and the session's state are
   unchanged (the criterion's count).
6. Markup check: an `href` hole anywhere but `<a>` in an item template; a `link` hole whose prefix is not a
   parameterized route of the table; a prefix with a scheme, `//`, `..`, a query or a fragment; a second
   URL-valued attribute — each refused.
7. Compiler: `param={item.name}`, `param={state.x}`, `param={'a' + item.key}`, a kind mismatch between the
   collection's key and the route's parameter, a missing `param` → each its diagnostic.
8. Projector and decoder: a state or an operation with a key outside the grammar is refused where it becomes
   markup; the differential markup fuzzer generates record links (as it did for links in 12.1).
9. Two users' templates are byte-identical; the filled page is `no-store`; `Referrer-Policy` is present on
   the record page.
10. The runtime: an inserted row's link has the address of its key; the DOM modules still contain no
    arithmetic operator; module hashes that change are listed, and the claims that depend on them are
    measured again or withdrawn (criteria rule 7).
11. Without JavaScript: the link opens the record (E2E), in a new tab too.

## 5. Claims that must not be made

- Not "ids are hidden" or "addresses are unguessable": an address names a record; access is decided by the
  scope function at every load.
- Not "the 404 for another tenant's record is indistinguishable": the response is the same; timing is not
  measured.
- Not "no data in any URL": after this change one kind of datum, an item's key, is in one place of one kind
  of URL, and the documents say exactly that.

## 6. Cost and order

It depends on C5 (the route table) for the path forms. It changes: the server's screen declaration (route
params), the compiler (`<Link param>`, the `link` hole), the slot-map grammar of the protocol's extension
(one new item part: **a protocol extension change**, with its version), the projector, the DOM runtime module
(a changed hash: rule 7), the markup check (protected), the host's page routing, the guide and ADR-058.
That is the largest row of Phase 1 after D4; it should not be started before the owner's decision on the
amendment.
