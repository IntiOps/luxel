# Collections

A `Collection` is a keyed, dynamic list. Its items arrive in the server state; the view only declares
the item template and an upper bound. Tables, pagers, lists of bars and order lines are all
collections.

## The basics

```tsx
<Collection bind="contacts.rows" itemKey="id" maxItems={5} as="tbody" label="Contacts">
  {(c) => (
    <Stack as="tr">
      <Text as="td">{c.name}</Text>
      <Text as="td">{c.email}</Text>
    </Stack>
  )}
</Collection>
```

```ts
// contract
rows: collection({ key: 'id', fields: { name: text(), email: text(), added: text() } }),
```

```ts
// load
return ctx.snapshot(version, {
  'contacts.rows': [{ id: 'c1', name: 'Contact One', email: 'one@example.com', added: '01 Dec 2026' }],
});
```

| Prop | Meaning |
|---|---|
| `bind` | A `collection(...)` path of the contract |
| `itemKey` | The item field that identifies each item, as the contract's `key` declares it (like React's `key`). Missing: `LUXEL-E008` |
| `maxItems` | Required, 1 to 512: the most items the state may carry (`LUXEL-E029`). In a screen, for a list declared with `page: false` (below), it may be left out: the accessor carries the declared bound. With a path string (`bind="view.list"`) it is always written |
| `as` | `div` (default), `tbody`, `ul`, `ol` |
| `id` | Zone id (default: the last segment of `bind`) |
| `label` | Accessible name of the list: the compiler writes it as the list element's `aria-label`. A list that is a `div` (the default) also gets `role="group"`, because a plain `div` takes no name; `tbody`, `ul` and `ol` keep their own role. Without a label, the list has neither |
| `className` | Class of the list element |
| `changeEvent`, `changeStatus` | For rows with inputs (below) |

Every list declares its bound. A longer list is paginated on the server. `luxel check` also refuses a
collection above `policies.maxCollectionItems` (`LUXEL-E032`), and a table (a row collection without
inputs) showing more than `policies.pageSize` items per page (`LUXEL-E048`).

### A short, fixed list longer than the page size

`policies.pageSize` is one number for every table of the app. A table that is a short, fixed list and
is never paginated (the 12 months of a year, with `pageSize: 10`) is exempted where the collection is
declared, in the contract, together with its bound:

```ts
// server/contract.ts
cobranza: {
  months: collection({ key: 'id', fields: { month: text(), total: money() }, page: false, maxItems: 12 }),
},
```

```tsx
<Collection bind="cobranza.months" itemKey="id" maxItems={12} as="tbody" label="Months">
  {(m) => (
    <Stack as="tr">
      <Text as="td">{m.month}</Text>
      <Text as="td">{m.total}</Text>
    </Stack>
  )}
</Collection>
```

- `page: false` and `maxItems` go together. One without the other, or a `maxItems` that is not an
  integer from 1 to 512, is a build error (`LUXEL-E029`).
- The declared `maxItems` bounds every view of the list: a view writes the same `maxItems` or a
  smaller one, never a larger one (`LUXEL-E029`). In a screen (`bind={state.months}`) the view may
  leave it out: the accessor carries the declared bound. A view bound by a path string
  (`bind="cobranza.months"`) always writes it: the types require it and so does the build
  (`LUXEL-E029`).
- `policies.maxCollectionItems` still applies to it (`LUXEL-E032`), and so does the bound at run time
  (next section), exempt or not.
- Only the page size is lifted, only for that collection. `luxel check` lists every declared
  exemption next to the `pageSize` policy, with its bound and whether the page size needed it
  (`report/months ≤ 12 (needed: the view shows up to 12)`), and the exemption stays on the server
  (`.luxel/`): no public file carries it.

A table over the page size that is not exempt is refused with the two ways out:

```
manifests/cobranza.json:1:1 - error LUXEL-E048 (page-size-over-limit): Table "months" of "cobranza" shows up to 12 rows per page: over the policy (pageSize 10).
  suggestion: Write maxItems={10} or less and paginate on the server. If it is a short, fixed list that is never paginated (the 12 months of a year), exempt it where it is declared, in the contract: collection({ …, page: false, maxItems: 12 }). maxItems still bounds it (at most 50, policies.maxCollectionItems) and the server refuses a state with more.
```

Do not use the exemption for a list that grows with the data (contacts, orders, movements): those are
paginated on the server.

## The bound at run time

`maxItems` is checked by the server wherever a collection's state leaves it, for every collection
and every adapter (handlers written with `defineLoad` / `defineEvent`, a screen, or an adapter written
by hand in `bindings.views`):

- a load: the filled page and the state read (`GET /_luxel/view/<view>`);
- an event's answer: a list given whole (`ctx.set`, a screen's `ctx.update`, `ctx.sync`), the inserts
  of one answer, and an insert into a list the answer does not give (counted on the server, below).

The browser decides none of this: it applies what the server answers.

A list over its bound is never shortened (which rows to drop is a decision about your data): the
request is refused with a server error (HTTP 500, the generic body), and `luxel-host` logs one error
line with the code, the collection, the count, the bound and the fix:

```
LUXEL-E029 (collection-without-limit): view report: "report.months": collection "months" has 13 items; it allows at most 12 (maxItems). Return at most 12 items and paginate on the server, or raise the bound where it is declared: maxItems on <Collection>, or collection({ …, page: false, maxItems }) for a short, fixed list.
```

The error is a `CollectionBoundError` (exported by `@luxel-framework/server`, with `viewId`, `zoneId`, `count`,
`maxItems` and, where the adapter knows it, the state `path`). The rule is one (`stateWithinBounds`
for a state, `stepsWithinBounds` for an answer, whose steps `stepsOfOps` reads from its ops; all in
`@luxel-framework/server`), applied at two layers:

- The gateway applies it to what every adapter gives: each state before it is sent or fills a page,
  and the ops of each event's answer. This is the layer nothing bypasses. For an event it runs after
  the adapter has returned, so an adapter written by hand has already committed what it wrote, as
  with any other invalid answer it gives. Its log line names the zone, not the state path.
- For handlers written with `defineEvent` or a screen, the same rule also runs inside the handler's
  transaction, after the handler: the refusal makes the store's work fail exactly as an error thrown
  by the handler does, so a store that runs the work in a database transaction rolls the write back,
  and no answer is kept for the event id (the same id can be sent again). Only this layer knows the
  list a `ctx.sync` gives. Effects outside that transaction (a call to another service) are not
  undone, as with any handler error.

### An insert into a list the answer does not give

`ctx.insert` adds one item to the list the page already shows. The answer alone does not say how many
items the list has afterwards, so the server finds out, in one of two ways. Which one is decided by
the compiled view (its manifest), not by an option of yours.

**Form rows the event carries.** A row collection with inputs holds the person's draft: the browser
keeps the rows and sends them with every event that declares the collection as its rows input
(`fields={['lines']}` on the action). For such an event the server has the list in the request (the
decoder already refuses more rows than `maxItems`), so the count is exact and costs nothing: the rows
received, plus the answer's inserts, minus its removes, step by step. Over `maxItems` the answer is
refused. No load is run.

**Every other list** (the server holds it; the load returns it). After the handler, **inside the same
transaction**, the server runs the view's load again (the same transaction handle, `ctx.tx`: the load
sees what the handler just wrote) and checks two things against the state it gives:

- the answer is the state's: every key the answer inserts is in the list the load returns, and every
  key it removes is not. An answer that inserts a row the handler did not store, or removes one it did
  not delete, is refused (the log names the collection and how many keys disagree, never a key);
- the list is within its bound.

Either refusal is like the others: the transaction does not commit (a store that runs the work in a
database transaction rolls the handler's write back), no answer is kept for the event id, HTTP 500.

What it costs, and when:

- one more run of the view's load per such event, and only for those: an answer with no insert, an
  answer whose inserts follow a `ctx.set` / `ctx.sync` of the same list, and an event that carries the
  rows of the collection never pay it;
- to avoid it, give the list: `ctx.sync(path, before, now, seen)` or `ctx.set(path, list)`. The
  server then knows the list from the answer and counts its inserts and removes on it (a `sync` of 12
  followed by an insert is 13: refused).

What this does and does not guarantee:

- The load must read through `ctx.tx`, as the handler writes through it, and must return the row the
  handler inserted. A list shown by pages, where the new row may not be on the page the load returns,
  uses `ctx.sync` or `ctx.set`; so does an event that adds a form row without carrying the rows (the
  load of form rows does not return them: the answer is refused; declare the rows in the action).
- The server does not know the list the page holds. It guarantees that ITS list after the event is
  within the bound, and that the keys the answer names agree with it. It does not guarantee that
  applying the answer to the page's list gives the server's list. Two ways it can differ:
  - the page was stale before the event (a write from another tab, another page of a paginated
    list). The server checks the page's version only for a write that declares a `lock` (a version
    that does not match is refused with `STATE_CONFLICT`), and only as far as that version covers the
    rows of the list; a read event and a write without a lock are answered whatever version the page
    had;
  - the answer omits a change the handler made. Example, with no stale page and no concurrent write:
    the page and the server both hold 12 rows; the handler deletes `m12`, stores `x1`, and returns
    only `ctx.insert` for `x1`. The reloaded list has 12 rows and includes `x1`, the answer names no
    removed key to check, so the answer is accepted; the page applies the insert and shows 13 rows,
    because the answer never removed `m12`.

  The page's list is corrected when it next reads the state. A page over its bound is not refused in
  the browser: the browser applies what the server answers and decides nothing. See GAPS.md.

**Answer every change you make to a list (or use `ctx.sync`), because the page applies only what the
answer says.**

For every adapter exported through `bindings.views`, an insert into a collection of unknown size
triggers a `load` after the adapter returns, including when the adapter returns a saved answer on
replay. The gateway checks the resulting collection's keys and bound. A refused answer returns
HTTP 500 and the gateway logs the error. Any committed write stays in place, and later loads of an
over-bound collection are refused until the data is corrected. A hand-written adapter should
enforce the bound before it commits. Adapters the host builds directly from event and load
definitions use the in-transaction check described above.

The functions are exported by `@luxel-framework/server` for an adapter written by hand that wants to check
before it writes: `rowsHeld` (the rows an event carried), `stepsWithinBounds`, `answerMatchesState`
(which throws a `CollectionAnswerError` for an answer that is not the state's).

## Item templates

The child of a `Collection` is a function of the item. It runs **once, at build time**, with
placeholders instead of values. The result is the item template; the runtime stamps it per item.

The template is one of:

- one `<Action>`;
- one `<Text>`;
- a row: a `<Stack>` or `<Row>` with `<Text>`s, `<Field>`s, `<Select>`s, `<Bar>`s and `<Action>`s.

### What you can do with an item field

- Place it as the text of a `Text` or the label of an `Action`: `<Text as="td">{c.name}</Text>`.
- Pass the item key as an action's `param`: `param={c.id}`.
- Pass a `status([...])` field as a `Text`'s `state`, with the classes of each state:

```tsx
<Text as="span" state={a.state} stateClasses={{ active: 'badge badge--on', inactive: 'badge badge--off' }}>
  {a.stateLabel}
</Text>
```

- Pass number fields to a `Bar` (see [Charts](charts.md)).

### What you cannot do

- Compute with it: no `` `${c.name}!` ``, no `c.name.toUpperCase()`, no `c.total * 2` (`LUXEL-E016`).
  The text belongs to the server: format it there.
- Use it as an attribute: no `className={c.state}` (`LUXEL-E028`). The only dynamic attributes are the
  compiler's: the state class through `state`/`stateClasses`, `disabled` and the item key.
- Use a field the contract does not declare, put static text alone in the template, or pass as `param`
  anything but the key (`LUXEL-E015`).
- Give an `Action` an `id` inside an item template: ids are per view, items repeat.
- Branch on an item field (`c.active && <X />`): the template runs once, without values. Use a
  `status` field and `stateClasses`, or let the server send a different label.

### Unavailable actions

An item may carry `disabled: true` (a boolean) next to its fields. The page then writes the `disabled`
attribute on the item's actions, for example a pager's "Previous" on the first page. The server
decides; the page only writes the attribute.

```ts
'transactions.pager': [
  { id: `a${Math.max(1, page - 1)}`, label: 'Previous', disabled: page <= 1 },
  { id: `b${Math.min(pages, page + 1)}`, label: 'Next', disabled: page >= pages },
],
```

The generated types of item fields do not list `disabled` yet; the lab's code passes these values
through an untyped object.

## Tables

A table is a `Stack as="table"`, a header written as static `Text as="th"`, and a `Collection as="tbody"`
whose item is a `Stack as="tr"`:

```tsx
<Stack as="table" className="table">
  <Stack as="thead">
    <Stack as="tr">
      <Text id="h-name" as="th">Name</Text>
      <Text id="h-email" as="th">Email</Text>
      <Text id="h-actions" as="th">Actions</Text>
    </Stack>
  </Stack>
  <Collection bind="contacts.rows" itemKey="id" maxItems={5} as="tbody" label="Contacts">
    {(c) => (
      <Stack as="tr">
        <Text as="td">{c.name}</Text>
        <Text as="td">{c.email}</Text>
        <Stack as="td">
          <Action event="contact.remove" param={c.id} status="result" className="button button--ghost">
            Remove
          </Action>
        </Stack>
      </Stack>
    )}
  </Collection>
</Stack>
```

An empty table shows no rows. Say so in a bound text the server fills, for example a summary that
reads "No contacts yet." when the list is empty.

### What the table says to assistive technology

- **A header cell says what it heads** (since 0.5.0). `as="th"` is the only way a view writes one, and the
  compiler writes its `scope` from where the cell is: `scope="col"` inside `as="thead"`, `scope="row"` in a row
  of an `as="tbody"` or of a collection's item (write the row's first cell as `<Text as="th">{c.name}</Text>`
  to make it the row's header). There is no prop for it. A row is only accepted inside one of the two, so every
  header cell has a scope.
- The table body named with `label` is a row group with that name (above).
- Pages projected in the browser by the `dynamic` module (a surface, a page the server did not fill) build
  their elements from the manifest and do not write `scope`; the browser's own rule for header cells applies
  there.

### Tabs are a group of buttons, not `role="tab"`

A row of tabs (or a pager, or a filter bar) is a collection of actions: the compiler writes a list of
`<button>` elements, and with `label` the list is a named group. A screen reader therefore says the group's
name and then each control as a button ("Sections, group", "Orders, button"), and each button is a stop of
the Tab key. Which one is current is not announced by itself: say it in what the server sends, for example
make the current item unavailable (`disabled: true`, above), or put it in the item's text.

Luxel does not write `role="tab"` on these buttons, on purpose. The role is a promise about behaviour, not a
label: a tab list is one stop of the Tab key, the arrow keys move between tabs, `Home` and `End` go to the
first and the last, the selected tab carries `aria-selected="true"`, and each tab names the panel it controls
(`aria-controls`, a `role="tabpanel"` labelled by its tab). None of that exists today, and a button that says
it is a tab while the arrow keys do nothing is worse for the person than a button that says it is a button.
What the full pattern would need, for the owner to decide later:

- keyboard handling in the runtime (arrow keys, `Home`, `End`, one tab stop with a moving `tabindex`): code in
  the DOM renderer or a module of its own, counted in a page's JavaScript budget;
- focus kept on the tab while the server's answer replaces the list (the selection is server state: choosing a
  tab is a read);
- `aria-selected` written from an item field, and the tab-to-panel relation (ids the compiler would generate),
  both new entries in the markup allowlist;
- a decision on activation: moving with the arrows either selects at once (one read per key press) or only
  moves focus until Enter or Space.

## Server-side pagination

The pager is a second collection. Each item is a page; its **key is the page id** the server will
read back, and its action sends that key as `param`:

```tsx
<Collection bind="contacts.pages" itemKey="id" maxItems={10} label="Pages" className="pager">
  {(p) => (
    <Action event="contacts.page" param={p.id} status="result" className="pager__page">
      {p.label}
    </Action>
  )}
</Collection>
```

```ts
// contract
pages: collection({ key: 'id', fields: { label: text() } }),
// ...
events: {
  // A page key ("p2") names no record: LOCAL.
  'contacts.page': allow(['user'], { effect: 'read', refs: { param: LOCAL } }),
},
```

```ts
// handler
export const contactsPage = defineEvent(events.contactsPage, async (_input, ctx) => {
  const page = Number(/^p(\d{1,2})$/.exec(ctx.param)?.[1] ?? 0);
  const p = contactPage(ctx as Ctx, Math.max(1, page));
  if (page < 1 || page > p.pages) return ctx.reject('NOT_FOUND', 'Page not available.');
  return ctx
    .set('contacts.rows', p.rows)
    .set('contacts.pages', p.pager)
    .set('contacts.summary', p.summary as never)
    .version(p.version);
});
```

(This is the paging handler of an app with a hand-written contract; `contactPage` and `Ctx` are helpers of
its `server/events.ts`. The `create-luxel` template writes the same handler in a screen file:
`page: s.event({ policy: allow(USER, { effect: 'read' }), param: local() }, …)`, see [Screens](screens.md).)

- The page count, the summary ("6 contacts · page 2 of 2") and the pager items are all computed by
  the server. The browser never adds one to a page number.
- `ctx.param` is untrusted input: parse it strictly and refuse anything else.
- A page change is a read (`effect: 'read'`): nothing is stored, and no idempotency key is claimed.
- While the read is pending, the list that sent it (here the pager) carries `aria-busy="true"`, and
  `aria-busy="false"` once it ends, however it ends. Nothing is disabled: another page can be pressed, and
  that press replaces the pending read. A read sent by another zone (a search button, a control that opens a
  panel) does not replace it: it waits and is sent when the page has arrived (since `0.5.0`; see
  [Forms](forms.md)). The framework adds no indicator of its own; style the mark in
  your stylesheet, for example `.pager[aria-busy="true"] { opacity: 0.6; }`. A write marks no list.

## Search

A search is a field, an action that sends it, and a handler that reads the matching page:

```tsx
<Row className="sheet__search">
  <Field name="q" label="Search" maxLength={40} autoComplete="off" placeholder="Code, name or city" />
  <Action id="search" event="agencies.search" fields={['q']} status="result" className="button button--ghost">
    Search
  </Action>
</Row>
```

To keep the search when the person changes page, the pager's actions send the field too:

```tsx
<Collection bind="agencies.pages" itemKey="id" maxItems={12} label="Pages" className="pager">
  {(p) => (
    <Action event="agencies.page" param={p.id} fields={['q']} status="result" className="pager__page">
      {p.label}
    </Action>
  )}
</Collection>
```

The handler of `agencies.page` receives `{ q }` and `ctx.param`. Filtering, counting and sorting run
on the server (in the lab, in one PostgreSQL statement per answer).

## Row actions and object authorization

A row action sends the item key as `param`. Any id an event carries must name its resource kind in
`refs` (`LUXEL-E045`), and the app must give a **scope function** for that kind:

```ts
// contract
'contact.remove': allow(['user'], { refs: { param: 'contact' } }),
```

```js
// server/bindings.mjs
export const scopes = {
  // The ids among `ids` that belong to this session's user.
  contact: async (_tx, session, ids) => contactOps.owned(session.userId, ids),
};
```

```ts
// handler: ctx.param is one of this user's contacts; the scope function checked it first.
export const contactRemove = defineEvent(events.contactRemove, async (_input, ctx) => {
  contactOps.remove(ctx.session.userId as string, ctx.param);
  // ...read the page again into `p`
  return ctx.set('contacts.rows', p.rows).success('removed').version(p.version);
});
```

Before the handler runs, the framework calls the scope function with every id the event carries,
inside the event's transaction. An id not returned refuses the event with the generic `VALIDATION`
answer: **an id of another user is answered exactly like an id that does not exist**. The page learns
nothing about other scopes. A host whose contract names a kind without a scope function does not start.

See [Server](server.md#object-authorization-scopes) for the details.

## Rows with inputs

A collection whose rows contain `Field`s and `Select`s is a form with lines: an order, a delivery
guide. Each input of a row is a `value()` field of the item, named like the input:

```ts
// contract
guide: {
  // guide.submit is a write: the view declares its lock scope (the guide is the operator's own).
  lockScope: 'user',
  state: {
    guide: {
      products: options({ max: 30 }),
      lines: collection({ key: 'id', fields: { product: value(), qty: value(), amount: money() } }),
      total: money(),
    },
  },
  events: {
    'guide.line-change': allow(OPERATOR, { effect: 'read', refs: { param: LOCAL, 'lines.product': 'product' } }),
    'guide.line-add': allow(OPERATOR, { effect: 'read', refs: { 'lines.product': 'product' } }),
    'guide.submit': allow(OPERATOR, { refs: { agency: 'agency', 'lines.product': 'product' } }),
  },
},
```

```tsx
<Collection bind="guide.lines" itemKey="id" maxItems={50} as="tbody" label="Lines"
            changeEvent="guide.line-change" changeStatus="result">
  {(line) => (
    <Stack as="tr">
      <Stack as="td"><Select name="product" label="Product" options="guide.products" /></Stack>
      <Stack as="td"><Field name="qty" label="Quantity" type="integer" min={1} max={9999} maxLength={4} /></Stack>
      <Text as="td" className="table__amount">{line.amount}</Text>
    </Stack>
  )}
</Collection>
<Action id="add" event="guide.line-add" fields={['lines']} status="result">Add line</Action>
<Text bind="guide.total" label="Total" />
```

- **`changeEvent`** is sent when a field of a row is left or a select changes, never per keystroke. It
  carries the rows of the collection and the key of the row that changed (`ctx.param`).
- **The rows as an input.** Any action can send the rows with `fields={['<collection id>']}` (the id is
  the last segment of `bind`, here `lines`). The handler gets them typed:
  `ReadonlyArray<{ key: string; product: string; qty: string }>`.
- **Saving stored prefills.** In 0.2.0, an invalid text prefill is displayed as U+FFFD (�). Each rows
  event sends every row, including unchanged cells. Saving all submitted values can overwrite the
  original stored cell with U+FFFD. Skip unchanged rows or treat U+FFFD as unchanged. A later 0.2.x
  release will mark replaced cells. A handler for rows with a text `note` column can save each note conditionally.

  ```ts
  for (const row of rows) {
    if (row.note !== '\uFFFD') await saveNote(ctx.tx, row.key, row.note);
  }
  ```

- **Ids inside rows.** A select column carries ids: name its kind in `refs` as `'<rows>.<column>'`, here
  `'lines.product': 'product'`. Every row's value is re-checked by the scope function.
- **Row select options are fixed for the page.** They come from the third argument of `ctx.snapshot`
  (the "fill"), and answers do not change them:

```ts
export const guideLoad = defineLoad(views.guide, async (ctx) => {
  const products = await productOps.list(ctx.tx as Db);
  return ctx.snapshot(
    0, // a new form shows no versioned resource
    { 'guide.lines': [{ id: 'l1', product: '', qty: '', amount: 0 }], 'guide.total': 0 },
    { 'guide.products': products.map((p) => ({ key: p.id, label: p.name })) },
  );
});
```

- **Every recalculation is a round trip.** The line amount and the total come back from the server:

```ts
export const guideLineChange = defineEvent(events.guideLineChange, async ({ lines }, ctx) => {
  const { amounts, total } = await guideOps.price(ctx.tx as Db, lines);
  return ctx.item('guide.lines', ctx.param, { amount: amounts.get(ctx.param) ?? 0 }).set('guide.total', total);
});
```

- `policies.maxRows` bounds a row collection with inputs (`LUXEL-E046`).

## Changing a list from a handler

| Call | Effect |
|---|---|
| `ctx.set(path, items)` | Replaces the whole list |
| `ctx.item(path, key, fields)` | Changes one item: only the fields given |
| `ctx.insert(path, key, fields, after)` | Adds an item right after the item `after` (`''` = first) |
| `ctx.remove(path, key)` | Removes one item |
| `ctx.move(path, key, after)` | Moves one item right after `after` (`''` = first) |
| `ctx.sync(path, before, now, seen)` | Brings a versioned list from what the page showed to what it is now (below) |

```ts
return ctx
  .insert('guide.lines', key, { product: '', qty: '', amount: 0 }, lines.at(-1)?.key ?? '')
  .set('guide.total', total);
```

In a row, fields are written by kind: texts (text, money, date, quantity), input values, numbers and
states. When a handler changes one field of a kind, it must give every field of that kind for that item,
or the server throws. `ctx.set` on a list needs every field of every item. In the example above,
`amount` is the row's only text field, so `ctx.item(..., { amount })` is complete.

## Versioned lists: ctx.sync

A list that other people change (annulments, corrections, new rows) can drift from what a page
showed. `ctx.sync` brings it back exactly, whatever version the page holds:

```ts
ctx.sync('corrections.rows', before, now, ctx.seen)
```

- `before`: the keys, in order, that the page showed at its version `ctx.seen`. The server computes
  them (for example, rows created up to that version and not annulled by then).
- `now`: the list as it is now, each item as `{ key, version, fields }`, where `version` is the row's
  version.
- A key gone is removed; a key kept whose version is above `seen` is replaced whole (a correction); a
  new key is inserted where it goes; a key whose place changed is moved.

```ts
export const movementVoid = defineEvent(
  events.movementVoid,
  async (_input, ctx) => {
    const userId = ctx.session.userId as string;
    const done = await ledgerOps.void(ctx.tx as Db, userId, ctx.param);
    if (!done) return ctx.reject('VALIDATION', 'The movement is no longer available.');
    // What the page showed at its version → what is there now (this annulment and anything else).
    const l = await ledgerOps.latest(ctx.tx as Db, userId, { seen: ctx.seen });
    return ctx
      .sync('corrections.rows', l.before, l.rows.map((m) => ({ key: m.id, version: m.version, fields: correctionItem(m) })), ctx.seen)
      .version(l.version);
  },
  { lock: (ctx) => ledgerOps.lock(ctx.tx as Db, ctx.session.userId as string, ctx.param as string), compare: 'not-newer' },
);
```

`ledgerOps`, `correctionItem` and `Db` are the lab's own (`examples/03-luxel/server/events.ts`).

The browser applies remove, item, insert and move operations and computes nothing. For `before` to be
exact, one scope's writes must commit in version order; the lab takes a per-user transaction lock
before each write (ADR-043). See [Server](server.md#versions-lock-and-compare) for `lock` and
`compare`.
