// Per-view CSS (Sprint 6, ADR-015): the compiler knows every element, class and attribute a view
// can ever show, the static template and every dynamic part the runtime may create (busy
// indicator, status messages, collection items). It keeps only the rules of the project's
// stylesheets that can match them, minifies the result, and the host either inlines it in the
// filled page (allowed by its hash in style-src) or links it as one hashed, public file.
//
// Public and without data: it is computed from the template and the stylesheets at build time.
// Conservative by design (like PurgeCSS): a selector is kept when every class, element and
// attribute it names can occur in the view; pseudo-classes and pseudo-elements never remove it.
import { transform } from 'esbuild';

/** What a view can show: element names, classes, attribute names and attribute=value pairs. */
export interface ViewVocabulary {
  tags: Set<string>;
  classes: Set<string>;
  attrs: Set<string>;
  /** "attr=value" for attributes whose values are known (closed set). */
  values: Set<string>;
  /** Attributes whose value varies (any value selector on them is kept). */
  openAttrs: Set<string>;
}

export function emptyVocabulary(): ViewVocabulary {
  return { tags: new Set(['html', 'body']), classes: new Set(), attrs: new Set(), values: new Set(), openAttrs: new Set() };
}

/** Adds what an HTML fragment (a compiled template, the page shell) contains. */
export function addHtml(vocabulary: ViewVocabulary, html: string): void {
  for (const tag of html.matchAll(/<([a-z][a-z0-9-]*)([^>]*)>/g)) {
    vocabulary.tags.add(tag[1] as string);
    for (const attr of (tag[2] as string).matchAll(/\s([a-z][a-z0-9-]*)(?:="([^"]*)")?/g)) {
      const name = attr[1] as string;
      vocabulary.attrs.add(name);
      if (attr[2] === undefined) continue;
      if (name === 'class') for (const c of (attr[2] as string).split(/\s+/)) if (c) vocabulary.classes.add(c);
      vocabulary.values.add(`${name}=${attr[2]}`);
    }
  }
}

/* ── a small, closed CSS tokenizer (rules, at-rules, blocks, strings, comments) ── */

interface Rule {
  kind: 'rule';
  selector: string;
  body: string;
}
interface AtRule {
  kind: 'at';
  prelude: string;
  /** Nested items (@media, @supports, @layer with a block), or raw text (@keyframes, @font-face). */
  items?: Item[];
  raw?: string;
}
type Item = Rule | AtRule;

function skipString(css: string, i: number): number {
  const quote = css[i];
  i += 1;
  while (i < css.length && css[i] !== quote) i += css[i] === '\\' ? 2 : 1;
  return i + 1;
}

/** Index of the "}" that closes the block opened at `open` (a "{"). */
function blockEnd(css: string, open: number): number {
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    const c = css[i];
    if (c === '"' || c === "'") i = skipString(css, i) - 1;
    else if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  throw new Error('unbalanced braces in stylesheet');
}

function stripComments(css: string): string {
  let out = '';
  for (let i = 0; i < css.length; i += 1) {
    const c = css[i];
    if (c === '"' || c === "'") {
      const end = skipString(css, i);
      out += css.slice(i, end);
      i = end - 1;
    } else if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end < 0 ? css.length : end + 1;
    } else out += c;
  }
  return out;
}

function parse(css: string): Item[] {
  const items: Item[] = [];
  let i = 0;
  while (i < css.length) {
    while (i < css.length && /\s/.test(css[i] as string)) i += 1;
    if (i >= css.length) break;
    // Prelude up to "{" or ";" (an at-rule without a block).
    let j = i;
    while (j < css.length && css[j] !== '{' && css[j] !== ';') j = css[j] === '"' || css[j] === "'" ? skipString(css, j) : j + 1;
    const prelude = css.slice(i, j).trim();
    if (css[j] === ';' || j >= css.length) {
      if (prelude) items.push({ kind: 'at', prelude, raw: `${prelude};` });
      i = j + 1;
      continue;
    }
    const end = blockEnd(css, j);
    const inner = css.slice(j + 1, end);
    if (prelude.startsWith('@')) {
      const name = /^@([a-z-]+)/.exec(prelude)?.[1] ?? '';
      if (['media', 'supports', 'layer', 'container'].includes(name)) items.push({ kind: 'at', prelude, items: parse(inner) });
      else items.push({ kind: 'at', prelude, raw: `${prelude}{${inner}}` });
    } else {
      items.push({ kind: 'rule', selector: prelude, body: inner });
    }
    i = end + 1;
  }
  return items;
}

/** Splits at top-level commas (not inside parentheses or brackets). */
function splitList(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < selector.length; i += 1) {
    const c = selector[i];
    if (c === '(' || c === '[') depth += 1;
    else if (c === ')' || c === ']') depth -= 1;
    else if (c === ',' && depth === 0) {
      parts.push(selector.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(selector.slice(start).trim());
  return parts.filter(Boolean);
}

/** Whether one complex selector can match something in the view. */
function canMatch(selector: string, v: ViewVocabulary): boolean {
  // Arguments of functional pseudo-classes (:not(), :is(), :where(), :has()) never remove a rule.
  let s = selector;
  for (let guard = 0; guard < 8 && /:[a-z-]+\(/.test(s); guard += 1) s = s.replace(/:[a-z-]+\([^()]*\)/g, '');
  for (const attr of s.matchAll(/\[\s*([a-z][a-z0-9-]*)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\s*\]/gi)) {
    const name = (attr[1] as string).toLowerCase();
    if (!v.attrs.has(name)) return false;
    const op = attr[2];
    const value = attr[3] ?? attr[4] ?? attr[5];
    if (op === '=' && value !== undefined && !v.openAttrs.has(name) && !v.values.has(`${name}=${value}`)) return false;
  }
  s = s.replace(/\[[^\]]*\]/g, '');
  for (const cls of s.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) if (!v.classes.has(cls[1] as string)) return false;
  s = s.replace(/::?[a-z-]+/g, '').replace(/[.#]-?[_a-zA-Z][\w-]*/g, '');
  for (const tag of s.matchAll(/(?:^|[\s>+~])([a-z][a-z0-9-]*)/g)) if (!v.tags.has(tag[1] as string)) return false;
  return true;
}

const ALWAYS = /^(:root|html|body|\*)/;

/** Pseudo-classes that need a person's input: never part of a first paint (Sprint 8). */
const INTERACTIVE = /:(hover|focus|focus-visible|focus-within|active)\b/;

function prune(items: Item[], v: ViewVocabulary, animations: Set<string>, interactive = true): Item[] {
  const out: Item[] = [];
  for (const item of items) {
    if (item.kind === 'rule') {
      const kept = splitList(item.selector).filter((sel) => (interactive || !INTERACTIVE.test(sel)) && (ALWAYS.test(sel) || canMatch(sel, v)));
      if (kept.length === 0) continue;
      for (const m of item.body.matchAll(/animation(?:-name)?\s*:\s*([^;]+)/g)) for (const word of (m[1] as string).split(/[\s,]+/)) animations.add(word);
      out.push({ kind: 'rule', selector: kept.join(','), body: item.body });
    } else if (item.items) {
      const inner = prune(item.items, v, animations, interactive);
      if (inner.length) out.push({ ...item, items: inner });
    } else {
      out.push(item);
    }
  }
  return out;
}

function print(items: Item[], animations: Set<string>): string {
  return items
    .filter((item) => {
      if (item.kind !== 'at' || item.items) return true;
      const keyframes = /^@(?:-webkit-)?keyframes\s+([\w-]+)/.exec(item.prelude);
      return !keyframes || animations.has(keyframes[1] as string);
    })
    .map((item) => (item.kind === 'rule' ? `${item.selector}{${item.body}}` : item.items ? `${item.prelude}{${print(item.items, animations)}}` : (item.raw as string)))
    .join('');
}

/** Declarations of a rule body (top level; custom property values hold no ";" in practice). */
const declarations = (body: string) =>
  body
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean);
const VAR_REF = /var\(\s*(--[\w-]+)/g;

/**
 * Sprint 8: drops custom properties no kept rule uses (directly, or through another custom property
 * that is used), as PurgeCSS's `variables` option does for the baselines' control variants.
 * `--luxel-*` stay: they are the runtime's own tokens (the Canvas renderer reads them).
 */
function pruneVariables(lists: Item[][]): Item[][] {
  const definitions = new Map<string, string[]>();
  const used = new Set<string>();
  const scan = (items: Item[]) => {
    for (const item of items) {
      if (item.kind === 'rule') {
        for (const d of declarations(item.body)) {
          const colon = d.indexOf(':');
          const prop = d.slice(0, colon).trim();
          const value = d.slice(colon + 1);
          if (prop.startsWith('--')) definitions.set(prop, [...(definitions.get(prop) ?? []), value]);
          else for (const m of value.matchAll(VAR_REF)) used.add(m[1] as string);
        }
      } else if (item.items) scan(item.items);
      else for (const m of (item.raw ?? '').matchAll(VAR_REF)) used.add(m[1] as string);
    }
  };
  for (const items of lists) scan(items);
  // Transitively: a used variable keeps the variables its value refers to.
  const queue = [...used];
  while (queue.length) {
    for (const value of definitions.get(queue.pop() as string) ?? []) {
      for (const m of value.matchAll(VAR_REF)) {
        const name = m[1] as string;
        if (!used.has(name)) {
          used.add(name);
          queue.push(name);
        }
      }
    }
  }
  const keep = (prop: string) => !prop.startsWith('--') || prop.startsWith('--luxel-') || used.has(prop);
  const rewrite = (items: Item[]): Item[] =>
    items.flatMap((item): Item[] => {
      if (item.kind === 'rule') {
        if (!item.body.includes('--')) return [item];
        const body = declarations(item.body)
          .filter((d) => keep(d.slice(0, d.indexOf(':')).trim()))
          .join(';');
        return body ? [{ ...item, body }] : [];
      }
      if (item.items) {
        const inner = rewrite(item.items);
        return inner.length ? [{ ...item, items: inner }] : [];
      }
      return [item];
    });
  return lists.map(rewrite);
}

/** The rules of `stylesheets` a view can use, minified. Deterministic: same input, same bytes. */
export async function viewCss(stylesheets: readonly string[], vocabulary: ViewVocabulary, options: { interactive?: boolean } = {}): Promise<string> {
  const animations = new Set<string>();
  const kept = pruneVariables(stylesheets.map((css) => prune(parse(stripComments(css)), vocabulary, animations, options.interactive !== false)));
  const text = kept.map((items) => print(items, animations)).join('\n');
  const result = await transform(text, { loader: 'css', minify: true, legalComments: 'none', charset: 'utf8', logLevel: 'silent' });
  return result.code.trimEnd();
}
