// The slot projector (decision 14, ADR-011): compiled template + slot map + DynamicState → HTML.
// No component engine, no virtual tree, no layout: the template is split once, at start-up, into
// static chunks and holes; per request each hole gets its value by index, escaped for its
// context. Text is written as text; attributes come from closed lists with enumerated or typed
// values; never HTML, never URLs, never an attribute name taken from data.
//
// Sprint 7 (typed slots, ADR-026): a number is written inside the attribute its slot declares
// (fixed text around a finite number); a number-list writes one child per value from fixed markup;
// a select writes its options, the value's selected; a collection writes the compiled <template> of
// its item first (inert: the runtime clones it), then each item from the item's compiled parts.
//
// What no slot shows (the token, the stateVersion, the CSRF token, state properties without a
// slot) goes into a minimal resume block. A text that is in a slot is never repeated there.
//
// Sprint 12 (SEC-MARKUP, ADR-054): what a compiled template may contain is checked structurally, at
// start-up: the template, the item templates and the number-list children are parsed with a
// conformant HTML5 parser and walked against allowlists (@luxel-framework/check/markup), the projector's split
// points are cross-checked against the parsed tree, and the whole page filled once with typed samples
// and once with hostile values must be allowed and keep one shape. The Sprint 11 regular expressions
// are gone.
import { checkProjectionTemplate, inspectMarkup, markupShape, PROBE } from '@luxel-framework/check/markup';
import { type DynamicState, ITEM_KEY, type ItemState, LOAD_STATUS_ZONE, LOAD_ZONE, type ZoneState } from '@luxel-framework/protocol';
import type { CollectionSlot, ItemPart, NumbersSlot, NumberSlot, Slot, SlotMap, StatusSlot } from '@luxel-framework/protocol/ext/projection-slots';

type Hole = { slot: Slot; part: 'attrs' } | { slot: Slot; part: 'content'; fallback: string };

export interface CompiledProjection {
  viewId: string;
  map: SlotMap;
  /** Static chunks and holes, alternating in template order. */
  parts: (string | Hole)[];
}

/** What only the filled page shows (Sprint 7): the options every row select of a collection lists. */
export type Fill = Record<string, { options: { key: string; text: string }[] }>;

// Locates the holes (not a security check): every split point it gives is cross-checked against the
// element the parser built (verifyStructure).
const MARKER = / data-s="(\d+)"/g;

/**
 * ADR-073 decision 8, amendments A2 and 4: what a document with pending zones carries after a view's markup, inside
 * its context element. The hidden button is the generated action zone (the module `late` presses it once: the
 * read that brings the pending values); the empty element is its status zone (a failure of that read is painted
 * there as an alert); the link asks for the page whole and is the control a person is left with when that read
 * was never sent or failed (`PENDING_STYLE` says when it is seen). `whole` is the page's address with the constant
 * mark (the host validates it: nothing of a request is in it); `text` is the framework's own fixed text in the
 * page's language (`loadAgainText`). The three have no slot index, so the runtime binds the two zones by name and
 * reads nothing back.
 */
export const loadAgainMarkup = (whole: string, text: string): string =>
  `<button type="button" hidden data-zone="${LOAD_ZONE}"></button><div data-zone="${LOAD_STATUS_ZONE}"></div><div aria-live="polite"><a href="${escapeAttr(whole)}">${escapeText(text)}</a></div>`;

/**
 * The text of that link: what pressing it does, in the page's language. A fixed text of the framework, chosen as
 * its other own texts are (Spanish for a Spanish page, English otherwise); an app declares nothing for it.
 */
export const loadAgainText = (lang: string): string => (/^es\b/i.test(lang) ? 'Volver a cargar la página' : 'Reload the page');

/**
 * ADR-073 amendment 4: when the link of `loadAgainMarkup` is seen. One constant style in the head of a document
 * with pending zones (its hash goes in `style-src`). The link is not rendered once the module `late` has run (it
 * gives the generated button a `name`), the core has painted that button (it has `aria-busy`: the read was sent)
 * and nothing failed (the status zone is empty). Until then an animation keeps it without a box, invisible and
 * out of the accessibility tree for 8 s, and then ends: a page whose read was never sent shows it. A failure (the
 * status zone holds its alert) shows it at once. The delay is a constant (8 s) and both animation rules are
 * `!important`: the usual reduced-motion reset of an app's stylesheet (`*{animation-duration:.01ms!important}`)
 * would otherwise end the delay at once and show the link on every load. Nothing moves in it.
 */
export const PENDING_STYLE =
  `@keyframes luxel-load{from,to{max-height:0;visibility:hidden}}` +
  `[data-zone=${LOAD_STATUS_ZONE}]+div>a{display:block;overflow:hidden;animation:luxel-load 8s!important}` +
  `[data-zone=${LOAD_ZONE}][name][aria-busy]+div:empty+div>a{display:none}` +
  `[data-zone=${LOAD_STATUS_ZONE}]:not(:empty)+div>a{animation:none!important}` +
  // ADR-078 (0.6.0): while the view's context has no phase (the runtime did not start it), this link yields to the
  // page's own (`startAgainMarkup`): a person is shown one link, not two. Neither `display` nor the animation
  // changes, so the 8 s still count from the document once the context is mounted.
  `[data-luxel-context]:not([data-luxel-phase]) [data-zone=${LOAD_STATUS_ZONE}]+div>a{max-height:0;visibility:hidden}`;

/**
 * ADR-078 (0.6.0): what every document carries after its context elements, as their sibling: a link to the page's
 * own address, for a page whose runtime never starts or whose start fails. A sibling, not a child: the Visual
 * renderer, the dynamic projection and the failure text all replace a context's children. `address` is the
 * page's address in the route table (the host validates it: nothing of a request is in it); `text` is the same
 * fixed text as the link of a load in parts (`loadAgainText`). No script reads or writes it.
 */
export const startAgainMarkup = (address: string, text: string): string => `<div aria-live="polite"><a href="${escapeAttr(address)}">${escapeText(text)}</a></div>`;

/**
 * ADR-078: when the link of `startAgainMarkup` is seen. One constant style in the head of every document (its hash
 * goes in `style-src`), keyed on the one attribute the boot writes on a context, `data-luxel-phase`:
 *   - a context with no phase (the core, or a module its start needs, never ran): the link takes no room, is
 *     invisible and out of the accessibility tree for 8 s, then the animation ends and it is seen. The same
 *     mechanism and constant as `PENDING_STYLE`, `!important` for the same reason;
 *   - a context that failed: seen at once, in the flow, under the failure text;
 *   - every context mounted (or unmounted): not rendered.
 * The element that holds the link is out of the flow (`position: absolute`, no offsets: its place is where it
 * would have been) except under a failure, so it is never one more item of a `body` laid out as a grid or a flex
 * container: a page that starts is laid out as without it. `~[aria-live]` after a context is only this element:
 * the host writes nothing else there, and a view's markup is inside its context.
 */
export const PHASE_STYLE =
  `@keyframes luxel-phase{from,to{max-height:0;visibility:hidden}}` +
  `[data-luxel-context]~[aria-live]{position:absolute}` +
  `[data-luxel-context]~[aria-live]>a{display:none}` +
  `[data-luxel-context]:not([data-luxel-phase])~[aria-live]>a{display:block;overflow:hidden;animation:luxel-phase 8s!important}` +
  `[data-luxel-context][data-luxel-phase=failed]~[aria-live]{position:static}` +
  `[data-luxel-context][data-luxel-phase=failed]~[aria-live]>a{display:block;animation:none!important}`;

/**
 * ADR-078: with JavaScript off no context ever has a phase, and a reload changes nothing: the link is not rendered.
 * The host writes this style inside `<noscript>`, after the two styles above; its hash goes in `style-src` too.
 * `pending`: a document with pending values keeps the link of `loadAgainMarkup` as 0.5.0 showed it without
 * JavaScript (after 8 s, when the refresh was blocked): the last rule of `PENDING_STYLE` is undone.
 */
export const noScriptStyle = (pending: boolean): string =>
  `[data-luxel-context]~[aria-live]{display:none}` +
  (pending ? `[data-luxel-context]:not([data-luxel-phase]) [data-zone=${LOAD_STATUS_ZONE}]+div>a{max-height:none;visibility:visible}` : '');

export const escapeText = (value: string): string => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const escapeAttr = (value: string): string => escapeText(value).replaceAll('"', '&quot;');

/** JSON for a `<script type="application/json">` data block: nothing in it can close the element. */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll(' ', '\\u2028')
    .replaceAll(' ', '\\u2029');
}

/** Slots that write into the tag (an attribute), and slots that also write content (a select). */
const IN_TAG = new Set(['attr', 'number', 'select']);
const CONTENT = new Set(['text', 'status', 'collection', 'numbers', 'select']);

/**
 * Splits a template at its slots. Throws on anything a compiled template never contains.
 * `options.routes` (Sprint 12.3, C5): the route table's paths a link of the template may name.
 */
export function compileProjection(template: string, map: SlotMap, options: { routes?: ReadonlySet<string> } = {}): CompiledProjection {
  const parts: (string | Hole)[] = [];
  const splits: Split[] = [];
  const seen = new Set<number>();
  let cursor = 0;
  for (const match of template.matchAll(MARKER)) {
    const index = Number(match[1]);
    const slot = map.slots[index];
    if (!slot || seen.has(index)) throw new Error(`template ${map.viewId}: marker data-s="${index}" is ${slot ? 'repeated' : 'not in the slot map'}`);
    seen.add(index);
    const tagEnd = template.indexOf('>', match.index);
    if (tagEnd < 0) throw new Error(`template ${map.viewId}: unterminated tag at slot ${index}`);
    if (IN_TAG.has(slot.kind)) {
      parts.push(template.slice(cursor, tagEnd), { slot, part: 'attrs' });
      cursor = tagEnd;
    }
    if (!CONTENT.has(slot.kind)) {
      splits.push({ index, marker: match.index, tagEnd });
      continue;
    }
    // Content slots hold text only (or nothing): the fallback runs up to the closing tag.
    const close = template.indexOf('<', tagEnd + 1);
    if (close < 0) throw new Error(`template ${map.viewId}: unterminated element at slot ${index}`);
    parts.push(template.slice(cursor, tagEnd + 1), { slot, part: 'content', fallback: template.slice(tagEnd + 1, close) });
    cursor = close;
    splits.push({ index, marker: match.index, tagEnd, close });
  }
  parts.push(template.slice(cursor));
  if (seen.size !== map.slots.length) throw new Error(`template ${map.viewId}: ${map.slots.length - seen.size} slot(s) of the map have no marker`);
  const projection = { viewId: map.viewId, map, parts };
  verifyStructure(projection, template, splits, options.routes);
  return projection;
}

/** Where the projector splits the template at one slot (offsets in the template). */
interface Split {
  index: number;
  /** The marker's match (the space before data-s). */
  marker: number;
  /** The start tag's ">". */
  tagEnd: number;
  /** A content slot: where its fallback ends. */
  close?: number;
}

/**
 * Sprint 12 (SEC-MARKUP, ADR-054): the structural check of a compiled projection, at start-up.
 *   1. The template, its item templates (in their list element) and its number-list children (in
 *      their <g>) pass the allowlists and the literal-tree rule (@luxel-framework/check/markup).
 *   2. Every split point of the projector is the parser's: the marker is the data-s attribute of the
 *      element the parser built, an attribute hole is at that start tag's ">", a content hole runs to
 *      that element's own end tag.
 *   3. The whole page, filled with typed samples, is allowed and literal; filled with a hostile value
 *      in every text, input value and option label, it keeps the same shape (elements, attribute
 *      names, texts).
 */
function verifyStructure(projection: CompiledProjection, template: string, splits: Split[], routes?: ReadonlySet<string>): void {
  const { map } = projection;
  const checked = checkProjectionTemplate(template, map, routes ? { routes } : {});
  if (checked.problem) throw new Error(`template ${map.viewId}: ${checked.problem}`);
  for (const split of splits) {
    const parsed = checked.slots[split.index];
    if (!parsed || parsed.markerOffset !== split.marker + 1 || parsed.tagEnd !== split.tagEnd || (split.close !== undefined && parsed.contentEnd !== split.close)) {
      throw new Error(`template ${map.viewId}: forbidden markup: slot ${split.index}: the projector's split point is not the parsed element's`);
    }
  }
  // ADR-073: the sample is the filled page of a document with pending zones too (the three generated elements;
  // the link's text is the app's message, so the hostile fill puts the probe there as well).
  const generated = loadAgainMarkup('/?whole', 'x');
  const sample = inspectMarkup(`${fillBody(projection, sampleZones(map, null), sampleFill(map, null))}${generated}`, { filled: true, values: false });
  if (sample.problem) throw new Error(`template ${map.viewId}: forbidden markup: the filled page: ${sample.problem}`);
  const hostile = inspectMarkup(`${fillBody(projection, sampleZones(map, PROBE), sampleFill(map, PROBE))}${loadAgainMarkup('/?whole', PROBE)}`, { filled: true, values: false });
  if (hostile.problem || markupShape(hostile.fragment) !== markupShape(sample.fragment)) {
    throw new Error(`template ${map.viewId}: forbidden markup: hostile data changes the filled page's tree${hostile.problem ? ` (${hostile.problem})` : ''}`);
  }
}

/** One more than the highest index of each item hole kind (options read an input value), and the inputs that are selects. */
function holeCounts(slot: CollectionSlot): Record<'text' | 'value' | 'number' | 'enum', number> & { selects: Set<number> } {
  const counts = { text: 0, value: 0, number: 0, enum: 0 };
  const selects = new Set<number>();
  for (const part of slot.item.parts as ItemPart[]) {
    if (typeof part === 'string' || !('i' in part) || !Number.isInteger(part.i) || part.i < 0) continue;
    const kind = part.h === 'options' ? 'value' : part.h;
    if (part.h === 'options') selects.add(part.i);
    if (kind in counts) counts[kind as keyof typeof counts] = Math.max(counts[kind as keyof typeof counts], part.i + 1);
  }
  return { ...counts, selects };
}

/** A state that fills every slot: typed samples (`text` null), or `text` in every text, value and label. */
function sampleZones(map: SlotMap, text: string | null): Record<string, ZoneState> {
  const t = text ?? 'x';
  const zones: Record<string, ZoneState> = {};
  for (const slot of map.slots) {
    zones[slot.zone] ??= {};
    const zone = zones[slot.zone] as ZoneState;
    switch (slot.kind) {
      case 'text':
        zone.text = t;
        break;
      case 'attr':
        zone.disabled = true;
        if (slot.value) zone.value = t;
        break;
      case 'status':
        zone.status = 'error';
        zone.text = t;
        break;
      case 'number':
        zone.number = 1;
        break;
      case 'numbers':
        zone.number = (Array.isArray(slot.children) ? slot.children : []).map(() => 1);
        break;
      case 'select':
        zone.disabled = true;
        zone.items = [{ key: 'k', text: t }];
        zone.value = 'k';
        break;
      case 'collection': {
        const n = holeCounts(slot);
        const many = <T>(count: number, value: T): T[] => Array.from({ length: count }, () => value);
        // A select's value is the key of its sample option (selected in both fills).
        const values = Array.from({ length: n.value }, (_, i) => (text === null || n.selects.has(i) ? 'k' : t));
        zone.items = [{ key: 'k', text: many(n.text, t), values, numbers: many(n.number, 1), enums: many(n.enum, 0), disabled: true }];
        break;
      }
    }
  }
  return zones;
}

/** The fill data of the samples: one option for the row selects of every collection. */
function sampleFill(map: SlotMap, text: string | null): Fill {
  const fill: Fill = {};
  for (const slot of map.slots) if (slot.kind === 'collection') fill[slot.zone] = { options: [{ key: 'k', text: text ?? 'x' }] };
  return fill;
}

function statusMessage(slot: StatusSlot, zone: ZoneState): string {
  const { status, text } = zone;
  if ((status !== 'error' && status !== 'success') || !text) return '';
  const cls = slot.message[status];
  return `<p${cls ? ` class="${escapeAttr(cls)}"` : ''}${status === 'error' ? ' role="alert"' : ''}>${escapeText(text)}</p>`;
}

/** A finite number as it goes into markup (it was range-checked by the server's contract). */
function finite(value: unknown, where: string): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${where}: not a finite number`);
  return String(value);
}

function key(value: string, where: string, code: 'LUXEL-E070' | 'LUXEL-E071'): string {
  // Keys are grammar-checked by the protocol; checked again here, where they become markup.
  // A string, first: RegExp.test turns undefined into "undefined" and 12 into "12" (Sprint 11).
  if (typeof value !== 'string' || !ITEM_KEY.test(value)) throw Object.assign(new Error(`${where}: invalid item key`), { code });
  return value;
}

const options = (list: { key: string; text: string }[], chosen: string | undefined, where: string) =>
  list.map((o) => `<option value="${key(o.key, where, 'LUXEL-E070')}"${o.key === chosen ? ' selected' : ''}>${escapeText(o.text)}</option>`).join('');

/** One item from the compiled parts; `item` null writes the inert template (empty holes). */
function item(slot: CollectionSlot, state: ItemState | null, fill: Fill | undefined): string {
  const where = `collection ${slot.zone}`;
  const texts = typeof state?.text === 'string' ? [state.text] : state?.text;
  let out = '';
  for (const part of slot.item.parts as ItemPart[]) {
    if (typeof part === 'string') {
      out += part;
      continue;
    }
    switch (part.h) {
      case 'key':
        out += state ? key(state.key, where, 'LUXEL-E071') : '';
        break;
      case 'text':
        out += escapeText(texts?.[part.i] ?? '');
        break;
      case 'value':
        out += escapeAttr(state?.values?.[part.i] ?? '');
        break;
      case 'options':
        out += options(fill?.[slot.zone]?.options ?? [], state?.values?.[part.i], where);
        break;
      case 'number':
        out += state?.numbers?.[part.i] === undefined ? '0' : finite(state.numbers[part.i], where);
        break;
      case 'enum': {
        const value = part.values[state?.enums?.[part.i] ?? 0];
        if (value === undefined) throw new Error(`${where}: enumerated value out of range`);
        out += escapeAttr(value);
        break;
      }
      case 'disabled':
        out += state?.disabled === true ? ' disabled' : '';
        break;
    }
  }
  return out;
}

function items(slot: CollectionSlot, zone: ZoneState, fill: Fill | undefined): string {
  const list = zone.items ?? [];
  if (list.length > slot.maxItems) throw new Error(`collection ${slot.zone}: ${list.length} items, the slot map allows ${slot.maxItems}`);
  return `<template>${item(slot, null, fill)}</template>${list.map((i) => item(slot, i, fill)).join('')}`;
}

function numberAttr(slot: NumberSlot, zone: ZoneState): string {
  if (zone.number === undefined) return '';
  return ` ${slot.attr}="${slot.pre ?? ''}${finite(zone.number, `number ${slot.zone}`)}${slot.post ?? ''}"`;
}

function numberList(slot: NumbersSlot, zone: ZoneState): string {
  const values = Array.isArray(zone.number) ? zone.number : [];
  return slot.children.map(([open, close], i) => `${open}${values[i] === undefined ? '0' : finite(values[i], `numbers ${slot.zone}`)}${close}`).join('');
}

/** The properties of a zone's state that its slots show; the rest goes to the resume block. */
function covered(slot: Slot, zone: ZoneState): string[] {
  switch (slot.kind) {
    case 'text':
      return ['text'];
    case 'attr':
      return slot.value ? ['disabled', 'value'] : ['disabled'];
    case 'status':
      return (zone.status === 'error' || zone.status === 'success') && zone.text ? ['status', 'text'] : [];
    case 'collection':
      return ['items'];
    case 'number':
    case 'numbers':
      return ['number'];
    case 'select':
      return ['disabled', 'items', 'value'];
  }
}

/** Item properties no item slot shows (a `disabled` on items without buttons), kept by key. */
function itemLeftovers(slot: CollectionSlot, zone: ZoneState): { key: string; disabled: boolean }[] {
  if (slot.item.parts.some((p) => typeof p !== 'string' && p.h === 'disabled')) return [];
  return (zone.items ?? []).filter((i) => i.disabled !== undefined).map((i) => ({ key: i.key, disabled: i.disabled as boolean }));
}

export interface ResumeBlock {
  /** stateVersion */
  v: number;
  /** viewToken */
  t: string;
  /** CSRF token */
  c: string;
  /** Per zone, the state properties no slot shows. */
  z?: Record<string, Record<string, unknown>>;
}

/** Fills one view. Returns the view's HTML followed by its resume block. */
export function fillProjection(projection: CompiledProjection, state: DynamicState, csrfToken: string, resumeId: string, fill?: Fill): string {
  const html = fillBody(projection, state.zones, fill);
  const shown = new Map<string, Set<string>>();
  for (const slot of projection.map.slots) {
    const set = shown.get(slot.zone) ?? new Set<string>();
    for (const property of covered(slot, state.zones[slot.zone] ?? {})) set.add(property);
    shown.set(slot.zone, set);
  }
  const leftovers: Record<string, Record<string, unknown>> = {};
  for (const [zoneId, zone] of Object.entries(state.zones)) {
    const rest: Record<string, unknown> = {};
    for (const [property, value] of Object.entries(zone)) if (!shown.get(zoneId)?.has(property)) rest[property] = value;
    const slot = projection.map.slots.find((s): s is CollectionSlot => s.zone === zoneId && s.kind === 'collection');
    const extra = slot ? itemLeftovers(slot, zone) : [];
    if (extra.length) rest['items'] = extra;
    if (Object.keys(rest).length) leftovers[zoneId] = rest;
  }
  const block: ResumeBlock = { v: state.stateVersion, t: state.viewToken, c: csrfToken, ...(Object.keys(leftovers).length ? { z: leftovers } : {}) };
  return `${html}<script type="application/json" id="${escapeAttr(resumeId)}">${scriptJson(block)}</script>`;
}

/** The view's HTML for the zones' state: fillProjection without the resume block. */
function fillBody(projection: CompiledProjection, zones: DynamicState['zones'], fill: Fill | undefined): string {
  let html = '';
  for (const part of projection.parts) {
    if (typeof part === 'string') {
      html += part;
      continue;
    }
    const { slot } = part;
    const zone = zones[slot.zone] ?? {};
    if (part.part === 'attrs') {
      if (slot.kind === 'number') html += numberAttr(slot, zone);
      else {
        if (zone.disabled === true) html += ' disabled';
        // Sprint 11 (the pilot application gap): an input's current value, escaped as an attribute.
        if (slot.kind === 'attr' && slot.value && typeof zone.value === 'string' && zone.value !== '') html += ` value="${escapeAttr(zone.value)}"`;
      }
      continue;
    }
    if (slot.kind === 'text') html += zone.text !== undefined ? escapeText(zone.text) : part.fallback;
    else if (slot.kind === 'status') html += statusMessage(slot, zone);
    else if (slot.kind === 'collection') html += items(slot, zone, fill);
    else if (slot.kind === 'numbers') html += numberList(slot, zone);
    else if (slot.kind === 'select') html += options((zone.items ?? []).map((o) => ({ key: o.key, text: typeof o.text === 'string' ? o.text : '' })), zone.value, `select ${slot.zone}`);
  }
  return html;
}
