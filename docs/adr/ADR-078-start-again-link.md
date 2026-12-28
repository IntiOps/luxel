# ADR-078: a page whose runtime does not start says so

- Status: **ACCEPTED** (owner, 2026-12-26), released in `0.6.0`. Proposed on 2026-12-26, built and tested in the
  development tree with one value for each of its nine open questions. The owner accepted the nine values as
  built; they are under "Decisions taken (owner, 2026-12-26)", where the table keeps each alternative, not
  taken, and what it would have cost.
- Depends on: ADR-013 (mount is resume), ADR-017 (modules and the page policy), ADR-073 with amendments 4 and 5
  (the generated link of a load in parts and its style).
- Amends: ADR-073 amendment 4, in two points. A generated link is no longer only in a document with pending
  values, and the constant style of that amendment gains one rule (so its hash changes).
- Protocol, manifest, runtime: no change. The ten runtime module files are byte-identical to 0.5.0.

## Context

A page's first paint does not depend on the runtime, and everything after it does. When a module the start needs
does not arrive, nothing in the tree handles it and nothing tells the person:

| What fails | Luxel DOM (a filled page) | Luxel Visual |
|---|---|---|
| The core module (network, a 404 after a deploy, an integrity refusal, a blocker) | the complete page, inert for ever: buttons do nothing | blank for ever |
| The Canvas module, or the semantic bridge of the accessible profile | — | blank for ever |
| The manifest, the first state, a part module (`runtime.mount` rejects inside the context) | the page is replaced by one line of text (`data-luxel-phase="failed"`) | that line on a blank page |

In the first two rows **no script of the framework runs**, so no script can report them, and an `onerror`
attribute cannot run under the page's policy (ADR-073, F5). `data-luxel-phase` is written in one place, by the
boot after `runtime.mount` resolved, with `mounted` or `failed`: a context that never got that far has no such
attribute. That absence is the only fact the page has, and CSS can read it.

ADR-073 amendment 4 already ships the mechanism for another case (a document with pending values whose follow-up
read was never sent): a link in the document, and one constant, hashed style that keeps it unseen for a fixed
delay.

## Decision

1. **Every document carries one link to its own address**, written by the host after the context element or
   elements, as their sibling:
   `<div aria-live="polite"><a href="{address}">Reload the page</a></div>`.
   - A sibling, not a child: the Visual renderer, the dynamic projection and the failure text all replace a
     context's children.
   - `{address}` is the page's address in the route table (its declared path, or `/{variant}/{id}`). Nothing of
     the request is in it; an address that is not a fixed path of lower-case segments is refused when the
     document is assembled, the rule of the refresh address of ADR-073.
   - The text is the framework's fixed text of amendment 5 ("Reload the page", or "Volver a cargar la página" on
     a page whose `<html lang>` is Spanish). An app declares nothing and cannot change it.
   - "Every document": the pages of a view, composite pages, surfaces, the three variants (`dom`, `visual`,
     `visual-pure`), static views served by the host and the document sent early in pieces (the link is in the
     last piece; a document cut by the error tail does not carry it).
2. **One constant style in the head of every document** says when it is seen, keyed on `data-luxel-phase`:

   ```css
   @keyframes luxel-phase{from,to{max-height:0;visibility:hidden}}
   [data-luxel-context]~[aria-live]{position:absolute}
   [data-luxel-context]~[aria-live]>a{display:none}
   [data-luxel-context]:not([data-luxel-phase])~[aria-live]>a{display:block;overflow:hidden;animation:luxel-phase 8s!important}
   [data-luxel-context][data-luxel-phase=failed]~[aria-live]{position:static}
   [data-luxel-context][data-luxel-phase=failed]~[aria-live]>a{display:block;animation:none!important}
   ```

   - **A context with no phase:** the link takes no room (height 0), is invisible and is out of the
     accessibility tree for 8 s after the document, then the animation ends and it is seen. Nothing moves.
     Both animation rules are `!important`, for the reason of amendment 5: an app's reduced-motion reset must
     not end the delay.
   - **A context that failed:** seen at once, in the flow, under the failure text.
   - **Every context mounted:** not rendered.
   - On a composite page the link is shown while **any** context has no phase, and at once when any failed.
   - The element that holds the link is out of the flow (`position: absolute` with no offsets) except under a
     failure, so on a page that starts it is not one more item of a `body` laid out as a grid or a flex
     container. Found while building: without it the lab's Visual page gained a second grid row.
3. **Without JavaScript the link is not rendered.** No context ever gets a phase there and a reload changes
   nothing. The host writes a second constant style inside `<noscript>`:
   `[data-luxel-context]~[aria-live]{display:none}`. No new text.
4. **A document with pending values shows one link, not two.** It has the link of amendment 4 inside its view
   (to `?whole`) and now the page's own. While the view's context has no phase, the link to `?whole` yields: the
   style of amendment 4 gains the rule
   `[data-luxel-context]:not([data-luxel-phase]) [data-zone=luxel-load-status]+div>a{max-height:0;visibility:hidden}`.
   Once the context is mounted that rule no longer applies and the link of amendment 4 behaves as in 0.5.0 (its
   8 s still count from the document). Without JavaScript the `<noscript>` style of such a document undoes that
   rule, so a browser that does not follow the refresh shows the link to `?whole` after 8 s, as 0.5.0 did.
5. **The page policy** (stated as amendment 5 §3 states it, not as "unchanged"). `style-src` of **every**
   document has two more source expressions than in 0.5.0:
   - `'sha256-XP7QbS844RMRTkzQQFvRvzFYAlwpl5rpjut/9C3rXdg='`, the style of point 2;
   - the style inside `<noscript>`: `'sha256-SDTN8jLm2gHZ1hzphvVWxge1lu1Zznt2yyuqBVeCzmU='`, or
     `'sha256-db66oBFkuXnG35EK3xYcNHy5vlwq1iJvNrK4+mIZjZo='` on a document with pending values.

   The style of amendment 4 is now `'sha256-XwKHSYfQXj8Lbffd69grCCt96lDANrvVtGhkSz5WxUo='` (0.5.0:
   `'sha256-YK0XaWSg8CbdDXBRfPu5U9y9ZJy6KNBU/YTY8Qigp54='`). Each is the same for every app, page, session and
   request of a framework version. No directive is added or removed; `script-src` is the same; there is no
   `'unsafe-inline'` or `'unsafe-hashes'`; no inline script is added.
6. **Not changed.** No script byte: the boot, the core and the other nine module files are the files of 0.5.0.
   Mount still writes only `data-luxel-phase` (H-RESUME). What a failed context shows is as before: the painted
   page is replaced by the failure text (F-1 below), and nothing is retried.

## What a person sees

| Case | 0.5.0 | With this ADR |
|---|---|---|
| A page that starts | the page | the same page; the link is never rendered |
| Core refused or never arrives, Luxel DOM | complete, inert, silent | the same page; 8 s after the document, "Reload the page" below it |
| Core, Canvas or bridge missing, Luxel Visual | blank for ever | blank for 8 s, then "Reload the page" |
| Manifest or first state refused (`failed`) | one line of text | that text and, at once, the link under it |
| Document with pending values, core missing | the link to `?whole` after 8 s | one link after 8 s, to the page's own address |
| JavaScript off | DOM: inert; Visual: blank | the same: the link is not rendered |

## Bytes (measured: the same request to a host of the 0.5.0 code and of this tree; Brotli quality 11 of the body)

| Document | Raw, 0.5.0 → this tree | Brotli, 0.5.0 → this tree | Policy header | `style-src` hashes |
|---|---|---|---|---|
| Lab: static sign-in page (DOM) (`/dom/login`) | 5202 → 5839 B (+637) | 1798 → 1935 B (**+137**) | 328 → 436 B (+108) | 1 → 3 |
| Lab: filled page of a session (DOM) (`/dom/secure-transfer`) | 5006 → 5653 B (+647) | 1776 → 1896 B (**+120**) | 328 → 436 B (+108) | 1 → 3 |
| Lab: composite page, two contexts (DOM) (`/dom/multi`) | 11444 → 12081 B (+637) | 2546 → 2683 B (**+137**) | 436 → 544 B (+108) | 1 → 3 |
| Lab: Visual shell, accessible (`/visual/secure-transfer`) | 1777 → 2427 B (+650) | 644 → 805 B (**+161**) | 490 → 598 B (+108) | 0 → 2 |
| Lab: Visual shell, pure (`/visual-pure/secure-transfer`) | 1485 → 2140 B (+655) | 578 → 770 B (**+192**) | 436 → 544 B (+108) | 0 → 2 |
| Starter: sign-in page (`/sign-in`) | 3136 → 3760 B (+624) | 1192 → 1339 B (**+147**) | 436 → 544 B (+108) | 1 → 3 |
| Test fixture: document with pending values (`/dom/ledger`) | 2658 → 3513 B (+855) | 1022 → 1115 B (**+93**) | 544 → 652 B (+108) | 2 → 4 |
| Test fixture: the same page answered whole (`/dom/ledger?whole`) | 1851 → 2478 B (+627) | 774 → 935 B (**+161**) | 436 → 544 B (+108) | 1 → 3 |
| Test fixture: static sign-in page (`/dom/login`) | 2874 → 3500 B (+626) | 1109 → 1257 B (**+148**) | 436 → 544 B (+108) | 1 → 3 |

Per document: +624 to +655 B raw and **+120 to +192 B Brotli** (+855 B raw and +93 B Brotli on a document with
pending values, whose two styles share text), and +108 B of policy header. The estimate made before building
was +100 to +150 B Brotli; the two Visual shells and the whole answer of the fixture are above it.

Script: 0 B. The ten module files have the SHA-256 of 0.5.0 (core `915e99a189c8`, 23 977 B, 8 445 B Brotli). No
size budget or ceiling is changed. The 0.5.0 property "a page that does not use a load in parts is byte for byte
the previous release's" holds for manifests and modules and **no longer holds for documents**.

## Decisions taken (owner, 2026-12-26)

The nine questions this ADR left open when it was proposed, the value built for each, which the owner accepted
on 2026-12-26, and the alternative, which was **not taken**.

| # | Question | Accepted (as built) | Not taken: the alternative, and what it would have cost |
|---|---|---|---|
| 1 | Which documents carry it | all of them | Only pages that are blank without script (Luxel Visual): saves the bytes above on Luxel DOM pages, and leaves the complete-but-inert DOM page silent. One condition in `assemblePage`; the conformance test that walks every page splits in two |
| 2 | Where the rule lives | A1: an inline constant style, allowed by hash | A2, in the compiled page stylesheet: no new hash for `slots` variants, but every page's CSS hash changes and Visual pages need A1 anyway (two mechanisms). A3, a constant file: the policy stays that of 0.5.0, at one more render-blocking request per page |
| 3 | JavaScript off | the link is not rendered (`<noscript><style>`, one more hash) | A fixed text "This page needs JavaScript" in English and Spanish: a new text of the framework, more bytes in every document, and a third text to translate. Or nothing: the link appears after 8 s and reloading changes nothing (saves the second hash, 80 B raw of document and 54 B of header, computed from the text) |
| 4 | The delay | 8 s, the constant of amendment 5 | Another figure for a blank page: a second constant to explain and test; shorter flashes the link on slow healthy starts, longer leaves a blank page blank |
| 5 | Document with pending values and no core | one link, to the page's own address | The link to `?whole` instead (the page whole, still without a runtime): one selector the other way. Or both links: no added rule in the style of amendment 4, whose hash would then stay the one of 0.5.0 |
| 6 | F-1, a painted page replaced by the failure text | unchanged | Keep the painted page on `failed`: a core change, so the core file, its hash and its size change; the starter's heaviest page has 1 B spare, so its budget must be raised first |
| 7 | The starter's JavaScript budget | not raised | Raising it is what the alternatives that add script bytes need (questions 6 and 8); this ADR needs none |
| 8 | A retry of the failed module | none | A retry: script bytes in the core or a new module, the budget of question 7, and F-4 (the transport cannot tell a network fault from an integrity refusal) decides what may be retried |
| 9 | One ADR with ADR-076 or two | two; this one first | One ADR for both changes of the same style: one hash change instead of two if both ship together, but ADR-076 is design only today |

## Relation to ADR-073 and ADR-076

- ADR-073 amendment 4 said "a document without pending values has neither the style nor the hash". That stays
  true of **its** style. The sentence "its document is byte for byte that of 0.3.x" is no longer true (guide and
  threat model updated).
- ADR-076 (proposed) changes one rule of the same style of amendment 4. If it is built after this ADR, that
  style's hash changes once more; the two rules do not overlap (this one is keyed on the context's phase, that
  one on the state of the generated button).

## Limits (also in `GAPS.md`)

- The person waits 8 s, and the link cannot say what failed.
- A healthy page that needs more than 8 s to start shows the link until it is mounted.
- While no context has a phase, the link is at the place its holder would have had in the flow, out of the
  flow: under a context taller than the screen it is below the first screen (the lab's Visual page, whose
  context is `min-height: 100vh`), and in a `body` that centres its items it can overlap them.
- An app rule that matches `[aria-live]` after a context, or an `!important` animation rule in a cascade layer,
  can change when the link is seen (the limit of amendment 5).
- **A dynamic surface reads its query string; the link does not carry it.** The link is the surface's address
  in the route table, so a surface produced from `?…` parameters is asked for again without them. Pages of
  views ignore the query string and are not affected. Writing the request's query into the document is what
  the address rule exists to prevent; an empty `href` (the browser's own current address, nothing written by
  the server) would reload with the query and was not built: the design asks for the route address, and the
  structural rule for generated links is "a view or route address".
- The text is English or Spanish only.
- A polite live region gains content after 8 s: what a screen reader then says is NOT TESTED.

## Tests

| Level | File | What |
|---|---|---|
| unit | `packages/gateway/test/start-again.test.ts` | the address rule, the escaped markup, the exact styles |
| conformance | `tests/conformance/start-again.test.mjs` | every page of the lab and of the starter: one link to its route address, in the document's language; the two styles and their hashes; no inline script; a surface; the same document for everyone; the early send |
| security | `tests/security/load-parts-host.test.mjs` | exact `style-src` and `script-src`; hostile query strings and headers reach no link; a pending document carries both links and both styles; the whole document has one link and no `?whole` |
| e2e, Chromium | `tests/e2e/sprint6.spec.mjs` | a healthy page never shows it and its layout is that of its context; core refused by integrity (nothing at 3 s, the link after 8 s, focusable, it reloads); core never arrives; manifest refused (at once, under the text) |
| e2e, Chromium | `tests/e2e/phase0-apps.spec.mjs` | Visual and Visual pure with core, Canvas or bridge aborted; manifest and state aborted; the composite page |
| e2e, three engines | `tests/e2e/load-parts.spec.mjs` | frame by frame, never seen through a load slower than the delay, with and without the reduced-motion reset; a pending document without its core shows one link; without JavaScript |
| a11y | `tests/a11y/a11y.spec.mjs` | per variant: absent from the accessibility tree while hidden; a link by role and name when shown; inside a live region that was in the document |
| unchanged | `tests/e2e/sprint5-slots.spec.mjs` (H-RESUME), the pins of the core file | mount writes nothing but the phase; the core is the same file |

## Not tested, not measured

Screen-reader speech. A physical slow network (the delay is tested with requests held or aborted). The effect of
the added bytes on paint timings: `examples/bench` was not run. Browsers other than the three engines of the
release gate.
