# Testing screens (preview)

> **Status: preview, not frozen.** `luxel test` is Sprint 12.3 work (ADR-061 §5, a draft). Names and
> shapes can still change before 0.2.0 stable. What it does not cover yet, and what has and has not been
> measured, is listed at the end of this page.

In Luxel the state of a page is server data: the server fills the page's slots and answers each event
with the slots that change. So a screen can be tested without a browser. A screen test opens a page of
your **built** app, types into its fields, presses its actions and reads what the page shows.

```js
// tests/contacts.test.mjs
import { open, test } from '@luxel-framework/cli/test';

test('adding a contact shows it and its message', async (t) => {
  const page = await open('contacts', { as: { userId: 'u1', roles: ['user'] } });
  page.fill({ Name: 'Ada Lovelace', Email: 'ada@example.com' });
  await page.press('Add');
  t.equal(page.status(), 'Contact Ada Lovelace added.');
  t.deepEqual(page.rows('Contacts').map((row) => row.cells[0]), ['Ada Lovelace']);
});
```

```sh
luxel build && luxel test
```

Every `js` example on this page is a whole test file, and each one is run as written against the
repository's fixture app (`tests/fixtures/screen-app`) by `tests/conformance/luxel-test.test.mjs`.

## What runs

No part of the app is replaced by a copy made for tests.

- **The real host.** The harness starts `luxel-host`'s own `startHost` for your build, on `127.0.0.1`
  and a port the system picks, with a view key made for the test process. Every request is HTTP on
  loopback: the same routes, policies, scope functions, tokens, CSRF check and rate limits as in
  production.
- **The real page.** `open` requests the page as a browser does and parses the HTML with the HTML5
  parser the host uses. The first values a test reads are the ones the server wrote into the page's
  slots.
- **The runtime's own core.** The page is resumed and its events are sent by the same code that runs
  in the browser (`@luxel-framework/runtime`'s context and HTTP transport). Only the renderer differs: it reads
  the parsed page and paints nothing.
- **Your bindings.** The host loads your `server/bindings` module as always. With in-memory stores the
  tests need no database; with a PostgreSQL store they use the database your environment points at.

`luxel test` does not compile. It refuses to run when there is no build, or when a file of the app
is newer than the build, and names the file. Run `luxel build` first.

## Addressing the page

A test names things as a person sees them, and the names come from the **served page**, not from
the manifest: an action is named by the text its button shows, a field by its `<label>` (or its
`aria-label`). If the page's button says "Save", `page.press('Add')` fails even when the compiled
view's label is still "Add"; an action that shows no text cannot be pressed at all, not even by its
id. One exception: Luxel DOM does not write a collection's `label` into the page yet (it is in the
manifest only, see `GAPS.md`), so `page.rows('<label>')` and `page.pressIn('<label>', …)` use the
compiled view's label when the page has no `aria-label` for the list.

**Signing out** with `<Logout>` is a browser form, not a Luxel event: the runtime leaves that form to
the browser. `page.press('Sign out')` (or `{ zone: '<id>' }`) finds the form's button in the served
page, with the same check the host and `luxel check` use for that form, and it is listed among the
page's actions by its served text. Pressing it sends what a browser sends for the form: `POST
/_luxel/logout` with an empty `application/x-www-form-urlencoded` body, `Origin: null`,
`Sec-Fetch-Site: same-origin`, `Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: document` and the page's
cookies. The cookies of the answer are kept (the session's is cleared) and its `303` is followed as a
navigation: the page becomes the destination, loaded as `open` loads a page. Any other answer throws
a `ScreenTestError` with its status. The harness always sends the same-origin headers, so a refused
sign-out (another origin, no Fetch Metadata) cannot be produced through `press`; those refusals are
tested on the gateway (`tests/security/s12-3-logout.test.mjs`).

A row's actions are the buttons **that row** has. For a row the server wrote into the page they are
read from that row's own element; for a row that arrives in an answer they are the buttons of the
list's item template, because that is what the runtime clones to make the row. `pressIn` refuses an
action the row does not show, even when other rows, the template and the manifest have it.

A test cannot read or press anything the compiled view does not have, and it cannot send an event by
name: an event leaves only through an action of the page, with the inputs of its form.

| Call | What it does |
|---|---|
| `open(screen, { as?, variant? })` | Opens the screen's page; resolves to a `Page`. `screen` is the screen's id (its file name), or its `views.<id>` reference from `.luxel/server.ts`. |
| `page.screen`, `page.title`, `page.path` | The id of the screen shown **now**, the document's title, the path. After a redirect or a navigation, the screen arrived at. |
| `page.fill({ '<label>': '<text>' })` | Types into fields, by label. Nothing is sent. A text longer than the field's `maxLength` is refused: a person cannot type it. |
| `await page.press('<label>')` | Presses an action, by label. Resolves when the answer is applied, to `{ outcome }`. |
| `await page.pressIn('<collection>', '<row text>', '<action>')` | Presses the action of one item: the row that shows that text in one of its cells (or `{ key }`). For a list of buttons (a pager): `page.pressIn('Pages', '2')`. |
| `page.status()`, `page.statusKind()` | The message of the screen's status zone (`''` when none) and its kind: `'error'`, `'success'` or `'none'`. With several status zones, pass the zone's id. |
| `page.text('<zone id>')` | The text of a text zone. A bound text's id is its state field's name: `<Text bind={state.summary}>` is `page.text('summary')`. |
| `page.rows('<collection>')` | The items shown, in order: `{ key, cells, disabled, actions }`. |
| `page.field('<label>')`, `page.action('<label>')` | A field (`value`, `disabled`, `type`, `maxLength`, `required`) and an action (`label`, `disabled`). |
| `await page.goto(screen)`, `await page.reload()`, `page.close()` | Go to another screen in the same page (the same cookies), load it again, close it. |

A screen is always opened by its id. When the screen declares a route path (`route: { path: '/pricing' }`),
its id address answers with a redirect to that path and the harness follows it, as it follows the
redirect to the sign-in screen: `page.screen` is `pricing` and `page.path` is `/pricing`. A screen
without a path stays at `/<variant>/<id>`. The harness does not follow or list `<Link>`s yet.

When two zones share a label, name one by its id: `page.press({ zone: 'add' })`.

`outcome` is `applied` when the answer's changes are in the page. Otherwise it is the server's error
code (`VALIDATION`, `FORBIDDEN`, `NOT_FOUND`, `RATE_LIMITED`, `STATE_CONFLICT`…), `resync`, `network-error` or
`protocol-error`. An error's message is in the action's status zone, as in the browser. After
`STATE_CONFLICT` (a write sent at an old version, since 0.2.0-beta.1) the page reloads its state, as in the browser.

A lookup that fails throws a `ScreenTestError` that lists what the page does show:

```text
screen "contacts" shows no action labelled "Delete all" (it has: "Sign out", "Add")
```

`test` is `node:test`'s `test` with the assertions of `node:assert/strict` on its argument
(`t.equal`, `t.deepEqual`, `t.ok`, `t.match`, `t.rejects`, `t.throws`…; `t.context` is node:test's own
context). You can use `node:test` and `node:assert` directly instead.

## Signing in

Two ways, both through your app's own parts.

```js
// tests/sign-in.test.mjs
import { open, test } from '@luxel-framework/cli/test';

// The development user's sign-in words (the template's demo user; none exists in production).
const [user, pass] = ['demo', 'demo-password'];

// 1. The real path: the sign-in screen, its handler, its rate limit.
test('signing in arrives at the contacts', async (t) => {
  const page = await open('contacts'); // no session: the host redirects
  t.equal(page.screen, 'login');
  page.fill({ Username: user, Password: pass });
  await page.press('Sign in');
  t.equal(page.screen, 'contacts');
});

// 2. A session for this test's user, asked of your session store.
test('a signed-in user sees an empty book', async (t) => {
  const page = await open('contacts', { as: { userId: 'u2', roles: ['user'] } });
  t.equal(page.screen, 'contacts');
  t.deepEqual(page.rows('Contacts'), []);
});

// A user without the screen's role gets what a browser gets.
test('a guest is refused', async (t) => {
  await t.rejects(open('contacts', { as: { userId: 'u3', roles: ['guest'] } }), (error) => error.status === 403);
});
```

`as` skips the sign-in screen and nothing else. The session comes from the `sessionStore` your
bindings export, as when a handler calls `ctx.signIn`; the page load and every event then pass the
same checks as any signed-in browser.

Because the harness can open a session for any user, it does not run with `LUXEL_ENV=production`:
`luxel test` and `open` refuse. It never uses a `LUXEL_VIEW_KEYS` from your environment.

## State between tests

Node runs each test file in its own process, and the harness starts one host per process. Inside one
file the tests share the running app: its sessions and, with in-memory data, its data. Give each test
its own user (`as: { userId: 'u-<test>' }`), or write the tests of a file as steps of one story.

Rate limits are real. The defaults allow 10 sign-in attempts per address and then one every 6 s, and
30 events in a burst per session. A test that goes past a limit gets `RATE_LIMITED`, as a person
would. Raise a limit for tests in your own bindings; the harness changes none.

## State between runs

`--mutate-bindings` (below) runs your whole suite many times: once as it is, once per bound zone, and
once more as it is. With in-memory stores every run starts empty, because every test process has its
own. With a store that outlives the process (a database, a file), each run finds what the one before
left. The harness does not know which kind your bindings use and resets nothing. So a suite run this
way has to be **repeatable**: each test sets up or resets what it needs, or uses data that cannot
collide (a new user per run). The last run checks this: if the unchanged suite no longer passes after
the mutant runs, a mutant's failure may be left-over state and not the missing zone, so every zone is
reported as `error: not evaluated` and nothing is counted as detected.

For the same reason the runs are **one at a time**. `--jobs <n>` runs n at once: use it only when the
state lives in each test process (in-memory stores). With a shared store, two copies of the suite at
once fail each other.

## Would a test notice? `--mutate-bindings`

```sh
luxel test --mutate-bindings
```

```text
luxel test --mutate-bindings: 12 bound zone(s), each removed from its compiled view in turn
  contacts/summary  text        detected
  contacts/rows     collection  detected
  contacts/pages    collection  NOT DETECTED: no test fails without it
luxel test --mutate-bindings: 11 of 12 detected — 1 zone(s) no test would miss
```

For each bound zone of each compiled view, the suite runs again with that zone removed from the
compiled view, before the page is built from it. A bound zone is one the compiler gave a slot: a text
or a collection bound to state, a field, an action, a status zone. A sign-out form (`<Logout>`) has no
slot but is included (kind `sign-out`): it is something the screen does, and a test that signs out
fails without it. It is removed as a whole, the form with its button.

**What is removed.** The harness holds two compiled artifacts of a view: the page the server filled
and the manifest. The zone is taken out of both, as the compiler would have written them without it:

- the page: the zone's element, with everything in it, and the `<label>` that names it; the
  remaining slots are numbered again;
- the manifest: the zone's declaration and address, every reference to it (an action's status zone,
  an `onSuccess` entry), the field it filled in each event, and each event no remaining action sends;
- the state: what the server holds or answers for that zone never reaches the page.

The runtime then resumes and drives a view that does not have the zone. So a removed field is not
only impossible to fill: its value is **not sent**. A test that never touches a field and only presses
the form's action still fails when that field is removed, if it checks what the server answered (the
event arrives with an empty value, and your handler or its validation answers).

**What it is not.** It is not a build from a changed source. No source and no build file is changed,
and the server is your build as it is: the same handlers, the same wire tables. A change the compiler
would refuse (an input no field fills is `LUXEL-E062`) is still tried here, because the question is
whether a test would notice, not whether the build would. And it removes one zone at a time: it does
not change a text, swap two fields or alter a handler.

**What counts.** The suite has to pass unchanged, before and after the mutant runs, with at least
one passing test. A zone is `detected` only when the test runner ran to its end and reported at least
one failing test. Skipped and todo tests are neither: a suite made only of them is not accepted, a
failing todo test detects nothing, and next to a passing test they change nothing. A zone reported as `NOT DETECTED` is one you could delete from the view without any
test failing. When a run cannot be read as either (the runner did not start or was stopped, a test
file's process crashed, was killed or exited before its tests finished, a test timed out, no test
passed or failed), the zone is reported as `error: not evaluated (…)`: it is never counted as
detected. Each run has a time limit (300 s; `--mutant-timeout <ms>`). At the limit the run is ended
with every process it started (the test files' processes and their hosts, as one process group; on
Windows only the runner is ended) and the zone is `not evaluated (timeout: …)`. "Ended" means no
longer running: on Linux a killed process that nothing collects stays listed as a zombie (in a
container whose first process collects nothing, for instance Docker without `--init`), and a zombie
does not count, unless it still has a running thread. The rule for "is anything of the run left?":

1. signal 0 to the run's process group fails: nothing is left;
2. signal 0 is refused (`EPERM`): something is left;
3. signal 0 succeeds and `/proc` cannot be believed or read completely: something is left;
4. signal 0 succeeds and `/proc` is read completely: something is left only if a process of the group
   has not ended (a zombie with no other thread has).

`/proc` is believed only when it is the harness's own (not another PID namespace's), is not filtered
(`hidepid`), and shows the run's first process as the leader of its group. Otherwise, and on macOS,
signal 0 decides alone: a zombie nobody collects then counts as left, the run waits 5 s for it and
is reported as not evaluated.

Reading `/proc` takes time in which the command does nothing else, and with `--jobs` that includes
ending another run at its time limit. One reading of the whole table was measured at about 38 ms
with 3 100 entries (development machine, about 12 µs an entry; a machine with more processes takes
proportionally longer). So another run's time limit can act up to one reading late. The harness
reads at most once every 100 ms, or leaves three times the last reading's time free if that is
longer, and reads nothing before a run's time limit is armed. A test file that fails
outside its tests (an `open` at the top of the file, for instance) gives this result; keep the
calls inside `test(…)`.

`--json` prints the report as JSON (`ok`, `total`, `detected`, `errors`, and per zone `detected` and
`error`). The command exits with 1 unless every zone is detected.

## The same cases in a browser

To run the same behaviours in Playwright, write them once as data: a list of steps (open, fill,
press) and of the texts expected after each. The fixture app does this in three small files:
[`cases.mjs`](../../tests/fixtures/screen-app/tests/cases.mjs) (the table),
[`steps.mjs`](../../tests/fixtures/screen-app/tests/steps.mjs) (the steps on a `Page`) and
[`screen-parity.spec.mjs`](../../tests/e2e/screen-parity.spec.mjs) (the steps in Chromium). A case
that passes in one and fails in the other is a difference between the page model and the browser.

## The command

```sh
luxel test [files…] [--mutate-bindings [--jobs <n>] [--mutant-timeout <ms>]] [--json] [--root <dir>]
```

Without files it runs `tests/**/*.test.mjs` (also `.js`, `.ts`, `.mts`) of the app with `node --test`.
A test file can also be run directly with `node --test tests/contacts.test.mjs` from the app's
directory; the harness then checks the build itself. Outside `node:test`, call `close()` (exported by
`@luxel-framework/cli/test`) when you are done, so the host stops.

## What it does not cover yet

- A test names a screen by its id, a string. A screen file is TSX, and Node does not run TSX, so a
  test cannot import the screen itself. `views.<id>` from the generated `.luxel/server.ts` is typed.
- Rows with inputs (an event that sends a collection's rows), the options of a `Select`, charts and
  number zones, links, pages with several contexts, and pages using the experimental Luxel Visual renderer.
- Nothing a browser computes: layout, focus, what is visible, CSS. Use Playwright for those.
- The build check compares modification times. It catches a forgotten build, not a build made from
  other sources.
- The host prints its start line (`"msg":"luxel.start"`) once per test file.
- A collection is named by the compiled view's label, because the served page does not carry it.
- The gateway's own refusals (rate limit, origin, token) are Spanish literals in the status zone,
  whatever the app's language (`GAPS.md`). A test that reads such a message reads that text.

## What has been measured, and what has not

Measured on the repository's fixture app (two screens, in-memory stores, the suite of 9 tests):

- the suite passes without a browser, and `--mutate-bindings` detects 12 of 12 bound zones; a suite
  that never reads one zone is reported with exactly that zone;
- time for `luxel test` after `luxel build`, 10 runs each, on a shared development machine (an
  indication, not the criterion's measurement): node:test's own duration, median 926 ms in the
  first measurement and median 1174 ms in a second one taken while the machine was under heavy load
  (load average 36). Not measured on the official measurement machine.

Not measured yet (the D4 criterion is decided on the demo app, which is rewritten later in the
sprint):

- the demo app's behaviours (search, page, validation, create) as screen tests: NOT RUN;
- mutation of the demo's views: NOT RUN;
- parity with the E2E on the same cases: the Playwright spec of the fixture's cases is written
  (`tests/e2e/screen-parity.spec.mjs`); it was NOT RUN by its author;
- the ≤ 1 s time on the demo: NOT MEASURED;
- a run with PostgreSQL stores: NOT RUN.
