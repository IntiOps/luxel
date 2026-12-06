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
import { CssNestingError } from './diagnostics.js';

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

const WHITESPACE = /[ \t\r\n\f]/;
const NEWLINE = /[\r\n\f]/;
const NAME_CHARACTER = /[\w\u0080-\uFFFF-]/;
const ESCAPES = /\\(?:([0-9a-f]{1,6})(?:\r\n|[ \t\r\n\f])?|(\r\n|[\s\S])|$)/gi;
const ESCAPE_AT = new RegExp(ESCAPES.source, 'iy');

function skipWhitespace(css: string, i: number): number {
  while (WHITESPACE.test(css[i] ?? '')) i += 1;
  return i;
}

function skipEscape(css: string, i: number): number {
  ESCAPE_AT.lastIndex = i;
  ESCAPE_AT.test(css);
  return ESCAPE_AT.lastIndex;
}

function skipString(css: string, i: number): number {
  const quote = css[i];
  i += 1;
  while (i < css.length && css[i] !== quote && !NEWLINE.test(css[i] as string)) i = css[i] === '\\' ? skipEscape(css, i) : i + 1;
  return css[i] === quote ? i + 1 : i;
}

function skipName(css: string, i: number): number {
  while (i < css.length) {
    const c = css[i] as string;
    if (NAME_CHARACTER.test(c)) i += 1;
    else if (c === '\\' && i + 1 < css.length && !NEWLINE.test(css[i + 1] as string)) i = skipEscape(css, i);
    else break;
  }
  return i;
}

function unescapeName(name: string): string {
  return name.replace(ESCAPES, (_, hex: string | undefined, escaped: string | undefined) => {
    if (hex === undefined) return NEWLINE.test(escaped ?? '') ? '' : (escaped ?? '\uFFFD');
    const code = Number.parseInt(hex, 16);
    return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? '\uFFFD' : String.fromCodePoint(code);
  });
}

function skipUrl(css: string, open: number): number | undefined {
  let i = skipWhitespace(css, open + 1);
  if (css[i] === '"' || css[i] === "'") {
    i = skipWhitespace(css, skipString(css, i));
    // A quoted URL can also be a function with modifiers. Scan those as ordinary component values.
    return css[i] === ')' ? i + 1 : undefined;
  }
  while (i < css.length && css[i] !== ')') i = css[i] === '\\' ? skipEscape(css, i) : i + 1;
  return Math.min(i + 1, css.length);
}

interface CssToken {
  kind: 'name' | 'hash' | 'at-keyword' | 'string' | 'url' | 'comment' | 'delimiter';
  start: number;
  end: number;
}

/** Reads the tokens needed to distinguish names and delimiters from literal CSS text. */
function* cssTokens(css: string, i = 0): Generator<CssToken> {
  i = skipWhitespace(css, i);
  while (i < css.length) {
    const c = css[i];
    const start = i;
    let kind: CssToken['kind'] = 'delimiter';
    if (c === '"' || c === "'") {
      kind = 'string';
      i = skipString(css, i);
    } else if (c === '/' && css[i + 1] === '*') {
      kind = 'comment';
      const end = css.indexOf('*/', i + 2);
      i = end < 0 ? css.length : end + 2;
    } else {
      const nameStart = c === '#' || c === '@' ? i + 1 : i;
      i = skipName(css, nameStart);
      if (i === nameStart) i = start + 1;
      else if (c === '#') kind = 'hash';
      else if (c === '@') kind = 'at-keyword';
      else {
        kind = 'name';
        if (css[i] === '(' && unescapeName(css.slice(start, i)).toLowerCase() === 'url') {
          const end = skipUrl(css, i);
          if (end !== undefined) {
            kind = 'url';
            i = end;
          }
        }
      }
    }
    yield { kind, start, end: i };
    i = skipWhitespace(css, i);
  }
}

function tokenName(css: string, token: CssToken): string {
  return unescapeName(token.kind === 'string' ? css.slice(token.start + 1, token.end - 1) : css.slice(token.start, token.end));
}

/** Consume a leaf block from the stylesheet's token stream. */
function blockEnd(css: string, tokens: Iterator<CssToken>): number {
  let depth = 1;
  for (let next = tokens.next(); !next.done; next = tokens.next()) {
    const token = next.value;
    if (token.kind !== 'delimiter') continue;
    const c = css[token.start];
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return token.start;
    }
  }
  throw new Error('unbalanced braces in stylesheet');
}

function stripComments(css: string): string {
  if (!css.includes('/*')) return css;
  let out = '';
  let start = 0;
  for (const token of cssTokens(css)) {
    if (token.kind !== 'comment') continue;
    out += css.slice(start, token.start);
    start = token.end;
  }
  return out + css.slice(start);
}

// Bounds the recursive pruning and printing passes as well as the parser's group stack.
const MAX_GROUP_DEPTH = 64;
const GROUP_RULES = new Set(['media', 'supports', 'layer', 'container']);

/** Walk each group and its children in one pass over the shared token stream. */
function parse(css: string, stylesheet: number): Item[] {
  const root: Item[] = [];
  const parents: Item[][] = [];
  const closers: string[] = [];
  const tokens = cssTokens(css);
  let items = root;
  let start = 0;
  for (const token of tokens) {
    if (token.kind !== 'delimiter') continue;
    const c = css[token.start];
    if (c === '(') closers.push(')');
    else if (c === '[') closers.push(']');
    else if (c === '{' && closers.length) closers.push('}');
    else if (c === closers.at(-1)) closers.pop();
    if (closers.length || (c !== '{' && c !== '}' && c !== ';')) continue;

    const prelude = css.slice(start, token.start).trim();
    start = token.end;
    if (c !== '{') {
      if (prelude) items.push({ kind: 'at', prelude, raw: `${prelude};` });
      if (c === '}') {
        const parent = parents.pop();
        if (!parent) throw new Error('unbalanced braces in stylesheet');
        items = parent;
      }
      continue;
    }

    const name = prelude.startsWith('@') ? prelude.slice(1, skipName(prelude, 1)).toLowerCase() : '';
    if (GROUP_RULES.has(name)) {
      if (parents.length === MAX_GROUP_DEPTH) throw new CssNestingError(stylesheet, MAX_GROUP_DEPTH);
      const children: Item[] = [];
      items.push({ kind: 'at', prelude, items: children });
      parents.push(items);
      items = children;
      continue;
    }

    const end = blockEnd(css, tokens);
    if (prelude.startsWith('@')) {
      items.push({ kind: 'at', prelude, raw: `${prelude}{${css.slice(start, end)}}` });
    } else {
      items.push({ kind: 'rule', selector: prelude, body: css.slice(start, end) });
    }
    start = end + 1;
  }
  if (parents.length) throw new Error('unbalanced braces in stylesheet');
  const prelude = css.slice(start).trim();
  if (prelude) root.push({ kind: 'at', prelude, raw: `${prelude};` });
  return root;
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
      for (const { name, value } of declarations(item.body)) {
        if (/^(?:-webkit-)?animation(?:-name)?$/i.test(name)) collectAnimationNames(value, animations);
      }
      out.push({ kind: 'rule', selector: kept.join(','), body: item.body });
    } else if (item.items) {
      out.push({ ...item, items: prune(item.items, v, animations, interactive) });
    } else {
      out.push(item);
    }
  }
  return out;
}

function print(items: Item[]): string {
  return items
    .map((item) => (item.kind === 'rule' ? `${item.selector}{${item.body}}` : item.items ? `${item.prelude}{${print(item.items)}}` : (item.raw as string)))
    .join('');
}

function collectAnimationNames(value: string, animations: Set<string>): void {
  const contexts: ('animation' | 'variable' | 'other')[] = ['animation'];
  let variableOpen = -1;
  for (const token of cssTokens(value)) {
    const context = contexts.at(-1);
    if (token.kind === 'delimiter') {
      const c = value[token.start];
      if (c === '(') contexts.push(token.start === variableOpen ? 'variable' : 'other');
      else if (c === ')' && contexts.length > 1) contexts.pop();
      else if (c === ',' && context === 'variable') contexts[contexts.length - 1] = 'animation';
      else if (c === '!' && contexts.length === 1) break;
    } else if (context === 'animation') {
      if (token.kind === 'string' || (token.kind === 'name' && value[token.end] !== '(')) animations.add(tokenName(value, token));
      else if (isVarFunction(value, token) && variableArgument(value, token.end)) variableOpen = token.end;
    }
  }
}

function isVarFunction(value: string, token: CssToken): boolean {
  return token.kind === 'name' && value[token.end] === '(' && tokenName(value, token).toLowerCase() === 'var';
}

function variableArgument(value: string, open: number): string | undefined {
  const start = skipWhitespace(value, open + 1);
  const end = skipName(value, start);
  const next = value[skipWhitespace(value, end)];
  if (end === start || (next !== ',' && next !== ')')) return undefined;
  const property = unescapeName(value.slice(start, end));
  return property.startsWith('--') ? property : undefined;
}

/** Read function tokens, skipping strings and literal URLs that happen to contain `var(`. */
function* variableReferences(value: string): Generator<string> {
  let invalidOpen = -1;
  let invalidDepth = 0;
  for (const token of cssTokens(value)) {
    if (token.kind === 'delimiter') {
      const c = value[token.start];
      if (c === '(' && (invalidDepth || token.start === invalidOpen)) invalidDepth += 1;
      else if (c === ')' && invalidDepth) invalidDepth -= 1;
    } else if (!invalidDepth && isVarFunction(value, token)) {
      const property = variableArgument(value, token.end);
      if (property) yield property;
      // A malformed first argument makes this entire var() invalid, including its fallback.
      else invalidOpen = token.end;
    }
  }
}

function readDeclaration(body: string, start: number, end: number, colon: number) {
  const text = body.slice(start, end);
  if (!text.trim()) return undefined;
  const nameStart = skipWhitespace(body, start);
  const nameEnd = skipName(body, nameStart);
  const candidate = unescapeName(body.slice(nameStart, nameEnd));
  const valid = skipWhitespace(body, nameEnd) === colon;
  if (!valid && candidate.startsWith('--')) return undefined;
  const name = valid ? candidate : '';
  return { name, value: body.slice(colon < 0 ? start : colon + 1, end), text };
}

/** Split declarations at top-level delimiters, leaving strings and component values intact. */
function* declarations(body: string): Generator<{ name: string; value: string; text: string }> {
  const closers: string[] = [];
  let start = 0;
  let colon = -1;
  for (const token of cssTokens(body)) {
    if (token.kind !== 'delimiter') continue;
    const i = token.start;
    const char = body[i];
    if (char === '(') closers.push(')');
    else if (char === '[') closers.push(']');
    else if (char === '{') closers.push('}');
    else if (char === closers.at(-1)) closers.pop();
    else if (char === ':' && closers.length === 0 && colon < 0) colon = i;
    else if (char === ';' && closers.length === 0) {
      const declaration = readDeclaration(body, start, i, colon);
      if (declaration) yield declaration;
      start = i + 1;
      colon = -1;
    }
  }
  const declaration = readDeclaration(body, start, body.length, colon);
  if (declaration) yield declaration;
}

/**
 * Sprint 8: drops custom properties no kept rule uses (directly, or through another custom property
 * that is used), as PurgeCSS's `variables` option does for the baselines' control variants.
 * `--luxel-*` stay: they are the runtime's own tokens (the Canvas renderer reads them).
 */
function pruneVariables(lists: Item[][], animations: Set<string>): Item[][] {
  const dependencies = new Map<string, Set<string>>();
  const used = new Set<string>();
  const isKept = (item: AtRule): boolean => {
    const keyframes = /^@(?:-webkit-)?keyframes(?=[ \t\r\n\f"'])/i.exec(item.prelude)?.[0];
    if (keyframes === undefined) return true;
    const token = cssTokens(item.prelude, keyframes.length).next().value;
    return !token || (token.kind !== 'name' && token.kind !== 'string') || animations.has(tokenName(item.prelude, token));
  };
  const scan = (items: Item[]) => {
    for (const item of items) {
      if (item.kind === 'rule') {
        for (const { name, value } of declarations(item.body)) {
          if (name.startsWith('--') && !name.startsWith('--luxel-')) {
            const refs = dependencies.get(name) ?? new Set<string>();
            for (const ref of variableReferences(value)) refs.add(ref);
            dependencies.set(name, refs);
          } else {
            for (const ref of variableReferences(value)) used.add(ref);
          }
        }
      } else if (item.items) scan(item.items);
      else if (item.raw && isKept(item)) for (const ref of variableReferences(item.raw)) used.add(ref);
    }
  };
  for (const items of lists) scan(items);
  // Transitively: a used variable keeps the variables its value refers to.
  const queue = [...used];
  while (queue.length) {
    for (const name of dependencies.get(queue.pop() as string) ?? []) {
      if (!used.has(name)) {
        used.add(name);
        queue.push(name);
      }
    }
  }
  const keep = (prop: string) => !prop.startsWith('--') || prop.startsWith('--luxel-') || used.has(prop);
  const rewrite = (items: Item[]): Item[] =>
    items.flatMap((item): Item[] => {
      if (item.kind === 'rule') {
        if (!item.body.includes('--') && !item.body.includes('\\')) return [item];
        const body = [...declarations(item.body)]
          .filter(({ name }) => keep(name))
          .map(({ text }) => text)
          .join(';');
        return body ? [{ ...item, body }] : [];
      }
      if (item.items) {
        const inner = rewrite(item.items);
        // Even an empty named layer establishes its position in the cascade.
        return inner.length || /^@layer\s+\S/i.test(item.prelude) ? [{ ...item, items: inner }] : [];
      }
      return isKept(item) ? [item] : [];
    });
  return lists.map(rewrite);
}

/** The rules of `stylesheets` a view can use, minified. Deterministic: same input, same bytes. */
export async function viewCss(stylesheets: readonly string[], vocabulary: ViewVocabulary, options: { interactive?: boolean } = {}): Promise<string> {
  const animations = new Set<string>();
  const rules = stylesheets.map((css, index) => prune(parse(stripComments(css), index), vocabulary, animations, options.interactive !== false));
  const text = pruneVariables(rules, animations).map(print).join('\n');
  const result = await transform(text, { loader: 'css', minify: true, legalComments: 'none', charset: 'utf8', logLevel: 'silent' });
  return result.code.trimEnd();
}
