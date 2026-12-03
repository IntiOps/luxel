# Phase 0 — Accessibility checklist (evidence for H-CANVAS-A11Y)

Sprint 3, task 7. This document gives the evidence per point of the frozen H-CANVAS-A11Y
criterion (`docs/criteria.md`). It does **not** give a verdict: the verdict is written elsewhere.
It makes no WCAG conformance claim. The thresholds below belong to this harness and are not WCAG
tests.

| | |
|---|---|
| Run | `mx1xuomb`, 2026-11-29T14:32:32Z: re-run by the sprint lead on the measurement commit, after the benchmark (no other process running). Its statuses are **identical** to the development run `mx1vokvr` (13:31:48Z) on the same commit |
| Commit | `f623bfc0d56c5fd1da47aea9be86e08789cc701b` |
| Working tree | **dirty** (8 entries in `git status --porcelain`): untracked `tests/a11y/` and benchmark results, and modified documents and result files. No code differs from the commit (`git diff HEAD -- packages examples` is empty) |
| Browser | Chromium 159.0.8154.6, headless, Playwright 1.65.1 |
| Command | `npm run test:a11y` (repo root) → **56 passed, 0 failed** (1.3 min). The same statuses came out in the agent's last three runs and in this re-run |
| Raw results | `tests/a11y/.results/a11y.json` (per target × item: status, evidence; plus commit, dirty, Chromium version, date) |
| Screenshots | `tests/a11y/.results/screens/` (110 files) |
| Playwright report | `tests/a11y/.results/a11y-report.json` |

Every figure here comes from that run. If the suite is re-run on another commit, update this
header from `a11y.json` → `meta`, and check the statuses again.

The 56 Playwright tests only protect the harness: servers up, pages mounted, every item recorded.
A checklist item that fails for an implementation is a **finding** recorded in `a11y.json`, not a
test failure.

## 1. Method

### Targets

| Target | Renderer | Profile | Port | Pages |
|---|---|---|---|---|
| 01-react-spa | DOM | baseline | 9981 | `/login`, `/secure-transfer` |
| 02-react-astro | DOM | baseline | 9982 | same |
| 04-vanilla | DOM | baseline | 9983 | same |
| 05-htmx | DOM | baseline | 9984 | same |
| 03-aegis-dom | DOM (Aegis) | — | 9985 | `/dom/login`, `/dom/secure-transfer`, `/dom/device-panel` |
| 03-aegis-visual | Canvas + semantic bridge | **Accessible** | 9986 | `/visual/…` |
| 03-aegis-visual-pure | Canvas, no bridge | **Pure** | 9987 | `/visual-pure/…` |

Every server is started the same way as in `tests/e2e/scenario-a.spec.mjs`:
- its own PostgreSQL schema, `a11y_<target>_<run>`, dropped at the end;
- `TRANSFER_LATENCY_MS=150`;
- user `demo` / `aegis-demo`.

The base viewport is 1280×900 CSS px at DPR 1.

Messages are read the way a person would read them:
- DOM targets: the text of the message region;
- Pure: the painted text, through a `fillText` hook installed before any page script (as in the
  E2E suite);
- Aegis Visual Accessible: the bridge for the tree, and the canvas pixels plus the paint log for
  what is visible.

The painted button in Pure is clicked or tapped at its slot centre (canvas hit testing).

### How each item is automated, and how far that approximates the criterion

| # | Item | Automated check | What it does not prove |
|---|---|---|---|
| 1 | Keyboard-only task | The run starts from page load with nothing focused and uses only Tab, typing, Enter and Space (plus Ctrl/Cmd+A to replace a field's text). It fills Destinatario and Monto, submits a valid transfer and reads the confirmation. It then submits `abc` and reads «Ingresa un monto válido con hasta dos decimales.». It records the Tab order (accessible role + name of each stop, from Playwright's ARIA snapshot of `:focus`). The login is also done by keyboard (Tab, type, Enter) | Chromium only. "Reading" the result means the text is shown (DOM or painted), not that a person understood it |
| 2 | Visible focus | For each Tab stop, a full-page screenshot with the control focused is compared with one where nothing is focused, over the control's box + 8 px. **Visible** = the number of pixels that change with a contrast ≥ 3:1 (focused vs unfocused colour at that pixel) is at least the control's perimeter in CSS px, roughly a 1 px ring. DOM targets also record the computed `outline` / `box-shadow` / border, focused vs unfocused. Canvas: the ring is painted on the interaction canvas, so the computed style of the native input does not change, by design | An operational threshold, not the WCAG focus-appearance test. Screenshots hide the caret (Playwright's default), so the caret never counts as a focus indicator |
| 3 | Accessible names | Playwright ARIA snapshot of `<body>` (role + name as Chromium computes them) and `getByRole(role, { name, exact: true })` for: heading «Transferencia Segura», textbox «Destinatario», textbox «Monto», button «Autorizar Pago». The balance counts as exposed with its label when «Saldo disponible» and the amount sit in the same or adjacent tree lines | This is Chromium's accessibility tree, not what NVDA or VoiceOver read out |
| 4 | Errors / confirmations exposed | The message text is in the DOM and the tree and is not `aria-hidden`. It must also be inside an `aria-live` region that **already existed at page load**, or inside a `role=alert` node | The announcement itself is NOT TESTED (item 9) |
| 4v | Errors / confirmations visible | DOM: computed text colour vs its effective background ≥ 4.5:1, and the message box's 1st–99th percentile luminance contrast ≥ 3:1 in the screenshot. Canvas: the message is in the paint log since the action, and the `result` slot's pixels reach a percentile contrast ≥ 3:1 (not a flat colour). Added as its own row because Pure requires "mensajes de error visibles" | Pixel contrast shows that text-like contrast is present, not that the text is legible to a person |
| 5 | 200 % zoom | **Emulation:** a new context with viewport 640×450 CSS px and `deviceScaleFactor: 2`. Why: browser zoom at 200 % on a 1280×900 window lays the page out at 640×450 CSS px and renders at `devicePixelRatio` 2, so media queries, the layout width and the canvas backing-store resolution are all exercised. The run measured `innerWidth` 640 and `devicePixelRatio` 2. For the canvas targets the harness also changes the metrics **on an already loaded page** (CDP `Emulation.setDeviceMetricsOverride`), which exercises the renderer's live DPR/size path. Checks: no horizontal scroll (`scrollWidth` ≤ `clientWidth`). DOM: every required string (title, «Saldo disponible», amount, «Destinatario», «Monto», «Autorizar Pago», confirmation, error) inside the viewport horizontally and not clipped by an `overflow` ancestor, plus every visible text node checked the same way. Canvas: the canvas inside the viewport, its backing store = CSS size × DPR, every native input and bridge element inside its slot rectangle (±1 px), and the required strings and both messages in the paint log | Text-only zoom and the 320 CSS px reflow case are NOT TESTED. Only one base width (1280) was used |
| 6 | forced-colors | `page.emulateMedia({ forcedColors: 'active' })` after load (the runtime's `matchMedia` change path), then a reload. In this Chromium the emulation really forces the system palette: system colours were resolved in a blank page (Canvas `rgb(255,255,255)`, CanvasText `rgb(0,0,0)`, GrayText `rgb(96,0,0)`, …). DOM: key texts use a system colour with ≥ 4.5:1 on their background; controls have a border or fill boundary ≥ 3:1 against the surrounding background. Canvas: it repainted (`fillText` calls rose), each text or control region has ≥ 3:1 percentile contrast, the native inputs use a system colour, and the bridge text stays transparent | Real Windows Contrast themes are NOT TESTED |
| 7 | Autocomplete (login) | `input[name=username]` has `autocomplete="username"`; `input[name=password]` is `type=password` with `autocomplete="current-password"`. Both are real, enabled, visible `<input>` elements inside a `<form>` | Real password-manager autofill is NOT TESTED |
| 8 | Touch | Context with `hasTouch` + `isMobile`, 390×844 @3x. Taps are CDP touch events (`locator.tap`, or `touchscreen.tap` at the painted button in Pure). Text goes in with `keyboard.insertText`, like a virtual keyboard commit with no key events. Login, valid transfer + confirmation, then invalid amount + error | A physical device and its real virtual keyboard are NOT TESTED |
| 9 | Screen reader | — | **NOT TESTED** for every target (script in §6) |

## 2. Checklist per implementation (Scenario A + login)

PASS / FAIL refer to the automated check above. Where an item has a part that cannot be
automated, that part is NOT TESTED and is named in the cell.

| Item | 01-react-spa | 02-react-astro | 04-vanilla | 05-htmx | 03-aegis-dom | 03-aegis-visual (Accessible) | 03-aegis-visual-pure (Pure) |
|---|---|---|---|---|---|---|---|
| 1 Keyboard: login | PASS | PASS | PASS | PASS | PASS | PASS | PASS (Enter in Contraseña; «Entrar» is not in the Tab order) |
| 1 Keyboard: transfer task | PASS | PASS | PASS | PASS | PASS | PASS | PASS (Enter in Monto; «Autorizar Pago» is not in the Tab order) |
| 2 Visible focus | PASS | PASS | PASS | PASS | PASS | PASS (ring painted on canvas) | PASS (ring painted on canvas) |
| 3 Names in the tree | PASS | PASS | PASS | PASS | PASS | PASS (bridge) | FAIL: information only, not a Pure point |
| 4 Messages exposed (live / alert) | PASS | PASS | PASS | **FAIL** | PASS | PASS | FAIL: information only, not a Pure point |
| 4v Messages visible | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| 5 200 % zoom (emulated) | PASS | PASS | PASS | PASS | PASS | PASS | PASS (not a Pure point) |
| 6 forced-colors (emulated) | **FAIL** | **FAIL** | **FAIL** | **FAIL** | **FAIL** | **FAIL** | PASS (not a Pure point) |
| 7 Autocomplete attributes | PASS | PASS | PASS | PASS | PASS | PASS | PASS (not a Pure point) |
| 7 Password-manager autofill | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| 8 Touch (emulated) | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| 8 Touch, physical device | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| 6 Real Windows forced colours | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |
| 9 Screen reader (NVDA / VoiceOver) | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED | NOT TESTED |

### Evidence per item (summary; full data in `a11y.json`)

**1. Keyboard.** Tab order of `/secure-transfer` from load, with the same result in all DOM
targets and in Visual Accessible:
- textbox «Destinatario» → textbox «Monto» → button «Autorizar Pago» → (body);
- valid transfer submitted with Enter on the button; invalid one with Space on the button.

Pure:
- Tab order: `textbox` (no name) → `textbox "0.00"` (the placeholder is the only name) → (body);
- the painted button cannot be focused;
- both transfers were submitted with Enter in the Monto field (a keydown handler of the
  renderer), and both messages were read from the painted text.

Login Tab order:
- 01/02/04/05: link «Banca Demo» → «Usuario» → «Contraseña» → «Entrar»;
- 03-dom and Visual: «Usuario» → «Contraseña» → «Entrar»;
- Pure: two unnamed textboxes.

Observation, not a criterion item: after a valid submit, **focus ends on `<body>` in all seven
targets**. The button is disabled while the request is in flight, and Chromium drops focus from a
disabled element. After the invalid submit, focus stayed on the button in 01/02/04 (validated
client-side, so the button is never disabled). It went to `<body>` in 05, 03-dom, Visual and Pure
(validated by a server round trip). A keyboard user then has to Tab again from the top of the
page.

**2. Visible focus.**
- DOM targets: every stop goes from `outline: none` to `outline: solid 2px rgb(11, 92, 173)`.
  1,706–1,722 pixels change at ≥ 3:1 (threshold: perimeter, 853–858 px).
- Visual / Pure: the native inputs keep `outline: none` (computed style unchanged, as designed),
  and the ring painted on the interaction canvas changes 1,704 px at ≥ 3:1 (threshold 856 px).
  The Visual bridge button: 1,712 px (threshold 860 px).

Screenshots: `screens/<target>-transfer-focus-NN.png` and `<target>-transfer-unfocused.png`.

**3. Names.**
- All DOM targets and Visual Accessible: 1 heading, 1 textbox «Destinatario», 1 textbox «Monto»,
  1 button «Autorizar Pago».
- Balance in the DOM targets: `text: Saldo disponible` followed by `status: $…` (an `<output>`).
- Balance in Visual: one node, `status: "Saldo disponible: $…"` (bridge `<output>`).
- Pure: the whole tree is `- textbox` and `- textbox "0.00"`, with no business text in the tree
  or in the DOM text. Pure does not require a screen reader, so this is information.

**4. Messages exposed.**
- Confirmations sit in an `aria-live="polite"` `<div>`. Errors are a `<p role="alert">` inserted
  into that region (01, 02, 04, 03-dom, Visual).
- 05-htmx FAIL: the confirmation is inside an `aria-live` div that was **not** in the document at
  load. The htmx swap replaces the live region together with its content. The error still arrives
  as `role=alert`.
- Pure: no message text in the DOM.

**4v. Messages visible.**
- DOM confirmation: text contrast 8.03:1. DOM error: 8.12:1.
- Canvas `result` slot: percentile contrast 8.03 (confirmation) and 8.12 (error), and the full
  strings are in the paint log.

**5. 200 % zoom.**
- No horizontal scroll in any target: `scrollWidth` 640 = viewport 640.
- DOM: all required strings are found, inside the viewport and not clipped; 0 visible text nodes
  are outside or clipped.
- Canvas (Visual and Pure):
  - layout 448 units at CSS width 448 (scale 1, so the text is at the full 200 %);
  - backing store 896 px = 448 × DPR 2;
  - every native input and bridge element sits inside its slot rectangle;
  - the live zoom change raised the backing store from 448 to 896 px on the loaded page.

Screenshots: `screens/<target>-zoom200-{load,confirmation,error}.png` and, for Canvas,
`…-zoom200-live-change.png`.

**6. forced-colors (emulated).**
- DOM targets (01, 02, 04, 05, 03-dom) FAIL on one control, the same in all five:
  - every key text is a system colour at 21:1;
  - the inputs keep a 1 px CanvasText border;
  - but **«Autorizar Pago» loses its boundary**: `border: 0` in the shared CSS, and the fill
    becomes ButtonFace on Canvas (both `rgb(255,255,255)`). Only the label remains, as text
    (`screens/01-react-spa-forced-on.png`).
- Visual Accessible FAIL: see finding F1.
- Pure PASS:
  - repaint (13 → 21 `fillText` calls);
  - every slot region ≥ 14:1 percentile contrast;
  - the button and the message box are outlined in system colours;
  - the inputs use CanvasText;
  - the same after a reload (`screens/03-aegis-visual-pure-forced-{on,reload}.png`).

**7. Autocomplete.** All seven logins have `<input type=text autocomplete=username>` and
`<input type=password autocomplete=current-password>`, both in a `<form>`, enabled and visible.
The inputs' accessible names differ (information, not part of this item):
- baselines and 03-dom: `<label>`;
- Visual: `aria-label` «Usuario» / «Contraseña»;
- Pure: none.

**8. Touch (emulated, 390×844).** Login, valid transfer and invalid transfer were completed in all
seven targets. Tap-target sizes (CSS px):

| Target | Inputs | Buttons |
|---|---|---|
| DOM | 276×44 | 276×47 |
| Visual and Pure | 334×38 | 334×40 |

The canvas is drawn at scale 0.87 because 448 layout units do not fit the 390 px viewport.

## 3. H-CANVAS-A11Y: evidence per point of the frozen criterion

The criterion concerns Aegis Visual only. The baselines and Aegis DOM above are for comparison.

### Profile Accessible (03-aegis-visual)

| Point (criteria.md) | Evidence | State |
|---|---|---|
| A1 Complete task with the keyboard (fill and submit, read error and confirmation) | Item 1: Tab order «Destinatario» → «Monto» → «Autorizar Pago»; valid (Enter) and invalid (Space) both submitted; confirmation and error read. Item 2: focus ring visible on every stop | Automated PASS (Chromium) |
| A2 Complete task with NVDA or VoiceOver | Supporting automated evidence: item 3 PASS (names in the tree) and item 4 PASS (messages in a live region / `role=alert`). **No screen reader was run** | **NOT TESTED** |
| A3 200 % zoom without loss of content | Item 5 PASS: canvas at scale 1, backing store follows DPR (also live), inputs and bridge aligned to their slots, no horizontal scroll, every string painted | Automated PASS (emulated). Real browser zoom and text-only zoom NOT TESTED |
| A4 forced-colors | Item 6 **FAIL**: under forced colours the bridge's transparent text is forced to CanvasText and is painted **on top of** the canvas text (finding F1) | **FAIL** (emulated). Real Windows Contrast themes NOT TESTED |
| A5 Autocomplete | Item 7: correct `autocomplete` tokens on real `<input>` elements in a `<form>` | Attributes PASS. Real password-manager autofill **NOT TESTED** |

Per the rule given for this document, the Accessible criterion **cannot be met yet**:
- A4 failed (F1);
- A2 is NOT TESTED;
- the manual part of A5 (password-manager autofill) is NOT TESTED.

A1 and A3 rest on Chromium automation and emulation only.

### Profile Pure (03-aegis-visual-pure), Scenario A + login

| Point (criteria.md) | Evidence | State |
|---|---|---|
| P1 Complete operation with the keyboard | Item 1: login and both transfers done with Tab, typing and Enter. The painted buttons are **not** in the Tab order; submission works through Enter in a field | Automated PASS (Chromium) |
| P2 Complete operation with touch | Item 8: login and both transfers by emulated taps on the native inputs and on the painted buttons | Automated PASS (emulated). Physical touch device **NOT TESTED** |
| P3 Visible focus | Item 2: canvas ring on both inputs, 1,704 px at ≥ 3:1 (threshold 856). The painted button never receives focus, so it never shows a ring | Automated PASS for every focusable control |
| P4 Visible error messages | Item 4v: confirmation and error painted in the `result` slot, contrast 8.03 / 8.12, full strings in the paint log | Automated PASS |

On Scenario A, every Pure point passes its automated check. The physical-touch part of P2 is NOT
TESTED, so strictly that point still has an open part. Pure's results on D-mini (§4) differ.

## 4. D-mini (device panel), reported separately

The same 03 hosts serve the panel: `/dom/device-panel`, `/visual/device-panel` and
`/visual-pure/device-panel`.

Tasks:
- **keyboard:** select DEV-07 (offline), restart it, restart again and read the refusal
  «DEV-07 está en línea: no necesita reinicio.»;
- **touch:** the same with DEV-14.

| Item | dom | visual (Accessible) | visual-pure (Pure) |
|---|---|---|---|
| Keyboard operation | PASS: 31 Tab stops (30 devices + «Reiniciar dispositivo»); DEV-07 reached after 7 Tabs | PASS: same 31 stops (bridge buttons) | **FAIL**: **0 focusable elements**; the device and restart buttons are painted only, so nothing can be selected or restarted with the keyboard |
| Visible focus | **FAIL** on the device buttons: Chrome's default ring (`outline: auto 1px rgb(0, 95, 204)`) on an accent-blue (#0b5cad) button changes 463–465 px at ≥ 3:1 against a 495 px threshold, and is hard to see (`screens/dmini-dom-focus-01.png`). «Reiniciar dispositivo» PASS (926 px, `.button:focus-visible` rule) | PASS: canvas ring 984 px (devices) and 1,136 px (restart) at ≥ 3:1 | **FAIL**: nothing ever receives focus |
| Touch (emulated) | PASS | PASS | PASS |
| Error message visible | PASS: `role=alert`, contrast 8.12 | PASS: painted, slot contrast 9.28 | PASS: painted, slot contrast 9.28 |

Observations:
- After «Reiniciar dispositivo», focus went to `<body>` in dom and visual (the button is disabled
  while busy).
- On the 390 px touch viewport the 720-unit canvas is drawn at **scale 0.542**:
  - device tap targets are **113×22 CSS px** and the restart button 130×25;
  - the 13-unit device labels are drawn at about 7 CSS px.
- The DOM grid's device buttons are 81×40 at the same width.
- D-mini at 200 % zoom was not run: NOT TESTED.

## 5. Findings (accessibility bugs; reported, not fixed)

| # | Where | Finding | Evidence |
|---|---|---|---|
| F1 | Aegis Visual Accessible (semantic bridge, `packages/runtime/src/renderers/visual/bridge.ts`) | Under forced colours, the bridge nodes' `color: transparent` is overridden to CanvasText: the heading, the `<output>` balance, the button label and the message become **visible DOM text overlapping the painted text**. Measured computed colour `rgb(0, 0, 0)` on bridge `h1`, `output`, `button` and `div[data-zone=result]`. In the screenshot the title, balance and error are printed twice and offset, and «Autorizar Pago» shows a second, smaller label. The nodes do not set `forced-color-adjust: none` | `screens/03-aegis-visual-forced-on.png`, `…-forced-reload.png`; `a11y.json` → `03-aegis-visual.forcedColors.evidence.bridgeTextVisibleUnderForcedColors` |
| F2 | Aegis Visual Pure, D-mini | No keyboard access at all: the 30 device buttons and «Reiniciar dispositivo» exist only as painted hit-test areas, so P1 and P3 fail on this app. On Scenario A, Pure stays operable only because Enter in a native input submits the primary action | `a11y.json` → `deviceMini.visual-pure.keyboard` (focusableCount 0) |
| F3 | Aegis DOM, D-mini (`examples/03-aegis/styles/devices.css`) | `.device` buttons have no `:focus-visible` style. Chrome's default ring is nearly the same blue as the button and falls under the harness threshold | `screens/dmini-dom-focus-0{1,2,3}.png` |
| F4 | All DOM targets (shared `.button` CSS) | In forced colours the primary button keeps `border: 0`, so it loses its boundary. Only its label stays visible | `screens/<target>-forced-on.png`; `forcedColors.evidence.controls` |
| F5 | 05-htmx | The confirmation's `aria-live` region is replaced by the swap instead of existing before the message. Screen readers may not announce live regions inserted together with their content (actual behaviour NOT TESTED) | `a11y.json` → `05-htmx.messagesExposed.evidence.confirmation.live.presentAtLoad: false` |

Also recorded, not counted as bugs of this checklist:
- focus moves to `<body>` after a submit in all targets;
- Pure has no accessible names (by design);
- the Visual and Pure canvas scales down below 1 on narrow screens (D-mini: 0.542 at 390 px).

## 6. Human test scripts (for everything NOT TESTED)

### Common set-up

1. `npm run db:up && npm run build` at the repo root.
2. Start the 03 host from `examples/`. Use a long random key; any `kid:` prefix works:

   ```sh
   PORT=9986 DATABASE_URL=postgres://aegis:aegis_local_dev@127.0.0.1:54329/aegis \
   AEGIS_PG_SCHEMA=a11y_manual AEGIS_VIEW_KEYS="manual:$(openssl rand -base64 32)" \
   node node_modules/@aegis/gateway/dist/src/cli.js 03-aegis/aegis.config.json
   ```

   It serves `/dom/…`, `/visual/…` and `/visual-pure/…`. For the baselines: `PORT=… node
   shared/server/server.mjs 01-react-spa/dist`; for 04, add `04-vanilla/routes.mjs`; for 05, add
   `05-htmx/server/routes.mjs`.
3. The session cookie is `__Host-…; Secure`.
   - Chrome accepts it on `http://localhost`.
   - If a browser refuses it, login does not stick. Safari over plain HTTP may do this; NOT
     TESTED here. Serve over HTTPS in that case, for example a local TLS reverse proxy with a
     trusted certificate.
   - From a phone or another machine you need HTTPS: `http://<LAN IP>` cannot set a `__Host-`
     cookie.
4. Credentials: `demo` / `aegis-demo`. Write down for every run:
   - date;
   - commit (`git rev-parse HEAD`);
   - OS, browser and AT versions;
   - target URL;
   - each step as PASS / FAIL with what was heard or seen, verbatim.

### NVDA on Windows + Chrome (targets: `/visual/…`; repeat on `/dom/…` and 01 for comparison)

1. Install the current NVDA release. Start it, then open Chrome at `/visual/login`. Use browse
   mode (default) and focus mode (NVDA+Space) as needed.
2. Press H. Expect «Inicia sesión» announced as heading level 1. Then press Tab. Expect «Usuario,
   editar» (or similar). Type `demo`.
3. Tab → «Contraseña, editar, protegido». Type the password. Tab → «Entrar, botón». Press Enter.
4. On `/visual/secure-transfer`:
   - press NVDA+F7 → Elements list → Headings → «Transferencia Segura»;
   - read the balance with the arrow keys and record exactly what is spoken (expected to include
     «Saldo disponible: $1,500.00»).
5. Tab to «Destinatario», type `Prueba NVDA`. Tab to «Monto», type `12.34`. Tab to «Autorizar
   Pago, botón». Press Enter.
6. **Without moving**, record whether NVDA announces «Pago de $12.34 a Prueba NVDA autorizado…»
   automatically (live region), and where focus is announced afterwards.
7. Return to Monto (Shift+Tab or Tab), select all, type `abc`, submit. Record whether «Ingresa un
   monto válido con hasta dos decimales.» is announced automatically (role=alert).
8. Check that nothing is announced twice or out of order, and that no stray text from the
   decorative canvas is read.
9. PASS for A2 requires steps 2–7 to complete with the information spoken. Record failures
   verbatim.

### VoiceOver on macOS + Safari (and repeat with Chrome)

1. System Settings → Accessibility → VoiceOver on (Cmd+F5). Safari → Settings → Advanced → "Press
   Tab to highlight each item on a webpage" ON.
2. Open `/visual/login`. Press VO+U → Headings rotor → «Inicia sesión». Tab through Usuario,
   Contraseña and Entrar, recording what is spoken. Log in with Enter.
3. On `/visual/secure-transfer`, use VO+Right Arrow through the page. Record how the balance is
   spoken.
4. Repeat steps 5–8 of the NVDA script with VoiceOver. Record whether the confirmation (polite
   live region) and the error (alert) are spoken without moving the VO cursor.
5. Repeat in Chrome on macOS. Note any difference between Safari and Chrome.

### Real touch on iOS (Safari) and Android (Chrome)

1. Serve over HTTPS (see the set-up) and open `/visual-pure/login` on the phone. Repeat on
   `/visual/login`.
2. Tap Usuario. Check that the on-screen keyboard opens and the field is not hidden behind it.
   Type with the real keyboard; also try autocorrect, dictation and paste. Do the same for
   Contraseña. Tap the painted «Entrar».
3. On secure-transfer:
   - tap Destinatario and type a name;
   - tap Monto and check that a decimal keypad opens (`inputmode=decimal`);
   - type `4.56` and tap the painted «Autorizar Pago»;
   - read the confirmation on screen.
4. Enter `abc` in Monto (switch keyboard if needed), tap the button and read the error.
5. Pinch-zoom to about 200 % and repeat one tap on each control. Check that taps still hit the
   control under the finger.
6. Open `/visual-pure/device-panel`:
   - tap an offline device («Sin conexión»), then «Reiniciar dispositivo», then again;
   - read the refusal;
   - note any mis-tap: the measured targets are 113×22 CSS px on a 390 px screen.
7. Rotate to landscape and repeat one transfer.

### Real forced colours on Windows (Contrast themes)

1. Windows 11: Settings → Accessibility → Contrast themes → choose "Night sky", then repeat with
   "Desert". (Windows 10: High contrast.)
2. In Chrome and in Edge, open `/visual/secure-transfer`, `/visual-pure/secure-transfer`,
   `/dom/secure-transfer` and 01's `/secure-transfer`.
3. Screenshot each page:
   - at load;
   - after an invalid amount (error shown);
   - after a valid transfer (confirmation shown).
4. Check that:
   - every text is readable and appears once (F1 predicts duplicated, offset text in
     `/visual/`);
   - inputs and the button have a visible boundary (F4 predicts a borderless button in the DOM
     targets);
   - the focus ring is visible when tabbing.
5. Switch the theme while the page is open. Check that the canvas repaints without a reload.

### Password-manager autofill

1. Use Chrome's built-in password manager:
   - log in once at `/visual/login`, `/visual-pure/login`, `/dom/login` and 01 `/login`;
   - accept "Save password";
   - log out (clear cookies), reload, and check that Chrome offers or fills both fields;
   - submit with the filled values.
2. Repeat with Safari Keychain (macOS) and one third-party manager, for example 1Password or
   Bitwarden as browser extensions. Use their "fill" action, and record whether the manager
   recognises the username / password pair. In Pure the fields have no visible `<label>` or
   accessible name, which some managers use as a hint.
3. Record whether the filled values reach the server, i.e. login succeeds. Aegis inputs report
   their value on `input` events; record whether a manager that fills without firing `input`
   still logs in.

## 7. Files

- `tests/a11y/playwright.config.mjs`: config (testDir `.`, list + JSON reporter to
  `.results/a11y-report.json`).
- `tests/a11y/a11y.spec.mjs`: the checklist.
- `tests/a11y/helpers.mjs`: servers, adapters, pixel analysis.
- `tests/a11y/.results/a11y.json`: results.
- `tests/a11y/.results/screens/*.png`: evidence screenshots.
