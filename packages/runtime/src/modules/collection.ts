// Runtime module "collection" (decision 15): the DOM side of the zone.collection capability. The
// core loads it only for a view whose manifest has a collection zone; a view without collections
// (Scenario A) never downloads it.
//
// Sprint 7 (VSA 0.7): every item is written from the collection's compiled item template, which
// the server sends inside the list as an inert <template> element (parsed by the browser with the
// page, never by this module: no HTML sink). A new item is a clone of it. Its slots are marked
// data-f="<kind><index>": t text (textContent), v the value of an input (the person's: written
// only when the server sends a new one), n a number written into the attribute the manifest
// declares (fixed text + the number: the browser's SVG engine scales, nothing is computed here),
// e one of the declared values of an enumerated attribute. Row buttons carry data-a (which of the
// row's actions). Items are kept in the server's order, updated in place, removed when dropped.
import type { ItemState, NumberSlotDecl } from '@luxel-framework/protocol';
import type { EffectiveZone } from '../core/types.js';

/** The last value written by the server into each input slot (typing is never reset). */
const written = new WeakMap<Element, string>();

/** The slot elements of an item: the item itself when it is one, then its marked descendants. */
const slots = (item: Element): HTMLElement[] => [item, ...item.querySelectorAll('[data-f]')].filter((e) => (e as HTMLElement).dataset['f']) as HTMLElement[];
const each = (list: HTMLElement): HTMLElement[] => [...list.children].filter((c) => (c as HTMLElement).dataset['key'] !== undefined) as HTMLElement[];

/** Reads the items of a filled collection slot; fills `items` (key → element). */
export function read(list: HTMLElement, items: Map<string, HTMLElement>): ItemState[] {
  return each(list).map((item) => {
    const key = item.dataset['key'] as string;
    items.set(key, item);
    const texts = slots(item).filter((e) => /(^| )t/.test(e.dataset['f'] as string));
    return {
      key,
      // A plain item is its own one text slot; a row has one per text slot (possibly none).
      text: item.dataset['f'] === 't0' ? (item.textContent ?? '') : texts.map((e) => e.textContent ?? ''),
      ...(item instanceof HTMLButtonElement ? { disabled: item.disabled } : {}),
    };
  });
}

const affixed = (d: NumberSlotDecl, n: number) => `${d.pre ?? ''}${n}${d.post ?? ''}`;

function write(node: HTMLElement, item: ItemState, zone: EffectiveZone): void {
  const row = zone.decl.collection?.row;
  const texts = typeof item.text === 'string' ? [item.text] : item.text;
  // An element may carry several slots ("e0 t3": a badge's class and its text).
  for (const el of slots(node))
    for (const f of (el.dataset['f'] as string).split(' ')) {
    const i = f.slice(1) as unknown as number;
    const kind = f[0];
    if (kind === 't') {
      const v = texts?.[i];
      if (v !== undefined && el.textContent !== v) el.textContent = v;
    } else if (kind === 'v') {
      const v = item.values?.[i];
      if (v !== undefined && written.get(el) !== v) {
        (el as HTMLInputElement).value = v;
        written.set(el, v);
      }
    } else if (kind === 'n') {
      const v = item.numbers?.[i];
      const d = row?.numbers[i];
      if (v !== undefined && d) el.setAttribute(d.attr, affixed(d, v));
    } else if (kind === 'e') {
      const v = item.enums?.[i];
      const d = row?.enums[i];
      const value = v === undefined ? undefined : d?.values[v];
      if (value !== undefined && d) el.setAttribute(d.attr, value);
    }
    }
}

export function paint(list: HTMLElement, items: Map<string, HTMLElement>, zone: EffectiveZone): void {
  const template = list.querySelector<HTMLTemplateElement>(':scope > template');
  const wanted = zone.state.items ?? [];
  const keys = new Set(wanted.map((i) => i.key));
  for (const [key, node] of items) {
    if (!keys.has(key)) {
      node.remove();
      items.delete(key);
    }
  }
  // Items follow the template, in the server's order.
  // Busy is not disabled (ADR-071 decision 11). The list whose read is pending says so, and its
  // items stay usable: another page or tab can be pressed. A write makes the zone wait (busy and
  // disabled); that is not this mark, and it changes nothing in the list (the context drops the
  // presses), so a list painted while a write is pending looks the same when the write ends.
  // ADR-072: a list whose items are pending (a late part of a read) is busy too.
  list.setAttribute('aria-busy', String((zone.busy && !zone.disabled) || zone.state.status === 'processing'));
  let previous: Element | null = template;
  for (const item of wanted) {
    let node = items.get(item.key);
    if (!node) {
      node = template?.content.firstElementChild?.cloneNode(true) as HTMLElement;
      node.dataset['key'] = item.key;
      items.set(item.key, node);
    }
    const expected: ChildNode | null = previous ? previous.nextSibling : list.firstChild;
    if (node !== expected) list.insertBefore(node, expected);
    write(node, item, zone);
    for (const button of [node, ...node.querySelectorAll('button')]) if (button instanceof HTMLButtonElement) button.disabled = item.disabled === true;
    previous = node;
  }
}

/** The rows of a row collection as the person left them: [key, ...input values] per row (0.7). */
export const rows = (list: HTMLElement): string[][] =>
  each(list).map((item) => [item.dataset['key'] as string, ...[...item.querySelectorAll<HTMLInputElement>('[data-f^="v"]')].map((e) => e.value)]);
