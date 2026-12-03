# ADR-061 — Authoring API 0.1: one screen file, a generated contract, typed bindings, screen tests

- Status: **DRAFT** (Sprint 12.3, Phase 1). Not accepted. `docs/criteria-12.3.md` freezes this ADR only after the
  session with a person outside the project; until then every point below can change, and nothing may be built on
  it (rule 6).
- **Owner's decisions, 2026-12-03** (`docs/sprints/12.3-owner-decisions-2026-12-03.md`): the reading of D2 in §4
  is **confirmed** (handler types and the contract both come from the screen's declaration); D1 (b)'s "compiled
  artifact" is read as "an artifact that is served or public" (`docs/criteria-12.3-notes.md`, note 1). The ADR
  **stays DRAFT until the session with a person outside the project**; the owner will give its name and date.
- Rows it serves: D1, D2, D3, D4 (core); D5, D6, D7, C3, C5, C14, C15 attach to it (outlined in §8).
- Written by the orchestrator before reading Codex's independent proposal
  (`docs/sprints/12.3-proposals/authoring-api-codex.md`), except that the last three paragraphs of that proposal
  were seen by accident in a log tail. The comparison and the dissent are in "Alternatives and dissent".
- Nothing here has been implemented or measured yet. Statements about esbuild and TypeScript behaviour marked
  **TO VERIFY** are assumptions to be settled by an experiment before the ADR is proposed for acceptance.

## Context

A screen is written today in five places (`packages/create-luxel/template`): the view (`src/views/*.view.tsx`),
the contract (`server/contract.ts`: state tree, policies, messages), the handlers (`server/events.ts`), the
bindings and the route in `luxel.config.ts`. The same names are written several times: a state path is declared in
the contract, written as a string in the view (`bind="contacts.rows"`) and again as a string in every handler
(`ctx.set('contacts.rows', …)`); an event name is in the contract, in the view and in the generated reference a
handler imports. Handler types come from a generated file (`.luxel/server.ts`), so they are wrong until the next
build, and the handlers of the template and the demo carry type escapes (`as never`, a hand-written `Ctx`).
Behaviour can be tested only through a browser.

One constraint shapes everything: **a view is executed at build time** (`compiler/src/load.ts` bundles the view
with esbuild and imports it in the compiler's process). If the handlers move into the view's file, their imports
(a database pool, a module that reads a secret) would be loaded and run by `luxel build`. Criterion D1 (b) forbids
exactly that: compiling a screen executes no side effect of server modules, and a secret imported in the screen
file appears in no compiled artifact.

## Decision

### 1. One file per screen: a declaration with its handlers and its view

`src/screens/<id>.screen.tsx`, in two steps: `const s = screen({ state, messages })` declares the schema (data
only), and `export default s.define({ route, load, events, view })` adds the handlers and the view, typed from
it. (Two steps because a helper outside the handlers needs the screen's types, `typeof s.types.complete`, and in
a single literal those would refer to the object being declared.) The contacts screen, shortened; the whole file
is `tests/fixtures/screen-app/src/screens/contacts.screen.tsx` on the branch `claude/authoring-api`:

```tsx
import { allow, collection, input, local, plural, ref, screen, text } from '@luxel-framework/server/screen';
import { Action, Collection, Field, Row, Stack, Status, Text, View } from '@luxel-framework/ui';
import { contactOps } from '../../server/contacts.mjs';          // server-only: never loaded by the build (§2)
import login from './login.screen.js';

const USER = ['user'];
const PAGE_SIZE = 5;

const s = screen({
  state: {
    rows: collection({ key: 'id', fields: { name: text(), email: text(), added: text() } }),
    pages: collection({ key: 'id', fields: { label: text() } }),
    summary: text(),
  },
  messages: {
    added: 'Contact {0} added.',
    removed: 'Contact removed.',
    nameInvalid: 'Enter a name of 1 to 60 characters.',
    empty: 'No contacts yet. Add the first one above.',
    summary: plural({ one: '{0} contact · page {1} of {2}', other: '{0} contacts · page {1} of {2}' }),
  },
});

/** One page of the user's contacts: the whole state, and the version it was read at. */
function contactPage(message: typeof s.types.messages, userId: string, page: number) {
  const { rows, total, version } = contactOps.page(userId, page, PAGE_SIZE);
  return { version, values: { rows: …, pages: …, summary: total === 0 ? message.empty() : message.summary(total, …) } satisfies typeof s.types.complete };
}

export default s.define({
  route: { loginView: login },
  load: s.load(allow(USER), async (ctx) => {
    const p = contactPage(ctx.message, ctx.session.userId, 1);
    return ctx.snapshot(p.version, p.values);
  }),
  events: {
    add: s.event(
      { policy: allow(USER), inputs: { name: input({ maxLength: 60, required: true }), email: input({ maxLength: 254, required: true }) } },
      async ({ name, email }, ctx) => {
        const clean = name.trim();
        if (clean.length < 1 || clean.length > 60) return ctx.reject('VALIDATION', ctx.message.nameInvalid());
        contactOps.add(ctx.session.userId, { name: clean, email: email.trim().toLowerCase(), addedAt: Date.now() });
        const p = contactPage(ctx.message, ctx.session.userId, 1);
        return ctx.update(p.values).success(ctx.message.added(clean)).version(p.version);
      },
    ),
    // A page key names no record: local(). A contact id is checked by the scope function of "contact" first.
    page: s.event({ policy: allow(USER, { effect: 'read' }), param: local() }, async (_input, ctx) => …),
    remove: s.event({ policy: allow(USER), param: ref('contact') }, async (_input, ctx) => {
      contactOps.remove(ctx.session.userId, ctx.param);
      …
    }),
  },
  view: ({ state, events }) => (
    <View title="Contacts" dataClass="internal" className="page">
      <Row as="form" className="form form--inline">
        <Field for={events.add.inputs.name} label="Name" autoComplete="off" />
        <Field for={events.add.inputs.email} label="Email" autoComplete="off" />
        <Action id="add" event={events.add} status="result" busyLabel="Adding…">Add</Action>
      </Row>
      <Status id="result" />
      <Text bind={state.summary} as="p" />
      <Collection bind={state.rows} maxItems={PAGE_SIZE} as="tbody" label="Contacts">
        {(c) => (
          <Stack as="tr">
            <Text as="td">{c.name}</Text>
            <Action event={events.remove} param={c.id} status="result">Remove</Action>
          </Stack>
        )}
      </Collection>
    </View>
  ),
});
```

What is written once, and where:

| Thing | Declared | Every other use is |
|---|---|---|
| A state field and its leaf type | a property of `state` | a property access on a typed accessor (`state.rows` in the view) or a property of a typed object (`ctx.update({ rows })`, the load's return value) |
| An event, its policy, its inputs, its parameter kind | one property of `events` (`s.event(…)`) | `events.add`, `events.add.inputs.name` (accessors) |
| A message and its arguments | a property of `messages` | `ctx.message.added(clean)`; the argument count is derived from the template text by the type system; a `plural` takes the count first |
| Who may load, the route | `s.load(policy, …)` or `s.staticLoad(…)`, `route` | — |
| The view id | the file name | importing the screen (`route: { loginView: login }`, `ctx.navigate(login)`, `<Link to={login}>`) |

There are no path strings, no event-name strings and no hand-written handler types. Policies stay mandatory and
deny by default: an event or a load without `policy` is a type error and a compiler error (LUXEL-E058 and its
event equivalent keep their meaning).

### 2. The split: the build never loads a server module (D1 b)

The screen file is one module, but it is loaded in two different ways.

**Build half (compiler).** The compiler bundles the screen file with esbuild as today, with one new resolver rule,
applied to the screen file and to everything it imports, recursively:

- **Loadable at build** (an allowlist by kind, closed): `@luxel-framework/ui` and its subpaths; relative imports of `.tsx`
  files (components, other screens), `.json` and `.css`.
- **Everything else is server-only and is never read**: every other relative file (`.ts`, `.mts`, `.js`, `.mjs`,
  whatever its directory), every bare package, every `node:` module. The resolver does not hand the file to
  esbuild; it substitutes a **stand-in module** generated by the compiler, whose exports are inert tokens: any
  export name resolves; reading a property of a token gives another token; **calling, constructing or converting
  a token to a primitive throws** a located diagnostic ("server code ran at build time: move it inside a handler").

  The handlers are closures: declaring them captures tokens and runs nothing. The compiler evaluates the module
  (the declaration, the helper calls, the view function) and never calls a handler. A top-level statement of the
  screen file that uses a server import (`const pool = createPool()`) throws the diagnostic; a server value that
  reaches the view (`maxItems={config.size}`) is a token, refused by the analyzer as a non-literal.

  So the guarantee is by construction and does not depend on tree shaking: the bytes of a server-only module are
  never read by the build, so they cannot run and cannot appear in any artifact. The existing build-time guard
  (`guard.ts`: network, browser APIs, `process.env` throw while a view runs) stays on for the loadable part, and
  the view is still evaluated twice (LUXEL-E026).
- Public artifacts (template, slot map, manifest, static pages, CSS) are produced only from the analyzed element
  tree, as today; a handler's source text has no path into them. **No source map of a screen is written to any
  public directory**; the map used for D6 lives in memory during the build.

**Server half (host).** `luxel build` writes `.luxel/events.mjs` by bundling the same screen files for Node with
their real imports (as `bundleEvents` does today for `server/events.ts`); the host imports it, reads each screen's
declaration and registers the handlers. The view function is present in that bundle and is never called there.

Failure modes, all closed: a helper the view needs that lives in a `.ts` file is a stand-in → the view gets a
token → a diagnostic that says to move the helper to a `.tsx` file or to pass a literal (fail closed, never a
silent load); a `.tsx` component with a top-level side effect runs at build, as views' helpers do today, under
the same guard (**to decide after the experiment**: whether file writes and child processes join the guard's
list, so that the D1 (b) test also covers a `.tsx` helper); a secret written as literal text inside the JSX is
published, because the author wrote it into the page — the React-mistakes diagnostics do not cover this and a
scan for high-entropy literals is a possible `luxel check` rule (recorded, not promised).

**Where the screens' code runs (added 2026-12-02 after the second blind review; disagreement 2).** The rule
above is about imports. Code that reaches for a file another way (Node's built-in loader through `process`, a
child process) is refused by a second, independent mechanism: the build never evaluates a screen in its own
process. The part of the compiler that runs the screens' code (`screen-eval.ts`: evaluate the bundle, read each
declaration, run each view twice, read each handler's text) returns JSON only, and the build runs it in another
Node process started with Node's permission model and **nothing allowed**: its whole program arrives on standard
input, its environment is empty, and Node refuses it file reads and writes, child processes, worker threads and
native add-ons (`screen-confined.ts`). The flag is `--permission`, or `--experimental-permission` on the Node
versions where that is its name; a Node with neither cannot build screens (LUXEL-E063).

Limits, stated as they are: Node documents its permission model as a guard against mistakes, **not a sandbox for
hostile code**; a screen file is the project's own code, and this is not a claim that a hostile one is contained.
On Node 22.12 the permission model does not cover the network (measured: a socket can be opened; on 26.13 it is
refused). A signal to another process (`process.kill`) is not covered on either. View files (`.view.tsx`) and
`luxel.config.ts` are still evaluated in the build's process (ADR-010).

**TO VERIFY** by experiment before acceptance: (a) an esbuild `onResolve`/`onLoad` plugin can serve one CommonJS
stand-in for arbitrary named imports (`import { a, b } from` a module whose exports object is a Proxy);
(b) import cycles between screens (login ↔ contacts) evaluate, since each use is inside a closure or the
declaration object; (c) the D1 (b) test (a server module whose top level writes a file and exports a marker
secret; both absent after `luxel build` and `luxel check`, in every artifact including maps).

### 3. Typed bindings (D3)

`view` receives accessors derived, by type inference, from the same declaration: `state` (one accessor per leaf,
typed by leaf kind, so a `<Chart scale>` refuses a text leaf at compile time), `events`, `inputs`. At build time
an accessor is a frozen object carrying the path; the analyzer reads it where it reads the string today. A
string in `bind=`, `event=`, `scale=` or `columns=` is a diagnostic in a screen file (it stays valid in a
`.view.tsx` during the migration, §7). Collections keep the item callback (`(c) => c.name`), now typed from the
collection's `fields`.

Rename: accessors are homomorphic mapped types over `typeof state`, so the editor's rename of a state property is
expected to update every use (view, `ctx.update`, the load's result). **TO VERIFY** with the criterion's test (the
TypeScript language service's rename locations for a state field cover every binding of the demo screen).

### 4. Handler types (D2)

Everything a handler touches is typed from the declaration, by inference, with no generated file between the
author and the type checker:

- `inputs`: one `string` per declared input (rows inputs: a typed list); an undeclared name is an error.
- `ctx.update({...})` and the load's return: a partial object of the state's shape with each leaf's value type
  (text → string or a message; money → integer; collection → items with exactly the declared fields).
- `ctx.message.<key>(...args)`: the key must exist; the number of arguments is the number of placeholders.
- `ctx.param`: `string` when the event declares `param`, absent otherwise. `ctx.session.userId`: `string` in a
  handler whose policy is `allow(...)`, `string | null` under `publicEvent()`; `Session.displayName` exists (D7).
- A read (`effect: 'read'`) gets no event id (ADR-050), a static load no session (ADR-049), as today.
- `ctx.navigate(otherScreen)` takes a screen, not a string.

Negative type tests (`tests/types/screen/`, each a `@ts-expect-error` case that must be an error under
`tsc --strict`): a wrong state field; a value of the wrong leaf type; an unknown event; an undeclared or missing
input; a message with the wrong argument count; an unknown plural key; a handler returning another screen's
state; `ctx.param` on an event without one; `ctx.eventId` in a read; a missing policy. A lint rule
(`scripts/lint-rules.mjs`) fails the build on `as never`, `as unknown as`, `any`, `@ts-ignore` and
`@ts-expect-error` in the template, the demo and their helpers (type-test directories excepted).

**The generated contract and its types.** The compiler still generates the contract: evaluating the declarations
gives the `ServerContract` the gateway, `luxel check`, `luxel test` and the agent tools read (written to
`.luxel/contract.json`, server-only), and a small generated type file for what inference cannot know inside one
file (the app's view ids and routes, for the config and for tools). The handler types themselves come from the
declaration by inference, not from that file. Criterion D2 says "handler types derived from the generated
contract": this draft derives both the contract and the types from the one declaration instead, so that types are
right before any build. This is a reading of the criterion, not a change of it: its measurable parts (0 escapes
with the lint rule, the negative type tests) are met either way. **Confirmed by the owner on 2026-12-03:**
handler types and the contract both come from the screen's declaration. The literal alternative (types emitted
from the contract, as `.luxel/server.ts` today) stays in "Alternatives" as the road not taken.

### 5. `luxel test` (D4)

**Built on 2026-12-03** (branch `claude/d4-luxel-test`; `packages/cli/src/test/`, exported as
`@luxel-framework/cli/test`; guide: `docs/guide/testing-screens.md`). This section says what was built. Where it
differs from the plan written on 2026-12-02 the difference is named, and the plan's five points "to verify
when it is built" are answered one by one below.

```js
import { open, test } from '@luxel-framework/cli/test';

test('adding a contact shows it and its message', async (t) => {
  const page = await open('contacts', { as: { userId: 'u1', roles: ['user'] } });
  page.fill({ Name: 'Ada Lovelace', Email: 'ada@example.com' });
  await page.press('Add');
  t.equal(page.status(), 'Contact Ada Lovelace added.');
  t.deepEqual(page.rows('Contacts').map((r) => r.cells[0]), ['Ada Lovelace']);
});
```

- It runs the **built** app. `luxel test` does not compile: it refuses when there is no build, or when a
  file of the app is newer than `.luxel/build.json`, and names the file. (The comparison is by modification
  time: a guard against a forgotten build, not a content check; GAPS.md.)
- `open` requests the screen's page from the **real host** (`startHost` of `@luxel-framework/gateway`, the production
  code path) on `127.0.0.1`, port 0, with a view key made for the test process, and the app's own bindings.
  One host per test process; node:test runs each test file in its own process.
- The page is driven by the **runtime's own core**, not by a model written for tests: `createRuntime`,
  `Context` and `createHttpTransport` of `@luxel-framework/runtime` resume the page and send its events (state and
  deltas, tokens, one event in flight, local messages, `onSuccess` transitions, the form token of a static
  view, recovery, navigation). The harness adds what a browser adds around the runtime: cookies,
  navigation, request headers. The one part that differs from a browser is the renderer (`model.ts`): it
  reads the slots from the parsed tree of the served HTML with the DOM renderer's rules and paints nothing.
  A test reads the context's effective zones.
- Assertions and actions address what the compiled view has, by what a person sees: fields, actions and
  collections by label, status and text zones by id (a bound text has no label; its id is its state
  field's name). The names are the **served page's**: an action's name is the text its button shows
  (after the runtime paints the zone, the text the runtime writes there, as in the DOM renderer), a
  field's is its `<label>` or `aria-label`. The manifest's label is not used for them: a button whose
  served text was changed is not pressable by the old label, and one with no text is not pressable at
  all, not even by id (first version, until the blind review of 2026-12-03: the manifest's label was
  used for actions). A collection is the exception: the DOM page does not carry its label (GAPS.md), so
  the manifest's label is used unless the list has an `aria-label`. An event leaves only through an action of the page, with the inputs of its form and a key
  the page shows. `Page` has no method that takes an event name.
- `luxel test --mutate-bindings`: for each bound zone of each compiled view, the suite runs again with that
  zone removed from the compiled view (`LUXEL_TEST_REMOVE_ZONE=<view>/<zone>`). A **bound zone** is a zone
  of the manifest's address table, that is, a zone the compiler gave a slot: a text or collection bound to
  state, a field, an action, a status zone. Static texts (a heading) are not bound and are not mutated.
  - *What the mutation is* (`packages/cli/src/test/mutate.ts`; changed after the blind review of
    2026-12-03, which found that the first version only hid the zone from the page's lookups after the
    whole view was mounted, so a removed input still sent the value the page held). The zone is removed
    from the two compiled artifacts the harness holds, **before anything is mounted**: from the parsed
    served page (the zone's element with its content and the `<label>` that names it; the remaining
    slots renumbered, dense and in order) and from the manifest given to the runtime (the zone's
    declaration and address, every reference to it in an action's `statusZone` or `onSuccess`, the field
    it filled in each event, each event no remaining action sends). What the server holds or answers for
    that zone (resume block, state read, answer operations) is not passed to the page. The runtime core
    resumes and drives a view that lacks the zone: a removed field's value is not sent.
  - *What it is not.* It is not a rebuild from a mutated source. No source and no build file changes, and
    the server is the app's build: same handlers, same wire tables. The wire encodes an event's fields
    and a view's addresses by their compiled order, so the mutated view's transport encodes requests and
    decodes answers with the compiled manifest (integrity-checked as always) and the field the removed
    input filled travels empty, as the protocol's encoder writes any field without a value. A rebuild
    would differ in two ways: the compiler refuses some removals (an input no field fills, `LUXEL-E062`),
    and the server's own tables would shrink. One zone at a time; texts, order and handlers are not
    mutated.
  - *What counts as detected* (also changed after that review: the first version counted any nonzero exit
    code). The runner reports in TAP for these runs, and a mutant is **detected** only when the runner
    exited by itself with its summary, no test file's process was killed, crashed or exited before its
    tests finished, no test timed out or was cancelled, and at least one test failed. Anything else (the
    runner did not start, a signal, the per-run time limit of 300 s, no summary) is `error: not
    evaluated (<reason>)` for that zone: never counted as detected, and the command exits with 1. The
    baseline run is read the same way.
  - *Second blind review (2026-12-03), four changes.* (1) A row's actions were read from the item
    template and given to every row; now `PageModel.rowButtons` reads them from **that row's own
    element**: the served row for an item the page arrived with, the item template for an item that
    arrives in an answer. This is `paint` of `packages/runtime/src/modules/collection.ts`: an item with
    an element keeps it (its texts are written, its buttons are not touched), an item without one gets
    `template.content.firstElementChild.cloneNode(true)`, an item the state drops loses its element; the
    model applies the same three rules when the runtime asks it to paint the collection. (2) Mutant runs
    were up to four at a time; now one at a time, because the harness cannot know whether the app's
    stores are per process (`--jobs <n>` is the developer's statement that they are), and the unmutated
    suite runs again after the mutants: if it does not pass, every zone is "not evaluated". The harness
    resets no state; the guide says the suite must be repeatable. (3) The time limit ended the runner
    only; now a captured run is the leader of its own process group (`detached`), the group is killed by
    its id (the pid of the child spawned, never a name) at the limit and after every captured run, and
    the run is over when nothing of the group answers signal 0; survivors make the run "not evaluated".
    `--mutant-timeout <ms>` sets the limit. Windows has no process groups: only the runner is ended
    there (not tested on Windows). (4) A run is "passed" only with at least one passing test: a suite of
    skipped or todo tests is not a baseline, and such a mutant run is "not evaluated".
  - *Sign-out forms (C15, 2026-12-03).* `<Logout>` compiles to a native form the runtime leaves to the
    browser; its zone is a fixed text in the manifest, with no slot and no event. The harness treats it
    as what it is: the form's button is recognised in the served page with `logoutZones` of
    `@luxel-framework/check/markup` (the host's and `luxel check`'s recogniser; no second one), listed among the
    page's actions by its served text, and `press` sends the form's navigation (POST `/_luxel/logout`,
    empty urlencoded body, `Origin: null`, `Sec-Fetch-Site: same-origin`, `Sec-Fetch-Mode: navigate`,
    `Sec-Fetch-Dest: document`, the cookies) with `node:http`, because Node's `fetch` writes its own
    `Sec-Fetch-Mode`. The answer's cookies are kept and its 303 is followed as a page load. The mutation
    includes the form (kind `sign-out`, read from the compiled template with the same function) and
    removes the form with its button: on the fixture `contacts/logout` is detected. A refused sign-out
    cannot be produced through `press` (the harness always sends same-origin); the gateway's refusals
    are tested in `tests/security/s12-3-logout.test.mjs`.
  - *Zombies (found in the measurement container, 2026-12-03).* "Nothing of the group is left" was asked
    with signal 0, which succeeds on a zombie; in a container whose PID 1 collects nothing every killed
    orphan stays one, so each stopped run would wait 5 s and be reported with survivors. Now, on Linux,
    `groupAlive` and `processAlive` read `/proc/<pid>/stat` (state and process group, counted from the
    last ")" of the line) and a zombie is not running; where there is no `/proc` (macOS) signal 0 stays,
    and a zombie there counts as running until it is collected. Tested with the parser, an injected
    process table and a real zombie (a child of a `sleep` that never waits for it). After the blind
    review of that fix: (1) a zombie **leader** may still have running threads (it called
    `pthread_exit`), so a process has ended only when its state is Z or X **and** `num_threads` (field
    20 of the same line, read in the same read as the state; a process that has really ended reports 1)
    is at most 1; (2) the scan has three outcomes per process, gone (no entry), read, or unknown (it
    could not be read or understood), and the group is "gone" only when signal 0 to it fails, or the
    table was listed, every entry was read or had vanished, and every member found has ended; anything
    unseen leaves the old answer (signal 0 succeeded: running); (3) `groupGone` itself is tested, with
    an injected table and with a real group that holds only a zombie. After the second review of it:
    the scan may only ever turn "exists" into "has ended", and only when it is certain to see the group.
    The final rule, for "is anything of this run's group still running?":
    1. signal 0 to the group fails (ESRCH): gone;
    2. signal 0 answers EPERM (something is there that the harness may not signal): running;
    3. signal 0 succeeds, and `/proc` is not believed or the scan is incomplete: running;
    4. signal 0 succeeds, `/proc` is believed and the scan is complete: running only if a process of
       the group has not ended (a zombie with no other thread has).
    `/proc` is believed when `/proc/self` is the harness's own pid (a procfs of another PID namespace
    shows it under another number), the procfs mounted at `/proc` has no `hidepid=` other than `0`/`off`
    in `/proc/self/mountinfo` (a filtered listing leaves processes out without an error), and, for each
    run, `/proc/<leader>/stat` gives the run's leader a group id equal to its pid. That last check
    stands in for comparing the harness's own group, which Node cannot ask for (no `getpgid`): the
    leader was spawned `detached`, so its group id is its pid by construction, and it is the very field
    the scan compares. Where `/proc` is not believed, signal 0 decides as before the fix, and a zombie
    nobody collects counts as running (a stopped run then waits 5 s and is "not evaluated").
    After the third review: the scan stays **synchronous** (one listing, one small read per entry,
    nothing of the harness in between, so the answer is about one moment; an asynchronous scan would
    interleave with the exits it looks for). Its cost is the time it holds the event loop and with it
    other runs' kill timers under `--jobs`: measured on the development machine, median 37 to 38 ms
    for a full scan of 3 104 to 3 109 entries (min 32, max 45 over 2 × 50 scans; about 12 µs an entry);
    in the measurement container (about 2 800 zombie entries more): **NOT MEASURED** by the
    implementing agent. Bounds: the run's time limit is armed before anything is read from `/proc`;
    cleanup scans once at least, checks its 5 s limit before and after every further scan, and leaves
    the loop free between scans for 100 ms or three times the last scan, whichever is longer.
  - *Route table (C5).* `open` and `goto` use the id address; a view with a declared path answers 302 to
    it, the harness follows the redirect, and `page.path` is the path (`/pricing`), `page.screen` the
    view. The harness has no function that follows or lists links. Tested on `tests/fixtures/routes-app`.
  - On the fixture app: 12 bound zones, 12 detected; a suite that reads no summary text gets exactly
    `contacts/summary` reported; a suite that only presses a form's action, on a screen whose select
    arrives holding an option, fails without the select (the answer is `VALIDATION`) and all four zones
    of that screen are detected; a mutant whose test process is killed is reported as not evaluated
    (`tests/conformance/luxel-test.test.mjs`). The criterion needs 100 % on the demo: **NOT MEASURED**
    there (the demo is not written as screens yet).
- Runner: `node:test`. `test` is its `test` with `node:assert/strict` on the argument.
- Time, measured on the fixture app (9 tests in 2 files, in-memory stores, after build; a shared machine
  under other load, so an indication and not the criterion's measurement): node:test's `duration_ms` over
  10 runs min 888, median 926, max 1034 ms; `luxel test` wall time min 1068, median 1123, max 1224 ms;
  `luxel build` 0.41 to 0.45 s, reported apart. Per test file about 0.45 s is fixed cost (importing the
  harness about 90 ms; starting the host, which loads the app and compresses its files as a production host
  does, about 290 ms; a sign-in about 75 ms of scrypt); an event takes 3 to 5 ms and a page load about
  5 ms. Nothing was tuned to this number. Measured again after the review fixes, 10 runs, with the
  machine's load average at 36: `duration_ms` min 1020, median 1174, max 1499 ms; wall time min 1205,
  median 1409, max 1788 ms. The two series were taken under different load and do not show whether the
  fixes cost time (an unmutated run has no extra transport and no extra parse).
- **What is and is not measured for criterion D4.** Measured, on the fixture app only: the suite without
  a browser, the mutation at 12 of 12 with its controls, the times above. **Not measured**: the demo's
  behaviours (search, page, validation, create) as screen tests, NOT RUN; mutation of the demo's views,
  NOT RUN; the ≤ 1 s time on the demo's suite on the measurement machine, NOT MEASURED; the PostgreSQL
  run, NOT RUN; parity with the E2E, NOT RUN by the implementing agent (see the next point). The
  criterion is decided on the demo, which is rewritten later in the sprint.
- Parity: the fixture's cases are written once as a table of steps and expected texts
  (`tests/fixtures/screen-app/tests/cases.mjs`: sign-in refusal, sign-in and sign-out, validation, create,
  page with remove; the fixture has no search) and run by the screen tests and by a Playwright spec
  (`tests/e2e/screen-parity.spec.mjs`). The Playwright side is written and **NOT RUN** by the implementing
  agent. The step interpreters are small files of the fixture and of `tests/e2e`, not an API of the
  harness.

**How it attaches to the host: the plan of 2026-12-02, each point as found when it was built.**

- *No in-process handler exists* → **confirmed, built as planned.** The harness starts the real host and
  talks HTTP on loopback; nothing of the page or event path is copied. "No listener" stays withdrawn; "no
  browser" stands. `startHost` needed no change and no new export: it reads its key from
  `LUXEL_VIEW_KEYS`, so the harness sets that variable in the test process to a key it makes (always its
  own: a key in the developer's environment is never used), and sets `LUXEL_ENV=test` and
  `LUXEL_GATEWAY_LOG=0` when they are not set. Found: `startHost` prints its start line through its own
  logger, once per test file (GAPS.md).
- *The client's own code, not a copy* → **built further than planned.** The plan was to call the protocol's
  `encodeEventRequest` and `decodeEventAnswer` from the harness. Built: the harness calls neither; it runs
  the runtime's `Context` and HTTP transport, which call them. So the request headers (`Avt`,
  `X-CSRF-Token`), the event ids, the retry rules and the message composition are the browser's code, and
  a change in the runtime is a change in the tests' client. The harness's `fetch` adds what the browser
  adds to a same-origin script's request: `Origin`, `Sec-Fetch-Site: same-origin`, `Sec-Fetch-Mode: cors`,
  `Sec-Fetch-Dest: empty` and the cookie. The manifest is fetched from the host with the integrity written
  in the page (Node's `fetch` enforces it). Cost: `@luxel-framework/cli` now depends on `@luxel-framework/runtime`, and the
  context's element is a small object with the two members the core touches (`querySelector` for the
  resume block, `textContent` on failure) in front of the parsed element.
- *The page model comes from compiled artifacts and served state; whether to read the filled page's slots*
  → **decided: the filled page is read.** The model is the served HTML, parsed with the host's HTML5 parser
  (`parseDocument`, added to `@luxel-framework/check/markup`; parse5), plus the manifest the page names. The slots
  (`data-s`) are read with the DOM renderer's rules (dense, in document order, each on the zone of the
  address table), so the projector is under test and the first values a test sees are the ones written
  into the page. Two things made this necessary and not only more faithful: the label of a row's button
  ("Remove") is in the item template of the page and in no manifest, and a field's visible label is the
  page's `<label>`. Cost: one parse per page load (a page load measured about 5 ms in all). The compiled
  slot map and `.luxel/events.json` are not read by the harness. Found: a collection's label is in the
  manifest but not in the DOM page (GAPS.md), so a collection is found by the manifest's label.
- *Signing in* → **built as planned**, with the option named `as` (the sketch above this section once wrote
  `session`). `open(screen, { as })` calls `storeSessions(sessionStore).login(null, principal)` on the
  `sessionStore` of the bindings module the host imported (Node keeps one instance per URL, verified: the
  session is accepted by the running host) and keeps the cookie. It needs a `sessionStore` in the bindings;
  an app with only `resolveSession` signs in through its screen. The harness refuses `LUXEL_ENV=production`
  in `luxel test`, in `open` and before a session is opened (`tests/security/s12-3-luxel-test-harness.test.mjs`).
- *Rate limits* → **confirmed real, none changed.** Measured on the fixture: a burst of presses is answered
  `RATE_LIMITED` after about 27 events; sign-in attempts beyond the tenth of a test file are refused. The
  fixture's shared cases make 6 attempts. Whether the template loosens its limits under `LUXEL_ENV=test` stays
  open (GAPS.md).

**What the plan did not foresee.**

- *A test cannot import a screen.* The sketch imported `../src/screens/contacts.screen.js`. A screen file is
  TSX and node:test does not compile, so `open` takes the screen's id (or the `views.<id>` reference of the
  generated `.luxel/server.ts`, or any object with the screen's `id`). A wrong id is a run-time error that
  lists the screens. A typed import for tests is recorded in GAPS.md.
- *`luxel test` inside another node:test run.* A `node --test` started from a test file's process inherits
  `NODE_TEST_CONTEXT` and reports to the parent instead of running; `luxel test` removes that variable for
  the processes it starts.
- *Not covered by the page model yet* (GAPS.md): rows with inputs, `Select` options, number zones and
  charts, links, pages with several contexts, Luxel Visual pages.

### 6. Security

Unchanged, because a screen compiles to what the five files compile to today: the same `ServerContract`, the same
view parts, the same handler definitions. The gateway, the protocol, the tokens, the CSP and the runtime are not
touched by this ADR. Specifically: policies are checked by the gateway before any handler (deny by default; a
missing policy does not compile); every id goes through its scope function (`ref('<kind>')`; `LOCAL` for keys that
name no record; an undeclared kind fails at host start); no new route, no GET; inputs are bounded by their
declaration (`input({ maxLength })`), enforced by the gateway as today's `<Field maxLength>` is.

New surface, and its answer: (1) server code and view in one file → the build cannot load server modules (§2),
tested by D1 (b); (2) the server bundle now contains view functions → they are never called by the host and
contain no secret by themselves; (3) a screen imports another screen → the same resolver rule applies
recursively; (4) `.luxel/contract.json` holds server names → server-only directory, listed in provenance like
`.luxel/events.mjs`; (5) the test harness mints sessions → it exists only in `@luxel-framework/cli/test`, asks the
app's own session store (built on 2026-12-03: the store of the app's bindings, not one it creates), and refuses
to start when `LUXEL_ENV=production`.

New security tests (written by the orchestrator, new files only): the build-isolation test; a screen whose event
has no policy does not compile; a screen event reaching the gateway with a foreign id is refused exactly as
today (the authorization matrix run against the screen-based template).

### 7. Migration

- `.view.tsx` + `server/contract.ts` + `server/events.ts` keep working unchanged in 0.1; both forms can live in
  one app; the same view id in both is an error. The lab (`examples/03-luxel`) is **not** migrated in Phase 1:
  its measured claims stay on the measured tree (rule 7); the template and the demo move to screens (Phase 1's
  close).
- `luxel.config.ts` keeps what is the app's: variants, styles, policies (`luxel check`), i18n, locale, the
  bindings module (stores, scope functions, formatters). `views.<id>` route options move into the screen's
  `route`; `server.contract` and `server.events` become optional.
- The guide gets a "screens" page; `react-mistakes` and the diagnostics point at the screen form.

### 8. What attaches to this API (outline; each gets its own section before the freeze)

- **C5** (built on `claude/c5-route-table`; the full text is "C5: the route table" below): `route: { path:
  '/pricing' }`; the route table is the set of declared paths plus the id addresses of the views without one,
  fixed at build, collisions refused by the build, by `luxel check` and by the host, unknown paths 404.
- **C3** (not designed; waiting for the owner, `docs/sprints/12.3-disagreements.md` entry 1): `route: { path:
  '/contacts/:id', params: { id: ref('contact') } }`; a parameter is checked by grammar and by its scope function
  before the load, like an event's parameter; `<Link to={screen} params>` only with literals or item keys of a
  declared kind (to design with the markup check's `href` rule, ADR-058). Until then a path with a parameter
  segment is refused (LUXEL-E064). How it attaches to the table is in "C5: the route table", point 9.
- **C14** (built, Sprint 12.3): `collection({ ..., page: false, maxItems: 12 })`: the exemption is declared on
  the collection, in both authoring forms (`@luxel-framework/server/screen` and `@luxel-framework/compiler/config`); `maxItems`
  still bounds it; the policy check still refuses an unbounded list. As built:
  - `page: false` and `maxItems` (an integer from 1 to 512, the protocol's limit on items) go together; one
    without the other is a type error in a screen and LUXEL-E029 at build in both forms. A view of an exempt
    list writes the declared bound or a smaller one; a larger one is LUXEL-E029. Only a screen's view may
    leave `maxItems` out (its typed accessor carries the declared bound); a view bound by a path string
    always writes it, in the types and at build (LUXEL-E029), because a path string carries nothing.
  - The exemption is server-only: the compiler writes `page: false, maxItems` on the zone in
    `.luxel/events.json`; the manifest and the slot map carry the bound as for any list. `luxel check` lifts
    LUXEL-E048 only when the zone has `page: false` with a valid bound that the view's bound does not exceed,
    and names every declared exemption in the `pageSize` policy's result, with its bound and whether the
    page size needed it.
  - No new limit was defined for an exempt list: the existing ones apply (`policies.maxCollectionItems`,
    LUXEL-E032, and the protocol's 512). An app that sets `pageSize` without `maxCollectionItems` can exempt
    a list of up to 512 rows; the check reports it by name.
  - Run time (changed after review): the server refuses a collection over its bound wherever its state
    leaves it: a load (the filled page, `GET /_luxel/view`) and an event's answer (`set`/`update`, `sync`,
    the inserts of one answer), for every collection, exempt or not. The bound is the manifest's (the one
    the view was compiled with); the check is in the server's zone mapping (`withinBound`,
    `packages/server/src/index.ts`), and for an event it runs inside the handler's transaction, so a
    refusal fails the store's work as a handler error does. A refusal is a `CollectionBoundError`
    (LUXEL-E029 in the host's log), never a shortened list. After a list given whole (`set`,
    `sync`) the server knows its keys, and the inserts and removes of the same answer are counted on it.
    `tests/security/s12-3-collection-bound.test.mjs`.
  - One rule, two layers (third review): the rule is `stateWithinBounds` / `stepsWithinBounds` in
    `@luxel-framework/server`. The gateway applies it to what EVERY adapter gives (a hand-written adapter in
    `bindings.views` does not pass through the adapter factory): each state before it is sent or fills a
    page (`GET /_luxel/view`, the filled page, a static page at start) and the ops of each event's
    answer. The adapter factory no longer checks a load (the gateway does); it keeps the check of an
    event's changes, because only it runs before the handler's transaction ends and only it knows the
    list a `sync` gives. For a hand-written adapter the gateway's refusal of an event's answer comes after
    the adapter returned: what it wrote is committed, as with any other invalid answer.
    `tests/security/s12-3-collection-bound-adapter.test.mjs` (both layers given the same answers).
  - The one case an answer does not settle, an insert into a list it does not give whole, is settled on
    the server, in one of two ways decided by the compiled manifest (fourth to sixth review):
    - **Form rows the event carries.** A `rows` input is named after its collection (the compiler's
      rule), so the manifest says which collection an event holds whole: a row collection with inputs
      whose rows the browser sent in this request, already limited to `maxItems` by the decoder
      (`rowsHeld`). The count is exact and needs no load: rows received, plus inserts, minus removes,
      step by step. The lab's `guide.line-add` is this case; its handler already rejects at 50 lines
      (`VALIDATION`, the app's own message), so the lab's behaviour at 50 lines does not change (read in
      the source; the lab needs PostgreSQL: NOT RUN). Keys the answer and the request disagree on get no
      new rule: an insert of a key already received, or a remove of a key not received, does not change
      the count and is answered (the runtime then asks for the state again, its older rule).
    - **Every other bounded list.** In the adapters `@luxel-framework/server` builds (both forms: `defineEvent`
      and screens go through the same factory, and the factory refuses a view that binds state without
      a load), the adapter runs the view's load again after the handler, INSIDE the same store
      transaction (the same `tx` handle the handler received), and `answerMatchesState` checks that the
      answer is that state's (every inserted key in the reloaded list, every removed key absent:
      otherwise a `CollectionAnswerError`) and that the state is within its bound. A refusal does not
      commit and keeps no claim. Cost: one more load per such event, never for an answer without
      inserts, for inserts after a `set`/`sync`, or for carried form rows. Measured with a
      transactional store in the test fixture; `@luxel-framework/postgres`: NOT TESTED in the sprint's
      environment. The load's own policy is not asked again for this internal count: its result is
      counted, never sent. An event that inserts into a row collection with inputs WITHOUT carrying
      its rows falls here (the compiler does not know an insert's target: it is a call in the handler),
      and is refused at run time, because the load of form rows does not return the inserted row.
    - **What is guaranteed and what is assumed.** The server does not know the list the page holds.
      GUARANTEED: the server's list after the event is within its bound, and the keys the answer names
      agree with it (inserted keys in it, removed keys not). NOT GUARANTEED: that applying the answer to
      the page's list gives the server's list. Two cases:
      - A stale page. The server compares the state version an event carries only for a write whose
        definition has a `lock` (`compare: 'equal'`, the default: the locked resources' version must be
        the one the page saw, else `STATE_CONFLICT`; `'not-newer'`: a range). A read event and a write
        without a lock are answered whatever version the page had. And the locked version is the one
        the handler's author chose: it ties the page's list to the server's only if it covers the rows
        of that list.
      - An answer that omits a change the handler made (sixth blind review, verbatim): "Start with a
        fresh page and a server list that both contain 12 rows. The handler deletes m12, stores x1, and
        returns only ctx.insert for x1. The reload has 12 rows and includes x1, and the answer has no
        remove key to check, so both adapter paths accept it. Applying the insert leaves the page with
        13 rows because the answer never removes m12. This case requires no stale page or concurrent
        write."
      The page's list is corrected when it next reads the state. An over-bound page is not refused in
      the browser: a runtime check was built and withdrawn (next bullet). Recorded in GAPS with the
      options, for the owner; not claimed closed.
    - For a hand-written adapter the gateway makes the same two checks after the adapter returned
      (which adapters check for themselves is a registry private to `@luxel-framework/server`, a WeakSet of the
      adapters its factory built, read through `countsInsertsItself`; the public adapter interface has
      no field for it, so a hand-written adapter cannot opt out); what that adapter wrote stays written
      (no transaction the gateway can undo).
  - A runtime check was built for this case, reviewed and WITHDRAWN. For two rounds the universal
    `core` module refused an answer that would leave a collection over the manifest's `maxItems`. The
    fourth blind review blocked it and the orchestrator accepted: the server answers HTTP 200, and whether
    the browser honours that answer (its changes, its navigation, its token) then depends on the list the
    browser holds; the outcome of a valid answer must not depend on what the browser holds (only the
    server is authoritative). The runtime is byte-identical to `main`'s: `luxel-core.c20fb96ded81.js`,
    no universal module changes in C14. Found on the way and left as it is (older than this sprint): an
    answer that does not fit the state the runtime holds (`resync`) applies no change, but its view token
    is adopted and its navigation followed.
- **C15** (built): `<Logout to?>` in `@luxel-framework/ui`, in a screen file or a view file. It compiles to
  `<form method="post" action="/_luxel/logout">` with one submit button (a static text zone); the form holds no
  token, so the template stays public, and the markup check accepts a form with an `action` only in that exact
  shape (method, address, one submit button with text, nothing else). `luxel check` counts it as `Logout` for
  `policies.allowedComponents`. The
  browser submits it without the runtime (the runtime leaves a form that has an address alone). The sign-out
  route answers a request that says it is a navigation only with `Sec-Fetch-Site: same-origin`,
  `Sec-Fetch-Dest: document` and an `Origin` that is this origin or `null` (pages have
  `Referrer-Policy: no-referrer`); a script's request keeps the CSRF header. The answer is 303 to one address per
  app, checked at build (`LUXEL-E066`) and written into the host config (`logout`): never read from the request.
  The destination is a view a visitor without a session can open (`opensWithoutSession` in `@luxel-framework/check`, the
  predicate of the host's route guard), checked at build and at host start; `createGateway` refuses a
  `logoutRedirect` outside the grammar `/<variant>/<view>` (`logoutRedirectTarget`, shared with the host).
  `to` is a view id (a string), like `<Link to>`; a typed `to={screen}` comes with C3/C5's `<Link to={screen}>`.
  `ctx.signOut()` is unchanged. Tests: `tests/security/s12-3-logout.test.mjs`,
  `packages/compiler/test/logout.test.ts`, `tests/e2e/s12-3-logout.spec.mjs`.
- **D5**: every limit's diagnostic carries code, location and fix; `luxel dev` reports them as files change.
- **D6**: item-template diagnostics located through the in-memory source map of the build bundle.
- **D7**: `disabled` in item types, plural keys (§1), `Session.displayName` (§4).

### C5: the route table (built 2026-12-03, branch `claude/c5-route-table`; blind review applied: points 10 and 11)

What was built, and what was decided while building it. Everything here can still change with the rest of this
draft; the decisions an owner might reverse are marked **decision**.

1. **One table, one implementation.** `packages/check/src/routes.ts` computes the table (`routeTable`), matches a
   request (`resolveRoute`), gives a link its address (`linkHref`) and checks compiled links (`linkProblems`). The
   compiler, `luxel check` and luxel-host all call it, so they cannot disagree; the `routes` field of a built
   configuration is read by one function too (`readRoutes`), so a malformed one gets the same verdict from the
   check (a diagnostic) and from the host (it does not start), and neither throws. A value the table rejects is
   described by its type in the message and never converted to text (its `toString` or `toJSON` is not called).
   A composite page and a view share the table's namespace, so the build refuses one id for both (LUXEL-E024 at
   both declarations; before, the page silently replaced the view, and the view's path would have led to it).
   `<Logout>` (C15) and the table: the sign-out form's fixed redirect stays an id address (`"logout":
   "/<variant>/<view>"`, the only grammar the gateway accepts for it), in the variant of the page `/` leads to
   (read from the table, since `home` may now be a path or absent). When the destination has a declared path,
   the browser gets `303` to the id address and then the table's `302` to the path: the same two steps as after
   `ctx.navigate`, and neither `Location` is taken from the request
   (`tests/security/s12-3-route-table.test.mjs`, section 8). `luxel build` writes the declared
   paths into the host configuration (`routes: [{ "path": "/pricing", "view": "pricing" }]`, sorted); the host
   computes the whole table from that list and its views at start-up and answers a page at no other address.
2. **Where a path is declared.** A screen: `route: { path }`. A view file or a composite page: `views.<id>.path`,
   `pages.<id>.path` in `luxel.config.ts` (the same field: a screen's `route` is what `views.<id>` holds). The
   criterion says "a route table in luxel.config"; with screens the declaration lives in the screen file, and the
   table is their union, as this section's outline said.
3. **The path grammar** is static and closed: `/`, or one to eight segments of `[a-z0-9][a-z0-9-]{0,62}`, at most
   255 characters. No trailing slash, upper case, dot, `%`, `_` or empty segment, so "two paths that differ only by
   case or by a trailing slash" cannot be declared at all: the second spelling is not a path (LUXEL-E064).
   Reserved: `/_luxel…`, `/healthz`, `/favicon.ico`, the timing endpoint, and **any path whose first segment is a
   variant id** (LUXEL-E064). Two declarations of one path, or two paths for one view: LUXEL-E065, located at the
   second declaration and naming the place of the first.
4. **Variants** (**decision**). An app that declares no path keeps exactly today's addresses,
   `/<variant>/<view id>` in every variant of each view; the lab is such an app and is not touched (its build is
   byte-identical with and without this change: 66 of 66 files). A view with a path is served at the path **in
   exactly one variant**: with several variants in the app it must name one (`variants: ['dom']`), or the build
   stops. The reason is ADR-058's: one compiled template serves every variant of a view, and an absolute link is
   right in only one. Variant prefixes stay reserved for id addresses. Translated views (`<view>-<lang>`) keep
   their id address; a path per language is C18's.
5. **One page, one address** (**decision**). When a view has a path, its id address `/<variant>/<view id>`
   answers `302` to the path. This is what keeps the runtime untouched: the runtime follows a handler's
   `navigate` by filling the page's `data-luxel-route="/<variant>/{view}"` template with the view id the answer
   carries, and neither the wire format nor any runtime module changed (no measured claim moves). The cost is a
   second request after a navigation to a view with a path (recorded in GAPS.md). Redirects the host itself
   issues (to `loginView`, to `whenAuthenticated`) go straight to the path.
6. **Matching a request** (**decision**). The request target up to its `?` is compared, as received, with the
   table's keys: no decoding, no case folding, no collapsing of slashes or dot segments. Anything that is not a
   key is a 404. One spelling is redirected: one trailing slash after a page's address (not after `/`) answers
   `308` to the address. A redirect's `Location` is always a key of the table; nothing of the request is copied
   into it, so there is no open redirect to build. The query string is not part of the path (pages ignore it; a
   dynamic surface still reads it). `/` is the view that declares it; otherwise a redirect to `home`, which must
   be an address of the table (`home` is optional when a view declares `/`). **This last check is new for every
   app**: a `home` that is not one of the app's addresses used to redirect to a 404 and now fails the build and
   stops the host.
7. **Links.** `<Link to>` still takes a view id and nothing else (ADR-058's point 3 stands: a path in `to` is
   LUXEL-E011). The compiler writes the address from the table: between two views with id addresses, the target's
   id, relative, exactly as before; when the linking view (or a composite page that mounts it) or the target has
   a path, the target's absolute address in the table (`/pricing`, `/dom/status`), because a relative address is
   wrong on a nested path. The structural markup check's rule for `href` keeps its name and its default: without
   a table it accepts a view id only, as before. A caller that passes the app's table (`MarkupOptions.routes`:
   the build, `luxel check`, luxel-host at start-up) also accepts **exactly the page addresses of that table**:
   membership in a closed set, not a grammar of paths, and a member must still match the static path grammar.
   The host then follows every link from every address its template is shown at and refuses to start unless each
   leads to a page of the table in the same variant. No existing security assertion changed; the new ones are in
   `tests/security/s12-3-route-table.test.mjs`. This amends ADR-058 point 2 ("the address is a view id, relative
   to the page") for views with paths; point 4 (never a slot) is untouched.
8. **What did not change.** Access: a path changes an address, not who may load the view (sign-in redirect, load
   policy and the 403 are decided by the same code as before, after the table lookup). Headers: each page's own
   CSP, `Cache-Control` (`no-store` and `Vary: Cookie` for filled pages, `public, no-cache` for static ones),
   the immutable public assets under `/_luxel/`. The manifest, the slot map, the protocol and the runtime. The
   provenance keys of static pages (`static:<variant>/<view>`). `luxel dev` (it proxies every address).
9. **How C3 attaches** without changing the table's shape. A declaration gains `params` and its path gains
   parameter segments: `{ "path": "/contacts/:id", "view": "contact", "params": { "id": "contact" } }` in the same
   `routes` list. `routePathProblem` stops refusing `:name` segments when `params` declares them. The table gains
   a second, ordered list of parameterized entries next to the exact map; `resolveRoute` tries the exact map
   first (a static path always wins) and then matches segment by segment, checking each parameter against its
   grammar before the entry is returned; the scope function runs where the load policy runs today. The collision
   rule extends to shapes (`/contacts/:id` and `/contacts/:key` are one address). What C3 has to decide and this
   table does not prejudge is the link: whether an `href` may carry a key (ADR-058 point 4).
10. **Not built, and what the fixture test does and does not prove.** There is no `luxel export` command (this
    repository has no static export; the website's is in its own repository), and the criterion's count
    "1 → 0" is measured on the website, not here. The fixture test (`tests/conformance/routes.test.mjs`) saves
    each static page as `<address>/index.html` and follows every link from both spellings a static host gives
    such a file (`/x` and `/x/`). It proves one thing: a link to a view WITH a path is an absolute path of the
    table, so it names the same saved page from either spelling, with no mapping. It also records the limit: a
    link between two views WITHOUT a path is the bare view id (ADR-058), which from `/dom/status/` names
    `/dom/status/status`; such a link is not portable to pages saved as files. A site that is saved as files
    gives a path to every view it links to (GAPS.md).
    Also not built: generated types for the app's routes; paths for translated views and per-variant paths.
11. **"Fixed at build" means the table does not depend on where the build runs** (added after the blind review
    of C5, which found that `path: \`/${process.env.X}\`` in `luxel.config.ts` was written into the host
    configuration and into every link to that view). The facts first. `luxel.config.ts` and the server contract
    were bundled and imported in the build's own process, with the real environment and no trap. Every value
    they give that reaches a public output had the same exposure as a path: `titleSuffix` and `pages.<id>.title`
    (the `<title>` of every page), `messages` (every manifest), `lang`, `home`, `loginView` and
    `whenAuthenticated` (a `Location`), the variant ids (every address), the contract's message templates. A
    view FILE had it too: `LUXEL-E054` trapped `process.env` only while the view function ran, so a read at the
    top of the module (`const API = process.env.API_URL`) was compiled into the public template. Only screens
    were closed (evaluated in the confined process, with an empty environment, under the traps). So a rule for
    `path` alone would have been a patch. **What was done:** the loader (`packages/compiler/src/load.ts`)
    evaluates every build-time module (the configuration, the contract, each view file) synchronously under the
    traps of `guard.ts`, the ones a view function always ran under, and takes the configuration and the
    contract BY VALUE before the traps are lifted. The copy (`plain` in `load.ts`) is plain data and nothing
    else: text, numbers, booleans, null, undefined, and lists and plain objects of those, by their own enumerable
    string keys, each property read exactly once, under the traps. Nothing the module built is kept, so nothing
    can answer later: an own getter is read once and its value kept; a Proxy cannot be recognised, so it is read
    through once like the object it stands for and only the values it gave are kept; anything that cannot be
    plain data is refused with `LUXEL-E024` naming the property (`"views.about" … is an object of the class
    Route`): a function, a symbol, a bigint, an object of a class or with any prototype of its own (so a getter
    on a prototype is never reached), `Date`, `Map`, `Set`. Functions: neither file has a field that holds one.
    The contract's helpers (`text()`, `money()`, `collection()`, `allow()`, `publicEvent()`, `publicLoad()`…)
    are called while the module is evaluated and return plain objects; message templates, policies and
    `normalize` are text and lists; validators and handlers live in the server modules, which the build does
    not evaluate. So no function of the configuration or the contract is called after the snapshot, and the
    question of where its result would go does not arise: a function there does not build. (The second blind
    review found the first version of the copy returned objects with a prototype of their own unchanged, so a
    class instance's getter ran after the traps.) Reading the
    environment there is `LUXEL-E054`; the clock or randomness, `LUXEL-E026`; the network, `LUXEL-E052`; each
    located at the read, also when it is in an imported helper. Because the module is evaluated synchronously,
    the traps are never in place while other code of the process runs; a module that awaits at its top level no
    longer builds. **What is guaranteed:** the configuration, the contract and the views cannot read
    `process.env`, the clock, `Math.random` or `fetch` while they are evaluated, so the route table, the links
    and the other public outputs do not vary with them. **What is not:** this is a guard against mistakes, not a
    sandbox. That code runs in the build's process and can still import `node:fs`, `node:os` or
    `node:child_process`, or read `process.argv`, and write what it finds into a public value; the build cannot
    tell. And an author can type a secret as a literal into a path, a title or a message: that is a public value
    they wrote, not a leak the build can detect. The by-value copy covers the configuration and the contract;
    a view file's tree is expanded under the traps and analysed after them, and whether an expanded node can
    still hold a live value was not audited here (GAPS.md). **decision** (reversible): `process.env.NODE_ENV` is trapped
    like any other variable, so a dependency that reads it while it loads stops the build of the file that
    imports it.

## Review of the first cut (Codex, blind, 2026-12-02) and what it changed

Codex reviewed the uncompiled first cut of this design (`/root/work/agents/out/first-cut.codex-review.json`:
verdict **block**, 3 blockers, 10 majors, 1 minor). One blocker was already resolved when the review arrived (the
build integration was written meanwhile). Accepted and applied to the draft code, to be proven by tests once it
can be compiled:

- **The stand-in rule replaced the view runtime's own files** (`@luxel-framework/ui` importing its `./element.js`): the rule
  now trusts a loadable package as a directory (its files import each other), and of `@luxel-framework/server` only the one
  helpers file.
- **Imports the rule never sees.** A `.tsx` name that is a symbolic link to a server module: files are classified
  by their real path. `import()` with a computed address would be a native import at evaluation time: the screens
  bundle is now CommonJS, evaluated as a function with a `require` that throws, and a bundle that still contains
  an `import(` is refused before it is evaluated; top-level await does not exist in that format.
- **Named, default and namespace imports of a stand-in** went through the bundler's module wrapper differently:
  the token is now also the prototype such a wrapper inherits from, and it is constructible so `new` reports the
  same diagnostic. All three import forms get their own test.
- **What a handler is typed to receive must be what the page sends.** The inputs an event declares are compared
  with the fields the analyzer says its action sends (both directions), and a declared parameter with whether the
  action sits in a collection item (LUXEL-E062). A `<Select>`'s input declares the kind of the key it carries
  (`choice('<kind>')`), so the existing scope check (LUXEL-E045) is kept, not bypassed. Rows inputs are refused in
  screen files for now (recorded in GAPS.md when this lands).
- **Result types.** A handler's result has a required brand and a kind: an event cannot return a snapshot, `{}` is
  not a result, and the adapter checks the kind at run time instead of asserting it. A load's snapshot takes the
  **whole** state (the "missing field" negative test); `ctx.update` stays partial.
- **The adapter.** Snapshot fill data is passed through; a static load's `session` and a read's `eventId` are read
  through the existing context, so they still throw; a collection accessor is accepted only if it is this
  screen's own (same declared object), not merely the same path.
- **The three checks made on a handler's own text** (LUXEL-E055 a read that writes, LUXEL-E056 a static load
  that reads the session, LUXEL-E057 / W004 sign-in limits) read `server/events.ts` today. For a screen they read
  each handler function's own text, which the build holds without calling it. Same rules, one implementation.
- Plural forms must not use more placeholders than `other` (checked at build); UI reference types carry a
  required mark; `name` and `for` are exclusive; strings are refused in `onSuccess` and `fields` of a screen.

Not solved, stated as limits of this design:

- **Two screens whose state and message declarations have identical types are not told apart by the type
  system** (a result of one is assignable to the other). TypeScript gives the same type to two calls with the same
  type arguments; telling them apart needs a name written in the declaration, which would repeat the file name.
  The run-time adapter does tell them apart (ownership of accessors, kinds of results).
- **A stand-in is truthy.** `if (serverValue)` at the top level of a screen file takes the true branch at build
  time whatever the real value is. No value of the server module is involved, and the result is deterministic, but
  the view can differ from what the author expected; calling, reading as text or placing the value in the view is
  an error.
- **Deliberate access to the machine from a screen file's own top-level code** (through Node's globals) is not
  prevented: build-time code runs with the build's privileges (ADR-010). The rule is about what a screen
  *imports*: a server module is never read.
- `Session.displayName` has no source in the server adapter's context today; it comes with D7, not here.

### Second blind review (Codex, 2026-12-02, after the fixes) and what it changed

Verdict **block** again (2 blockers, 10 majors, 2 minors; `second-cut.codex-review.json`). By reading, it
confirmed that the compiler call sites line up and that the control screen and all 23 type cases should behave as
written (to be proven by the compiler, not by this sentence). Applied to the draft:

- **The read rule is stated and enforced in two places.** What screen evaluation may read is a closed list: `.tsx`
  and `.json` files whose real path is inside the project's `src/`, the files of `@luxel-framework/ui`, and the one helpers
  file of `@luxel-framework/server`. The rule is applied when an import is resolved and again when a file is loaded, so a
  path that reached the bundler another way (a pattern import it expanded) is refused too. The server bundle is a
  different build with a different rule: it is server code.
- **No text scan for `import(`.** The screens bundle is built without dynamic import: the bundler writes each one
  as a `require`, and the evaluation's `require` refuses. To verify on first run, with the pattern-import case.
- **A stand-in used while the view runs** (placed as a child, called in the view, in an item template or a helper
  component) reports LUXEL-E060 like one used at the top level, instead of a generic error.
- **Inputs.** A screen's input names are unique across its events (they are field names of one view), so "the
  action sends exactly the inputs its event declares" also fixes each field's kind and bounds; `param` is not an
  input name.
- **Types.** A state accessor carries the state it belongs to, so the collection methods refuse another screen's
  collection even when key and fields are the same (the type corpus now tests exactly that); a screen with no
  state takes an empty snapshot only; `<Collection>` has two forms (contract path with `itemKey`, or accessor).
- **The isolation test** had controls that could not work (the server bundle imports the app's `.mjs` modules, it
  does not copy them; the side-effect module depended on the evaluation format). It now checks three independent
  things: the module's file is not among the files the build read, its side effect did not happen, and the marker
  is in no artifact; with a control for each.

Not accepted as written, or left open:

- **Confinement of the build process** (blocker): `docs/sprints/12.3-disagreements.md`, entry 2. Built since
  (section 2, "Where the screens' code runs"); its own blind review is recorded in the same entry.
- **The checks on a handler's own text** (LUXEL-E055, E056, E057) read, for a screen, the function text the
  bundler produced, not the source. Property names (`ctx.eventId`, `ctx.signIn`, `session.userId`) and SQL text
  survive bundling; a renamed local could escape a word match, and, as today, a helper's body is not read. These
  checks were never the control (the run-time context refuses a read's event id and a static load's session, and
  the store gives a read a read-only connection); they are an early warning. The same negative cases the existing
  tests use for handlers files are to be written for screens; reading the source with a parser is the stronger
  option if a case escapes.
- **The server bundle's cache key** does not cover everything a screen imports; with screens the bundle is rebuilt
  on every build until it does (a cost for `luxel dev`, to measure).

### First run (2026-12-02, branch `claude/authoring-api`) and what it changed

The first cut passed `tsc -b` at the first attempt. Contact with the bundler then changed four things, none of
them the design:

- **Event keys and wire names.** An event key in `events: {…}` is a JavaScript identifier (`signOut`); the
  protocol's event names are lower-case dotted (`sign.out`; a camelCase name is LUXEL-E011). The wire name is
  derived in one place, in `@luxel-framework/server/screen`, and used by both the build and the host: each upper-case
  letter becomes a dot and its lower-case form. An author never writes the wire name; `luxel test` and the
  access log show it. Two keys that give the same wire name (`signOut` and a quoted `'sign.out'`) have no
  check of their own yet: NOT TESTED, to add with a negative case.
- **Stand-in modules have no extension.** A stand-in whose path kept the original `.mjs` was read by the bundler
  as an ES module without the named exports. Stand-ins are numbered modules in their own namespace.
- **A computed `import()` in a screen** is compiled as `require`, which the evaluation replaces: the address is
  recorded, an inert token is returned, and the build reports LUXEL-E060 after one turn of the event loop. Import
  patterns the bundler would expand are refused.
- **The loaded configuration is copied**, not changed, when screens are added to it (a second build in one
  process found the screens declared twice).

Measured on the branch (`c2c69d4`, before the rebase on main): the fixture app in screen form builds; the
build-isolation test passes 25 of 25; the type corpus has 24 negative cases and each fails with the intended
compiler error; unit 77/77; conformance 84/85 (the one failure was the name check, fixed on main in `f670a4a`).
The security suite and the E2E suites on the branch: see the progress log; until they are recorded there, NOT RUN.
D1 (a), the demo rewrite and `luxel test`: NOT DONE. The equivalence cases for E055–E057 on screens:
`tests/security/s12-3-screen-handler-checks.test.mjs`, 5/5.

### The create-luxel template rewritten as screens (2026-12-03, branch `claude/template`)

`packages/create-luxel/template/` is two screen files (`login.screen.tsx` at `/sign-in`, `contacts.screen.tsx` at
`/`), the bindings and the two demo stores; `server/contract.ts`, `server/events.ts`, `src/views/` and the
configuration's `views`, `home`, `server.contract` and `server.events` are gone. Sign-out is `<Logout>`. Writing
it found three things:

- **`luxel dev` kept running the old handlers after a handler edit in a screen file.** The dev server restarts
  the host when a file under `server/` changes or when the build says the handlers were bundled again, and with
  screens the build said "none" (the screens' bundle has no cache key). The first fix had the build say
  whether the bundle came out with other bytes than in its previous run; the blind review found its hole: a
  build that bundles an edited handler and then fails uses that fact up, and the build that fixes the failure
  says "the same bytes". The rule now is about the process, for screens and for `server/` files alike: the
  build reports the digest of the server bundle it wrote, and the dev server restarts the host when that
  digest is not the one the RUNNING host process loaded (recorded only when a new process has started), or
  when a `server/` file or the configuration was saved since that process started
  (`packages/cli/src/dev.ts`; tests in `packages/cli/test/cli.test.ts`: a handler edited while the build is
  broken, in both forms, and a host that does not start). A new process that fails to start no longer
  replaces the one that was serving. Consequence: any edit of a screen file restarts the host, because the
  bundle holds the view as well (GAPS).
- **Open question 6 is settled by measurement, and not as hoped.** `ctx.navigate(contacts)` in the sign-in screen
  builds, and `tsc` refuses it (TS7022 on both default exports): the cycle is in the types. The string
  `ctx.navigate('contacts')` stays, and nothing checks it: `'nowhere'` passes `tsc`, `luxel build` and
  `luxel check` (GAPS). `route: { identity: 'username' }` stays too; the build checks that one.
- **The tests that used the template as their app.** Nine files of `tests/security/` and four browser specs edit
  `server/contract.ts`, `server/events.ts` or a view file, or assert the id addresses (`/dom/login`). They now
  run against `tests/fixtures/classic-app/`, the template as it was (the older form keeps working and keeps its
  tests); no assertion changed. The template in its new form is covered by `tests/conformance/template.test.mjs`
  (build, check, `tsc`, and the app over HTTP), by the security tests that needed no change, and by its own
  Playwright spec in H-CREATE. `examples/bench/create-luxel-check.mjs` (a bench change, recorded here as the
  lab's rule asks) reads the sign-in page at `/sign-in` and the contacts page at `/` instead of the id
  addresses; what it checks is unchanged, and it has no counterpart in the other implementations.

Measured on the template, old form (`main` at `65eefab`) against new:

| | Old form | Screens |
|---|---|---|
| Files that hold a screen's view, contract and handlers (contacts) | 4 (view, contract, events, configuration entry) | 1 |
| Lines of those files, whole app (views or screens, contract, events, configuration) | 263 in 5 files | 236 in 3 files |
| Adding an input to the contacts form (the guide's step 6): files changed | 4 | 2 (the screen, the demo store) |
| The same change: lines added + removed | 14 + 7 | 15 + 8 |
| Type escapes the lint rule names (`as never`…) | 4 | 0 |
| `as` casts of any kind | 11 | 0 |
| Strings in the views that name a state path, an event or an input (`bind`, `event`, `name`, `clear`, `focus`) | 3 + 5 + 4 + 2 + 1 = 15 | 0 |
| Strings outside the views that name a state path (12), a message (8), an event (5), a view or an input (5) | 30 | 2 (`navigate('contacts')`, `identity: 'username'`) |

`luxel test` on the template (`tests/app.test.mjs`, 4 tests: sign-in and sign-out, validation, add / page /
remove, one user's contacts hidden from another): 4 of 4 pass; `--mutate-bindings` detects 12 of 12 bound zones.
node:test's duration over 5 runs after `luxel build`: 677–719 ms, on the shared development machine at load
average 3.8 (an indication, not the criterion's measurement, which is on the demo).

The line counts of a change are the same in both forms: what the screen form removes is the number of files and
the names written twice, not lines. `status="result"` (4 in both forms) names a zone of the same view and is
checked by the build. The row shape of the demo store (`c: { id: string; name: string; … }`) is still written
by hand in the screen, because the store is an untyped `.mjs` module: one declaration repeated, in both forms.

## Consequences

- A filter added to a screen is one file: a state field or an event with its input, its handler lines, its
  `<Field>`. The D1 (a) measurement is made on the demo's diff after the rewrite, not claimed here.
- Types are correct in the editor without a build; the generated `.luxel/server.ts` is no longer imported by
  screen-based apps.
- The build is stricter about what a view may import: only `.tsx`, `.json`, `.css` and `@luxel-framework/ui`. Existing
  `.view.tsx` files keep today's rule until they are moved.
- Two authoring forms exist during 0.x; the guide teaches screens first.
- The handlers of one screen live in one file; a large screen can still import functions from server modules
  (they are stand-ins at build). A handler shared by two screens is a function imported by both.

## Open questions (for the experiment, the owner and the outsider session)

1. ~~The reading of D2's "derived from the generated contract" (§4).~~ Confirmed by the owner on 2026-12-03.
2. Inputs declared in the event and referenced by `<Field for>` (this draft) against inputs declared by the
   view's `<Field name>` and typed by generation (today). The draft's choice makes the event's input bounds a
   server declaration and needs no generated types; it changes how a form is written.
3. Whether the stand-in rule should also treat `.tsx` components outside `src/` as server-only.
4. Where the declaration helpers live: the first cut puts them in `@luxel-framework/server/screen` (one file with no
   run-time import, loadable at build and on the server).
5. ~~TypeScript 7's language-service API for the rename test (D3).~~ Resolved: TypeScript 7 has no JavaScript
   language-service API; the rename test asks TypeScript's own language server (`tsc --lsp --stdio`,
   `textDocument/rename`), which is what an editor does (`tests/conformance/screen-rename.test.mjs`, 5/5).
6. Strings that remain after writing the fixture app in this form (D3 counts strings in the view only; these
   are outside it, and still names written twice):
   - `route: { identity: 'username' }` names an input of an event declared in the same `define` call, so it
     cannot be an accessor there. Candidate: mark the input itself (`inputs: { username: identity({…}) }`).
   - `ctx.navigate('contacts')` in the sign-in screen: `contacts` imports `login` for its `loginView`, so
     importing `contacts` from `login` is an import cycle. Whether the one-bundle evaluation resolves it (the
     handler runs long after both modules are evaluated) is to verify; otherwise the string stays, checked by
     the compiler against the screens that exist.
7. The view's `maxItems` and the handler's page size are the same number written in two places of one file
   (a shared constant today); the server could take its page size from the collection's declaration.

## Alternatives and dissent

### Comparison with Codex's independent proposal (first pass by the orchestrator, 2026-12-02)

`docs/sprints/12.3-proposals/authoring-api-codex.md`. A second comparison of both texts against the criteria by
`qwen3.8:27b-64k` is queued for after window 7b; its findings are added here. Both proposals agree on: the
`*.screen.tsx` unit; state, messages and plurals declared once; inputs declared in the event and referenced by
`<Field>`; accessors instead of strings; no tree shaking as a boundary; no contract inferred from handler returns;
`luxel test` on the built app through the real gateway pipeline with a projection of the compiled view and a
remove-each-bound-zone mutation run; in-memory, never published source maps; legacy apps keep working.

Taken from Codex's proposal into this draft (to be written into §2–§5 before the experiment):

1. **Generated types as a second check (settles open question 1).** Editor types come from the declaration by
   inference; the build also emits the types from the normalized contract and checks the handlers against them
   under `tsc --strict`. D2's "derived from the generated contract" is then met literally, and inference only adds
   speed in the editor.
2. **State values carry their screen's identity** (a brand, invariant), so a handler returning another screen's
   state fails even when both shapes are identical. The draft's structural typing would have accepted it; D2's
   fifth negative test needs this.
3. **A grammar on every parameter** (`local(/^p[1-9]\d?$/)`, `scoped('contact', /^c[0-9a-f]{12}$/)`): a bounded
   regular expression checked by the gateway before the scope function and the handler ("bounds on every input";
   C3's "outside its grammar is refused").
4. **The builder form as the fallback for inference.** Codex declares the schema first (`screen({...})`) and the
   handlers through methods of the result (`contacts.event(spec, handler)`, `.finish({...})`), which gives every
   handler its contextual type with ordinary inference. This draft's single object literal needs TypeScript to
   type each handler from sibling properties and from its own `inputs` in one inference pass. **TO VERIFY**: if
   that inference is not reliable under TypeScript 7 for every negative test, the builder form is adopted.
   **Update, same day, before any experiment: the two-step form is adopted, for a reason found while reading
   `packages/server/src/index.ts`.** A screen's helper functions (the template's `contactPage(ctx, page)`) must be
   typed from the screen (`ctx` of *this* screen), and they are called from the screen's own handlers. In the
   single-literal form the screen's type is being inferred from the expression that contains those handlers, so a
   helper that names `typeof contacts` makes the declaration refer to itself (TypeScript reports the circularity
   and gives `any`); the authors would be pushed back to hand-written context types, which is exactly D2's defect.
   With the schema declared first (`const contacts = screen({ state, messages })`: data only) the helpers and
   the handlers are typed from a finished type. §1's example is to be rewritten in that form: the schema, then
   `export default contacts.define({ route, load, events: { add: contacts.event(spec, handler), … }, view })`.
   Nothing is declared twice in either form.
5. The stale-pairing risk: public and private build outputs are tied to one fingerprint, checked at host start and
   by `luxel test`.

Dissent kept (not adopted in this draft), with the argument of each side:

- **How the split is made.** *Codex:* parse and bind the screen with TypeScript, extract the contract from a
  closed grammar of literals without executing the file, and run only a generated view entry; nothing of the
  server half is evaluated at build, not even the file's top-level statements. *This draft:* evaluate the file
  with every non-view import replaced by an inert stand-in. Codex's boundary is stricter (the screen file's own
  top-level code never runs with handlers in scope) and makes the contract independent of evaluation; its costs
  are a TypeScript parser and binder inside the compiler's trusted base, a metadata grammar authors must stay
  within (aliases, spreads, computed values in declarations become errors), and a second implementation of
  module resolution for the "verified view dependency" graph. The stand-in rule reuses the bundler's resolution
  and gives the same guarantee for server **modules**, which is what D1 (b) states. Decision deferred to the
  experiment: both must pass the same build-isolation test; if the stand-in rule shows any path by which a
  server module's bytes are read, Codex's split is adopted.
- **Links with parameters (C3).** *Codex:* "a row link gets its final escaped URL from the server projection".
  That makes an `href` depend on data, which ADR-058 point 4 forbids ("never a slot") and the security checklist
  repeats ("no data in an href"). Not adopted; recorded in `docs/sprints/12.3-disagreements.md` as an identity and
  security question for the C3 design (alternatives: a link whose path is fixed and whose parameter is a
  grammar-checked key written by a dedicated slot kind with its own markup rule, or keeping records behind an
  action that reads). It stays out of `main` until decided with the security review, and by the owner if the
  reviewers disagree.
- **Declarative configuration.** *Codex:* screen projects get a non-executable config so that it cannot import the
  server graph. *This draft:* `luxel.config.ts` stays executable (ADR-010) and goes through the same resolver rule,
  so a server import in it is a stand-in. Smaller change; same isolation for modules.
- **What a screen test addresses.** *Codex:* typed references (`page.text(c.state.summary)`,
  `page.send(c.events.add, {...})`): safe under rename, and every asserted field must still be visible through
  the compiled template. *This draft:* what a person sees (labels), which also catches a wrong label or a field
  wired to the wrong input. Both detect a removed binding. Open for the outsider session; offering both is
  possible.
- **Handler helpers.** Codex's `contacts.values(...)` and `ctx.replace` (a complete state) against this draft's
  `ctx.update` (a partial one). `replace` catches a forgotten field at compile time; `update` matches today's
  per-path `set`. Likely both, named so the difference is visible.

Alternatives rejected by both:

- **Load the whole screen at build and rely on tree shaking to drop the handlers.** Rejected: module initializers
  and transitive imports run before anything can be dropped, and whether a server import survives depends on the
  bundler's side-effect analysis, not on a rule the author can see.
- **Separate exports (`export const handlers = {...}`) dropped by the bundler.** Closer, but the event name is then
  written twice (policy and handler), which D1 (a) forbids, and it still depends on dead-code elimination.
- **A source transform that deletes handler bodies (AST).** Gives the same guarantee, but needs a TypeScript
  parser in the compiler (a new dependency in the build's trusted base) and must recognize every way a handler
  can be written; the stand-in rule needs neither.
- **Types emitted from the generated contract (today's `.luxel/server.ts`).** The literal reading of D2. Rejected
  in this draft because the types of a file would depend on building that same file (stale until the next build,
  and negative type tests need a build first). The owner confirmed the other reading on 2026-12-03.
- **Infer the contract from the handlers' return values or from the JSX.** Rejected: authorization and the state
  schema would depend on implementation details (a conditional return, an unused binding).
