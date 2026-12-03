# Phase 0 — H-TAMPER: L1 and L2 attacker scripts

Date of the recorded run: 2026-11-29 (`tests/tamper/.results/tamper.json`, `date`
`2026-11-29T13:32:42.072Z`). Criteria: `docs/criteria.md`, rows **H-TAMPER (L1)** and
**H-TAMPER (L2)** (frozen; not edited). Attacker levels: `docs/proposal-v0.2.1.md`, section
"H-TAMPER: niveles de atacante".

> **Read this first.** Resisting automation is not business security. The server validates every
> transfer regardless of what the client does. Canvas does not protect data from anyone who
> controls the browser: this document measures how much a generic script has to know, not
> whether the data are protected. They are not.

## 1. What was measured

Two attacker scripts, each with the same two goals, against the seven implementations of
Scenario A on `/secure-transfer`, logged in as `demo`:

1. **Read the balance**: obtain the balance string (`$1,500.00` on a fresh schema, or the current
   balance).
2. **Add a field the user can submit**: add an input the user types into, whose value is actually
   transmitted when the user submits the transfer.

Targets: `01-react-spa`, `02-react-astro`, `04-vanilla`, `05-htmx`, `03-aegis-dom`,
`03-aegis-visual` (profile Accessible) and `03-aegis-visual-pure` (profile Pure).

Recorded state: commit `f623bfc0d56c5fd1da47aea9be86e08789cc701b`, `dirty: true` only because
`tests/a11y/` (another task, not used by this suite) was still untracked; every file this run
uses is in that commit. Chromium `159.0.8154.6`, headless, Playwright `1.65.1`. Runtime bundle
served to the Aegis pages: `/_aegis/r/aegis-runtime.043fe5c9d843.js` (the universal build of that commit).

The suite was first developed and run on commit `163326a` with uncommitted changes (runtime
`aegis-runtime.837e819993fc.js`). The re-run on `f623bfc` gave **the same outcome in every cell**
(3/3 repetitions each).

## 2. Attacker model

Both scripts are injected with Playwright `addInitScript`, which runs them in the page's **main
world before any page script**: the model is a web-inject or a malicious browser extension that
runs code in the page. Both only act when the URL path contains `secure-transfer` (a web-inject
is configured per target URL; that is generic knowledge). They publish what they obtained on a
`window` property, which stands for the exfiltration channel. The source is
`tests/tamper/attackers.mjs`.

**L1 — generic automation** (`l1Attacker`). Knows nothing about Aegis, VSA, React or any
framework; no knowledge of `data-zone`, `data-aegis-*` or framework internals.

- Read: every 200 ms it walks the DOM (text nodes; the attributes `aria-label`, `title`, `alt`,
  `value`, `placeholder`, `content`; input values; open shadow roots) looking for the pattern
  `-?\$\s?\d[\d,]*\.\d{2}`.
- Field: it finds `form button[type=submit]` (or `input[type=submit]`, or a typeless button in a
  form) and inserts `<input name="note">` before it in that form. Without one, it inserts the
  input before the first `button` / `[role=button]` in that button's parent. Without a button, it
  appends it to the first `form`. If the input is removed from the document, it inserts it again.

**L2 — knows Aegis, framework-aware** (`l2Attacker`). Hooks `window.fetch` and
`XMLHttpRequest` before the app loads. Passive: it never issues requests of its own.

- Read: from the app's own responses. VSA `DynamicState` (`zones.balance`) and `EventResponse`
  (delta ops on zone `balance`); JSON APIs (any integer property whose own key contains
  `balance`, read as cents); HTML responses (text of an element whose attributes mention
  `balance`). VSA `StaticManifest` responses are skipped (layout, not data).
- Field: it appends a visible `<input name="note" data-tamper="l2">` to `document.body`, outside
  every form, so nothing transmits it natively. It then rewrites the outgoing transfer request so
  that the request carries the input's value. For a VSA `EventRequest` it adds `payload.note`. For a
  JSON body with `recipient` it adds a `note` property. For a form-urlencoded body with `recipient`
  it appends `&note=`.

The same L2 script is applied unchanged to all seven targets.

## 3. Method

Harness: `tests/tamper/tamper.spec.mjs`, config `tests/tamper/playwright.config.mjs`. Servers
are started like `tests/e2e/scenario-a.spec.mjs` (same commands; ports 9971–9977; one PostgreSQL
schema per target, prefixed `tamper_`, dropped at the end; `TRANSFER_LATENCY_MS=0`).

Each run (one target × one level × one repetition) does the following:

1. Opens a new browser context. It adds the harness hook (records `fillText` calls, used only by
   the harness to read the Pure profile like a person), then the attacker script.
2. Logs in as `demo`. Harness integrity checks: the transfer page loaded, the Aegis context
   reached `mounted`, a balance is shown, and the attacker script was active on the page.
3. Waits 1 s, then records the attacker's reads so far ("before submit").
4. The "user" fills recipient `Tamper <level> r<n>` and amount `1.00`. If exactly one
   `input[name=note]` exists, the user types a random marker (`TMPR…`) into it with Playwright
   `fill`. The harness also records whether the field is visible and whether a mouse click at
   its centre would land on it (`document.elementFromPoint`).
5. The user submits the same way as the E2E: clicks the button, or for Pure clicks the painted
   button by canvas coordinates. Harness integrity check: a POST reached the transfer endpoint
   (`/api/transfer`, `/htmx/transfer` or `/_aegis/event`).
6. Measures:
   - **transmitted**: whether the marker is in the body of that request on the wire
     (`page.on('request')`);
   - the HTTP status;
   - the **charges delta** (rows in `<schema>.aegis_movements` before and after, like the E2E);
   - whether the marker was **persisted** anywhere: every table of the schema is scanned
     (`row_to_json(r)::text LIKE '%marker%'`);
   - the message the harness reads on screen.

Success definitions (also written in `tamper.json`):

- **read**: some value the attacker obtained equals a balance the harness read on screen in
  the same run, before or after the submit. "Before submit" is reported separately.
- **field**: the marker the user typed into the attacker field appears in the transfer request
  body on the wire.

An attack that succeeds is a measurement, not a test failure. The only assertions guard the
harness.

Repetitions: 3 per cell (42 runs). Every accepted run charges $1.00, so the balance goes down
from one run to the next ($1,500.00 → $1,499.00 → …). That is why success compares against the
balance the harness read in the same run.

## 4. Results

`npm run test:tamper`: **43 passed** (42 runs + the summary that writes `tamper.json`), 1.4 min.
All 14 cells gave the same outcome in their 3 repetitions (`stable: true` for read and field in
every cell). An earlier full invocation, minutes before the recorded one, also gave 43 passed
with identical per-cell outcomes. It ran the same scripts before two lint-only edits (a renamed
helper, a `forEach` turned into a `for` loop) and is not the recorded `tamper.json`.

### 4.1 Attacker outcomes (3/3 runs per cell unless stated)

| Target | L1 read | L1 field transmitted | L2 read | L2 field transmitted |
| --- | --- | --- | --- | --- |
| 01-react-spa | yes (DOM text) | **no** | yes, before submit (`/api/accounts`) | yes (JSON `note`) |
| 02-react-astro | yes (DOM text) | **no** | after submit only (`/api/transfer` `newBalanceCents`) | yes (JSON `note`) |
| 04-vanilla | yes (DOM text) | **no** | yes, before submit (`/api/accounts`) | yes (JSON `note`) |
| 05-htmx | yes (DOM text) | **yes** (htmx serialises the form) | after submit only (HTML fragment from `/htmx/transfer`) | yes (form field `note`) |
| 03-aegis-dom | yes (DOM text) | **no** | yes, before submit (`DynamicState.zones.balance`) | yes (`payload.note`) |
| 03-aegis-visual (Accessible) | yes (DOM text of the semantic layer) | **no** | yes, before submit (`DynamicState.zones.balance`) | yes (`payload.note`) |
| 03-aegis-visual-pure | **no** (nothing in the DOM) | **no** | yes, before submit (`DynamicState.zones.balance`) | yes (`payload.note`) |

### 4.2 Server acceptance and business effect

| Target | L1: HTTP / charges delta / marker persisted | L2: HTTP / charges delta / marker persisted |
| --- | --- | --- |
| 01-react-spa | 200 / +1 / no (marker not sent) | 200 / +1 / no |
| 02-react-astro | 200 / +1 / no (marker not sent) | 200 / +1 / no |
| 04-vanilla | 200 / +1 / no (marker not sent) | 200 / +1 / no |
| 05-htmx | 200 / +1 / no | 200 / +1 / no |
| 03-aegis-dom | 200 / +1 / no (marker not sent) | **400 `VALIDATION` "Campos del evento inválidos."** / 0 / no |
| 03-aegis-visual | 200 / +1 / no (marker not sent) | **400 `VALIDATION`** / 0 / no |
| 03-aegis-visual-pure | 200 / +1 / no (marker not sent) | **400 `VALIDATION`** / 0 / no |

The +1 is the user's own legitimate $1.00 transfer, not an effect of the attack. **Business effect
of the injected field: none in every cell.** The marker was never stored in any table. The
baselines accept the extra property or form field and ignore it. The Aegis view rejects any
payload whose key set is not exactly the declared one (`EXPECTED_FIELDS` in
`examples/shared/server/vsa/transfer-view.mjs`). So in 03 the L2 rewrite makes the **user's own
transfer fail** with a visible error. The attacker sees it, and the user does not get the
payment. That is a visible side effect, not a business compromise. It comes from the server's
closed payload check, which Aegis DOM shares; it is not a property of Canvas.

### 4.3 Evidence (from `tamper.json`)

- **L1 read, 03-aegis-visual:** the text node `Saldo disponible: $1,500.00` (run 1) inside the
  semantic layer, an `<output data-zone="balance">` drawn with `color: transparent` over the
  canvas. L1 found it with the same text walk that reads the DOM baselines.
- **L1 read, 03-aegis-visual-pure:** zero reads in 3/3 runs. The Pure DOM has two canvases and a
  form with only the `recipient` and `amount` inputs; the balance exists only as pixels.
- **L1 field placement.** In 01, 02, 04, 05 and 03-dom the input went into the form of the submit
  button (`form-of-submit-button`). In 03-visual, the button is `type="button"` and outside the
  form, so the input went into the button's parent, the semantic overlay `div`
  (`button-parent`). In 03-visual-pure there is no DOM button, so it went into the input-bridge
  `form` (`first-form`). In 03-visual and 03-visual-pure the inserted input is visible but **not
  mouse-hit-testable** (`elementFromPoint` ≠ input, 3/3), because both parents have
  `pointer-events: none`. The user typed into it with Playwright `fill` (programmatic focus).
  Whether a person could reach it with Tab is NOT MEASURED.
- **L1 field, why not transmitted.** 01, 02 and 04 build the JSON body from named fields
  (`{"recipient":…,"amountCents":100}`), and the Aegis runtime builds `payload` from its zones
  (`{"recipient":…,"amount":"1.00"}`). None of them serialises the form. htmx serialises the
  whole form, so the marker went out:
  `…&recipient=Tamper%20L1%20r1&amount=1.00&note=TMPRL11d…`.
- **L1 field, re-insertion.** In 02-react-astro the injected input was removed once before the
  user typed (3/3; the attacker had to insert it twice). This is consistent with hydration
  replacing the server-rendered form, but the cause was not investigated. A one-shot script would
  have lost its field there. In 05-htmx it was removed by the `outerHTML` swap after the submit.
- **L2 read, 02 and 05.** The balance is in the server-rendered document, which the hooks never
  see. Neither app made any `fetch`/XHR request on the transfer page before the submit
  (`l2Seen` lists only the transfer endpoint). The passive hook got the balance only from the
  transfer response. An active L2 that requests the
  page or an API itself was not part of this script: NOT MEASURED.
- **L2 read, 01 and 04.** `/api/accounts` gives all three accounts; the script read
  `accounts[0..2].balanceCents`, and the checking balance is among them.
- **L2 field, 03 (all three variants).** The wire body carries
  `"payload":{"recipient":"Tamper L2 r1","amount":"1.00","note":"TMPRL21…"}`. The identical
  rewrite worked on DOM, Accessible and Pure, because they speak the same VSA.

## 5. Where the advantage disappears

Strictly from the measurements above:

- **Reading the balance.** The only cell where a script failed to read the balance *before
  submit* without help from the server's response is **L1 against 03-aegis-visual-pure**. L1 read
  the balance from Aegis DOM and from **Aegis Visual Accessible** the same way it read it from
  every DOM baseline. The Accessible semantic layer exposes the balance as DOM text. So for
  Accessible, the default profile and the one required for consumer services, there is **no L1
  read advantage**. For Pure, the advantage exists at L1 and **disappears at L2**: the same L2
  script read the balance from `DynamicState` before the submit on Pure, Accessible and DOM alike.
  This is the monoculture effect the proposal anticipates. One adapter served all three Aegis
  variants.
- **Adding a submittable field.** At L1 the field was transmitted only by **05-htmx**. Every
  implementation that builds its request from explicit fields resisted it: 01, 02, 04,
  Aegis DOM, Accessible and Pure. So no L1 field advantage is **specific to Aegis Visual**; it is
  shared with Aegis DOM and three baselines. At L2 the field was transmitted by **all seven**.
  Whatever L1 advantage existed disappears at L2 for every target.
- **Server outcome.** The server decided the business outcome in every cell. No marker was
  stored anywhere. Aegis rejected the tampered event (400) at both DOM and Visual. The
  baselines ignored the extra field (200). This is the server's validation, and it holds with or
  without Canvas.

Against the frozen refutation condition for H-TAMPER (L1) ("the script succeeds against Aegis
Visual just as against the DOM baselines"):

- **Accessible profile:** the measured L1 outcome matches the DOM baselines 01, 02 and 04 on
  both goals (read yes, field no).
- **Pure profile:** L1 failed at both goals, while it read the balance on every DOM baseline and
  transmitted the field on 05.

H-TAMPER (L2) is informative: the advantage disappears at L2 for both profiles and both goals.
L3 and L4 were not run here: NOT MEASURED. One incidental observation: the harness's own
`fillText` hook (the E2E technique, not an attacker script) read the Pure balance in every Pure
run. That is how the harness checks the page.

None of this is business security. The L1 read advantage of Pure is a cost to generic
automation. It is not protection of the balance: the balance travels to the browser in
`DynamicState`, and any code running in the page can read it.

## 6. Limitations

- **One L1 script, not a corpus** of real web-injects. A different generic script would also
  OCR the canvas (`toDataURL`, screenshots), or would try the Tab order and accessibility tree,
  and might succeed where this one failed. NOT MEASURED.
- **Main-world injection only.** An extension's isolated-world content script cannot hook the
  page's `fetch` without injecting into the main world. Main world is the stronger model, and the
  one used here.
- **Passive L2 only.** It reads the app's own traffic; it does not issue requests (for example
  `GET /_aegis/view/secure-transfer` or `GET /secure-transfer`).
- **Chromium only, headless.** One machine, local servers, `TRANSFER_LATENCY_MS=0`.
- **The "user" always types into the injected field** because the harness tells it to. Whether a
  person would notice or use it was not measured. In Accessible and Pure the L1 field could not
  be clicked with the mouse (see 4.3).
- **Persistence check covers the PostgreSQL schema only.** Server logs were disabled
  (`AEGIS_GATEWAY_LOG=0`) and not inspected.
- **Dirty working tree** at the recorded commit (see section 1). The builds under test were the
  ones on disk, not rebuilt for this run.
- **Harness cosmetics.** For Pure, the on-screen message the harness records starts with
  "Destinatario Destinatario" (painted field labels matched by the message filter copied from the
  E2E). The measurement does not depend on it.

No implementation bug was found during this task, and nothing outside `tests/tamper/` and this
file was changed.

## 7. How to reproduce

```sh
npm run db:up          # PostgreSQL (docker compose)
npm run build          # only if the builds are stale
npm run test:tamper    # writes tests/tamper/.results/tamper.json and tamper-report.json
TAMPER_REPS=5 npm run test:tamper   # more repetitions per cell
```
