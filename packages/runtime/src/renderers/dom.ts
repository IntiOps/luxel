// Luxel DOM with slot projection (decision 14, ADR-013): the page arrives already painted by the
// server (compiled template + filled slots). This renderer RESUMES it: it finds the slots by
// index (data-s), reads back the state they show, and listens by delegation. What each slot holds
// follows from its zone (data-zone) and the manifest: the slot map stays a server artifact, so the
// runtime needs no extra request or grammar. At mount it creates no node
// and writes nothing. Updates change only the affected slots; the only nodes it ever creates
// are dynamic parts (new collection items, status messages, the busy indicator), with
// createElement and textContent (no HTML sink, Trusted Types safe).
//
// Sprint 6 (ADR-017): on a page that was NOT filled (a view generated at run time, or the
// declared Canvas → DOM fallback) it loads the optional "dynamic" module, which builds the same
// structure from the manifest; then it binds to it like to a filled page and paints the state.
// A compiled view never downloads that module.
import type { StaticManifest, ZoneState } from '@luxel-framework/protocol';
import type { DomChild, DomNode, DomZoneRef } from '@luxel-framework/protocol/ext/render-dom';
import type { EffectiveZone, Renderer, RendererActions, RendererModule, RenderView } from '../core/types.js';

interface ZoneNodes {
  el: HTMLElement;
  /** The zone's render.dom@1 reference: the classes needed on updates (busy, status, items). */
  ref: DomZoneRef;
  items: Map<string, HTMLElement> | undefined;
}

/**
 * The render.dom@1 layout, or zones in order when absent. Sprint 6 (ADR-016): the manifest
 * arrives with its Subresource Integrity, as the host validated it at start-up (core grammar and
 * every extension grammar, render.dom@1 included), so the runtime reads it without re-parsing.
 */
function layoutOf(manifest: StaticManifest): DomNode | undefined {
  return (manifest.extensions?.['render.dom@1'] as { root?: DomNode } | undefined)?.root;
}

/** Zone references of the render.dom@1 layout. */
function refsOf(manifest: StaticManifest): Map<string, DomZoneRef> {
  const refs = new Map<string, DomZoneRef>();
  const walk = (child: DomChild): void => {
    if ('zone' in child) refs.set(child.zone, child);
    else for (const c of child.children) walk(c);
  };
  const layout = layoutOf(manifest);
  if (layout) walk(layout);
  return refs;
}

/** What the "collection" module exports (packages/runtime/src/modules/collection.ts). */
type CollectionModule = typeof import('../modules/collection.js');
/** What the "numeric" module exports (number and number-list slots, 0.7). */
type NumericModule = typeof import('../modules/numeric.js');
/** What the "forms" module exports (the options of select inputs, 0.7). */
type FormsModule = typeof import('../modules/forms.js');

/** What the optional "dynamic" module exports (packages/runtime/src/modules/dynamic.ts). */
export type ProjectFn = (host: HTMLElement, manifest: StaticManifest, layout: DomNode | undefined) => void;

const el = (tag: string, className?: string): HTMLElement => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
};

class DomRenderer implements Renderer {
  #host: HTMLElement | null = null;
  readonly #nodes = new Map<string, ZoneNodes>();
  #view: RenderView | null = null;
  #stop: (() => void) | null = null;
  #collection: CollectionModule | null = null;
  #numeric: NumericModule | null = null;
  #forms: FormsModule | null = null;

  /** A page not filled by the server: the dynamic module builds the structure, then it is painted. */
  async mount(host: HTMLElement, view: RenderView, actions: RendererActions): Promise<void> {
    const { project } = (await view.load('dynamic')) as { project: ProjectFn };
    project(host, view.manifest, layoutOf(view.manifest));
    this.listen(host, actions);
    await this.#bind(host, view);
    this.update(view.zoneIds);
  }

  /** Zone elements by data-zone (and collection items by key), on a filled or projected page. */
  async #bind(host: HTMLElement, view: RenderView): Promise<void> {
    this.#host = host;
    this.#view = view;
    // Decision 15: each capability is its own module, loaded only when the view has a zone of it.
    const { zones } = view.manifest;
    if (zones.some((z) => z.kind === 'collection')) this.#collection = (await view.load('collection')) as CollectionModule;
    if (zones.some((z) => z.kind === 'number')) this.#numeric = (await view.load('numeric')) as NumericModule;
    if (zones.some((z) => z.input?.inputType === 'select')) this.#forms = (await view.load('forms')) as FormsModule;
    const refs = refsOf(view.manifest);
    for (const node of host.querySelectorAll<HTMLElement>('[data-zone]:not([data-key])')) {
      const zone = node.dataset['zone'] as string;
      const items = view.manifest.zones.find((z) => z.zoneId === zone)?.kind === 'collection' ? new Map<string, HTMLElement>() : undefined;
      this.#nodes.set(zone, { el: node, ref: refs.get(zone) ?? { zone }, items });
    }
  }

  /** Delegated listeners on the painted page; installed once, before the manifest arrives. */
  listen(host: HTMLElement, actions: RendererActions): void {
    if (this.#stop) return;
    const onInput = (event: Event) => {
      const target = event.target as HTMLInputElement;
      const zone = target.dataset?.['zone'];
      if (zone) actions.input(zone, target.value);
    };
    // Sprint 11 (the pilot application gap): the button that submitted the form (Enter: the first one, as the
    // browser chooses), not always the form's first button.
    // Sprint 12.3 (C15): the sign-out form of <Logout> is the browser's: the one form whose address is
    // the framework's sign-out route is left to submit on its own. Every other form, whatever it
    // carries, never navigates.
    const onSubmit = (event: Event) => {
      if ((event.target as HTMLFormElement).getAttribute('action') === '/_luxel/logout') return;
      event.preventDefault();
      const button = ((event as SubmitEvent).submitter ?? (event.target as HTMLFormElement).querySelector('button[data-zone]')) as HTMLElement | null;
      const zone = button?.dataset['zone'];
      if (zone) actions.submit(zone);
    };
    // A zone's button, an item's button, or (0.7) one of a row's buttons: its zone and key are the
    // item's, and `data-a` says which of the row's actions it is.
    const onClick = (event: Event) => {
      const button = (event.target as Element).closest?.<HTMLButtonElement>('button');
      if (!button || !host.contains(button) || button.type === 'submit') return;
      // `data-luxel-poll` marks the button the poll module presses (ADR-071).
      const { zone, key, luxelPoll } = (button.closest<HTMLElement>('[data-key]') ?? button).dataset;
      if (zone) actions.submit(zone, key, button.dataset['a'], luxelPoll);
    };
    // 0.7: a change in a row's input (the field left, a select changed; never per keystroke) sends
    // the row's change event.
    const onChange = (event: Event) => {
      const row = (event.target as Element).closest?.<HTMLElement>('[data-key]');
      if (!row || !host.contains(row)) return;
      const { zone, key } = row.dataset;
      actions.submit(zone as string, key, 'c');
    };
    const on = [
      ['input', onInput],
      ['submit', onSubmit],
      ['click', onClick],
      ['change', onChange],
    ] as const;
    for (const [type, fn] of on) host.addEventListener(type, fn);
    this.#stop = () => {
      for (const [type, fn] of on) host.removeEventListener(type, fn);
    };
  }

  async resume(host: HTMLElement, view: RenderView, actions: RendererActions): Promise<Record<string, ZoneState>> {
    const { manifest } = view;
    await this.#bind(host, view);
    const decls = new Map(manifest.zones.map((z) => [z.zoneId, z]));
    // Slots by index: dense and in document order, each on the zone the manifest's address table
    // gives that index (0.6: the same indices the wire uses), or no resume.
    const state: Record<string, ZoneState> = {};
    for (const [index, node] of [...host.querySelectorAll<HTMLElement>('[data-s]')].entries()) {
      const zoneId = node.dataset['zone'] as string;
      const decl = decls.get(zoneId);
      if (node.dataset['s'] !== String(index) || !decl || (manifest.addresses && manifest.addresses[index] !== zoneId)) throw new Error('slots');
      state[zoneId] ??= {};
      const zone = state[zoneId] as ZoneState;
      const kind = decl.kind;
      if (kind === 'text' || kind === 'money') zone.text = node.textContent ?? '';
      else if (kind === 'input' || kind === 'action') zone.disabled = node.hasAttribute('disabled');
      else if (kind === 'status') {
        const message = node.firstElementChild;
        if (message) {
          zone.status = message.getAttribute('role') === 'alert' ? 'error' : 'success';
          zone.text = message.textContent ?? '';
        }
      } else if (kind === 'collection' && this.#collection) {
        zone.items = this.#collection.read(node, (this.#nodes.get(zoneId) as ZoneNodes).items as Map<string, HTMLElement>);
      }
    }

    // What the user typed (or chose) before the runtime arrived is kept, not reset.
    for (const [zone, { el }] of this.#nodes) {
      if (el.matches('input,select') && (el as HTMLInputElement).value) actions.input(zone, (el as HTMLInputElement).value);
    }
    return state;
  }

  rows(zoneId: string): string[][] {
    const nodes = this.#nodes.get(zoneId);
    return nodes && this.#collection ? this.#collection.rows(nodes.el) : [];
  }

  focus(zoneId: string): void {
    this.#nodes.get(zoneId)?.el.focus();
  }

  update(zoneIds: readonly string[]): void {
    for (const zoneId of zoneIds) this.#paint(zoneId);
  }

  #paint(zoneId: string): void {
    const nodes = this.#nodes.get(zoneId);
    if (!nodes || !this.#view) return;
    const zone: EffectiveZone = this.#view.zone(zoneId);
    const { el: node, ref } = nodes;
    switch (zone.decl.kind) {
      case 'text':
        node.textContent = zone.label;
        break;
      case 'money':
        node.textContent = zone.state.text ?? '';
        break;
      case 'input': {
        const input = node as HTMLInputElement;
        // 0.7: a select's options, when the server sends them (a search on the server).
        if (zone.state.items) this.#forms?.options(input, zone.state.items);
        // Written only when it differs (a server-set value): typing is never reset.
        if (input.value !== zone.value) input.value = zone.value;
        input.disabled = zone.disabled;
        return;
      }
      case 'number':
        this.#numeric?.paint(node, zone);
        return;
      case 'action': {
        const button = node as HTMLButtonElement;
        button.disabled = zone.disabled;
        button.setAttribute('aria-busy', String(zone.busy));
        const parts: Node[] = [];
        if (zone.busy && ref.busyClass) {
          const indicator = el('span', ref.busyClass);
          indicator.setAttribute('aria-hidden', 'true');
          parts.push(indicator);
        }
        parts.push(document.createTextNode(zone.label));
        button.replaceChildren(...parts);
        return;
      }
      case 'collection':
        if (nodes.items) this.#collection?.paint(node, nodes.items, zone);
        return;
      case 'status': {
        const { status, text } = zone.state;
        if ((status === 'error' || status === 'success') && text) {
          const message = el('p', status === 'error' ? ref.errorClass : ref.successClass);
          if (status === 'error') message.setAttribute('role', 'alert');
          message.textContent = text;
          node.replaceChildren(message);
        } else {
          node.replaceChildren();
        }
        return;
      }
      default:
        return;
    }
    // ADR-072 (a text or a money zone): while its value is pending the zone is busy and becomes a
    // polite live region, so its value is announced when it arrives. Nothing visible is added.
    // The live region lasts for the paint that brings the value (it must exist when the text is
    // written, or nothing is announced) and is removed by the next paint of the zone: a zone that
    // is no longer pending does not stay a live region.
    if (zone.state.status === 'processing') {
      node.setAttribute('aria-live', 'polite');
      node.setAttribute('aria-busy', 'true');
    } else node.removeAttribute(node.hasAttribute('aria-busy') ? 'aria-busy' : 'aria-live');
  }

  unmount(): void {
    this.#stop?.();
    this.#stop = null;
    this.#host?.firstElementChild?.remove();
    this.#host = null;
    this.#nodes.clear();
    this.#view = null;
  }
}

export const domRenderer: RendererModule = {
  capability: { name: 'render.dom', version: '1.0.0' },
  provides: [{ name: 'projection.slots', version: '1.0.0' }],
  available: () => typeof document !== 'undefined',
  // It resumes a filled page or projects one (dynamic module), with any layout the host validated.
  supports: () => true,
  create: () => new DomRenderer(),
};
