// Luxel Visual (Canvas renderer).
//
// - Two layers: the base canvas (SVG template + stamped text) and the
//   interaction canvas (actions, hover, press, focus ring) on top.
// - Coordinates: layout units (manifest) → CSS px (scale ≤ 1) → device px (DPR).
// - Dirty rectangles: an update redraws only the slots it touches, per layer.
// - Drawing is scheduled with requestAnimationFrame ONLY when something
//   changed (decision 10): idle means zero frames. The one exception is the
//   in-flight spinner: while an action is busy each frame schedules the next,
//   and the loop ends with the busy state.
// - Native <input> elements sit over input slots (IME, paste, delete, mobile
//   keyboards); their value is written only when the server sets it.
// - Profile "accessible" adds the semantic bridge; profile "pure" does not.
// - unmount() releases observers, listeners, the template and both backing stores.
import { readExtension, type StaticManifest } from '@luxel-framework/protocol';
import { renderCanvas, type VisualLayout, type VisualSlot } from '@luxel-framework/protocol/ext/render-canvas';
import type { Renderer, RendererActions, RendererModule, RenderView } from '../../core/types.js';
import type { SemanticBridge } from './bridge.js';
import { computeScale, contains, gridCell, inflate, intersects, mergeRects, type Rect, type Scale, snap, toCss, toLayout, union } from './geometry.js';
import { FONT_STACK, fontFor, stampText } from './stamp.js';

/** One spinner turn, as the DOM's `.spinner` animation (700 ms; 1.6 s with reduced motion). */
const SPIN_MS = 700;
const SPIN_MS_REDUCED = 1600;

type Palette = Record<'text' | 'muted' | 'accent' | 'accentHover' | 'onAccent' | 'success' | 'successBg' | 'error' | 'errorBg' | 'focus' | 'canvas', string>;

const FALLBACK: Palette = {
  text: '#131a26',
  muted: '#5b6676',
  accent: '#0b5cad',
  accentHover: '#084682',
  onAccent: '#ffffff',
  success: '#14532d',
  successBg: '#e6f4ec',
  error: '#8a1c1c',
  errorBg: '#fdecec',
  focus: '#0b5cad',
  canvas: '#ffffff',
};

/** Theme from the page's CSS custom properties (--luxel-*); system colors in forced-colors mode. */
function readPalette(forced: boolean): Palette {
  if (forced) {
    return {
      text: 'CanvasText',
      muted: 'GrayText',
      accent: 'ButtonFace',
      accentHover: 'Highlight',
      onAccent: 'ButtonText',
      success: 'CanvasText',
      successBg: 'Canvas',
      error: 'CanvasText',
      errorBg: 'Canvas',
      focus: 'Highlight',
      canvas: 'Canvas',
    };
  }
  const css = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: string) => css.getPropertyValue(`--luxel-${name}`).trim() || fallback;
  return {
    text: read('text', FALLBACK.text),
    muted: read('muted', FALLBACK.muted),
    accent: read('accent', FALLBACK.accent),
    accentHover: read('accent-hover', FALLBACK.accentHover),
    onAccent: read('on-accent', FALLBACK.onAccent),
    success: read('success', FALLBACK.success),
    successBg: read('success-bg', FALLBACK.successBg),
    error: read('error', FALLBACK.error),
    errorBg: read('error-bg', FALLBACK.errorBg),
    focus: read('focus', FALLBACK.focus),
    canvas: read('canvas', FALLBACK.canvas),
  };
}

const COLOR_TOKEN: Record<NonNullable<VisualSlot['color']>, keyof Palette> = {
  text: 'text',
  muted: 'muted',
  accent: 'accent',
  'on-accent': 'onAccent',
  success: 'success',
  error: 'error',
};

type Dirty = Rect[] | 'full' | null;

interface Target {
  id: string;
  zoneId: string;
  key?: string;
  box: Rect;
  label: string;
  disabled: boolean;
  busy: boolean;
  slot: VisualSlot;
}



class VisualRenderer implements Renderer {
  private view!: RenderView;
  private actions!: RendererActions;
  private layout!: VisualLayout;
  private host!: HTMLElement;
  private wrapper!: HTMLDivElement;
  private base!: HTMLCanvasElement;
  private interact!: HTMLCanvasElement;
  private form!: HTMLFormElement;
  private readonly inputs = new Map<string, HTMLInputElement>();
  private bridge: SemanticBridge | null = null;
  private template: HTMLImageElement | null = null;
  private templateReady = false;
  private scale: Scale | null = null;
  private palette: Palette = FALLBACK;
  private forced = false;
  private reducedMotion = false;
  private hover: string | null = null;
  private pressed: string | null = null;
  private focused: string | null = null;
  private drawnTargets: Target[] = [];
  private dirtyBase: Dirty = null;
  private dirtyInteract: Dirty = null;
  private frame = 0;
  private readonly cleanups: (() => void)[] = [];
  private primaryAction: string | null = null;

  constructor(private readonly bridgeFactory: (() => SemanticBridge) | null) {}

  async mount(host: HTMLElement, view: RenderView, actions: RendererActions): Promise<void> {
    const extension = readExtension(view.manifest, renderCanvas);
    if (!extension?.ok) throw new Error('invalid render.canvas@1');
    const layout = extension.value;
    this.view = view;
    this.actions = actions;
    this.layout = layout;
    this.host = host;
    const accessible = view.profile !== 'pure' && this.bridgeFactory !== null;

    const wrapper = document.createElement('div');
    wrapper.dataset['luxelSurface'] = 'visual';
    wrapper.style.position = 'relative';
    wrapper.style.margin = '0 auto';
    this.wrapper = wrapper;
    this.base = this.canvas(accessible);
    this.interact = this.canvas(accessible);

    this.form = document.createElement('form');
    this.form.noValidate = true;
    this.form.style.position = 'absolute';
    this.form.style.inset = '0';
    this.form.style.margin = '0';
    this.form.style.pointerEvents = 'none';
    this.form.addEventListener('submit', (event) => {
      event.preventDefault();
      this.activate(this.primaryAction);
    });
    // Stacking is explicit, so the DOM order can follow the reading order for the keyboard:
    // the native inputs (form) come before the painted actions (interaction canvas).
    this.base.style.zIndex = '0';
    this.interact.style.zIndex = '1';
    this.form.style.zIndex = '2';
    wrapper.append(this.base, this.form, this.interact);

    for (const zoneId of view.zoneIds) {
      const zone = view.zone(zoneId);
      const slot = layout.slots[zoneId];
      if (!slot) continue;
      if (zone.decl.kind === 'action') this.primaryAction ??= zoneId;
      if (zone.decl.kind === 'input') this.form.append(this.nativeInput(zoneId, accessible));
    }

    if (accessible && this.bridgeFactory) {
      const layer = document.createElement('div');
      layer.style.position = 'absolute';
      layer.style.inset = '0';
      layer.style.zIndex = '3';
      layer.style.pointerEvents = 'none';
      wrapper.append(layer);
      this.bridge = this.bridgeFactory();
      this.bridge.mount(layer, view, layout, actions, {
        activate: (id, box) => this.activate(id, box),
        hover: (zoneId) => this.setHover(zoneId),
        focus: (zoneId) => this.setFocus(zoneId),
      });
    }
    this.listenPointer();
    if (!accessible) this.listenKeyboard();
    host.replaceChildren(wrapper);

    const image = new Image();
    image.decoding = 'async';
    image.src = layout.template;
    this.template = image;
    try {
      await image.decode();
      this.templateReady = true;
    } catch {
      this.templateReady = false; // draw without the template rather than not at all
    }

    this.watchMedia();
    const observer = new ResizeObserver(() => this.relayout());
    observer.observe(host);
    this.cleanups.push(() => observer.disconnect());
    this.relayout();
  }

  /* ── DOM scaffolding ─────────────────────────────────────────────── */

  private canvas(hidden: boolean): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.style.position = 'absolute';
    canvas.style.left = '0';
    canvas.style.top = '0';
    // With the bridge, the canvas is decoration: assistive technology reads the bridge.
    if (hidden) canvas.setAttribute('aria-hidden', 'true');
    return canvas;
  }

  private nativeInput(zoneId: string, accessible: boolean): HTMLInputElement {
    const zone = this.view.zone(zoneId);
    const spec = zone.decl.input;
    const input = document.createElement('input');
    input.name = zoneId;
    input.type = spec?.inputType === 'secret' ? 'password' : 'text';
    if (spec?.inputType === 'money') input.inputMode = 'decimal';
    input.autocomplete = (spec?.autocomplete ?? 'off') as AutoFill;
    if (spec) input.maxLength = spec.maxLength;
    if (spec?.placeholder) input.placeholder = spec.placeholder;
    if (accessible && zone.decl.label) input.setAttribute('aria-label', zone.decl.label);
    input.dataset['zone'] = zoneId;
    const s = input.style;
    s.position = 'absolute';
    s.boxSizing = 'border-box';
    s.border = '0';
    s.outline = 'none';
    s.background = 'transparent';
    s.margin = '0';
    s.borderRadius = '0';
    s.pointerEvents = 'auto';
    // Typing only reports the value; the field is never re-written per keystroke.
    input.addEventListener('input', () => this.actions.input(zoneId, input.value));
    input.addEventListener('focus', () => this.setFocus(zoneId));
    input.addEventListener('blur', () => this.setFocus(null));
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing && this.primaryAction) {
        event.preventDefault();
        this.activate(this.primaryAction);
      }
    });
    this.inputs.set(zoneId, input);
    return input;
  }

  /**
   * Pure profile: the painted actions are reachable from the keyboard without adding business
   * DOM. Roving focus: the interaction canvas is one Tab stop; arrows and Home/End move between
   * the actions (painted focus ring), Enter and Space activate, Tab leaves.
   */
  private listenKeyboard(): void {
    const target = this.interact;
    target.style.outline = 'none'; // the focus ring is painted on the action itself
    target.addEventListener('focus', () => this.setFocus(this.drawnTargets[0]?.id ?? null));
    target.addEventListener('blur', () => this.setFocus(null));
    target.addEventListener('keydown', (event) => {
      const all = this.drawnTargets;
      const index = all.findIndex((t) => t.id === this.focused);
      let next: Target | undefined;
      switch (event.key) {
        case 'ArrowRight':
        case 'ArrowDown':
          next = all[index + 1] ?? all[index];
          break;
        case 'ArrowLeft':
        case 'ArrowUp':
          next = index > 0 ? all[index - 1] : all[0];
          break;
        case 'Home':
          next = all[0];
          break;
        case 'End':
          next = all.at(-1);
          break;
        case 'Enter':
        case ' ': {
          event.preventDefault();
          this.activate(this.focused);
          return;
        }
        default:
          return; // Tab and everything else keep their native behavior
      }
      event.preventDefault();
      this.setFocus(next?.id ?? null);
    });
  }

  private listenPointer(): void {
    const target = this.interact;
    const at = (event: PointerEvent) => {
      if (!this.scale) return null;
      const p = toLayout(event.clientX, event.clientY, target.getBoundingClientRect(), this.scale.scale);
      // The last target painted at this point is on top.
      let id = null;
      for (const t of this.drawnTargets) if (contains(t.box, p.x, p.y)) id = t.id;
      return id;
    };
    const move = (event: PointerEvent) => this.setHover(at(event));
    const leave = () => {
      this.setHover(null);
      this.pressed = null;
    };
    const down = (event: PointerEvent) => {
      this.pressed = at(event);
    };
    const up = (event: PointerEvent) => {
      const id = at(event);
      if (id === this.pressed) this.activate(id);
      this.pressed = null;
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerleave', leave);
    target.addEventListener('pointerdown', down);
    target.addEventListener('pointerup', up);
  }

  private activate(id: string | null, box?: Rect): void {
    const target = this.drawnTargets.find((t) => t.id === id);
    // A native overlay can already occupy its new grid cell while the old frame is visible.
    if (target && !target.disabled && (!box || contains(target.box, box.x, box.y))) {
      this.actions.submit(target.zoneId, target.key);
    }
  }

  private watchMedia(): void {
    const scheme = matchMedia('(prefers-color-scheme: dark)');
    const forced = matchMedia('(forced-colors: active)');
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const theme = () => {
      this.reducedMotion = motion.matches;
      this.forced = forced.matches;
      this.palette = readPalette(this.forced);
      this.styleInputs();
      this.invalidate('full', 'full');
    };
    for (const query of [scheme, forced, motion]) query.addEventListener('change', theme);
    this.cleanups.push(() => {
      for (const query of [scheme, forced, motion]) query.removeEventListener('change', theme);
    });
    this.reducedMotion = motion.matches;
    this.forced = forced.matches;
    this.palette = readPalette(this.forced);
    this.watchResolution();
  }

  /** DPR changes (zoom, moving to another screen) re-layout; the query is re-armed each time. */
  private watchResolution(): void {
    const query = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    const changed = () => {
      query.removeEventListener('change', changed);
      this.relayout();
      this.watchResolution();
    };
    query.addEventListener('change', changed, { once: true });
    this.cleanups.push(() => query.removeEventListener('change', changed));
  }

  /* ── layout ──────────────────────────────────────────────────────── */

  private relayout(): void {
    const available = this.host.clientWidth || this.layout.width;
    const next = computeScale(this.layout.width, this.layout.height, available, window.devicePixelRatio);
    const same = this.scale && this.scale.deviceWidth === next.deviceWidth && this.scale.cssWidth === next.cssWidth;
    if (same) return;
    this.scale = next;
    this.drawnTargets = []; // resizing clears the backing stores
    this.wrapper.style.width = `${next.cssWidth}px`;
    this.wrapper.style.height = `${next.cssHeight}px`;
    for (const canvas of [this.base, this.interact]) {
      canvas.width = next.deviceWidth;
      canvas.height = next.deviceHeight;
      canvas.style.width = `${next.cssWidth}px`;
      canvas.style.height = `${next.cssHeight}px`;
    }
    this.styleInputs();
    this.bridge?.layout(next.scale);
    this.invalidate('full', 'full');
  }

  private styleInputs(): void {
    if (!this.scale) return;
    const { scale } = this.scale;
    for (const [zoneId, input] of this.inputs) {
      const slot = this.layout.slots[zoneId] as VisualSlot;
      const css = toCss(slot.box, scale);
      const size = (slot.font?.size ?? 15) * scale;
      const s = input.style;
      s.left = `${css.x}px`;
      s.top = `${css.y}px`;
      s.width = `${css.w}px`;
      s.height = `${css.h}px`;
      s.padding = `0 ${12 * scale}px`;
      s.font = `${slot.font?.weight ?? 400} ${size}px ${FONT_STACK}`;
      s.color = this.palette.text;
      this.paintInput(zoneId);
    }
  }

  private paintInput(zoneId: string): void {
    const input = this.inputs.get(zoneId);
    if (!input) return;
    const zone = this.view.zone(zoneId);
    if (input.value !== zone.value) input.value = zone.value;
    input.disabled = zone.disabled;
    input.style.opacity = zone.disabled ? '0.6' : '1';
  }

  /* ── invalidation and drawing ────────────────────────────────────── */

  /**
   * Everything that can be activated, in reading order: action zones, then each item of an
   * action collection (0.4), laid out on the collection's grid. Ids: "zoneId" or "zoneId#key".
   */
  private targets(): Target[] {
    const out: Target[] = [];
    for (const zoneId of this.view.zoneIds) {
      const slot = this.layout.slots[zoneId];
      if (!slot) continue;
      const zone = this.view.zone(zoneId);
      if (zone.decl.kind === 'action') {
        out.push({ id: zoneId, zoneId, box: slot.box, label: zone.label, disabled: zone.disabled, busy: zone.busy, slot });
      } else if (zone.decl.kind === 'collection' && zone.decl.collection?.itemKind === 'action' && slot.grid) {
        const grid = slot.grid;
        (zone.state.items ?? []).forEach((item, i) => {
          out.push({ id: `${zoneId}#${item.key}`, zoneId, key: item.key, box: gridCell(slot.box, grid, i), label: typeof item.text === 'string' ? item.text : '', disabled: zone.disabled || item.disabled === true, busy: false, slot });
        });
      }
    }
    return out;
  }

  private bounds(id: string): Rect | null {
    if (id.includes('#')) {
      const t = this.drawnTargets.find((x) => x.id === id);
      return t ? inflate(t.box, 4) : null;
    }
    const zoneId = id;
    const slot = this.layout.slots[zoneId];
    if (!slot) return null;
    const box = inflate(slot.box, 4); // room for the focus ring
    return slot.label ? union(box, slot.label) : box;
  }

  private invalidate(base: Rect | 'full' | null, interact: Rect | 'full' | null): void {
    const add = (current: Dirty, next: Rect | 'full' | null): Dirty => {
      if (next === null) return current;
      if (next === 'full' || current === 'full') return 'full';
      return [...(current ?? []), next];
    };
    this.dirtyBase = add(this.dirtyBase, base);
    this.dirtyInteract = add(this.dirtyInteract, interact);
    // On demand only: one frame per batch of changes, none while idle.
    if (this.frame === 0 && this.scale) this.frame = requestAnimationFrame(() => this.flush()); // luxel-lint: raf-on-demand
  }

  private flush(): void {
    this.frame = 0;
    const base = this.dirtyBase;
    const interact = this.dirtyInteract;
    this.dirtyBase = null;
    this.dirtyInteract = null;
    if (base) this.draw(this.base, base, (ctx, region) => this.paintBase(ctx, region));
    if (interact) {
      const targets = this.targets();
      this.draw(this.interact, interact, (ctx, region) => {
        this.drawnTargets = targets;
        this.paintInteraction(ctx, region);
      });
      if (!this.bridge) this.interact.tabIndex = this.drawnTargets.length ? 0 : -1;
      if (this.focused?.includes('#') && !this.drawnTargets.some((t) => t.id === this.focused)) this.focused = null;
    }
    // Spinner: only while an action is in flight. When the event settles, update()
    // repaints it idle and this stops asking for frames (IDLE stays at 0).
    for (const t of this.drawnTargets) if (t.busy) this.invalidate(null, this.bounds(t.id));
  }

  private draw(canvas: HTMLCanvasElement, dirty: Rect[] | 'full', paint: (ctx: CanvasRenderingContext2D, region: Rect) => void): void {
    const ctx = canvas.getContext('2d');
    if (!ctx || !this.scale) return;
    const { scale, dpr } = this.scale;
    const { width, height } = this.layout;
    ctx.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
    const regions =
      dirty === 'full'
        ? [{ x: 0, y: 0, w: width, h: height }]
        : mergeRects(dirty)
            .map((r) => snap(r, width, height, 1 / (scale * dpr)))
            .filter((r): r is Rect => r !== null);
    for (const region of regions) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(region.x, region.y, region.w, region.h);
      ctx.clip();
      ctx.clearRect(region.x, region.y, region.w, region.h);
      paint(ctx, region);
      ctx.restore();
    }
  }

  private color(slot: VisualSlot | undefined, fallback: keyof Palette): string {
    return this.palette[slot?.color ? COLOR_TOKEN[slot.color] : fallback];
  }

  private paintBase(ctx: CanvasRenderingContext2D, region: Rect): void {
    const { layout } = this;
    if (this.forced || !this.templateReady || !this.template) {
      ctx.fillStyle = this.palette.canvas;
      ctx.fillRect(region.x, region.y, region.w, region.h);
      if (this.forced) {
        // The template is decoration: in forced colors draw only system-colored outlines.
        ctx.strokeStyle = this.palette.text;
        ctx.lineWidth = 1;
        for (const [zoneId, slot] of Object.entries(layout.slots)) {
          if (this.view.zone(zoneId).decl.kind === 'input') ctx.strokeRect(slot.box.x + 0.5, slot.box.y + 0.5, slot.box.w - 1, slot.box.h - 1);
        }
      }
    } else {
      const template = this.template;
      const sx = template.naturalWidth / layout.width || 1;
      const sy = template.naturalHeight / layout.height || 1;
      ctx.drawImage(template, region.x * sx, region.y * sy, region.w * sx, region.h * sy, region.x, region.y, region.w, region.h);
    }
    for (const zoneId of this.view.zoneIds) {
      const slot = layout.slots[zoneId];
      const bounds = this.bounds(zoneId);
      if (!slot || !bounds || !intersects(bounds, region)) continue;
      const zone = this.view.zone(zoneId);
      if (slot.label && zone.decl.label && zone.decl.kind !== 'text') {
        stampText(ctx, zone.decl.label, slot.label, {
          size: slot.labelFont?.size ?? 14,
          weight: slot.labelFont?.weight ?? 500,
          align: 'left',
          color: this.palette[slot.labelColor ? COLOR_TOKEN[slot.labelColor] : 'text'],
        });
      }
      const style = (size: number, weight: number, color: keyof Palette) => ({
        size: slot.font?.size ?? size,
        weight: slot.font?.weight ?? weight,
        align: slot.align ?? 'left',
        color: this.color(slot, color),
      });
      switch (zone.decl.kind) {
        case 'text':
          stampText(ctx, zone.label, slot.box, style(20, 600, 'text'));
          break;
        case 'money':
          stampText(ctx, zone.state.text ?? '', slot.box, style(32, 600, 'text'));
          break;
        case 'status': {
          const { status, text } = zone.state;
          if ((status === 'error' || status === 'success') && text) {
            ctx.fillStyle = this.palette[status === 'error' ? 'errorBg' : 'successBg'];
            ctx.beginPath();
            ctx.roundRect(slot.box.x, slot.box.y, slot.box.w, slot.box.h, 8);
            ctx.fill();
            if (this.forced) {
              ctx.strokeStyle = this.palette.text;
              ctx.stroke();
            }
            stampText(ctx, text, slot.box, { ...style(15, 400, status), color: this.palette[status] }, 14);
          }
          break;
        }
        case 'collection':
          // Action items live on the interaction layer; text items are stamped here.
          if (zone.decl.collection?.itemKind === 'text' && slot.grid) {
            (zone.state.items ?? []).forEach((item, i) => {
              stampText(ctx, typeof item.text === 'string' ? item.text : '', gridCell(slot.box, slot.grid as NonNullable<VisualSlot['grid']>, i), style(15, 400, 'text'), 4);
            });
          }
          break;
        default:
          break; // inputs are native; actions live on the interaction layer
      }
    }
  }

  private paintInteraction(ctx: CanvasRenderingContext2D, region: Rect): void {
    for (const { box, busy, disabled, id, label, slot } of this.drawnTargets) {
      if (!intersects(inflate(box, 4), region)) continue;
      ctx.globalAlpha = disabled ? 0.75 : 1;
      ctx.fillStyle = this.hover === id && !disabled ? this.palette.accentHover : this.palette.accent;
      ctx.beginPath();
      ctx.roundRect(box.x, box.y, box.w, box.h, 8);
      ctx.fill();
      if (this.forced) {
        ctx.strokeStyle = this.palette.onAccent;
        ctx.stroke();
      }
      const size = slot.font?.size ?? 16;
      const weight = slot.font?.weight ?? 600;
      let textBox = box;
      if (busy) {
        // Like the DOM's .spinner: a 1em ring with one quarter open, then a 0.5em gap, the
        // pair centred. It turns once per SPIN_MS while the action is busy (see flush).
        const r = size / 2 - 1;
        const gap = size / 2;
        ctx.font = fontFor({ size, weight });
        const group = size + gap + ctx.measureText(label).width;
        const cx = box.x + (box.w - group) / 2 + size / 2;
        const turn = this.reducedMotion ? SPIN_MS_REDUCED : SPIN_MS;
        const angle = ((performance.now() % turn) / turn) * Math.PI * 2;
        ctx.strokeStyle = this.palette.onAccent;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cx, box.y + box.h / 2, r, angle, angle + Math.PI * 1.5);
        ctx.stroke();
        textBox = { ...box, x: box.x + (size + gap) / 2 };
      }
      // 8 layout units of inner padding, like the DOM button's: wrapped labels never touch the edge.
      stampText(ctx, label, textBox, { size, weight, align: 'center', color: this.palette.onAccent }, 8);
      ctx.globalAlpha = 1;
    }
    if (this.focused) {
      const box = this.layout.slots[this.focused]?.box ?? this.drawnTargets.find((t) => t.id === this.focused)?.box;
      if (box && intersects(inflate(box, 4), region)) {
        ctx.strokeStyle = this.palette.focus;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(box.x - 2, box.y - 2, box.w + 4, box.h + 4, 10);
        ctx.stroke();
      }
    }
  }

  private setHover(zoneId: string | null): void {
    if (zoneId === this.hover) return;
    const before = this.hover;
    this.hover = zoneId;
    this.interact.style.cursor = zoneId ? 'pointer' : 'default';
    for (const id of [before, zoneId]) if (id) this.invalidate(null, this.bounds(id));
  }

  private setFocus(zoneId: string | null): void {
    if (zoneId === this.focused) return;
    const before = this.focused;
    this.focused = zoneId;
    for (const id of [before, zoneId]) if (id) this.invalidate(null, this.bounds(id));
  }

  /* ── renderer contract ───────────────────────────────────────────── */

  focus(zoneId: string): void {
    const input = this.inputs.get(zoneId);
    if (input) input.focus();
    else if (this.interact.tabIndex >= 0) this.interact.focus();
  }

  update(zoneIds: readonly string[]): void {
    for (const zoneId of zoneIds) {
      this.paintInput(zoneId);
      const bounds = this.bounds(zoneId);
      if (bounds) this.invalidate(bounds, bounds);
    }
    this.bridge?.update(zoneIds);
  }

  unmount(): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.drawnTargets = [];
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    this.bridge?.unmount();
    this.bridge = null;
    for (const canvas of [this.base, this.interact]) {
      if (!canvas) continue;
      canvas.width = 0; // release the backing store now, not at GC
      canvas.height = 0;
    }
    if (this.template) this.template.src = '';
    this.template = null;
    this.inputs.clear();
    this.wrapper?.remove();
  }
}

export function createVisualRendererModule(bridgeFactory: (() => SemanticBridge) | null): RendererModule {
  return {
    capability: { name: 'render.canvas', version: '1.0.0' },
    ...(bridgeFactory ? { provides: [{ name: 'a11y.semantic-bridge', version: '1.0.0' }] } : {}),
    available: () => {
      if (typeof document === 'undefined') return false;
      try {
        return document.createElement('canvas').getContext('2d') !== null;
      } catch {
        return false;
      }
    },
    supports: (manifest: StaticManifest) => readExtension(manifest, renderCanvas)?.ok === true,
    create: () => new VisualRenderer(bridgeFactory),
  };
}
