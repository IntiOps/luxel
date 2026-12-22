// Semantic bridge (Accessible profile): a transparent layer of native elements
// laid over the canvas slots, so assistive technology, find-in-page and the
// keyboard see the same content the canvas paints. Text via textContent only.
// The Pure profile mounts without it.
import type { VisualLayout } from '@luxel-framework/protocol/ext/render-canvas';
import type { EffectiveZone, RendererActions, RenderView } from '../../core/types.js';
import { gridCell, type Rect, toCss } from './geometry.js';

export interface BridgeHooks {
  activate?(id: string, box: Rect): void;
  hover(zoneId: string | null): void;
  focus(zoneId: string | null): void;
}

export interface SemanticBridge {
  /** `layout` is the render.canvas@1 extension, already validated by the renderer. */
  mount(layer: HTMLElement, view: RenderView, layout: VisualLayout, actions: RendererActions, hooks: BridgeHooks): void;
  layout(scale: number): void;
  update(zoneIds: readonly string[]): void;
  unmount(): void;
}

interface Item {
  zoneId: string;
  el: HTMLElement;
  box: Rect;
}

/**
 * Present to assistive technology and find-in-page, invisible on screen: the canvas paints it.
 * Applied when the node is created, before it is in the document: the first layout only
 * happens after the template decodes, and the text must never be painted meanwhile.
 */
function hide(node: HTMLElement): void {
  const s = node.style;
  s.position = 'absolute';
  s.left = '0';
  s.top = '0';
  s.margin = '0';
  s.padding = '0';
  s.overflow = 'hidden';
  s.color = 'transparent';
  s.background = 'transparent';
  s.border = '0';
  // F1: in forced-colors mode the browser replaces author colors with the system palette, which
  // turned this transparent text into visible text printed over the canvas. The canvas already
  // repaints itself with system colors (readPalette), so the bridge opts out: its nodes keep
  // their transparent text, background and border. The property is inherited by descendants.
  s.setProperty('forced-color-adjust', 'none');
}

function place(node: HTMLElement, rect: Rect, scale: number): void {
  const css = toCss(rect, scale);
  const s = node.style;
  s.left = `${css.x}px`;
  s.top = `${css.y}px`;
  s.width = `${css.w}px`;
  s.height = `${css.h}px`;
  s.fontSize = `${Math.max(1, 14 * scale)}px`;
}

function actionButton(layer: HTMLElement, id: string, submit: () => void, hooks: BridgeHooks): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.style.cursor = 'pointer';
  button.style.pointerEvents = 'auto';
  button.addEventListener('click', () => {
    if (button.parentNode === layer && !button.disabled) submit();
  });
  button.addEventListener('pointerenter', () => hooks.hover(id));
  button.addEventListener('pointerleave', () => hooks.hover(null));
  button.addEventListener('focus', () => hooks.focus(id));
  button.addEventListener('blur', () => hooks.focus(null));
  return button;
}

export function createSemanticBridge(): SemanticBridge {
  let view: RenderView | null = null;
  let scale: number | null = null;
  const items: Item[] = [];
  const collections = new Map<string, { layer: HTMLElement; items: Map<string, Item>; sync(): void }>();

  const paint = (item: Item): void => {
    if (!view) return;
    const zone: EffectiveZone = view.zone(item.zoneId);
    switch (zone.decl.kind) {
      case 'text':
        item.el.textContent = zone.label;
        return;
      case 'money':
        item.el.textContent = `${zone.decl.label ? `${zone.decl.label}: ` : ''}${zone.state.text ?? ''}`;
        return;
      case 'action': {
        const button = item.el as HTMLButtonElement;
        button.textContent = zone.label;
        button.disabled = zone.disabled;
        button.setAttribute('aria-busy', String(zone.busy));
        return;
      }
      case 'status': {
        const { status, text } = zone.state;
        if ((status === 'error' || status === 'success') && text) {
          const message = document.createElement('p');
          if (status === 'error') message.setAttribute('role', 'alert');
          message.textContent = text;
          item.el.replaceChildren(message);
        } else {
          item.el.replaceChildren();
        }
        return;
      }
      default:
        return;
    }
  };

  return {
    mount(target, renderView, layout, actions, hooks) {
      view = renderView;
      const slots = layout.slots;
      const submit = (zoneId: string, box: Rect, key?: string) => {
        if (hooks.activate) hooks.activate(key === undefined ? zoneId : `${zoneId}#${key}`, box);
        else actions.submit(zoneId, key);
      };

      for (const zoneId of renderView.zoneIds) {
        const slot = slots[zoneId];
        const zone = renderView.zone(zoneId);
        if (!slot || zone.decl.kind === 'input') continue; // inputs are native already
        if (zone.decl.kind === 'collection') {
          const grid = slot.grid;
          if (!grid) continue;
          const layer = document.createElement('div');
          // The collection's label is the name of its group of items, as in a compiled page.
          if (zone.decl.label) {
            layer.setAttribute('role', 'group');
            layer.setAttribute('aria-label', zone.decl.label);
          }
          target.append(layer);
          const keyed = new Map<string, Item>();
          const isAction = zone.decl.collection?.itemKind === 'action';
          const sync = () => {
            // ADR-071 decision 11, as in the DOM collection module: the layer is busy only for the
            // collection's own read (a write makes the zone busy and disabled), and an item is disabled
            // only when the server says so. A pending write changes nothing here, so a collection
            // synced while a write is pending (its read was superseded by it) needs no sync when the
            // write ends; the context drops the presses.
            const { state, busy, disabled: waits } = renderView.zone(zoneId);
            layer.setAttribute('aria-busy', String(busy && !waits));
            const current = state.items ?? [];
            const keys = new Set(current.map((item) => item.key));
            for (const [key, item] of keyed) {
              if (keys.has(key)) continue;
              item.el.remove();
              keyed.delete(key);
            }
            let before = layer.firstChild;
            current.forEach(({ key, text, disabled }, i) => {
              const box = gridCell(slot.box, grid, i);
              let item = keyed.get(key);
              if (!item) {
                const el = isAction
                  ? actionButton(layer, `${zoneId}#${key}`, () => {
                    const current = keyed.get(key);
                    if (current) submit(zoneId, current.box, key);
                  }, hooks)
                  : document.createElement('p');
                if (!isAction) el.style.pointerEvents = 'none';
                el.dataset['zone'] = zoneId;
                el.dataset['key'] = key;
                hide(el);
                item = { zoneId, el, box };
                keyed.set(key, item);
              }
              const { el } = item;
              item.box = box;
              el.textContent = typeof text === 'string' ? text : '';
              if (el instanceof HTMLButtonElement) el.disabled = disabled === true;
              if (scale !== null) place(el, box, scale);
              if (el !== before) layer.insertBefore(el, before);
              before = el.nextSibling;
            });
          };
          collections.set(zoneId, { layer, items: keyed, sync });
          sync();
          continue;
        }
        let node: HTMLElement;
        if (zone.decl.kind === 'action') {
          node = actionButton(target, zoneId, () => submit(zoneId, slot.box), hooks);
        } else if (zone.decl.kind === 'status') {
          node = document.createElement('div');
          node.setAttribute('aria-live', 'polite');
          node.style.pointerEvents = 'none';
        } else {
          // The heading level comes from this renderer's own extension (slot.heading), never from another renderer's.
          node = document.createElement(zone.decl.kind === 'money' ? 'output' : slot.heading ? `h${slot.heading}` : 'p');
          node.style.pointerEvents = 'none';
        }
        node.dataset['zone'] = zoneId;
        const item = { zoneId, el: node, box: slot.box };
        items.push(item);
        hide(node);
        target.append(node);
        paint(item);
      }
    },
    layout(nextScale) {
      scale = nextScale;
      for (const item of items) place(item.el, item.box, scale);
      for (const collection of collections.values()) {
        for (const item of collection.items.values()) place(item.el, item.box, scale);
      }
    },
    update(zoneIds) {
      for (const item of items) if (zoneIds.includes(item.zoneId)) paint(item);
      for (const zoneId of zoneIds) collections.get(zoneId)?.sync();
    },
    unmount() {
      for (const item of items) item.el.remove();
      for (const { layer } of collections.values()) {
        layer.replaceChildren();
        layer.remove();
      }
      collections.clear();
      items.length = 0;
      view = null;
      scale = null;
    },
  };
}

