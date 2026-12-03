# Known visual differences against 01/02

Differences that remain between the Luxel variants and the 01/02 baselines on Scenario A and the
login. They are accepted and documented, not hidden, and are not counted as a fault of either
side. The source is the screenshots of the latest comparison (`docs/sprints/` reports), taken in
Chromium at 900×760, light and dark.

## Accepted

| # | Where | Difference | Why |
|---|---|---|---|
| D1 | Luxel DOM and Luxel Visual | **Text without bold or inline formatting.** 01 bolds the amounts in messages (`<strong>`) and, in the login hint, uses `<code>` and a `<br>`. Luxel shows the same words as plain text. | VSA has no emphasis or inline markup: HTML never travels (decision 8), and the protocol has no rich-text model. Accepted as a known difference (human decision before Sprint 3). |
| D2 | Luxel Visual | **The card has a fixed height.** It reserves the status area at a fixed slot (`result`, `error`), so it is taller than 01 when there is no message. In 01 the card grows when the message appears. | The canvas layout is fixed in the `render.canvas@1` extension. The look changes; the content does not. |
| D3 | Luxel Visual | **Native rendering inside the inputs:** the caret, the selection and the typed text are drawn by the browser. | Native `<input>` over the slots, for IME, paste and mobile keyboards (Sprint 2). |
| D4 | 05-htmx | The button carries two spans (idle/busy) that CSS toggles, and htmx writes the path to `sessionStorage`. | How htmx works (Sprint 1). |
| D5 | Luxel DOM and Luxel Visual, D-mini | **The selected device is marked with a "✓ " prefix in its text**, not with its own style. Every device button has the same style. | The layout extensions have static classes and slots. VSA 0.3 has no "selected" state for an `action` zone. The device panel has no baseline in Phase 0, so this is not a difference against 01/02. |

## Resolved before Sprint 3

| Was | Now |
|---|---|
| Luxel DOM login had no logo (the gradient square next to "Banca Demo") | Present, with the same `.brand` / `.brand__mark` markup and CSS as 01: an inline container, no extra margins |
| Luxel Visual login had no logo | Drawn in `templates/login.svg`: 24×24, radius 6, the same 135° accent→income gradient, light and dark |
| Luxel Visual: the balance label was stamped at 14 px / 500 / text; 01 uses 13 px / 400 / muted | `labelFont` and `labelColor` per slot (`render.canvas@1`); the balance label is 13 / 400 / muted |
| Luxel Visual: inputs and the login subtitle at 15 px; 01 uses 16 px | 16 px |
| Luxel Visual: brand and balance at weight 600; 01 uses 650 | 650 (the grammar now accepts 100–900 in steps of 50) |
| Luxel Visual: static spinner | Animated with `requestAnimationFrame` **only while an action is in flight**: 700 ms per turn, 1.6 s with reduced motion, as `.spinner` in CSS. It stops when the event settles; IDLE stays at 0 frames (E2E) |
| Luxel Visual ignored `input.placeholder` ("0.00" in Monto) | Applied, as in Luxel DOM |
