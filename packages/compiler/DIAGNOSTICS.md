# Luxel compiler diagnostics

`luxel build` reports problems in two formats with the same content:

- **Text**, for people: `file:line:column - severity CODE (rule): message`, the source line with a
  caret, and a `suggestion:` line.
- **JSON**, for tools and AI agents: `luxel build --json` prints
  `{ ok, errors, warnings, diagnostics: [...], outputs }`. Each diagnostic is
  `{ code, severity, file, line, column, rule, message, suggestion }`.

Rules for both formats:

- `file` is relative to the project, with forward slashes.
- `line` and `column` are 1-based.
- `code` is stable: a code is never renumbered or reused. A new check gets a new code.
- The exit code is 0 when there are no errors, 1 when there are errors, and 2 for a usage error.

## Codes

| Code | Rule | Severity | When | What to write instead |
|---|---|---|---|---|
| `LUXEL-E000` | `syntax` | error | TypeScript/JSX syntax error, or CSS with more than 64 nested group rules | Fix the syntax at the position or flatten CSS groups |
| `LUXEL-E001` | `no-function-handler` | error | A prop is a function (`onClick={…}`, `onMouseEnter`, any `on*`) | Logic runs on the server: `<Action event="…">` and `defineEvent`; local changes in `onSuccess` |
| `LUXEL-E002` | `no-react-import` | error | Import of `react`, `react-dom` or a client component library | Components from `@luxel-framework/ui`; your own helpers and data are fine |
| `LUXEL-E003` | `no-hooks` | error | A hook (`useState`, `useEffect`…) imported from React or `@luxel-framework/ui` | Server state with `bind`, changes with `<Action event>`, local presentation with `onSuccess` |
| `LUXEL-E004` | `unknown-component` | error | An HTML element (`<div>`, `<button>`), a class component or a value that is not a component | `<Stack as="div">`, `<Action>`, `<Field>`… or a function component |
| `LUXEL-E005` | `duplicate-id` | error | Two zones share an id in one view | Rename one: zone ids are unique per view |
| `LUXEL-E006` | `unknown-bind` | error | `bind` names a path the server contract does not declare | A declared path (the message lists them and suggests the closest) |
| `LUXEL-E007` | `unknown-event` | error | An `<Action event>` that the server contract does not handle | A declared event, or declare it in `server/contract.ts` |
| `LUXEL-E008` | `collection-without-key` | error | `<Collection>` without `itemKey` | `itemKey="<the key the contract declares>"` |
| `LUXEL-E009` | `missing-id` | error | Static `<Text>`, `<Action>` or `<Status>` without `id` | `id="…"` (a suggestion is derived from the text) |
| `LUXEL-E010` | `unknown-prop` | error | A prop the component does not have (`style`, `class`, `dangerouslySetInnerHTML`…) | `className` and your stylesheet; text is always text |
| `LUXEL-E011` | `invalid-prop-value` | error | A value outside what the prop accepts (`type="email"`, a bad class list, `maxLength` out of range…) | One of the values the message lists |
| `LUXEL-E012` | `missing-prop` | error | A required prop is missing (`title`, `dataClass`, `event`, `name`, `label`…) | Add it; `dataClass` has no default on purpose |
| `LUXEL-E013` | `unknown-reference` | error | `status`, `onSuccess.clear`, `onSuccess.focus` or `fields` names a zone that is missing or of the wrong kind | A `<Status>` id, `<Field>` names, an `<Action>` id |
| `LUXEL-E014` | `bind-type-mismatch` | error | `<Text>` bound to a collection, or `<Collection>` bound to a single value | The matching component |
| `LUXEL-E015` | `invalid-item-template` | error | The item template is not one `<Action>`/`<Text>`, shows static text, uses an undeclared field, or `param` is not the key | `{(item) => <Action event="…" param={item.id}>{item.label}</Action>}` |
| `LUXEL-E016` | `item-field-misuse` | error | An item field is computed with at build time (`` `${item.label}` ``) or used outside its template | Place the field as is; compose text on the server |
| `LUXEL-E017` | `text-outside-text` | error | Text directly inside a container, or an element inside `<Text>` | Wrap text in `<Text id="…">` |
| `LUXEL-E018` | `invalid-view-root` | error | The default export does not return exactly one `<View>` | `export default () => <View title="…" dataClass="…">…</View>` |
| `LUXEL-E019` | `view-threw` | error | The view or a helper component threw at build time | Fix the error; views run once, at build time, with static data |
| `LUXEL-E020` | `unresolved-import` | error | A module or a named export does not exist | Check the path or the name |
| `LUXEL-E021` | `event-conflict` | error | One event sent with two different shapes (fields or parameter) | One event per shape |
| `LUXEL-E022` | `manifest-grammar` | error | The generated manifest breaks the VSA grammar (markup in a text, a text too long…), or (Sprint 12) the compiled template fails the structural markup check (e.g. a table part outside a table, which browsers do not build as written) | Plain text only: HTML never travels; nest table parts inside `<Stack as="table">` |
| `LUXEL-E023` | `canvas-layout` | error | The hand-written Canvas layout (`src/canvas/<view>.canvas.json`) is invalid or has no SVG | Fix the slot (it names a zone, fits the canvas; grids fit `maxItems`) |
| `LUXEL-E024` | `config` | error | `luxel.config.ts` or the server contract is missing or malformed | The shape documented in `@luxel-framework/compiler/config` |
| `LUXEL-E025` | `async-component` | error | A view or helper component returns a Promise | Synchronous components; import static data |
| `LUXEL-E026` | `non-deterministic-view` | error | `new Date()`, `Date.now()` or `Math.random()` called while the view runs (Sprint 10) or while a view file, `luxel.config.ts` or the contract is evaluated (Sprint 12.3), or two evaluations of the view differ | Remove time and randomness: same input, same bytes |
| `LUXEL-E027` | `public-output-exposure` | error | A public output contains a server state path, or (`luxel check`) a name in `policies.exposure.serverOnly`. Since 0.2.0-beta.1 each output is read as written and with the escapes of its format decoded (CSS escapes, character references, JSON escapes, percent-encoding): the message then ends with "written with …" | Rename the text that repeats it |
| `LUXEL-E028` | `dynamic-attribute` | error | An item field used as an attribute (`className={item.state}`): a dynamic attribute outside the closed list | Only text and `param` come from an item; dynamic attributes are the compiler's (`disabled`, `data-key`, the status class) |
| `LUXEL-E029` | `collection-without-limit` | error | `<Collection>` without `maxItems`, or outside 1–512; a contract collection with `page: false` and no valid `maxItems` (or `maxItems` without `page: false`); a view's `maxItems` over the bound its exempt collection declares; a view bound by a path string that leaves `maxItems` out for an exempt collection. At run time (the host's log, a `CollectionBoundError`): a load or an event's answer with more items than the collection's `maxItems` | `maxItems={30}`; larger lists need pagination (Sprint 7). An exempt list: `collection({ …, page: false, maxItems: 12 })`. At run time: return at most `maxItems` items, or raise the bound where it is declared |
| `LUXEL-E030` | `js-budget` | error | `luxel check`: a page downloads more executable JavaScript (Brotli, the runtime modules its manifest declares) than `policies.jsBudgetKiB` | Fewer capabilities on that page, or a budget that states the real need |
| `LUXEL-E031` | `asef` | error | `luxel check`: app-specific executable code is published (a `.js`/`.wasm` asset, `.luxel/` outputs, a runtime module that is not the shipped universal file or contains an app string) | Publish only the universal runtime modules; app logic stays on the server |
| `LUXEL-E032` | `collection-over-limit` | error | `luxel check`: a collection (view or surface) allows more items than `policies.maxCollectionItems` | A lower `maxItems`, or pagination |
| `LUXEL-E033` | `payload-too-large` | error | `luxel check`: an event request can exceed `policies.maxPayloadBytes`, or a surface exceeds `policies.maxSurfaceBytes` | Shorter `maxLength` on the fields, or a smaller surface |
| `LUXEL-E034` | `event-not-allowed` | error | `luxel check`: a view or surface sends an event outside `policies.allowedEvents` | An allowed event, or extend the list deliberately |
| `LUXEL-E035` | `component-not-allowed` | error | `luxel check`: a view or surface uses a component outside `policies.allowedComponents` | An allowed component |
| `LUXEL-E036` | `secret-exposure` | error | `luxel check`: a public output contains a value shaped like a secret (built-in patterns: private keys, cloud and API keys, tokens…; plus `policies.exposure.secrets`) | Keep secrets on the server, in the environment |
| `LUXEL-E037` | `internal-host-exposure` | error | `luxel check`: a public output names a host listed in `policies.exposure.internalHosts` (any subdomain of it) | Public outputs carry no infrastructure names |
| `LUXEL-E038` | `env-secret-exposure` | error | `luxel check`: a public output contains the value of `LUXEL_VIEW_KEYS`, `DATABASE_URL` or a variable in `policies.exposure.secretEnv` (each key of a key list too) | Read it on the server; never copy it into a view |
| `LUXEL-E039` | `data-class` | error | `luxel check`: a public view shows data above `policies.publicMaxDataClass`, or a surface declares a lower data class than the view it binds | Make the view private, or classify the surface at least as high as its contract view |
| `LUXEL-E040` | `surface-grammar` | error | A dynamic surface breaks the closed surface grammar (unknown field or component, bad id, unknown contract view…) | The shape the message lists |
| `LUXEL-E041` | `markup-in-data` | error | A dynamic surface carries markup or control characters in a text | Plain text only |
| `LUXEL-E042` | `surface-inputs` | error | A surface's Fields and events do not match the contract (missing input, extra Field, item key on an Action, `maxLength` above the contract) | One Field per event input, within the contract's limits |
| `LUXEL-E043` | `forbidden-slot` | error | Data (an item field or a state path) aimed at an attribute no slot may write: `id`, `name`, `style`, `srcdoc`, an event handler, `href`, `src`, or any free attribute | Slots are text, enumerated attributes (`state` + `stateClasses`), numbers (`<Chart>`, `<Bar>`) and input values only |
| `LUXEL-E044` | `event-without-policy` | error | A contract event without an authorization policy (`allow([...roles])` or `publicEvent()`) | Every event declares who may send it; the gateway denies anything else |
| `LUXEL-E045` | `id-without-scope` | error | An event carries an id (its param, a select, a select column of a rows field) without a `refs` kind | Declare the resource kind in `refs` (the app's scope function re-checks every id), or `LOCAL` for an id that names no resource |
| `LUXEL-E046` | `rows-over-limit` | error | A row collection with inputs allows more rows than the `maxRows` policy | Lower `maxItems`, or raise the policy |
| `LUXEL-E047` | `options-over-limit` | error | An `options()` list allows more options than the `maxOptions` policy | Lower `max`, or search on the server |
| `LUXEL-E048` | `page-size-over-limit` | error | A collection shows more items per page than the `pageSize` policy | Paginate on the server with a smaller page; or, for a short fixed list, exempt it in the contract: `collection({ …, page: false, maxItems: 12 })` (`maxItems` still bounds it) |
| `LUXEL-E049` | `missing-translation` | error | A fixed text of a view has no entry in the catalog of a declared language | Add the key to `i18n/<lang>.json` |
| `LUXEL-E050` | `layout-too-deep` | error | The layout nests more elements than render.dom@1 allows (16; Sprint 9, ADR-044) | Flatten wrappers that only carry a class, or move a part into a helper with fewer levels |
| `LUXEL-E051` | `static-view` | error | Sprint 10 (ADR-046): `views.<id>.static` without `public: true`, with `whenAuthenticated`, or an `identity` that names no input of the view's events | `{ public: true, static: true, identity: "<the Field name>" }`; a page with anyone's data is never static |
| `LUXEL-E052` | `data-fetching-in-view` | error | Sprint 10: `fetch`, `XMLHttpRequest`, `WebSocket` or `EventSource` used while a view runs (it would call the network during the build) | Declare the data in the contract, read it in `defineLoad`, show it with `bind`; later changes through `<Action event>` and `defineEvent` |
| `LUXEL-E053` | `browser-api-in-view` | error | Sprint 10: `window`, `document`, `localStorage`, `sessionStorage`, `navigator`, `location`, `history`, `indexedDB` or `alert` used while a view runs (views run in Node at build time; none of their code reaches the browser) | Data and preferences on the server (`defineLoad`), navigation with `ctx.navigate()`, presentation in CSS |
| `LUXEL-E054` | `env-in-view` | error | Sprint 10: `process.env` read while a view runs (its value would be written into a public template). Sprint 12.3: also at the top of a view file, and anywhere in `luxel.config.ts` or the contract (titles, messages, the route table and link addresses are public too) | Read configuration and secrets on the server (handlers, bindings) |
| `LUXEL-E058` | `load-without-policy` | error | Sprint 12 (SEC-S12): a view of the contract has no valid `load` policy (who may run its `defineLoad`; deny by default), or it contradicts the route: `publicLoad()` on a view that is not public, or roles on a public view | Write `load: allow(["role"])`, or `load: publicLoad()` next to `views.<id>.public: true` |
| `LUXEL-E059` | `link-target` | error | Sprint 12.1 (ADR-058): a `<Link to>` names no view or page of luxel.config, or one not served in every variant the linking view is served in (the address is relative, so it keeps the variant) | Link to a route of this app; another site is shown as text |
| `LUXEL-E060` | `server-code-at-build` | error | Sprint 12.3 (ADR-061): a screen file used something imported from a server-only module outside a handler (a top-level call, a value placed in the view). The build never loads server modules; the import is an inert stand-in. Move the statement into the handler or into the server module. |
| `LUXEL-E061` | `string-where-accessor` | error | Sprint 12.3 (ADR-061): in a screen, state, events and inputs are named with accessors (`bind={state.summary}`, `event={events.add}`, `<Field for={events.add.inputs.name}>`), not strings, and an input's bounds are declared with its event. |
| `LUXEL-E062` | `input-without-field` | error | Sprint 12.3 (ADR-061): an event declares an input that no field of the view fills. |
| `LUXEL-E063` | `screens-need-permission-model` | error | Sprint 12.3 (ADR-061): screen files are evaluated in a separate Node process started with Node's permission model and nothing allowed; this Node has neither `--permission` nor `--experimental-permission`, and the build does not evaluate a screen in its own process | Build with a Node that has the permission model (every version Luxel supports has it) |
| `LUXEL-E064` | `route-path` | error | Sprint 12.3 (C5): a declared `path` is not a static route: it has a parameter segment (`:id`, `*`, `[id]`; route parameters are not available yet), it is outside the grammar (lowercase segments of letters, digits and dashes, starting with "/", no trailing slash), it is reserved (`/_luxel`, `/healthz`, a variant's prefix), or its view is served in more or fewer than one variant | Write a path such as `"/"`, `"/pricing"` or `"/docs/getting-started"`; with several variants, `variants: ["dom"]` next to it |
| `LUXEL-E065` | `route-collision` | error | Sprint 12.3 (C5): two views or pages declare the same path, or one declares two | Give each view its own path, or remove one to keep that view's id address `/<variant>/<view id>` |
| `LUXEL-E066` | `logout` | error | Sprint 12.3 (C15): a `<Logout>` the build cannot compile to its sign-out form. The form posts to one fixed address and the server answers with one fixed redirect, so an app has one destination: `to` (or, without it, the view's `loginView`) names no view or page of luxel.config, or one not served in the variant of `home`, or one that is not public (the visitor arrives without a session, and the host's route guard would redirect a private view to its `loginView`); two `<Logout>` of the app name different destinations; the `<Logout>` is inside a form (`as="form"`: a form cannot hold another); or the view is served in a variant that does not fill templates (`projection: 'slots'`), where the form does not exist | Give every `<Logout>` the same `to`, a public view served in the variant of `home`, and place it outside the forms; in a view of another kind of variant, sign out with an `<Action>` whose handler calls `ctx.signOut()` |
| `LUXEL-E069` | `view-transition-name` | error | A `transitionName` is invalid, reserved, used twice on one page (including composite pages), or used inside a repeating collection item template | Use a unique CSS custom identifier such as `"payment-card"` on a `View`, `Stack` or `Row` outside item templates. Raw characters must follow the CSS identifier grammar. The names `root`, `auto`, `none`, `match-element`, `initial`, `inherit`, `unset`, `revert`, `revert-layer`, `revert-rule` and `default` are reserved regardless of case. |
| `LUXEL-E057` | `throttled-ignored` | error | Sprint 11 (red team RT-4): `accountLimit: 'handler'` and a sign-in handler that never reads `ctx.throttled` (the per-account limit would be gone) | Read `ctx.throttled` and ask for a second factor, or use `refuse` / `delay` |
| `LUXEL-W004` | `sign-in-without-identity` | warning | Sprint 11 (red team RT-1): a public view's handler signs in and the view names no `identity` (only the per-address limit applies) | Add `identity: '<username field>'` to the view |
| `LUXEL-E056` | `static-load-session` | error | Sprint 11 (ADR-049): the load of a static view reads `session`, `userId`, `roles` or `scopes` (it runs once, at start-up, for everyone; at run time its context has no session) | Show only what is the same for everyone, or drop `static: true` |
| `LUXEL-E055` | `read-writes` | error | Sprint 11 (ADR-050): the handler of a read event (`effect: 'read'`) reads `ctx.eventId`, holds an SQL statement that writes, or calls a store's `write()` (its own text; a helper's write fails on the read-only connection). Sprint 12: code outside the handler that reads a read's event id throws `LUXEL-E055: … is a read, and a read has no event id` at run time | Make it a write (remove `effect: 'read'`), or keep the handler to reading |
| `LUXEL-W001` | `canvas-missing-slot` | warning | A zone has no slot in the Canvas layout (Luxel Visual will not paint it) | Add the slot |
| `LUXEL-W002` | `not-verifiable-statically` | warning | `luxel check`: a policy needs a measurement (`initialTransferKiB`, `scalability`); the check reports it as NOT VERIFIABLE STATICALLY with any static lower bound | Measure it (examples/bench, a load test) |
| `LUXEL-W003` | `critical-css-over-limit` | warning | Sprint 8: a page's CSS is above the 4 096 B inline limit and even its first-paint part (critical CSS) is above it, so the whole CSS is linked and blocks the paint | Trim the rules the template uses, or split the view |
| `LUXEL-E067` | `write-without-lock-scope` | error | 0.2.0-beta.1 (PENTEST-1 P4, ADR-068): a view has a write event (an event whose policy is not `effect: 'read'`) and declares no `lockScope`, or declares one other than `'view'` or `'user'`; there is no default. `luxel build` reports it on the contract, `luxel check` on `.luxel/events.json`; luxel-host refuses the same at start (`LUXEL-S048`) | `lockScope: 'user'` when the view shows the signed-in user's own state, `'view'` when its users share it: in `server/contract.ts`, or `s.define({ lockScope })` in a screen |
| `LUXEL-E068` | `surface-contract-sign-in` | error | `luxel check` found a dynamic surface whose contract is static, declares `identity`, has a sign-in handler, or has a handler whose sign-in behavior cannot be determined. Luxel-host refuses the same at start (`LUXEL-S056`) | Choose a non-static contract without `identity` whose handlers return known non-sign-in results. Use inline handlers with explicit context calls |
| `LUXEL-E070` | `invalid-option-key` | error | At run time, a select option key fails the item-key grammar | Use a key matching `^[a-z0-9][a-z0-9_-]{0,31}$` |
| `LUXEL-E071` | `invalid-item-key` | error | At run time, a collection item key fails the item-key grammar | Use a key matching `^[a-z0-9][a-z0-9_-]{0,31}$` |
| `LUXEL-E074` | `checked-action-without-status` | error | A checked action lacks a status slot for the stale-page refusal in a projection | Use `status` on an item or surface action or `changeStatus` on a row change, and give the referenced Status zone a slot in every built projection |
| `LUXEL-E075` | `invalid-write-target` | error | A write has no valid target class or a selection-dependent write cannot carry a valid scoped key. Polling actions must be reads | Declare `target` and use a keyed dispatch with a resource ref for `'select'` or `'subject'` |
| `LUXEL-E076` | `invalid-subject-declaration` | error | A session view with writes has no valid subject declaration, or its declared resource kind has no callable resolver at startup | Declare `subject: 'none'` for independent writes, or declare a kind and supply its resolver in the server bundle |
| `LUXEL-E077` | `overlapping-canvas-activation-areas` | error | In a view with a `target: 'subject'` write, two Canvas action slots or action collection cells overlap | Move or resize the slots or grids so every activation area is disjoint at `maxItems` |
| `LUXEL-E078` | `reserved-name` | error | A zone or an event is named `luxel-load`, `luxel-load-status` or `luxel.load`: the framework declares these for the pending values of a load (ADR-073, VSA 0.10.0) | Rename the zone or the event |
| `LUXEL-W006` | `no-room-for-pending-load` | warning | `luxel check`: a page with a view whose load declares a pending value fits `policies.jsBudgetKiB`, but not with the module `late`, which such a page loads at start. The host answers the page whole. Since 0.5.0 the check reads the shape of what the load gives to `ctx.snapshot`, from the syntax tree of the built bundle (ADR-073 amendment 4): a value that is a function written in place, a name bound to a function (in the load, at the top of the bundle, or exported by a JavaScript file of the app that the bundle imports), a call of a bundled function that returns a function, a member of an object written in the bundle, either side of a condition, and the same inside a nested object, an object given by name or a spread; the load itself may be given by name. Whether a value is pending is decided when the load runs, so this is the best answer without running it: a value from any other call or expression, a function of a package, an object built by a helper, and a project that was not built are not seen (the host then logs `luxel.parts` / `part-budget`). Not printed for a page whose loads declare none | Give the value settled, or raise `jsBudgetKiB` to the figure in the message |
| `LUXEL-W005` | `text-replaced` | warning | At run time, the server adapter replaces a text that fails the served-text rule with U+FFFD | Check rendered data for markup-like text, disallowed controls or an exceeded length limit |

`transitions: true` in `luxel.config.ts` enables CSS-only cross-document View Transitions. The
compiler validates `transitionName` even when the flag is off. The
`prefers-reduced-motion: no-preference` media query encloses the navigation opt-in and the compiled
names, and the stylesheet holds nothing else. A native stylesheet link delivers it. The compiler
targets named containers by their position in the template, leaving all authored classes
available. The names match under `:root:active-view-transition` only during an active transition,
so they leave the resting paint order alone, including in browsers with only same-document support.

A transition name is published in that stylesheet, so it is public text: a name whose CSS escapes
decode to a server state path (`demo\.heading` on a view that binds `demo.heading`) is
`LUXEL-E027`, like the same path in any other public output.

No pending feedback is compiled in 0.2.0-beta.1 (GAPS.md): the runtime marks every action of a
view busy during any request of the view, a poll included, so CSS alone cannot outline only the
form the user submitted.

Browser acceptance is NOT TESTED: the tests read the compiled HTML, CSS and hashes. Whether a
browser captures the named element during a navigation with JavaScript disabled, and whether a
reduced-motion preference suppresses the transition, has not been run in any browser.

## luxel check

`luxel check [--json] [--root <dir>] [--out <dir>] [--surface <file>]` runs the policies of
`luxel.config.ts` (`policies`) over the compiled output (codes E030–E039, W002), and, with
`--surface`, checks a dynamic surface before projection (E032–E035, E039–E042). The same checks
are a library (`@luxel-framework/check`: `checkProject`, `checkSurface`) with the same codes; the host runs
`checkSurface` on every surface an agent proposes and refuses it (422) on any error. Text and
JSON output have the shapes above.

## Examples

The examples below are real output: the corpus view
`packages/compiler/test/project/src/views/e001-onclick.view.tsx`, compiled with `luxel build`.

Text:

```text
src/views/e001-onclick.view.tsx:8:7 - error LUXEL-E001 (no-function-handler): "onClick" on <Action> is a function. Functions never run in the browser in Luxel: there are no event handlers.

  8 |       <Action id="pay" event="transfer.submit" onClick={pay}>Pagar</Action>
    |       ^
  suggestion: Logic runs on the server: use <Action event="..."> and handle the event with defineEvent. Local presentation changes go in onSuccess (clear, focus).
```

JSON (`luxel build --json`):

```json
{
  "code": "LUXEL-E001",
  "severity": "error",
  "file": "src/views/e001-onclick.view.tsx",
  "line": 8,
  "column": 7,
  "rule": "no-function-handler",
  "message": "\"onClick\" on <Action> is a function. Functions never run in the browser in Luxel: there are no event handlers.",
  "suggestion": "Logic runs on the server: use <Action event=\"...\"> and handle the event with defineEvent. Local presentation changes go in onSuccess (clear, focus)."
}
```

The corpus has 32 erroneous views, one per file, each with its expected code and position on its
first line. They cover 27 of the first 30 error codes (`LUXEL-E000` to `LUXEL-E029`) and `LUXEL-E066`
(a `<Logout>` inside a form). The three left out of the first 30 are project-level checks, not
view mistakes: `LUXEL-E023` (Canvas layout), `LUXEL-E024` (config) and `LUXEL-E027` (exposure
guard). `packages/compiler/test/compiler.test.ts` checks every corpus view in both formats.
