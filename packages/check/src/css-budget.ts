// Sprint 12.1 (H-INLINE-BUDGET, ADR-059): how much CSS a page may carry inline. The compiler (which writes a
// page's critical CSS when its whole CSS is over the budget) and luxel-host (which inlines the whole CSS, or
// the critical part and loads the rest after the paint, or links it) must take the same decision, so both
// read it here.
//
// `measure` is what the budget counts: 'brotli' (the bytes the CSS adds to the compressed page: Brotli at
// quality 11, as luxel-host compresses static pages and public files) or 'raw' (its UTF-8 bytes, the rule of
// Sprints 8–12). LUXEL_CSS_INLINE_LIMIT and LUXEL_CSS_INLINE_MEASURE override luxel.config for measurements;
// set them for the build and the host alike.
import { brotliCompressSync, constants } from 'node:zlib';

export type InlineMeasure = 'brotli' | 'raw';
export interface InlineBudget {
  limit: number;
  measure: InlineMeasure;
}

/** The default budget (ADR-059). */
export const DEFAULT_INLINE_BUDGET: Readonly<InlineBudget> = Object.freeze({ limit: 8192, measure: 'brotli' });

/** The budget of a project: luxel.config's `css`, then the environment overrides, then the default. */
export function inlineBudget(css: { inlineLimit?: number; inlineMeasure?: InlineMeasure } | undefined, env: Record<string, string | undefined> = process.env): InlineBudget {
  const envLimit = env['LUXEL_CSS_INLINE_LIMIT'];
  const envMeasure = env['LUXEL_CSS_INLINE_MEASURE'];
  const limit = envLimit !== undefined && envLimit !== '' ? Number(envLimit) : (css?.inlineLimit ?? DEFAULT_INLINE_BUDGET.limit);
  const measure = envMeasure !== undefined && envMeasure !== '' ? envMeasure : (css?.inlineMeasure ?? DEFAULT_INLINE_BUDGET.measure);
  if (!Number.isInteger(limit) || limit < 0 || limit > 1_048_576) throw new Error(`css.inlineLimit must be an integer number of bytes from 0 to 1048576 (got ${String(limit)})`);
  if (measure !== 'brotli' && measure !== 'raw') throw new Error(`css.inlineMeasure must be "brotli" or "raw" (got ${String(measure)})`);
  return { limit, measure };
}

const sized = new Map<string, number>();

/** The size of `css` as the budget counts it (Brotli sizes are cached by content). */
export function inlineSize(css: string | Uint8Array, measure: InlineMeasure): number {
  const bytes = typeof css === 'string' ? Buffer.from(css) : Buffer.from(css.buffer, css.byteOffset, css.byteLength);
  if (measure === 'raw') return bytes.length;
  const key = bytes.toString('latin1');
  let size = sized.get(key);
  if (size === undefined) {
    size = brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
    if (sized.size > 4096) sized.clear();
    sized.set(key, size);
  }
  return size;
}

/** True when `css` fits the budget. */
export const fitsInline = (css: string | Uint8Array, budget: InlineBudget): boolean => inlineSize(css, budget.measure) <= budget.limit;
