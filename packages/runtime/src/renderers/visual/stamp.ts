// Text stamping for Luxel Visual: every overlay is painted with fillText into
// a slot from the manifest (decision 8: never markup). Pure apart from the 2D
// context it is given, so it is unit-tested with a recording fake.
import { type Rect, wrapText } from './geometry.js';

/** The subset of CanvasRenderingContext2D the stamper uses. */
export interface StampContext {
  font: string;
  fillStyle: string | CanvasGradient | CanvasPattern;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
}

export interface TextStyle {
  size: number;
  weight: number;
  align: 'left' | 'center' | 'right';
  color: string;
}

export const FONT_STACK = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

export const fontFor = (style: Pick<TextStyle, 'size' | 'weight'>): string => `${style.weight} ${style.size}px ${FONT_STACK}`;

/**
 * Stamps `text` inside `box`: wrapped to its width, vertically centred when it
 * fits, clipped to the lines that fit otherwise. Returns the lines drawn.
 */
export function stampText(ctx: StampContext, text: string, box: Rect, style: TextStyle, padding = 0): string[] {
  if (!text) return [];
  ctx.font = fontFor(style);
  ctx.fillStyle = style.color;
  ctx.textBaseline = 'middle';
  ctx.textAlign = style.align;
  const inner = { x: box.x + padding, y: box.y, w: Math.max(1, box.w - 2 * padding), h: box.h };
  const lineHeight = Math.round(style.size * 1.35);
  const all = wrapText(text, inner.w, (s) => ctx.measureText(s).width);
  const fit = Math.max(1, Math.floor(inner.h / lineHeight));
  const lines = all.slice(0, fit);
  const blockHeight = lines.length * lineHeight;
  const top = inner.y + Math.max(0, (inner.h - blockHeight) / 2);
  const x = style.align === 'left' ? inner.x : style.align === 'right' ? inner.x + inner.w : inner.x + inner.w / 2;
  lines.forEach((line, index) => {
    ctx.fillText(line, x, top + lineHeight * index + lineHeight / 2);
  });
  return lines;
}
