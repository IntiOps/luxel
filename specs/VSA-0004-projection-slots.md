# VSA-0004 — Extension `projection.slots@1` and the slot map (DRAFT)

- Status: **draft**, protocol version `0.6.0` (§5). Extension key `projection.slots@1`, for the
  capability `projection.slots` (major 1).
- Core rules: VSA-0001 §5.1. This document defines the extension payload and the slot map
  document it references. Decision: CLAUDE.md decision 14, ADR-011.
- Reference implementation:
  - `packages/protocol/src/ext/projection-slots.ts` (grammars);
  - `packages/compiler` (writer);
  - `packages/gateway/src/projector.ts` (filler);
  - `packages/runtime/src/renderers/dom.ts` (resumer: it finds the slots by `data-s` index and
    takes each slot's meaning from its `data-zone` and the manifest, so the browser never fetches
    the slot map).
- Fixtures: `specs/fixtures/extensions/projection.slots@1/` (2 valid, 5 invalid) and
  `specs/fixtures/slot-maps/` (3 valid, 11 invalid).

## 1. Payload

`{ template, map }`. Both are same-origin paths: `template` to an `.html` file, `map` to a
`.json` file. They are public files served under their content hash and carry no user data. No
other field is allowed.

## 2. Template

The template is HTML text: the view's structure with its fixed texts already written. Each hole
with data is one element carrying `data-s="<index>"`.

- **What it never contains:** `<script>`, `<style>`, `<link>`, `<meta>`, `<base>`, `<iframe>`,
  `<object>`, `<embed>`, an event-handler attribute, or a `javascript:` URL. A filler MUST refuse
  a template that does (it is refused at start-up, not per request).
- **How slots are written:**
  - `data-s` is followed only by fixed attributes, then `>`;
  - a content slot's element holds only text (its fallback) or nothing;
  - every index of the slot map appears exactly once in the template, and no other index does.
- **Item templates** of collections are not in the HTML: they are in the slot map (§3.3).

## 3. Slot map

`{ type: "SlotMap", viewId, slots }`. `viewId` equals the manifest's. Slot `i` is at
`slots[i]`, so indices are dense, start at 0, are stable for a given build and follow document
order. (0.6) The zones of the slots, in slot order, MUST equal the manifest's `addresses`: the
wire's index addressing (VSA-0001 §5.3) and the slots are one numbering. Every slot names a `zone` of the manifest and a `path`, `<zoneId>.<property>`, where the
value lives in `DynamicState.zones`. A zone has at most one slot of each kind.

| `kind` | Zone kinds | `path` | `escape` | Written as |
|---|---|---|---|---|
| `text` | `text`, `money` | `<zone>.text` | `text` | The element's content: the value escaped for HTML text (`&`, `<`, `>`), or the template's fallback when the state has no text |
| `attr` | `input`, `action` | `<zone>.disabled` | `boolean` | Attribute `disabled` present when the value is `true`, and only then |
| `status` | `status` | `<zone>.status` | `text` | Nothing, or one `<p>` with the class listed in `message.error` / `message.success` for that status (`role="alert"` for errors) holding the escaped text. Written only for `error` or `success` with a text |
| `collection` | `collection` | `<zone>.items` | — | Every item, in order, with the item template (§3.3). More items than `maxItems` (equal to the collection's `maxItems`) MUST be refused |

### 3.1 The closed attribute list (v0.x)

The only attributes written from state are:

- `disabled` (boolean);
- `data-key` (an item key; the protocol already restricts it to `[a-z0-9][a-z0-9_-]{0,31}`, and
  the filler checks it again);
- the class of a status message (one of two strings from the slot map).

Never HTML, never a URL, never a free-form attribute value.

### 3.2 The resume block

A filled view is followed by
`<script type="application/json" id="luxel-resume…">…</script>`. The first context of the page
uses the id `luxel-resume`, and the n-th, from 0, uses `luxel-resume-n`. The JSON holds:

```text
{ v: stateVersion, t: viewToken, c: csrfToken, z?: { zoneId: { property: value } } }
```

- `z` holds only the state properties no slot shows (for example `amountCents`, the `status` of
  an action, a `disabled` on text items). A text that is in a slot MUST NOT be repeated here.
- `<`, `>`, `&`, U+2028 and U+2029 are written as `\u` escapes, so nothing in the block can end
  the element or start a comment.
- A runtime rebuilds the DynamicState from the slots plus `z`, and MUST validate it as a
  DynamicState before using it.
- (0.6) Text values in a slot are always composed text: templates (`texts`) are composed by the
  filler, never written as `[index, args]` into the page.

### 3.3 Item template

`{ el: "button" | "p", attrs, slots }`:

- **`el`:** `button` for action items, `p` for text items.
- **`attrs`:** closed list, static values only: `class` (class tokens), `type: "button"`
  (buttons only, required for them) and `data-zone` (the collection).
- **`slots`:** one to three item slots, each kind at most once, `key` required:
  - `{kind: "key", attr: "data-key", path: "key", escape: "item-key"}`;
  - `{kind: "text", path: "text", escape: "text"}`;
  - `{kind: "attr", attr: "disabled", path: "disabled", escape: "boolean"}`.

## 4. Pages and caching

- A filled page carries user data and tokens: it MUST be `Cache-Control: no-store` with
  `Vary: Cookie`, and it carries no `ETag` or `Last-Modified`.
- Templates, slot maps and manifests are the same bytes for every user and MAY be cached
  publicly (`immutable` under their hash).

## 5. Changes in 0.6

- The wire addresses a compiled view's zones by slot index and sends messages as templates
  (VSA-0001 §5.3). The slot map stays a server document: the browser takes each slot's zone from
  `data-zone` and the manifest's `addresses`, and never fetches the map.
- The slot map MUST agree with `manifest.addresses` (§3); `projection-slots.ts` checks it.
- A page the server did not fill (a dynamic surface, or the Canvas → DOM fallback) has no slot
  map and no `addresses`; the client projects it from the manifest's `render.dom@1` layout with
  the optional `dynamic` runtime module (decision 15, ADR-017).

## 6. Changes in 0.7 (Sprint 7, ADR-026)

- **Slot kinds.** `number` (the slot's element gets `attr="pre + number + post"`; `attr` from the
  closed list of SVG geometry attributes; the template does not carry the attribute), `numbers`
  (a number-list: `children[i] = [open, close]`, one child per value, exactly the declared length)
  and `select` (`" disabled"` in the tag when disabled, then the options, the value's selected).
- **Item templates.** A collection slot's `item` is `{ parts }`: static markup and typed holes
  (`key`, `text i`, `value i`, `options i`, `number i`, `enum i` with its values, `disabled`).
  Static markup never contains a script, a handler, `src`, `srcdoc`, `href` or `style`; exactly one
  key hole. The projector writes `<template>` with the item's holes empty (inert: the runtime
  clones it), then each item. Slot elements are marked `data-f="<kind><index>"` (an element may
  carry several, separated by spaces); row buttons `data-a="<action index>"`.
- **Forbidden.** No slot ever writes `id`, `name`, `style`, `srcdoc`, an event handler, `href`, `src`
  or any free attribute (`LUXEL-E043` at build time).
- **Fill data.** A page may need data no answer updates (the options every row select lists): the
  load returns it apart from the DynamicState, and it is written only into the filled page.

## 7. How implementations check static markup (Sprint 12, ADR-054)

Not a change of the format. "Static markup never contains a script, a handler, `src`, `srcdoc`, `href`
or `style`" (§6) is enforced structurally by implementations that trust a template and its slot map
(the reference ones: `luxel build`, `luxel check` and luxel-host at start-up, in `@luxel-framework/check`): the
markup is parsed with a conformant HTML5 parser and the tree is checked against allowlists of
elements, attributes and attribute values (what the compiler writes), it must be literal (no parse
error, nothing implied, ignored, moved or left open by the parser), its character references must be
unambiguous (numeric, or `&amp;` `&lt;` `&gt;` `&quot;` `&apos;` `&nbsp;`, with their `;`), and each hole
must sit where its escaping protects it (filled with escaped hostile data, the tree keeps its shape).
A validator that has no HTML parser (the runtime, a grammar-only check) validates only the type and
size of the static markup.
