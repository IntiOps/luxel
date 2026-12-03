// Runtime module "dynamic" (decision 15, ADR-017): dynamic projection. It builds, in the browser,
// the structure the compiler writes as a template for a compiled view: the same elements,
// classes, labels and data-zone markers, from the manifest and its render.dom@1 layout (already
// validated by the DOM renderer, which passes it in). It writes no state: the DOM renderer binds
// to the result exactly as to a filled page and paints the state through its normal update path.
//
// Needed only where no compiled, server-filled page exists: views generated at run time
// (agents, A2UI-like surfaces) and the declared Canvas → DOM fallback. A compiled DOM view never
// downloads it. createElement and textContent only: no HTML sink (Trusted Types 'none').
import type { DomChild, DomNode } from '@luxel-framework/protocol/ext/render-dom';
import type { StaticManifest, ZoneDecl } from '@luxel-framework/protocol';

const el = (tag: string, className?: string): HTMLElement => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
};

/** Element ids are scoped per projection: two contexts on one page never collide. */
function prefix(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return `luxel-${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function project(host: HTMLElement, manifest: StaticManifest, layout: DomNode | undefined): void {
  const zones = new Map<string, ZoneDecl>(manifest.zones.map((z) => [z.zoneId, z]));
  const scope = prefix();

  const zone = (child: Extract<DomChild, { zone: string }>, parent: HTMLElement, inForm: boolean): void => {
    const decl = zones.get(child.zone);
    if (!decl) return;
    const mark = (node: HTMLElement) => {
      node.dataset['zone'] = decl.zoneId;
      return node;
    };
    switch (decl.kind) {
      case 'text': {
        const node = mark(el(child.el ?? 'p', child.class));
        node.textContent = decl.label ?? '';
        parent.append(node);
        return;
      }
      case 'money': {
        if (decl.label) {
          const label = el('span', child.labelClass);
          label.textContent = decl.label;
          parent.append(label);
        }
        parent.append(mark(el('output', child.class)));
        return;
      }
      case 'input': {
        const id = `${scope}-${decl.zoneId}`;
        const label = el('label', child.labelClass) as HTMLLabelElement;
        label.htmlFor = id;
        label.textContent = decl.label ?? '';
        const input = mark(el('input', child.class)) as HTMLInputElement;
        input.id = id;
        input.name = decl.zoneId;
        const spec = decl.input;
        input.type = spec?.inputType === 'secret' ? 'password' : 'text';
        if (spec?.inputType === 'money') input.inputMode = 'decimal';
        input.autocomplete = (spec?.autocomplete ?? 'off') as AutoFill;
        if (spec) input.maxLength = spec.maxLength;
        if (spec?.placeholder) input.placeholder = spec.placeholder;
        parent.append(label, input);
        return;
      }
      case 'action': {
        const button = mark(el('button', child.class)) as HTMLButtonElement;
        button.type = inForm ? 'submit' : 'button';
        button.setAttribute('aria-busy', 'false');
        button.textContent = decl.label ?? '';
        parent.append(button);
        return;
      }
      case 'status': {
        const live = mark(el('div', child.class));
        live.setAttribute('aria-live', 'polite');
        parent.append(live);
        return;
      }
      case 'collection': {
        // Sprint 7: the collection module clones each item from the list's <template>; here it is
        // built with createElement (a plain item: a button for action items, a p for text items).
        // Row collections are compiled views only: a projected page has none.
        const list = mark(el('div', child.class));
        const template = document.createElement('template');
        const item = mark(el(decl.collection?.itemKind === 'action' ? 'button' : 'p', child.itemClass));
        if (item instanceof HTMLButtonElement) item.type = 'button';
        item.dataset['f'] = 't0';
        template.content.append(item);
        list.append(template);
        parent.append(list);
        return;
      }
      default:
        // A kind no renderer provides never reaches here: negotiation stops the mount.
        return;
    }
  };

  const build = (node: DomNode, inForm: boolean): HTMLElement => {
    const element = el(node.el, node.class);
    const form = element instanceof HTMLFormElement;
    if (form) {
      element.noValidate = true;
      element.method = 'post';
    }
    for (const child of node.children) {
      if ('zone' in child) zone(child, element, inForm || form);
      else element.append(build(child, inForm || form));
    }
    return element;
  };

  // Without a render.dom@1 layout, the zones are laid out in order.
  host.replaceChildren(build(layout ?? { el: 'div', children: manifest.zones.map((z) => ({ zone: z.zoneId })) }, false));
}
