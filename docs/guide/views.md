# Views

A view is a TSX file that describes one page. It runs once, at build time, in Node. Its output is a
template with slots, not a component that runs later. This page covers the components, how binds are
typed, layout, styles, and what you can compute at build time.

## A view file

```tsx
// src/views/contacts.view.tsx  →  view id "contacts"
import { Action, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';

export default function Contacts() {
  return (
    <View title="Contacts" dataClass="internal" className="page">
      <Text id="title" as="h1">Contacts</Text>
      <Text bind="contacts.summary" as="p" className="summary" />
      <Row as="form" className="form">
        <Field name="name" label="Name" maxLength={60} required />
        <Action id="add" event="contact.add" status="result" className="button">Add</Action>
      </Row>
      <Status id="result" errorClassName="notice notice--error" successClassName="notice notice--success" />
    </View>
  );
}
```

Rules that hold for every view:

- The default export returns exactly one `<View>` (`LUXEL-E018`).
- Components come from `@luxel-framework/ui` or are your own plain functions. There are no HTML elements:
  `<div>` and `<button>` are type errors and `LUXEL-E004`.
- No React import (`LUXEL-E002`), no hooks (`LUXEL-E003`), no function props such as `onClick`
  (`LUXEL-E001`).

Your `tsconfig.json` needs `"jsx": "react-jsx"` and `"jsxImportSource": "@luxel-framework/ui"`. The template
created by `create-luxel` already has both.

## Components

| Component | What it is | Props |
|---|---|---|
| `View` | The root, one per file | `title` (required), `dataClass` (required: `public`, `internal`, `confidential`, `restricted`), `version`, `trustDomain`, `as`, `className`, `messages` |
| `Stack` | A group (a vertical one, by convention) | `as`, `className` |
| `Row` | A group (a horizontal one, by convention) | `as`, `className` |
| `Text` | Static text, or server state with `bind` | `id`, `bind`, `as`, `className`, `label`, `labelClassName`; in item templates `state`, `stateClasses` |
| `Field` | An input | `name`, `label`, `type`, `placeholder`, `autoComplete`, `maxLength`, `required`, `min`, `max`, `className`, `labelClassName` |
| `Select` | A select whose options the server sends | `name`, `label`, `options`, `required`, `className`, `labelClassName` |
| `Action` | A button that sends a server event | `id`, `event`, `status`, `busyLabel`, `onSuccess`, `fields`, `param`, `poll`, `className`, `busyClassName` |
| `Link` | A plain link to another view of this app (`<a href>`, fixed at build time) | `to` (required: a view id), `id`, `className` |
| `Status` | Where an action's errors and confirmations appear | `id`, `className`, `errorClassName`, `successClassName` |
| `Collection` | A keyed, dynamic list of server items | `bind`, `itemKey`, `maxItems`, `id`, `label`, `as`, `className`, `changeEvent`, `changeStatus` |
| `Chart` | A column chart | `columns`, `scale`, `label`, `className`, `columnClassName` |
| `Bar` | A bar inside a collection item | `value`, `scale`, `vertical`, `className`, `barClassName` |

Any other prop is `LUXEL-E010`. A value the prop does not accept is `LUXEL-E011`. Every component has
TypeScript types and JSDoc, so your editor completes props as it does for React.

`dataClass` has no default on purpose: classifying what a view shows is a security decision.
`luxel check` refuses a public view that shows data above `policies.publicMaxDataClass`
(`LUXEL-E039`).

`Field`, `Select`, `Action` and `Status` are covered in [Forms](forms.md); `Collection` in
[Collections](collections.md); `Chart` and `Bar` in [Charts](charts.md).

## Links

`<Link to="orders">Orders</Link>` is a plain link to another view (or page) of this app
([ADR-058](../adr/ADR-058-links.md)). The compiler writes `<a href="orders">`: the address is the view's
id, relative to the current page, so from `/dom/home` it opens `/dom/orders` in the same variant. The
browser follows it on its own: it works without JavaScript and search engines can follow it.

`to` is always a view id, also when the target has a clean path ([Routes](concepts.md#routes)). The
compiler looks the target up in the route table and writes its address: `<Link to="pricing">` becomes
`<a href="/pricing">` when the `pricing` view declares `path: '/pricing'`. When the linking view or the
target has a path, the address written is absolute (a relative one would be wrong on a nested path such as
`/docs/getting-started`), and both views must be served in the same single variant. You never write a path
in a link: `to="/pricing"` does not build (`LUXEL-E011`).

- `to` is fixed when you build. It must be a view or page of `luxel.config` served in every variant the
  linking view is served in, or the build stops (`LUXEL-E059`). It is never data: `to={item.id}` or an
  address from the server state does not build (`LUXEL-E028`, `LUXEL-E043`).
- A link cannot go to another site, and cannot carry a query or a parameter. To open one record, use an
  `<Action event="…" param={item.id}>` whose handler stores the selection and returns
  `ctx.navigate('detail')`.
- The event that opens a record uses `target: 'select'` and carries the chosen key. An action on the
  current selection uses `target: 'subject'` and carries that record's key from a one-item
  collection. See [Two tabs and one session](#two-tabs-and-one-session).
- Links are not allowed in a collection's item template (`LUXEL-E015`); a raw `<a>` is `LUXEL-E004`.
- `id` is the link's zone id (default `link-<to>`); give one when a view links twice to the same view.

## Sign-out button

`<Logout to="login">Sign out</Logout>` is a sign-out button that works without JavaScript: a form of its
own that posts to the framework's sign-out route. Where the browser goes afterwards (`to`, or the
view's `loginView`) is fixed when you build and is the same for the whole app (`LUXEL-E066`). See
[Sessions](sessions.md#sign-out).

## Text: static or bound

```tsx
<Text id="title" as="h1">Contacts</Text>          {/* static: needs an id */}
<Text bind="contacts.summary" as="p" />           {/* bound: the id defaults to "summary" */}
```

- A static `Text` needs an `id`, unique in the view (`LUXEL-E009`, `LUXEL-E005`).
- A bound `Text` shows the value of a state path. Its children, if any, are the initial text.
- Text is always painted as text, never as HTML.
- Text must be inside a `Text`. Text directly inside a container is `LUXEL-E017`.

`as` for `Text`: `h1`, `h2`, `p`, `span` (default), `strong`, `td`, `th`, `li`.

## Typed slots: binds are checked against the contract

Every `bind`, `options`, `columns` and `scale` names a path of the view's contract, and the leaf type
of that path decides what can show it:

| Contract leaf | Where it goes | What the server sends |
|---|---|---|
| `text()` | `<Text bind>` | A string or a message (`ctx.message`, `ctx.plural`) |
| `money()` | `<Text bind label="…">` (no children) | Integer cents; the host formats them |
| `date()` | `<Text bind>` | An ISO date `yyyy-mm-dd`; the host formats it |
| `quantity()` | `<Text bind>` | A number; the host formats it |
| `number({ min, max })` | `<Chart scale>` | A raw number within the bounds |
| `numbers({ min, max, length })` | `<Chart columns>` | Exactly `length` raw numbers |
| `options({ max })` | `<Select options>` | Up to `max` `{ key, label }` |
| `collection({ key, fields })` | `<Collection bind>` | A list of items, each with its key |

Inside a collection item, the fields have their own leaf types: `text()`, `money()`, `date()`,
`quantity()`, `number()`, `status([...])` and `value()`.

What the compiler checks:

- a `bind` that names no path is `LUXEL-E006` (the message lists the paths and suggests the closest);
- a `Text` bound to a collection, or a `Collection` bound to a single value, is `LUXEL-E014`;
- a money `Text` with children is `LUXEL-E011` (put the visible label in `label`);
- `label` on a non-money `Text` is `LUXEL-E011`.

The handler side is checked too: `.luxel/server.ts` types each path, so `ctx.set('contacts.summary', 42)`
is a TypeScript error.

## Layout: Stack, Row and `as`

`Stack` and `Row` are plain containers. They have no layout of their own: the layout comes from your
stylesheet, through `className`, as in any CSS project.

`as` picks the element: `main`, `section`, `header`, `footer`, `div` (default), `p`, `form`, `span`,
`table`, `thead`, `tbody`, `tr`, `td`, `th`, `ul`, `ol`, `li`, `figure`. `View` takes `as` too (default
`main`).

```tsx
<Stack as="table" className="table">
  <Stack as="thead">
    <Stack as="tr">
      <Text id="h-name" as="th">Name</Text>
      <Text id="h-email" as="th">Email</Text>
    </Stack>
  </Stack>
  {/* <Collection as="tbody"> … see Collections */}
</Stack>
```

`as="form"` has a meaning beyond the element: it groups the `Field`s that an `Action` inside it sends.

The layout may nest at most 16 elements (`LUXEL-E050`). Flatten wrappers that only carry a class.

## Classes and stylesheets

- No inline styles: `style` is `LUXEL-E010`. The strict CSP allows no inline style attribute.
- `className` takes space-separated tokens matching `[a-z][a-z0-9_-]*`, at most 8.
- Stylesheets are files of your project:

```ts
// luxel.config.ts
styles: ['src/styles.css'],                    // every page
views: {
  agencies: { loginView: 'login', styles: ['src/agencies.css'] },   // this view only
},
```

For each view the compiler keeps only the CSS rules the view can use. Then:

- if that CSS fits the inline budget (`css.inlineLimit`, counted as `css.inlineMeasure`: see below), it
  is **inlined** in a `<style>` that the CSP allows by its hash;
- if it is larger, the **critical part** (what the first paint needs) is inlined with its hash and
  the whole page CSS is linked as one hashed file, applied after the paint;
- if even the critical part is above the limit, the whole CSS is linked and blocks the paint, and the
  build warns with `LUXEL-W003`.

`css: { mode: 'auto' | 'inline' | 'link', inlineLimit, inlineMeasure }` in `luxel.config.ts` changes
this; `auto` is the default. `inlineMeasure` says what `inlineLimit` counts: `'brotli'` (the bytes the CSS
adds to the compressed page) or `'raw'` (its uncompressed bytes); the default budget is chosen in
[ADR-059](../adr/ADR-059-inline-css-budget.md). Inlined CSS travels with every page and is not cached
between pages; a linked file is cached, but the first page that needs it waits for it. For measurements,
`LUXEL_CSS_INLINE_LIMIT` and `LUXEL_CSS_INLINE_MEASURE` override the config (set them for `luxel build`
and `luxel-host` alike).

Hover, focus and other local presentation come from CSS. There is no JavaScript to toggle classes.

### Container queries

A part of a view can adapt to the width **its container** has, not the viewport's, with a CSS container
size query. It is authored CSS and needs nothing from the framework: declare the container
(`container-type`, `container-name`, or the `container` shorthand) on an element through its class, and
write the rules inside `@container`:

```css
.sheet { container-type: inline-size; container-name: sheet; }
@container sheet (max-width: 30rem) {
  .sheet__search { flex-direction: column; }
}
```

The compiler treats `@container` like `@media`: it keeps the condition as written and, inside it, only the
rules the view can use; the same holds for the first-paint part of the CSS. The browser does the layout, so
nothing is measured or computed by JavaScript. The lab's agencies view does this
(`examples/03-luxel/src/styles/agencies.css`).

Only **size** queries are covered. Container **style** queries (`@container style(...)`, `if(style(...))`)
are not supported: a custom property that only such a query reads is removed as unused, so the query does
not match.

## View Transitions (opt-in)

```ts
// luxel.config.ts
transitions: true,
```

```tsx
<Stack className="card" transitionName="payment-card">…</Stack>
```

With `transitions: true` every page links one more hashed stylesheet. Inside
`@media (prefers-reduced-motion: no-preference)` it opts the document into cross-document View
Transitions (`@view-transition { navigation: auto }`) and gives each container that has a
`transitionName` its `view-transition-name`. No JavaScript is added: the runtime modules and their
hashes are the same with the flag on and off, and with the flag off the build's output does not change.

- `transitionName` goes on a `View`, `Stack` or `Row` outside a collection's item template. It is a
  CSS custom identifier, unique on its page (a composite page counts as one). `LUXEL-E069` reports an
  invalid, reserved or repeated name, with the flag on or off.
- The name is public text. A name that decodes to a server state path is `LUXEL-E027`.
- In a browser with cross-document View Transitions, an element animates between two documents of
  the app when each gives one container the same name.
- No pending feedback is compiled in this release: while a request is in flight the signals are the
  ones the runtime already gives (`aria-busy`, disabled controls, `busyLabel`, `busyClassName`), on
  every action of the view.

**Browser support.** When both pages opt in and the user has no reduced-motion preference, same-origin
links use native cross-document transitions in browsers that support them. Links load the destination
normally in other browsers and when the user prefers reduced motion.

Measured for 0.2.0-beta.2 with Playwright's engines (`tests/browsers/view-transitions.spec.mjs`):

| Engine | Cross-document transition | Reduced motion | CSP and runtime module hashes |
|---|---|---|---|
| Chromium 159 | Runs | Plain page load | Unchanged |
| WebKit 27.2 | Runs | Plain page load | Unchanged |
| Firefox 159 | Not supported: plain page load, no errors | Plain page load | Unchanged |

These are the engines Playwright ships, not every browser release; other versions are NOT TESTED.

## Static data at build time

Because the view runs in Node at build time, you can use anything the build can evaluate:

- imports of your own files and static data;
- constants;
- your own helper components (plain, synchronous functions);
- `.map()` over arrays;
- fragments;
- `cond && <X />`, where `cond` is known at build time.

A real example, the month labels under a chart:

```tsx
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

<Row className="chart__labels">
  {MONTHS.map((m, i) => (
    <Text id={`m${i + 1}`} as="span">{m}</Text>
  ))}
</Row>
```

Each generated `Text` gets its own `id`: static texts need one.

A helper component:

```tsx
// src/components/Notice.tsx
import { Status } from '@luxel-framework/ui';

export function Notice({ id }: { id: string }) {
  return <Status id={id} errorClassName="notice notice--error" successClassName="notice notice--success" />;
}
```

```tsx
<Notice id="result" />
```

What you cannot do:

- read server state at build time (there is none: state arrives per request through `bind`);
- return a Promise from a component (`LUXEL-E025`);
- throw (`LUXEL-E019`), or import a module that does not exist (`LUXEL-E020`);
- compute with an item field of a collection (see [Collections](collections.md)).

`cond && <X />` decides once, at build time. A part that appears or disappears per user is decided
by the server: an empty text, a collection with zero items, a state class, or an item marked
unavailable.

## Determinism

The compiler runs each view twice. If the two results differ, the build fails with `LUXEL-E026`. So
no `Date.now()`, no `Math.random()`, nothing that changes between runs: the same input must give the
same bytes. A date or a random id the page needs comes from the server.

## Runtime messages

The runtime shows two texts of its own: when the server cannot be reached, and on an unexpected error.
The app owns them:

```ts
// luxel.config.ts
messages: {
  network: 'Could not reach the server. Check your connection and try again.',
  unexpected: 'Something went wrong. Reload the page.',
},
```

`<View messages={{ … }}>` overrides them for one view.

## Two tabs and one session

Tabs share the session's selection. If tab 1 shows Alpha and tab 2 selects Bravo, a checked
write in tab 1 still carries Alpha's key. The server compares that key to the locked selection
inside the event transaction. A mismatch returns HTTP 409 with `STALE_VIEW`, recovery `none`,
and “This page is out of date. Reload the page.” The handler never runs and neither record changes.

Declare the subject on each session view with writes, including public views that use a
session. Use `subject: { kind, resolve }` for a shared selection or `subject: 'none'` for a view
whose writes have no selection dependency. Classify each write by how it chooses its target.

| Target | Use |
|---|---|
| `'subject'` | Acts on the current selection. Use `ref(kind)` of the declared resource kind, a keyed collection item action or row change, and a status zone with a slot in every projection built for the view. |
| `'select'` | Sets the selection to the absolute destination named by a scoped `ref(kind)`. The ordinary version check still applies. |
| `'own'` | Creates a record or changes an explicit scoped row. Its target must be independent of the selection. |

Ordinary form buttons and Enter submit without an item key. Use a keyed action or row change
for a selected-record edit. Row changes use `changeEvent` and `changeStatus`. Polls are reads and
can repaint the key a later action sends. Standalone sign-out uses the request session. In an
event-based mixed view, classify sign-out as `'own'`. A static form can receive an existing session,
so a write on that path must declare `subject: 'none'` and `target: 'own'`. Static sign-in can use
a read event when it only checks credentials and asks the framework to open the session.

```tsx
// detail.screen.tsx (excerpt)
export default s.define({
  subject: {
    kind: 'contact',
    resolve: async ({ tx, session }) => lockSelectedContactKey(tx, session.userId),
  },
  lockScope: 'user',
  // Include the selected record's stable key in the view's collection load.
  load: detailLoad,
  events: {
    mark: s.event({ policy: allow(USER), target: 'subject', param: ref('contact') }, async (_input, ctx) => {
      const contact = await markContact(ctx.tx, ctx.session.userId, ctx.target);
      return ctx.update({ rec: [{ id: contact.id, name: contact.name }] });
    }),
  },
  view: ({ state, events }) => (
    <View title="Contact" dataClass="internal">
      <Collection bind={state.rec} maxItems={1} label="Contact">
        {(c) => <Action event={events.mark} param={c.id} status="result">{c.name}</Action>}
      </Collection>
      <Status id="result" />
    </View>
  ),
});
```

The resolver reads the selected key, or returns `null` when nothing is selected. Use the supplied
transaction and take a lock that selection writers share, such as `SELECT … FOR UPDATE` on the
selection row in PostgreSQL. Hold it until commit and leave all data changes to the handler.
A thrown error rolls back the event. Luxel checks authorization and object scope first, checks the
target under lock before checking the version, and checks the selection again just before commit.
If the selection moved, Luxel rolls the transaction back. A matching target with a stale version
returns `STATE_CONFLICT` under the usual version rules.

Use `ctx.target` and the same transaction for the mutation. Luxel guarantees the comparison
and the rollback, and supplies the checked target. The application is responsible for using
that key in its queries and for sharing the selection lock across all writers. A multi-record
or cross-kind operation that depends on the selection needs a `'subject'` event anchored to the
declared subject kind, plus explicit scoped references for its other records. Hand-written
gateway adapters cannot serve `'subject'` writes in 0.2.0.

An exact retry of a committed write returns its stored acknowledgement and does not run the
handler again. A stored stale refusal repeats the same 409, while a rolled-back attempt is checked
again. A queued intent keeps its original key. If that key has already left the collection, the
runtime drops the intent locally, so there is no server refusal to display.

DOM and Luxel Visual's experimental Canvas renderer can both have a scheduled frame between a
state update and its visible paint. Canvas resolves activation against the current zone state
during that interval. The server compares the key sent by the activation against the current selection.
