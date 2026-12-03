// Semantic bridge (Accessible profile): a transparent layer of native elements
// laid over the canvas slots, so assistive technology, find-in-page and the
// keyboard see the same content the canvas paints. Text via textContent only.
// The Pure profile mounts without it.
import type { VisualLayout } from '@luxel-framework/protocol/ext/render-canvas';
import type { EffectiveZone, RendererActions, RenderView } from '../../core/types.js';
import { gridCell, type Rect, toCss } from './geometry.js';

export interface BridgeHooks {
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
  /** Collection items (0.4): the item's key. */
  key?: string;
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

export function createSemanticBridge(): SemanticBridge {
  let view: RenderView | null = null;
  const items: Item[] = [];

  const paint = (item: Item): void => {
    if (!view) return;
    const zone: EffectiveZone = view.zone(item.zoneId);
    if (item.key !== undefined) {
      const state = zone.state.items?.find((i) => i.key === item.key);
      // Visual collections have plain items: one text each (rows are DOM only, Sprint 7).
      item.el.textContent = typeof state?.text === 'string' ? state.text : '';
      if (item.el instanceof HTMLButtonElement) item.el.disabled = zone.busy || state?.disabled === true;
      return;
    }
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

      for (const zoneId of renderView.zoneIds) {
        const slot = slots[zoneId];
        const zone = renderView.zone(zoneId);
        if (!slot || zone.decl.kind === 'input') continue; // inputs are native already
        if (zone.decl.kind === 'collection') {
          // One native element per item, on the same grid cell the canvas paints it in.
          const grid = slot.grid;
          if (!grid) continue;
          const isAction = zone.decl.collection?.itemKind === 'action';
          (zone.state.items ?? []).forEach((state, i) => {
            const id = `${zoneId}#${state.key}`;
            const el = document.createElement(isAction ? 'button' : 'p');
            if (el instanceof HTMLButtonElement) {
              el.type = 'button';
              el.style.cursor = 'pointer';
              el.addEventListener('click', () => actions.submit(zoneId, state.key));
              el.addEventListener('pointerenter', () => hooks.hover(id));
              el.addEventListener('pointerleave', () => hooks.hover(null));
              el.addEventListener('focus', () => hooks.focus(id));
              el.addEventListener('blur', () => hooks.focus(null));
            } else {
              el.style.pointerEvents = 'none';
            }
            el.dataset['zone'] = zoneId;
            el.dataset['key'] = state.key;
            const item = { zoneId, key: state.key, el, box: gridCell(slot.box, grid, i) };
            items.push(item);
            hide(el);
            target.append(el);
            paint(item);
          });
          continue;
        }
        let node: HTMLElement;
        if (zone.decl.kind === 'action') {
          const button = document.createElement('button');
          button.type = 'button';
          button.style.cursor = 'pointer';
          button.addEventListener('click', () => actions.submit(zoneId));
          button.addEventListener('pointerenter', () => hooks.hover(zoneId));
          button.addEventListener('pointerleave', () => hooks.hover(null));
          button.addEventListener('focus', () => hooks.focus(zoneId));
          button.addEventListener('blur', () => hooks.focus(null));
          node = button;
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
    layout(scale) {
      for (const item of items) place(item.el, item.box, scale);
    },
    update(zoneIds) {
      for (const item of items) if (zoneIds.includes(item.zoneId)) paint(item);
    },
    unmount() {
      for (const item of items) item.el.remove();
      items.length = 0;
      view = null;
    },
  };
}

