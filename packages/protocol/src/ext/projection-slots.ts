// Extension projection.slots@1 (VSA-0004, protocol 0.5): compiled slot projection.
//
// A view compiled for slot projection ships two public, hashed, user-data-free files:
//   - an HTML template with the view's structure and fixed texts already written, where each
//     hole with data is an element marked `data-s="<index>"`;
//   - a slot map: for each index, the zone, the kind of slot, the state path it shows and its
//     escaping rule; plus the item template of each collection.
// Per request the server fills the slots with escaped text; the runtime resumes the page by
// slot index. The manifest only references both files (this extension); the core sees an
// opaque payload (decision 6).
import type { ExtensionGrammar } from '../extension.js';
import { ID, LIMITS, NUMBER_AFFIX, NUMBER_ATTRS } from '../grammar.js';
import type { NumberAttr, StaticManifest } from '../messages.js';
import { array, type Check, fail, integer, isRecord, literal, object, oneOf, opt, pattern, type Result, req, run, url } from '../schema.js';

export const PROJECTION_SLOTS_KEY = 'projection.slots@1';

export interface ProjectionSlots {
  /** Same-origin path of the HTML template (`.html`). */
  template: string;
  /** Same-origin path of the slot map (`.json`). */
  map: string;
}

/** Class tokens, as in render.dom@1. */
export type ClassList = string;

/** A zone's text (bound text, money text): written as text, escaped for HTML text. */
export interface TextSlot {
  slot: number;
  zone: string;
  kind: 'text';
  /** `<zoneId>.text`: where the value lives in DynamicState.zones. */
  path: string;
  escape: 'text';
}

/** A boolean attribute from the closed list (v0.x: `disabled`): present when the value is true. */
export interface AttrSlot {
  slot: number;
  zone: string;
  kind: 'attr';
  attr: 'disabled';
  path: string;
  escape: 'boolean';
  /**
   * Sprint 11 (the pilot application gap): an input's slot also writes the zone's `value` as the value attribute,
   * escaped as an attribute, so an edit form shows its current values at first paint. Never on a
   * password input (the compiler does not set it there).
   */
  value?: true;
}

/**
 * A status zone: empty, or one message element whose class is enumerated per status. An error
 * message also carries role="alert". The text is escaped for HTML text.
 */
export interface StatusSlot {
  slot: number;
  zone: string;
  kind: 'status';
  path: string;
  escape: 'text';
  message: { el: 'p'; error?: ClassList; success?: ClassList };
}

/**
 * One piece of a compiled item template (Sprint 7): static markup written by the compiler, or a
 * typed hole the projector fills, escaped for its context:
 *   key       the item key, in data-key (grammar-checked again where it becomes markup);
 *   text      text slot i, as HTML text;
 *   value     input slot i, as the value attribute (escaped as an attribute);
 *   options   the options of a row select (from the page's fill data), the one equal to input
 *             slot i selected;
 *   number    number slot i, a finite number inside its attribute (fixed text around it);
 *   enum      enumerated slot i: one of `values` (class lists), written whole;
 *   disabled  " disabled" on a row's buttons when the item is disabled.
 * Free attributes do not exist: a hole never writes an attribute name, a URL or markup.
 */
export type ItemPart =
  | string
  | { h: 'key' }
  | { h: 'text'; i: number }
  | { h: 'value'; i: number }
  | { h: 'options'; i: number }
  | { h: 'number'; i: number }
  | { h: 'enum'; i: number; values: string[] }
  | { h: 'disabled' };

/** How one item is written (Sprint 7): the compiled item template, as static parts and holes. */
export interface ItemTemplate {
  parts: ItemPart[];
}

/**
 * A collection zone: a compiled <template> of its item (inert, for the runtime to clone), then its
 * items, in order, each written with the item template.
 */
export interface CollectionSlot {
  slot: number;
  zone: string;
  kind: 'collection';
  path: string;
  /** Declared upper bound; the projector refuses a state with more items. */
  maxItems: number;
  item: ItemTemplate;
}

/**
 * A number (Sprint 7): the attribute `attr` of the slot's element, written as pre + the number +
 * post. The template does not carry the attribute: the projector adds it. A number-list writes one
 * child element per value, each from its fixed `children` markup around its value.
 */
export interface NumberSlot {
  slot: number;
  zone: string;
  kind: 'number';
  path: string;
  attr: NumberAttr;
  pre?: string;
  post?: string;
}
export interface NumbersSlot {
  slot: number;
  zone: string;
  kind: 'numbers';
  path: string;
  /** For value i: children[i][0] + the number + children[i][1]. */
  children: [string, string][];
}

/** A select (Sprint 7): " disabled" in its tag when disabled, then its options, the value's selected. */
export interface SelectSlot {
  slot: number;
  zone: string;
  kind: 'select';
  path: string;
}

export type Slot = TextSlot | AttrSlot | StatusSlot | CollectionSlot | NumberSlot | NumbersSlot | SelectSlot;

export interface SlotMap {
  type: 'SlotMap';
  viewId: string;
  /** Slot `i` is at index `i`: indices are dense, stable and in document order. */
  slots: Slot[];
}

const CLASS_LIST = /^[a-z][a-z0-9_-]{0,47}( [a-z][a-z0-9_-]{0,47}){0,7}$/;
const classList = pattern(CLASS_LIST, 'class tokens ([a-z][a-z0-9_-]*, at most 8, space-separated)');
const zoneId = pattern(ID, 'a zone id');

const samePath =
  (ext: string): Check =>
  (value, path, errors) => {
    url(value, path, errors);
    if (typeof value === 'string' && (!value.startsWith('/') || !value.endsWith(ext))) fail(errors, path, `same-origin ${ext} path`);
  };

const payload = object({ template: req(samePath('.html')), map: req(samePath('.json')) });

export const projectionSlots: ExtensionGrammar<ProjectionSlots> = {
  key: PROJECTION_SLOTS_KEY,
  validate: (value) => run<ProjectionSlots>(payload, value),
};

const base = { slot: req(integer(0, LIMITS.maxZones * 4)), zone: req(zoneId), path: req(pattern(/^[a-z][a-z0-9-]{0,62}\.(text|disabled|status|items|number|value)$/, 'a state path')) };

// Static markup of compiled templates (item parts, number-list children): here, only its type and
// size. What it may contain is checked structurally (Sprint 12, SEC-MARKUP, ADR-054) by
// @luxel-framework/check/markup, with an HTML5 parser, wherever a slot map is trusted: luxel build, luxel check
// and luxel-host at start-up (compileProjection). The parser is not a dependency of this package: the
// runtime depends on this package, and the parser never reaches the runtime. The Sprint 11
// forbidden-markup patterns were removed.
const markup: Check = (value, path, errors) => {
  if (typeof value !== 'string' || value.length > 4096) fail(errors, path, 'static markup (at most 4096 characters)');
};
const index = req(integer(0, LIMITS.maxRowSlots - 1));
const itemPart: Check = (value, path, errors) => {
  if (typeof value === 'string') return markup(value, path, errors);
  const h = isRecord(value) ? value['h'] : undefined;
  if (h === 'key' || h === 'disabled') object({ h: req(literal(h)) })(value, path, errors);
  else if (h === 'text' || h === 'value' || h === 'options' || h === 'number') object({ h: req(literal(h)), i: index })(value, path, errors);
  else object({ h: req(literal('enum')), i: index, values: req(array(classList, { min: 1, max: LIMITS.maxEnumValues })) })(value, path, errors);
};
const itemTemplate = object({ parts: req(array(itemPart, { min: 1, max: 128 })) }, (item, path, errors) => {
  const holes = (item['parts'] as unknown[]).filter((p) => typeof p !== 'string') as { h: string }[];
  if (holes.filter((h) => h.h === 'key').length !== 1) fail(errors, `${path}.parts`, 'exactly one key hole');
});
const affix = opt(pattern(NUMBER_AFFIX, 'digits, spaces, dots or minus signs'));

const slot: Check = (value, path, errors) => {
  const kind = isRecord(value) ? value['kind'] : undefined;
  if (kind === 'text') object({ ...base, kind: req(literal('text')), escape: req(literal('text')) })(value, path, errors);
  else if (kind === 'attr')
    object({
      ...base,
      kind: req(literal('attr')),
      attr: req(literal('disabled')),
      escape: req(literal('boolean')),
      value: opt((v, p, e) => {
        if (v !== true) fail(e, p, 'must be true');
      }),
    })(value, path, errors);
  else if (kind === 'status')
    object({
      ...base,
      kind: req(literal('status')),
      escape: req(literal('text')),
      message: req(object({ el: req(literal('p')), error: opt(classList), success: opt(classList) })),
    })(value, path, errors);
  else if (kind === 'number') object({ ...base, kind: req(literal('number')), attr: req(oneOf(NUMBER_ATTRS)), pre: affix, post: affix })(value, path, errors);
  else if (kind === 'numbers') object({ ...base, kind: req(literal('numbers')), children: req(array(array(markup, { min: 2, max: 2 }), { min: 1, max: LIMITS.maxItems })) })(value, path, errors);
  else if (kind === 'select') object({ ...base, kind: req(literal('select')) })(value, path, errors);
  else object({ ...base, kind: req(literal('collection')), maxItems: req(integer(1, LIMITS.maxItems)), item: req(itemTemplate) })(value, path, errors);
};

const PROPERTY: Record<string, string> = { text: 'text', attr: 'disabled', status: 'status', collection: 'items', number: 'number', numbers: 'number', select: 'value' };
const KINDS: Record<string, readonly string[]> = {
  text: ['text', 'money'],
  attr: ['input', 'action'],
  status: ['status'],
  collection: ['collection'],
  number: ['number'],
  numbers: ['number'],
  select: ['input'],
};

const slotMap = (manifest: StaticManifest): Check =>
  object(
    { type: req(literal('SlotMap')), viewId: req(zoneId), slots: req(array(slot, { max: LIMITS.maxZones * 4 })) },
    (map, path, errors) => {
      if (map['viewId'] !== manifest.viewId) fail(errors, `${path}.viewId`, '≠ manifest');
      // 0.6: slot i is address i of the wire (manifest.addresses).
      const zones = (map['slots'] as Slot[]).map((s) => s.zone);
      if (manifest.addresses && (manifest.addresses.length !== zones.length || zones.some((z, i) => manifest.addresses?.[i] !== z))) fail(errors, `${path}.slots`, '≠ manifest.addresses');
      const kindOf = new Map(manifest.zones.map((z) => [z.zoneId, z]));
      (map['slots'] as Slot[]).forEach((s, index) => {
        const at = `${path}.slots[${index}]`;
        if (s.slot !== index) fail(errors, `${at}.slot`, 'not dense (slot i at index i)');
        const zone = kindOf.get(s.zone);
        if (!zone) {
          fail(errors, `${at}.zone`, 'unknown zone');
          return;
        }
        if (!KINDS[s.kind]?.includes(zone.kind)) fail(errors, `${at}.kind`, `wrong kind for ${zone.kind}`);
        if (s.path !== `${s.zone}.${PROPERTY[s.kind]}`) fail(errors, `${at}.path`, `must be "${s.zone}.${PROPERTY[s.kind]}"`);
        if (s.kind === 'collection' && s.maxItems !== zone.collection?.maxItems) fail(errors, `${at}.maxItems`, '≠ maxItems');
        if (s.kind === 'number' && (zone.number?.list !== undefined || s.attr !== zone.number?.attr)) fail(errors, `${at}`, '≠ the zone\'s number');
        if (s.kind === 'numbers' && s.children.length !== zone.number?.list) fail(errors, `${at}.children`, '≠ the zone\'s list length');
        if (s.kind === 'select' && zone.input?.inputType !== 'select') fail(errors, `${at}.kind`, 'not a select input');
      });
      const seen = new Set<string>();
      for (const s of map['slots'] as Slot[]) {
        const id = `${s.zone}#${s.kind}`;
        if (seen.has(id)) fail(errors, path, `two ${s.kind} slots: ${s.zone}`);
        seen.add(id);
      }
    },
  );

/**
 * Validates a slot map against the (core-valid) manifest it belongs to: its grammar. The content of its
 * static markup is checked by @luxel-framework/check/markup (checkSlotMapMarkup, checkProjectionTemplate).
 */
export function validateSlotMap(value: unknown, manifest: StaticManifest): Result<SlotMap> {
  return run<SlotMap>(slotMap(manifest), value);
}
