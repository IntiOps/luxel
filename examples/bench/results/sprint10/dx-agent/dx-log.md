# DX log — Aegis documentation test

Started 22:06 (local time).

## Setup
- 22:06–22:08 Read guide/README.md and getting-started.md. Created the app with
  `npx --yes --package=<packs>/create-aegis-0.1.0.tgz create-aegis my-app --packages <packs>`.
  Worked first time. Note: getting-started §1–2 assume you have the Aegis repository and run
  `npm run pack:local`; with ready-made tarballs only the second command of §2 applies (clear enough).
- `npm install` warned that esbuild's postinstall was not approved (`npm install-scripts`); the build
  still worked. The guide does not mention this npm warning.
- Baseline `npm run build` (0 errors) and `npm run test:e2e` (1 passed) worked out of the box.
- Gap (README.md, Reference): links to `../../packages/compiler/DIAGNOSTICS.md`, `../production.md`
  and `../claims.md` point outside guide/ and are not available to an app developer with only the guide.
- Gap (getting-started.md, end of create-aegis output): the CLI says "Guide: docs/guide/getting-started.md
  in the Aegis repository" — fine, but the generated README has no link to the guide pages either.

## View 1 — supplier-form
- Read concepts, views, forms, collections, charts, server, sessions and reference/api before coding.
- Field names must match `[a-z][a-z0-9]*` (forms.md, Field table), so "taxId" became `taxid`. Clear.
- Decision: I left `required` off the fields and set `maxLength` above the business limit (120 for
  an 80-char name) so that the server's own messages reach the status zone. forms.md says the
  gateway re-checks `maxLength`/`required` first and answers "one generic answer"; it does not say
  what text that generic answer shows in the Status zone. Unclear (forms.md, "Validation is the server's").
- Unclear (server.md, defineLoad): "A view that shows server state and has events needs a load" — my
  form has `state: {}` and one event; it built and ran without a load, consistent with the text,
  but I had to try it to be sure. A handler that returns only `ctx.success(...)` worked.
- Test detail: the same refusal text twice in a row could pass on a stale message; I wait for the
  `/_aegis/event` response in the test. The guide's test advice does not mention this.
- FINISHED view 1 at ~22:09 by the machine clock (build 0 errors, 2 tests green): about 3 min of
  coding after the reading; no stuck points.

## View 2 — suppliers
- STUCK #1 (~6 min): the row action whose label is an item field (`<Action …>{s.toggleLabel}</Action>`
  inside a `Stack as="tr"` row) shows "Deactivate"/"Activate" on the first paint, but after ANY event
  that changes the rows (page, search, `ctx.item` on a toggle) the button label is empty. I logged the
  event answers in Playwright: the server sends the label (`"t":[…,"Deactivate"]`), but the rendered
  item `<template>` has no `data-f` slot on that button (the pager's single-Action template does have
  `data-f="t0"`). So the runtime never writes it. collections.md ("Item templates") and forms.md
  ("Action": "In an item template the label can be an item field") say this works; it only works
  when the Action IS the whole item template. Guide wrong / framework bug; no diagnostic at build.
  Workaround: two actions ("Activate" with event supplier.activate, "Deactivate" with
  supplier.deactivate) with static labels, and CSS `tr:has(.badge--on) .act-activate { display: none }`
  to show only the relevant one (the server's state class on the badge drives it).
- STUCK #2 (~3 min): to test object authorization in the browser I changed a row's `data-key` to
  another user's supplier id and clicked Delete: the runtime sent nothing (no request), so the test
  timed out. The guide does not say how to exercise the scope check end to end. Unblocked by
  rewriting the outgoing POST body with Playwright `page.route` (the body is a JSON array whose last
  element is the param, as seen in my request log) — a real tampered request.
- Unclear (collections.md, "Unavailable actions"): it says the generated item types do not list
  `disabled` and "the lab passes these values through an untyped object". In practice passing a
  variable (not an object literal) with `disabled` type-checked without a cast, both in
  `ctx.snapshot` and `ctx.set`. Worked, but the guide made me expect a type error.
- Gap (collections.md, "Search"/"Row actions"): nothing says whether a row action may send a field
  outside the collection (`fields={['q']}` on a row Action). It works; I use it so delete keeps the
  search. The current page is not an input, so I remember each user's last page on the server.
- Gap (views.md/collections.md): no word on how to keep the page and search after a row action
  without re-sending them; and there is no link component to move between views (I navigate with URLs).
- Gap (sessions.md/getting-started.md): only one dev user (`demo`); to test object authorization
  across users I added a second dev user `other` in server/users.mjs. Also: seeded ids must be unique
  across users or the scope function would accept another user's id that happens to be equal.
- `money()` in a collection item was formatted by `formatMoney` in bindings as documented; I changed
  it to "S/ 1,500.50". `status([...])` + `state`/`stateClasses` worked as documented.
- No compiler or aegis-check diagnostic fired for this view (0 errors on the first build); none
  warned about the label-slot problem.
- FINISHED view 2 at 22:15 by the machine clock — about 7 min of wall-clock time, including the
  two stuck points above.

## View 3 — purchases
- DIAGNOSTIC HELPED: `AEGIS-E048 (page-size-over-limit): Table "rows" of "purchases" shows up to 12
  rows per page: over the policy (10). suggestion: Write maxItems={10} or less and paginate on the
  server.` Clear and located. But the suggestion (paginate) does not fit a fixed 12-month series.
  A `ul` whose items are `Stack as="li"` rows also triggers E048 (collections.md says "a table (a row
  collection without inputs)", so it is consistent, but "Table" in the message surprised me for a
  `ul`). An item template that is a single `<Text as="li">` passes. I used that, with each line
  formatted on the server ("January: S/ 14,800.00"), instead of loosening `policies.pageSize`.
  Gap (collections.md / security.md): no guidance for a short fixed list above pageSize (12 months),
  and no per-view override of `pageSize`.
- DIAGNOSTIC MISLED: a static heading `<Text id="values-title" as="h2">Values</Text>` made
  `aegis check` fail with `AEGIS-E031 (asef): Runtime module "core" contains the app string
  "Values": it is not universal` (also for "canvas" and "dynamic"). My app ships no JS; the check
  seems to match a common word against the universal runtime files. Renaming the heading to
  "Monthly values" made it pass. False positive; the suggestion ("The runtime takes no input from any
  app (decision 7)") gives no hint of the real cause. (~2 min.)
- Gap (charts.md, "Chart"): the compiled SVG columns are `<rect>`s without `y`, so they hang from the
  top of the chart. The guide does not say so; I added `.chart { transform: scaleY(-1) }` after a
  screenshot. charts.md should show the CSS needed for bottom-up columns.
- Gap/wrong (views.md Components table, collections.md props: `label` = "Accessible name of the
  list"): the rendered `<ul>`/`<div class="pager">`/`<tbody>` carry no aria-label, so
  `getByRole('list', { name })` found nothing; I locate by class in the tests.
- Gap (charts.md): the guide shows `money()` amounts next to bars but no example of the table/list
  of a `Chart`'s values; to put an amount inside a text line I had to format it myself, so I moved the
  template's `formatMoney` into server/money.mjs and use it from bindings and from the handler.
  (Importing bindings.mjs from events.ts would bundle the stores a second time.)
- Note: the purchases page uses 8.85 KiB of the 9 KiB `jsBudgetKiB`; nothing in the guide says
  which modules a Chart adds.
- FINISHED view 3 at 22:18 by the machine clock — about 3 min wall-clock (one false-positive
  diagnostic, one E048 redesign).

## Summary
- Final `npm run build`: `aegis check: ok — 0 error(s), 0 warning(s)` (5 views). `npm run typecheck`: clean.
- Final `npm run test:e2e`: `9 passed` (run twice, both green), including the generated test.
- Stuck: 2 times (both in view 2).
- I did not read any framework code (nothing under node_modules/@aegis, no tarball contents, nothing
  outside the workspace). I did read the HTML the host serves and the event request/response bodies
  in the browser while testing (Playwright logs and DOM dumps).
