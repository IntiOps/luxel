// Development JSX runtime: the same elements plus where each one was written, so compiler
// diagnostics can point at file:line:column. `luxel build` always compiles views this way.
import { type LuxelElement, createElement, FRAGMENT, type SourceLocation } from './element.js';

export type { JSX } from './jsx-runtime.js';

export const Fragment = FRAGMENT;

export function jsxDEV(type: unknown, props: Record<string, unknown> | null, key: unknown, _isStatic?: boolean, source?: SourceLocation): LuxelElement {
  return createElement(type, props, key, source ?? null);
}
