// Extension render.canvas@1 (VSA-0003): what Luxel Visual needs to paint a
// view: an SVG template (loaded as an image, never parsed) and one slot per
// zone. Only the render.canvas implementer reads it; the core sees an opaque
// payload (decision 6).
import type { ExtensionGrammar } from '../extension.js';
import { ID, LIMITS } from '../grammar.js';
import type { StaticManifest } from '../messages.js';
import { type Check, fail, integer, object, oneOf, opt, record, req, run, url } from '../schema.js';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type VisualColor = 'text' | 'muted' | 'accent' | 'on-accent' | 'success' | 'error';

/** CSS font weight: 100–900 in steps of 50. */
export interface VisualFont {
  size: number;
  weight: number;
}

export interface VisualSlot {
  /** Where the zone is painted (and, for inputs and actions, hit-tested). */
  box: Rect;
  /** Where the zone's label is stamped, if it has one. */
  label?: Rect;
  font?: VisualFont;
  align?: 'left' | 'center' | 'right';
  color?: VisualColor;
  /** Style of the stamped label (default 14 px, 500, "text"). */
  labelFont?: VisualFont;
  labelColor?: VisualColor;
  /** Text zones: heading level for the semantic bridge (Accessible profile). */
  heading?: 1 | 2;
  /**
   * Collection zones only (0.4): items are laid out in a grid that starts at box.x/box.y,
   * row by row; the whole grid (maxItems) must fit inside `box`.
   */
  grid?: VisualGrid;
}

export interface VisualGrid {
  columns: number;
  itemW: number;
  itemH: number;
  gapX: number;
  gapY: number;
}

export interface VisualLayout {
  /** Same-origin path of the SVG drawn as the base layer (loaded as an image, never parsed). */
  template: string;
  width: number;
  height: number;
  slots: Record<string, VisualSlot>;
}

export const RENDER_CANVAS_KEY = 'render.canvas@1';

const rect = object({ x: req(integer(0, 4096)), y: req(integer(0, 4096)), w: req(integer(1, 4096)), h: req(integer(1, 4096)) });
const color = oneOf(['text', 'muted', 'accent', 'on-accent', 'success', 'error']);

const font = object({
  size: req(integer(8, 96)),
  weight: req((value, path, errors) => {
    integer(100, 900)(value, path, errors);
    if (typeof value === 'number' && value % 50 !== 0) fail(errors, path, 'must be a multiple of 50');
  }),
});

const slot = object({
  box: req(rect),
  label: opt(rect),
  font: opt(font),
  align: opt(oneOf(['left', 'center', 'right'])),
  color: opt(color),
  labelFont: opt(font),
  labelColor: opt(color),
  heading: opt(integer(1, 2)),
  grid: opt(
    object({
      columns: req(integer(1, 12)),
      itemW: req(integer(1, 4096)),
      itemH: req(integer(1, 4096)),
      gapX: req(integer(0, 256)),
      gapY: req(integer(0, 256)),
    }),
  ),
});

/** The template is loaded as an image, never parsed: a same-origin .svg path only. */
const templatePath: Check = (value, path, errors) => {
  url(value, path, errors);
  if (typeof value === 'string' && (!value.startsWith('/') || !/\.svg$/.test(value))) {
    fail(errors, path, 'must be a same-origin path to an .svg file');
  }
};

const layout = (manifest: StaticManifest): Check =>
  object(
    {
      template: req(templatePath),
      width: req(integer(1, 4096)),
      height: req(integer(1, 4096)),
      slots: req(record(ID, slot, LIMITS.maxZones)),
    },
    (value, path, errors) => {
      const kindOf = new Map(manifest.zones.map((z) => [z.zoneId, z.kind]));
      const maxItemsOf = new Map(manifest.zones.map((z) => [z.zoneId, z.collection?.maxItems ?? 0]));
      const width = value['width'] as number;
      const height = value['height'] as number;
      for (const [zoneId, s] of Object.entries(value['slots'] as Record<string, VisualSlot>)) {
        if (!kindOf.has(zoneId)) fail(errors, `${path}.slots.${zoneId}`, 'unknown zone');
        if (s.heading !== undefined && kindOf.get(zoneId) !== 'text') fail(errors, `${path}.slots.${zoneId}.heading`, 'only for text zones');
        if ((kindOf.get(zoneId) === 'collection') !== (s.grid !== undefined)) {
          fail(errors, `${path}.slots.${zoneId}.grid`, 'required for collection zones, forbidden for others');
        } else if (s.grid) {
          const g = s.grid;
          const rows = Math.ceil((maxItemsOf.get(zoneId) ?? 0) / g.columns);
          const w = g.columns * g.itemW + (g.columns - 1) * g.gapX;
          const h = rows * g.itemH + Math.max(0, rows - 1) * g.gapY;
          if (w > s.box.w || h > s.box.h) fail(errors, `${path}.slots.${zoneId}.grid`, `the grid for maxItems (${w}×${h}) does not fit in the box`);
        }
        for (const part of ['box', 'label'] as const) {
          const r = s[part];
          if (r && (r.x + r.w > width || r.y + r.h > height)) fail(errors, `${path}.slots.${zoneId}.${part}`, 'outside the canvas');
        }
      }
    },
  );

export const renderCanvas: ExtensionGrammar<VisualLayout> = {
  key: RENDER_CANVAS_KEY,
  validate: (payload, manifest) => run<VisualLayout>(layout(manifest), payload),
};
