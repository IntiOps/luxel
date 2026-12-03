# H-DX-AGENT (Sprint 10) — evidence

- **Who:** a fresh agent (no context of this repository), given only `guide/` (a copy of `docs/guide/`
  at a5a4af1's content) and `packs/` (`npm run pack:local`), in an isolated scratch directory, on the Mac.
- **Task:** the three views of the brief, specified in its prompt: `supplier-form` (validation on the
  server), `suppliers` (paginated table with search and two row actions, object authorization),
  `purchases` (bar chart, values as text, year switch), each with a Playwright E2E.
- **Its log:** `dx-log.md` (written by the agent while working). Its sources: `app/` (views, server,
  tests, config; `node_modules` and build outputs left out).
- **Verified by me** (not the agent's word): in its app, `npm run build` → `aegis build: 5 views,
  31 files` and `aegis check: ok — 0 error(s), 0 warning(s)`; `npm run test:e2e` → `9 passed (4.9s)`.
- **Did it read framework code?** It states it did not. Its transcript's tool calls (audited by grep)
  contain no read, listing or extraction of `node_modules/@aegis`, the tarballs or anything outside
  its workspace; it inspected the served HTML and the event requests and answers in Playwright.
- **Its report (summary):** three views completed (≈ 3, 7 and 3 minutes of work after reading the
  guide, by its clock); stuck twice, both on `suppliers`:
  1. row action labels from an item field went blank after a rows update (a compiler defect,
     confirmed and fixed in 12328ba; `tests/e2e/sprint10.spec.mjs`);
  2. tampering a row key in the browser sent nothing (the runtime refuses keys the server did not
     send), so it tested object authorization by rewriting the request with `page.route`.
- **Diagnostics:** AEGIS-E048 helped; AEGIS-E031 misled (a heading "Values" matched the shipped core
  by coincidence: a false positive of `aegis check`, fixed in 12328ba).
- **Documentation gaps it found:** links in `guide/README.md` point outside the guide; the label of a
  row action as an item field (and the defect above); what the generic answer to `required`/`maxLength`
  shows; a row action sending a field outside its row (`fields`) and keeping the current page; the
  Collection `label` is not an `aria-label`; no per-view override of `pageSize` for a short fixed list;
  chart columns grow from the top; no example of chart values as text; no guidance to test object
  authorization end to end (one dev user); no link component between views.
