// The JSX runtime of Luxel views (`"jsxImportSource": "@luxel-framework/ui"`). It only records what was
// written: elements are plain objects that @luxel-framework/compiler reads at build time. Helper
// components (your own functions) are called by the compiler, not here, so their errors can be
// reported at the place they were used.
import { type LuxelElement, type LuxelNode, createElement, FRAGMENT } from './element.js';

export const Fragment = FRAGMENT;

export function jsx(type: unknown, props: Record<string, unknown> | null, key?: unknown): LuxelElement {
  return createElement(type, props, key, null);
}

export const jsxs = jsx;

/**
 * Types for TSX. There are no intrinsic elements: `<div>` or `<button>` is a type error, as in
 * the compiler (use <Stack as="div">, <Action>…), because the browser renders only what the
 * manifest grammar allows.
 */
export declare namespace JSX {
  type Element = LuxelElement;
  type ElementType = ((props: never) => LuxelNode) | typeof FRAGMENT;
  // biome-ignore lint/suspicious/noEmptyInterface: no intrinsic elements on purpose (see above).
  interface IntrinsicElements {}
  interface ElementChildrenAttribute {
    // biome-ignore lint/complexity/noBannedTypes: the TypeScript convention for this marker.
    children: {};
  }
  interface IntrinsicAttributes {
    /** Accepted for familiarity; Luxel identifies collection items with `itemKey`, not `key`. */
    key?: string | number;
  }
}
