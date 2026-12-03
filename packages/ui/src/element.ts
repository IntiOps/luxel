// The build-time element model. A view's JSX turns into these plain objects in Node, when the
// compiler runs the view; @luxel-framework/compiler reads them and writes VSA manifests. None of this
// code, and no code of the app, ever reaches the browser.
//
// Everything is identified by registered symbols (Symbol.for), not by object identity, so the
// compiler recognizes elements even when the view bundle carries its own copy of this package.

/** Marks an element object. */
export const ELEMENT: unique symbol = Symbol.for('luxel.element') as never;
/** Marks an @luxel-framework/ui component function; the value is the component's name. */
export const COMPONENT: unique symbol = Symbol.for('luxel.component') as never;
/** The JSX fragment (`<>…</>`). */
export const FRAGMENT: unique symbol = Symbol.for('luxel.fragment') as never;
/** Marks a reference to a field of a collection item; the value is the field name. */
export const ITEM_FIELD: unique symbol = Symbol.for('luxel.item-field') as never;

/** Where an element was written: file (relative to the project), 1-based line and column. */
export interface SourceLocation {
  fileName: string;
  lineNumber: number;
  columnNumber: number;
}

/** What a JSX expression evaluates to at build time. */
export interface LuxelElement {
  readonly $$typeof: typeof ELEMENT;
  readonly type: unknown;
  readonly props: Readonly<Record<string, unknown>>;
  readonly key: string | null;
  /** Present when the view is compiled in development mode (always, in `luxel build`). */
  readonly source: SourceLocation | null;
}

/**
 * A field of a collection item, as seen from the item template. It is a placeholder for state
 * the server sends: it can be placed (`{device.label}`, `param={device.id}`) but not computed
 * with at build time (no `${device.label}`, no `device.label.toUpperCase()`).
 */
export interface ItemField {
  readonly [ITEM_FIELD]: string;
}

/** Anything a component accepts as a child. Arrays come from `.map()` over static data. */
export type LuxelNode = LuxelElement | string | number | boolean | null | undefined | ItemField | readonly LuxelNode[];

export function createElement(type: unknown, props: Record<string, unknown> | null, key: unknown, source: SourceLocation | null): LuxelElement {
  return {
    $$typeof: ELEMENT,
    type,
    props: props ?? {},
    key: key === undefined || key === null ? null : String(key),
    source: source ?? null,
  };
}

export function isElement(value: unknown): value is LuxelElement {
  return typeof value === 'object' && value !== null && (value as { $$typeof?: unknown }).$$typeof === ELEMENT;
}

export function isItemField(value: unknown): value is ItemField {
  return typeof value === 'object' && value !== null && typeof (value as Partial<ItemField>)[ITEM_FIELD] === 'string';
}

/** The @luxel-framework/ui component name of a JSX type, or null when it is not one of ours. */
export function componentName(type: unknown): string | null {
  if (typeof type !== 'function') return null;
  const name = (type as unknown as { [COMPONENT]?: unknown })[COMPONENT];
  return typeof name === 'string' ? name : null;
}
