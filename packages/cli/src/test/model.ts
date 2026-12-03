// `luxel test` (Sprint 12.3, ADR-061 §5): the page model's renderer. The runtime's own core (its
// Context: state, events, tokens, messages, local transitions) drives a page in a screen test; this
// module is the one part that differs from a browser, the renderer. Where the DOM renderer resumes a
// painted page by reading its slots from the document, this one reads the same slots from the parsed
// tree of the served HTML, with the same rules (slots dense and in document order, each on the zone
// the manifest's address table gives its index), and paints nothing: a test reads the context's
// effective zones instead of pixels.
//
// So the initial values a test sees are the ones the server's projector wrote into the page, and the
// values after an event are the ones the runtime core holds after applying the answer.
import type { ItemState, ZoneState } from '@luxel-framework/protocol';
import type { Renderer, RendererActions, RendererModule, RenderView } from '@luxel-framework/runtime';
import { ScreenTestError } from './app.js';
import { attribute, children, descendants, type PageElement, templateContent, textOf } from './document.js';
import { resumeWithout } from './mutate.js';

/**
 * What the runtime core touches of a context's element: the resume block (looked up with
 * querySelector) and, on a failed mount, its text. The parsed element stands behind those two members.
 */
export interface ModelHost {
  readonly element: PageElement;
  querySelector(selector: string): { textContent: string } | null;
  textContent: string | null;
}

/** `without`: the zone `--mutate-bindings` removed from this view; the resume block is read without it. */
export function modelHost(element: PageElement, without?: string): ModelHost {
  return {
    element,
    // The core asks for one thing only: the context's own resume block (a direct child).
    querySelector: () => {
      const block = children(element).find((e) => e.tagName === 'script' && attribute(e, 'type') === 'application/json' && (attribute(e, 'id') ?? '').startsWith('luxel-resume'));
      if (!block) return null;
      return { textContent: without === undefined ? textOf(block) : resumeWithout(textOf(block), without) };
    },
    textContent: null,
  };
}

/** The slot elements of a collection item: the item itself when it is one, then its marked descendants. */
const itemSlots = (item: PageElement): PageElement[] => [item, ...descendants(item)].filter((e) => attribute(e, 'data-f'));

/** The items a filled collection slot shows (the DOM "collection" module's read, on the parsed tree). */
function readItems(list: PageElement): ItemState[] {
  return children(list)
    .filter((item) => attribute(item, 'data-key') !== undefined)
    .map((item) => {
      const texts = itemSlots(item).filter((e) => /(^| )t/.test(attribute(e, 'data-f') as string));
      return {
        key: attribute(item, 'data-key') as string,
        // A plain item is its own one text slot; a row has one per text slot (possibly none).
        text: attribute(item, 'data-f') === 't0' ? textOf(item) : texts.map(textOf),
        ...(item.tagName === 'button' ? { disabled: attribute(item, 'disabled') !== undefined } : {}),
      };
    });
}

/** The labels of an item's action buttons, at the index each one carries (data-a). A hole: no such button. */
function buttonsOf(item: PageElement): (string | undefined)[] {
  const names: (string | undefined)[] = [];
  for (const button of [item, ...descendants(item)]) {
    const index = attribute(button, 'data-a');
    if (button.tagName === 'button' && index !== undefined && /^\d{1,3}$/.test(index)) names[Number(index)] = textOf(button);
  }
  return names;
}

/** What an input element holds when the page arrives: its value attribute, or a select's chosen option. */
function heldValue(element: PageElement): string {
  if (element.tagName === 'input') return attribute(element, 'value') ?? '';
  if (element.tagName !== 'select') return '';
  const options = descendants(element).filter((e) => e.tagName === 'option');
  const chosen = options.find((o) => attribute(o, 'selected') !== undefined) ?? options[0];
  return chosen ? (attribute(chosen, 'value') ?? textOf(chosen)) : '';
}

export class PageModel implements Renderer {
  /** Each zone's element in the page (by data-zone): a zone without one is not shown. */
  readonly elements: Map<string, PageElement> = new Map();
  /**
   * The name the served page gives each zone that has one: a field's `<label>` (or its aria-label),
   * a list's aria-label. A zone the page does not name is not in this map.
   */
  readonly names = new Map<string, string>();
  /** The text each zone's element holds in the served page (what a person reads before any update). */
  readonly served = new Map<string, string>();
  /**
   * The zones the runtime has asked to paint since the page arrived. In a browser their element then
   * shows the context's effective state; until then it shows what the server wrote.
   */
  readonly painted = new Set<string>();
  /** The labels of the buttons of a row collection's item template, by action index (data-a). */
  readonly rowActions = new Map<string, (string | undefined)[]>();
  /** Per collection, per item key: the buttons that item's element has (see `rowButtons`). */
  readonly #rows = new Map<string, Map<string, (string | undefined)[]>>();
  #view: RenderView | undefined;

  mount(): never {
    throw new ScreenTestError('this page was not filled by the server (it has no resume block): luxel test reads slot-projected pages only');
  }

  async resume(host: ModelHost, view: RenderView, actions: RendererActions): Promise<Record<string, ZoneState>> {
    const { manifest } = view;
    this.#view = view;
    const all = descendants(host.element);
    const decls = new Map(manifest.zones.map((z) => [z.zoneId, z]));
    const labels = new Map(all.filter((e) => e.tagName === 'label' && attribute(e, 'for')).map((e) => [attribute(e, 'for') as string, textOf(e)]));
    for (const node of all) {
      const zoneId = attribute(node, 'data-zone');
      if (zoneId === undefined || attribute(node, 'data-key') !== undefined) continue;
      this.elements.set(zoneId, node);
      this.served.set(zoneId, textOf(node));
      const name = labels.get(attribute(node, 'id') ?? '') ?? attribute(node, 'aria-label');
      if (name !== undefined) this.names.set(zoneId, name);
      if (decls.get(zoneId)?.kind !== 'collection') continue;
      // The labels of a row's buttons are in no manifest, only in the page: in each served row, and in
      // the collection's item template, from which the runtime writes a row that arrives later.
      const template = children(node).find((e) => e.tagName === 'template');
      const item = template ? templateContent(template)[0] : undefined;
      this.rowActions.set(zoneId, item ? buttonsOf(item) : []);
      this.#rows.set(zoneId, new Map(children(node).filter((e) => attribute(e, 'data-key') !== undefined).map((row) => [attribute(row, 'data-key') as string, buttonsOf(row)])));
    }

    // The same reading as the DOM renderer's resume: slots by index, dense and in document order.
    const state: Record<string, ZoneState> = {};
    for (const [index, node] of all.filter((e) => attribute(e, 'data-s') !== undefined).entries()) {
      const zoneId = attribute(node, 'data-zone') as string;
      const decl = decls.get(zoneId);
      if (attribute(node, 'data-s') !== String(index) || !decl || (manifest.addresses && manifest.addresses[index] !== zoneId)) throw new Error('slots');
      state[zoneId] ??= {};
      const zone = state[zoneId] as ZoneState;
      const kind = decl.kind;
      if (kind === 'text' || kind === 'money') zone.text = textOf(node);
      else if (kind === 'input' || kind === 'action') zone.disabled = attribute(node, 'disabled') !== undefined;
      else if (kind === 'status') {
        const message = children(node)[0];
        if (message) {
          zone.status = attribute(message, 'role') === 'alert' ? 'error' : 'success';
          zone.text = textOf(message);
        }
      } else if (kind === 'collection') zone.items = readItems(node);
    }

    // What an input already holds when the page arrives (a value the server wrote) is kept.
    for (const [zoneId, element] of this.elements) {
      const value = heldValue(element);
      if (value) actions.input(zoneId, value);
    }
    return state;
  }

  update(zoneIds: readonly string[]): void {
    for (const zoneId of zoneIds) {
      this.painted.add(zoneId);
      // The collection module's `paint` (packages/runtime/src/modules/collection.ts): an item the
      // state no longer has loses its element; an item without an element gets a clone of the item
      // template; an item that has one keeps it, with the buttons it has.
      const rows = this.#rows.get(zoneId);
      if (!rows || !this.#view) continue;
      const keys = new Set((this.#view.zone(zoneId).state.items ?? []).map((item) => item.key));
      for (const key of [...rows.keys()]) if (!keys.has(key)) rows.delete(key);
      for (const key of keys) if (!rows.has(key)) rows.set(key, [...(this.rowActions.get(zoneId) ?? [])]);
    }
  }

  /**
   * The action buttons one item of a collection has, by action index. Read from the item's own
   * element: the row as the server wrote it into the page, or, for an item that arrived in an answer,
   * the clone of the item template the runtime makes for it. Never the template for a served row: a
   * browser dispatches a row's event from a button that is in that row.
   */
  rowButtons(zoneId: string, key: string): (string | undefined)[] {
    return this.#rows.get(zoneId)?.get(key) ?? [];
  }

  unmount(): void {}
}

/** The renderer module a screen test's runtime is created with: one page model per context. */
export function modelRenderer(created: (model: PageModel) => void): RendererModule {
  return {
    capability: { name: 'render.dom', version: '1.0.0' },
    provides: [{ name: 'projection.slots', version: '1.0.0' }],
    available: () => true,
    supports: () => true,
    create: () => {
      const model = new PageModel();
      created(model);
      return model;
    },
  };
}
