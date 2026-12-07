import type { MarkupElement, MarkupFragment } from '@luxel-framework/check/markup';
import type { Location } from './diagnostics.js';

export interface TransitionName {
  /** CSS identifiers are case-sensitive, and different escapes can spell the same name. */
  name: string;
  css: string;
  at: Location;
}

export interface NamedContainer extends TransitionName {
  /** Offset of the container's start tag in the compiled template. */
  offset: number;
}

export interface TransitionTarget {
  css: string;
  selector: string;
}

// CSS Syntax: an identifier starts with a name-start character, an escape, or two hyphens.
const cssEscape = String.raw`\\(?:[\da-fA-F]{1,6}(?:\r\n|[ \t\r\n\f])?|[^\da-fA-F\r\n\f])`;
// The non-ASCII ident code points in CSS Syntax Level 3.
const nonAscii = String.raw`\u00B7\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u037D\u037F-\u1FFF\u200C-\u200D\u203F-\u2040\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\u{10000}-\u{EFFFF}`;
const start = new RegExp(`--|-?(?:[a-zA-Z_${nonAscii}]|${cssEscape})`, 'uy');
const rest = new RegExp(`[a-zA-Z_0-9${nonAscii}-]+|${cssEscape}`, 'uy');
const escapes = new RegExp(cssEscape, 'gu');
const keywords = new Set(['root', 'auto', 'none', 'match-element', 'initial', 'inherit', 'unset', 'revert', 'revert-layer', 'revert-rule', 'default']);

function codePoint(escaped: string): number {
  const value = escaped.slice(1);
  const point = /^[\da-fA-F]/.test(value) ? Number.parseInt(value, 16) : (value.codePointAt(0) as number);
  return point === 0 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff) ? 0xfffd : point;
}

export function transitionName(value: unknown, at: Location): TransitionName | undefined {
  if (typeof value !== 'string') return undefined;
  // Commit to each escape before scanning the next chunk. A failed suffix cannot
  // make its hex digits backtrack into ordinary identifier characters.
  start.lastIndex = 0;
  if (!start.test(value)) return undefined;
  rest.lastIndex = start.lastIndex;
  while (rest.lastIndex < value.length) {
    if (!rest.test(value)) return undefined;
  }
  const name = value.replace(escapes, (match) => String.fromCodePoint(codePoint(match)));
  if (keywords.has(name.toLowerCase())) return undefined;
  const css = value.replace(escapes, (match) => `\\${codePoint(match).toString(16)} `);
  return { name, css, at };
}

/** Address named elements in the literal template without adding attributes or changing classes. */
export function transitionTargets(viewId: string, names: readonly NamedContainer[], fragment: MarkupFragment): TransitionTarget[] {
  const byOffset = new Map(names.map((name) => [name.offset, name]));
  const targets: TransitionTarget[] = [];
  const walk = (parent: MarkupFragment | MarkupElement, prefix: string): void => {
    const counts = new Map<string, number>();
    for (const node of parent.childNodes) {
      // Slots and their contents cannot contain a named container. Exclude zone elements and
      // logout forms from the sibling count so the address also works in dynamic DOM projection.
      if (!('tagName' in node) || node.attrs.some(({ name }) => name === 'data-zone' || name === 'action')) continue;
      const tag = node.tagName;
      const position = (counts.get(tag) ?? 0) + 1;
      counts.set(tag, position);
      // A visual renderer may replace the root with its own surface.
      const selector = parent === fragment
        ? `${prefix}>${tag}:first-child:not([data-luxel-surface])`
        : `${prefix}>:nth-child(${position} of ${tag}:not([data-zone],[action]))`;
      const name = byOffset.get(node.sourceCodeLocation?.startOffset ?? -1);
      if (name) targets.push({ css: name.css, selector });
      walk(node, selector);
    }
  };
  walk(fragment, `[data-luxel-context][data-luxel-view="${viewId}"]`);
  return targets;
}

export function transitionCss(targets: readonly TransitionTarget[]): string {
  // Naming an element creates a stacking context, so match only during capture and animation.
  const named = targets.map(({ selector, css }) => `:root:active-view-transition :where(${selector}){view-transition-name:${css}}`).join('');
  // No pending-feedback rule (0.2.0-beta.1, review round 3; GAPS.md): the runtime marks every action
  // of the view busy while any request of the view is in flight, a hidden poll included, so no
  // selector can tell the form the user submitted from the others. Everything in this sheet is
  // inside the motion query.
  return `@media(prefers-reduced-motion:no-preference){@view-transition{navigation:auto}${named}}`;
}
