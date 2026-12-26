// The structural markup check (Sprint 12, SEC-MARKUP, ADR-054). Compiled templates, the static parts
// of collection items and the children of number lists are parsed with a conformant HTML5 parser
// (parse5) and the tree it builds is walked against allowlists: elements per namespace, attributes per
// element, a value rule per attribute. Character references, case, "/" between attributes, unquoted
// values and foreign content are therefore seen exactly as the tokenizer sees them; nothing here
// matches patterns in the source text.
//
// On top of the allowlists, the markup must be "literal": the tree the parser builds must be the
// markup as written, token for token. Every element comes from its own start tag and (unless void)
// is closed by its own end tag, nothing is implied, ignored, moved (foster parenting), cloned
// (adoption agency) or reported as a parse error, and the start tags, texts and end tags, read in
// tree order, cover the input exactly. Markup that relies on the parser's error recovery is where
// parsers (and their versions) disagree, so it is refused rather than interpreted. The compiler only
// writes literal markup. For the same reason only unambiguous character references are accepted.
//
// Holes (collection items, number lists) are checked as the projector fills them: assembled with typed
// sample values and parsed in the element they are written into; filled with escaped hostile data, the
// tree must keep exactly the same shape.
//
// Dependency boundary (ADR-054): this module and parse5 are used at build time (the compiler,
// `luxel check`), by luxel-host at start-up and by the screen-test harness (`luxel test`, which reads
// a served page with parseDocument), never by the runtime. @luxel-framework/protocol does not import
// it (the runtime depends on the protocol).
import { FIELD_NAME, ID, ITEM_KEY } from '@luxel-framework/protocol';
import type { CollectionSlot, ItemPart, NumbersSlot, SlotMap } from '@luxel-framework/protocol/ext/projection-slots';
import { type DefaultTreeAdapterTypes, parse, parseFragment } from 'parse5';
import { ROUTE_PATH } from './routes.js';

type Node = DefaultTreeAdapterTypes.Node;
type ParentNode = DefaultTreeAdapterTypes.ParentNode;
type Element = DefaultTreeAdapterTypes.Element;
type TextNode = DefaultTreeAdapterTypes.TextNode;
type Template = DefaultTreeAdapterTypes.Template;
export type MarkupFragment = DefaultTreeAdapterTypes.DocumentFragment;
export type MarkupElement = Element;
export type MarkupDocument = DefaultTreeAdapterTypes.Document;
export type MarkupNode = Node;

export const HTML_NS = 'http://www.w3.org/1999/xhtml';
export const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * How an attribute's value (decoded by the tokenizer) is checked. Positive value grammars of the
 * allowlist: none of them is a list of forbidden patterns.
 *   text     any text (inert attributes: class lists aside, labels, placeholders, input values)
 *   boolean  a boolean attribute: present with an empty value
 *   class    class tokens, as the compiler accepts them
 *   ident    an element id or a label's `for` (`<view>-<field>`)
 *   zone     a zone id
 *   field    a field name
 *   key      an item key
 *   int      a non-negative integer
 *   marks    slot marks of a row (`t0 e1 v2 n3`)
 *   numbers  numbers separated by single spaces (SVG geometry)
 *   view     a view id as a link's address (Sprint 12.1, ADR-058): relative to the page, so it holds no
 *            scheme, host, path, query or fragment (no ":", "/", ".", "?" or "#" can match).
 *            Sprint 12.3 (C5): when the caller gives the app's route table (`MarkupOptions.routes`), also
 *            one of that table's paths, exactly: an absolute path of this app, fixed at build. Without a
 *            table no path is accepted, and no grammar of paths is: only membership in the closed set.
 *   a list   one of these exact values
 */
export type ValueRule = 'text' | 'boolean' | 'class' | 'ident' | 'zone' | 'field' | 'key' | 'int' | 'marks' | 'numbers' | 'view' | readonly string[];

export interface ElementRule {
  attrs: Readonly<Record<string, ValueRule>>;
  /** A void element: no end tag. */
  void?: true;
  /** No text child, not even whitespace (the compiler writes none, and in tables and selects text is where parsers recover). */
  noText?: true;
  /** Written only by the projector (filled pages and item holes), never by the compiler in a template. */
  filledOnly?: true;
}

const CLASS_LIST = /^[a-z][a-z0-9_-]{0,47}( [a-z][a-z0-9_-]{0,47}){0,7}$/;
const IDENT = /^[a-z][a-zA-Z0-9-]{0,127}$/;
const INT = /^[0-9]{1,9}$/;
const MARKS = /^[a-z][0-9]{1,3}( [a-z][0-9]{1,3}){0,15}$/;
const NUMBERS = /^-?[0-9]{1,15}(\.[0-9]{1,15})?( -?[0-9]{1,15}(\.[0-9]{1,15})?){0,7}$/;

/**
 * Sprint 12.3 (C15): the one address a compiled form may post to on its own (`<Logout>`): the gateway's
 * sign-out route. An absolute path of this origin: no scheme, no host, no query, nothing from data.
 */
export const LOGOUT_ACTION = '/_luxel/logout';

/** On every allowed element: its classes and the compiler's marks (zone, slot index, row marks, item key). */
const COMMON: Readonly<Record<string, ValueRule>> = { class: 'class', 'data-zone': 'zone', 'data-s': 'int', 'data-f': 'marks', 'data-key': 'key' };
const plain: ElementRule = { attrs: COMMON };

/**
 * HTML elements the compiler writes (packages/compiler/src/analyze.ts: CONTAINER_TAGS, TEXT_TAGS,
 * ROW_TAGS, LIST_TAGS, the money <output>, <Field>, <Select>, <Action>, <Status>), plus the three the
 * projector writes into holes (`<template>` before a collection's items, `<option>` in selects, the
 * status message `<p role="alert">`). No element that executes, loads or embeds. One that navigates,
 * since Sprint 12.1 (ADR-058): `<a>` from `<Link>`, whose only URL-valued attribute, `href`, must be a
 * view id (rule `view`); no `target`, `rel`, `ping` or `download`, and no other URL-valued attribute.
 * Sprint 12.3 (C15): `<form>` from `<Logout>` carries `action`, and its only value is the framework's
 * sign-out address (`LOGOUT_ACTION`: one constant, same origin, no data); a form of fields has none.
 */
/** The accessible name of a `<Collection label>` list (0.2.3): text, like the `aria-label` of an input. */
const NAMED = { ...COMMON, 'aria-label': 'text' } as const;

export const HTML_ELEMENTS: Readonly<Record<string, ElementRule>> = {
  main: plain,
  section: plain,
  header: plain,
  footer: plain,
  figure: plain,
  // `role="group"` and no other role: what lets a labelled <Collection> list that is a <div> take its name.
  div: { attrs: { ...NAMED, 'aria-live': ['polite'], role: ['group'] } },
  p: plain,
  span: plain,
  strong: plain,
  a: { attrs: { ...COMMON, href: 'view' } },
  h1: plain,
  h2: plain,
  output: plain,
  li: plain,
  td: plain,
  // 0.5.0: a header cell says what it heads (the compiler writes it from where the cell is: `thead`, a row).
  th: { attrs: { ...COMMON, scope: ['col', 'row'] } },
  ul: { attrs: NAMED, noText: true },
  ol: { attrs: NAMED, noText: true },
  table: { attrs: COMMON, noText: true },
  thead: { attrs: COMMON, noText: true },
  tbody: { attrs: NAMED, noText: true },
  tr: { attrs: COMMON, noText: true },
  form: { attrs: { ...COMMON, novalidate: 'boolean', method: ['post'], action: [LOGOUT_ACTION] } },
  label: { attrs: { ...COMMON, for: 'ident' } },
  input: {
    void: true,
    attrs: {
      ...COMMON,
      id: 'ident',
      name: 'field',
      type: ['text', 'password', 'date'],
      inputmode: ['decimal', 'numeric'],
      autocomplete: ['off', 'username', 'current-password'],
      maxlength: 'int',
      placeholder: 'text',
      'aria-label': 'text',
      value: 'text',
      disabled: 'boolean',
    },
  },
  select: { noText: true, attrs: { ...COMMON, id: 'ident', name: 'field', 'aria-label': 'text', disabled: 'boolean' } },
  button: { attrs: { ...COMMON, type: ['button', 'submit'], 'aria-busy': ['false', 'true'], hidden: 'boolean', 'data-luxel-poll': 'int', 'data-a': 'int', disabled: 'boolean' } },
  option: { filledOnly: true, attrs: { value: 'key', selected: 'boolean' } },
  template: { filledOnly: true, noText: true, attrs: {} },
};

/** The projector's status message (`<p class role="alert">`): `role` on a filled page only. */
const FILLED_ATTRS: Readonly<Record<string, Readonly<Record<string, ValueRule>>>> = { p: { role: ['alert'] } };

/**
 * SVG elements the compiler writes (<Chart> and <Bar>): `<svg>`, `<g>` and `<rect>`, geometry and
 * accessibility attributes only. No `href`/`xlink:href`, `style`, `<use>`, `<image>`, `<foreignObject>`,
 * `<script>`, `<style>`, animation elements or event attributes.
 */
export const SVG_ELEMENTS: Readonly<Record<string, ElementRule>> = {
  svg: { noText: true, attrs: { ...COMMON, viewBox: 'numbers', preserveAspectRatio: ['none'], role: ['img'], 'aria-label': 'text', 'aria-hidden': ['true'] } },
  g: { noText: true, attrs: COMMON },
  rect: { noText: true, attrs: { ...COMMON, x: 'numbers', width: 'numbers', height: 'numbers' } },
};

export interface MarkupOptions {
  /**
   * The element the markup is parsed into, as the browser's fragment parsing algorithm does when
   * markup is assigned to an element: a name ('div' by default: the page's context element), or an
   * element of a tree this module returned.
   */
  context?: ContextName | Element;
  /** Allow what only the projector writes (`<template>`, `<option>`, `role="alert"`). Default false. */
  filled?: boolean;
  /** Check attribute values against their rules. Default true. */
  values?: boolean;
  /**
   * Sprint 12.3 (C5): the paths of the app's route table a link may name (@luxel-framework/check routes.ts,
   * `RouteTable.linkable`). A link's `href` is then a view id or exactly one of these. Default: none.
   */
  routes?: ReadonlySet<string>;
}

export type ContextName = 'div' | 'template' | 'tbody' | 'ul' | 'ol' | 'g' | 'select';

export interface MarkupResult {
  /** The first problem found, or null when the markup is accepted. */
  problem: string | null;
  /** Source offset of the problem, when it has one. */
  offset?: number;
  fragment: MarkupFragment;
}

let contexts: Record<ContextName, Element> | undefined;
const contextElement = (name: ContextName): Element => {
  if (!contexts) {
    const doc = parseFragment('<div></div><template></template><table><tbody></tbody></table><ul></ul><ol></ol><svg><g></g></svg><select></select>');
    const els = doc.childNodes as Element[];
    const [div, template, table, ul, ol, svg, select] = els as [Element, Element, Element, Element, Element, Element, Element];
    contexts = { div, template, tbody: table.childNodes[0] as Element, ul, ol, g: svg.childNodes[0] as Element, select };
  }
  return contexts[name];
};

const isElement = (node: Node): node is Element => 'tagName' in node;
const isText = (node: Node): node is TextNode => node.nodeName === '#text';
const childrenOf = (node: ParentNode): Node[] => (isElement(node) && node.tagName === 'template' && node.namespaceURI === HTML_NS ? (node as Template).content.childNodes : node.childNodes);
const show = (value: string) => JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}…` : value);

function valueProblem(rule: ValueRule, value: string, routes?: ReadonlySet<string>): boolean {
  if (typeof rule !== 'string') return !rule.includes(value);
  switch (rule) {
    case 'text':
      return false;
    case 'boolean':
      return value !== '';
    case 'class':
      return !CLASS_LIST.test(value);
    case 'ident':
      return !IDENT.test(value);
    case 'zone':
      return !ID.test(value);
    case 'field':
      return !FIELD_NAME.test(value);
    case 'key':
      return !ITEM_KEY.test(value);
    case 'int':
      return !INT.test(value);
    case 'marks':
      return !MARKS.test(value);
    case 'numbers':
      return !NUMBERS.test(value);
    case 'view':
      // A path is accepted by membership only, and a member must itself be a static route path.
      return !ID.test(value) && !(routes?.has(value) === true && ROUTE_PATH.test(value));
  }
  return true;
}

function ruleOf(el: Element): ElementRule | undefined {
  const table = el.namespaceURI === HTML_NS ? HTML_ELEMENTS : el.namespaceURI === SVG_NS ? SVG_ELEMENTS : undefined;
  return table && Object.hasOwn(table, el.tagName) ? table[el.tagName] : undefined;
}

const isDigit = (code: number) => code >= 48 && code <= 57;
const isHex = (code: number) => isDigit(code) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);
const isAlphanumeric = (code: number) => isDigit(code) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
/** The named references accepted (the compiler writes the first four). */
const NAMED_REFERENCES = new Set(['amp', 'lt', 'gt', 'quot', 'apos', 'nbsp']);

/**
 * Offset of the first "&" that starts a character reference other than an unambiguous one, or -1.
 * Accepted: `&#<digits>;`, `&#x<hex>;` and the named references above, each with its ";"; an "&"
 * followed by anything but a letter, a digit or "#" is a plain "&". Anything else depends on the
 * legacy table and on the context (in an attribute, "&amp" followed by a letter is kept as written):
 * found by the differential fuzzer, Chromium 159 decodes `&ampacute;` in an attribute value where the
 * specification, parse5, Firefox and WebKit keep it. The compiler writes every "&" as "&amp;", so
 * markup with another reference is refused rather than interpreted.
 */
function ambiguousReference(raw: string): number {
  for (let i = raw.indexOf('&'); i >= 0; i = raw.indexOf('&', i + 1)) {
    let j = i + 1;
    if (raw[j] === '#') {
      const hex = raw[j + 1] === 'x' || raw[j + 1] === 'X';
      j += hex ? 2 : 1;
      const start = j;
      while (j < raw.length && (hex ? isHex(raw.charCodeAt(j)) : isDigit(raw.charCodeAt(j)))) j++;
      if (j === start || raw[j] !== ';') return i;
      continue;
    }
    const start = j;
    while (j < raw.length && isAlphanumeric(raw.charCodeAt(j))) j++;
    if (j > start && (raw[j] !== ';' || !NAMED_REFERENCES.has(raw.slice(start, j)))) return i;
  }
  return -1;
}

/** Parses markup with the HTML fragment parsing algorithm, `context` as the context element, with source locations. */
export function parseMarkup(html: string, context: ContextName | Element = 'div'): { fragment: MarkupFragment; errors: { code: string; offset: number }[] } {
  const errors: { code: string; offset: number }[] = [];
  const ctx = typeof context === 'string' ? contextElement(context) : context;
  const fragment = parseFragment(ctx, html, { sourceCodeLocationInfo: true, scriptingEnabled: true, onParseError: (e) => errors.push({ code: e.code, offset: e.startOffset }) });
  return { fragment, errors };
}

/**
 * Parses a whole document, as a browser parses a page it was served (Sprint 12.3, `luxel test`). No
 * allowlist is applied here: this reads a page, it does not accept markup. The parse errors are
 * returned for the caller to judge.
 */
export function parseDocument(html: string): { document: MarkupDocument; errors: { code: string; offset: number }[] } {
  const errors: { code: string; offset: number }[] = [];
  const document = parse(html, { sourceCodeLocationInfo: false, scriptingEnabled: true, onParseError: (e) => errors.push({ code: e.code, offset: e.startOffset }) });
  return { document, errors };
}

/** At most this many characters (a compiled template is far smaller). */
export const MAX_MARKUP_LENGTH = 4 * 1024 * 1024;

/**
 * Sprint 12.3 (C15): a form that has an `action` is the browser's to submit (the runtime leaves it
 * alone), so it is accepted in one shape only, the one the compiler writes for `<Logout>`:
 * `<form method="post" action="/_luxel/logout"><button type="submit" …>text</button></form>`.
 * Exactly those two attributes on the form, with those values (a missing or other `method` would make
 * the submission a GET that writes field values into the address); exactly one child, a submit button
 * with a text and no attribute but its class and its zone; no field, no second button, no other
 * element or text. Nothing outside can join it: no element may carry a `form` attribute.
 * Checked whatever `values` says. Returns the problem, or null.
 */
function logoutFormProblem(form: Element): string | null {
  const attr = (el: Element, name: string) => el.attrs.find((a) => a.name === name && !a.prefix && !a.namespace)?.value;
  if (form.attrs.length !== 2 || attr(form, 'method') !== 'post' || attr(form, 'action') !== LOGOUT_ACTION) return `a form with "action" takes exactly method="post" and action="${LOGOUT_ACTION}"`;
  const children = childrenOf(form);
  const button = children[0];
  if (children.length !== 1 || !button || !isElement(button) || button.namespaceURI !== HTML_NS || button.tagName !== 'button') return 'a form with "action" holds exactly one submit button and nothing else';
  if (attr(button, 'type') !== 'submit' || button.attrs.some((a) => a.prefix || a.namespace || !['type', 'class', 'data-zone'].includes(a.name))) return 'the button of a form with "action" takes type="submit", a class and its zone, and nothing else';
  const texts = childrenOf(button);
  if (texts.length === 0 || !texts.every(isText) || texts.map((t) => (t as TextNode).value).join('').trim() === '') return 'the button of a form with "action" holds a text and nothing else';
  return null;
}

/** Parses `html` and checks it against the allowlists and the literal-tree rule. */
export function inspectMarkup(html: string, options: MarkupOptions = {}): MarkupResult {
  if (typeof html !== 'string') return { problem: 'not a string', fragment: parseFragment('') };
  if (html.length > MAX_MARKUP_LENGTH) return { problem: `longer than ${MAX_MARKUP_LENGTH} characters`, fragment: parseFragment('') };
  const { fragment, errors } = parseMarkup(html, options.context ?? 'div');
  const fail = (problem: string, offset?: number): MarkupResult => ({ problem, ...(offset !== undefined ? { offset } : {}), fragment });
  const first = errors[0];
  if (first) return fail(`parse error "${first.code}" at offset ${first.offset}`, first.offset);
  const filled = options.filled === true;
  const values = options.values !== false;
  let at = 0;
  const walk = (parent: ParentNode, parentRule: ElementRule | undefined, parentName: string): MarkupResult | null => {
    for (const node of childrenOf(parent)) {
      if (isText(node)) {
        const loc = node.sourceCodeLocation;
        if (!loc || loc.startOffset !== at) return fail(`text ${show(node.value)} is not where the markup puts it (moved by the parser)`, loc?.startOffset ?? at);
        // A literal "<" in a text's source is a CDATA section (foreign content) or markup the parser
        // turned into text: never in compiled markup, where "<" is always written &lt;.
        const raw = html.slice(loc.startOffset, loc.endOffset);
        if (raw.includes('<')) return fail(`markup read as text at offset ${loc.startOffset} (CDATA or a stray "<")`, loc.startOffset);
        const ref = ambiguousReference(raw);
        if (ref >= 0) return fail(`an ambiguous character reference at offset ${loc.startOffset + ref} (letters or digits not ended by ";")`, loc.startOffset + ref);
        if (parentRule?.noText) return fail(`text inside <${parentName}>`, loc.startOffset);
        at = loc.endOffset;
        continue;
      }
      if (!isElement(node)) return fail(`${node.nodeName === '#comment' ? 'a comment' : node.nodeName} is not allowed`, (node as { sourceCodeLocation?: { startOffset: number } | null }).sourceCodeLocation?.startOffset ?? at);
      const name = node.tagName;
      const where = node.namespaceURI === SVG_NS ? `<svg:${name}>` : node.namespaceURI === HTML_NS ? `<${name}>` : `<${name}> (${node.namespaceURI})`;
      const rule = ruleOf(node);
      const loc = node.sourceCodeLocation;
      if (!rule || (rule.filledOnly && !filled)) return fail(`element ${where} is not allowed`, loc?.startOffset ?? at);
      if (!loc?.startTag) return fail(`element ${where} was implied by the parser (it has no start tag in the markup)`, at);
      if (loc.startTag.startOffset !== at) return fail(`element ${where} is not where the markup puts it (moved by the parser)`, loc.startTag.startOffset);
      for (const attr of node.attrs) {
        const extra = filled && node.namespaceURI === HTML_NS ? FILLED_ATTRS[name] : undefined;
        const attrRule = attr.namespace || attr.prefix ? undefined : Object.hasOwn(rule.attrs, attr.name) ? rule.attrs[attr.name] : extra && Object.hasOwn(extra, attr.name) ? extra[attr.name] : undefined;
        const attrAt = loc.attrs?.[attr.prefix ? `${attr.prefix}:${attr.name}` : attr.name]?.startOffset ?? loc.startTag.startOffset;
        if (attrRule === undefined) return fail(`attribute ${show(attr.prefix ? `${attr.prefix}:${attr.name}` : attr.name)} is not allowed on ${where}`, attrAt);
        if (values && valueProblem(attrRule, attr.value, options.routes)) return fail(`the value ${show(attr.value)} of "${attr.name}" on ${where} is not allowed`, attrAt);
      }
      const ref = ambiguousReference(html.slice(loc.startTag.startOffset, loc.startTag.endOffset));
      if (ref >= 0) return fail(`an ambiguous character reference at offset ${loc.startTag.startOffset + ref} in ${where} (letters or digits not ended by ";")`, loc.startTag.startOffset + ref);
      // Sprint 12.3 (C15): a form with an address, in the one shape the compiler writes (logoutFormProblem).
      if (node.namespaceURI === HTML_NS && name === 'form' && node.attrs.some((a) => a.name === 'action')) {
        const shape = logoutFormProblem(node);
        if (shape) return fail(shape, loc.startTag.startOffset);
      }
      at = loc.startTag.endOffset;
      if (rule.void) {
        if (loc.endTag) return fail(`void element ${where} has an end tag`, loc.endTag.startOffset);
        continue;
      }
      const inner = walk(node, rule, name);
      if (inner) return inner;
      if (!loc.endTag) return fail(`element ${where} is not closed by its own end tag (closed by the parser)`, loc.startTag.startOffset);
      if (loc.endTag.startOffset !== at) return fail(`markup at offset ${at} inside ${where} is not in the tree (ignored or moved by the parser)`, at);
      at = loc.endTag.endOffset;
    }
    return null;
  };
  const problem = walk(fragment, undefined, '');
  if (problem) return problem;
  if (at !== html.length) return fail(`markup at offset ${at} is not in the tree (ignored or moved by the parser)`, at);
  return { problem: null, fragment };
}

/** The first problem of `html`, or null. See inspectMarkup. */
export function checkMarkup(html: string, options: MarkupOptions = {}): string | null {
  return inspectMarkup(html, options).problem;
}

/**
 * The structure of a parsed tree: every element (namespace, name, attribute names in order) and where
 * texts are. Two markups with the same shape differ only in texts and attribute values.
 */
export function markupShape(fragment: MarkupFragment): string {
  const out: string[] = [];
  const walk = (parent: ParentNode) => {
    for (const node of childrenOf(parent)) {
      if (isText(node)) out.push('#');
      else if (isElement(node)) {
        out.push(`<${node.namespaceURI === SVG_NS ? 'svg:' : node.namespaceURI === HTML_NS ? '' : `${node.namespaceURI}:`}${node.tagName}${node.attrs.map((a) => ` ${a.prefix ? `${a.prefix}:` : ''}${a.name}`).join('')}>`);
        walk(node);
        out.push('</>');
      } else out.push(`!${node.nodeName}`);
    }
  };
  walk(fragment);
  return out.join('');
}

/* ── holes: collection items and number lists, assembled as the projector writes them ── */

const escapeText = (value: string): string => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const escapeAttr = (value: string): string => escapeText(value).replaceAll('"', '&quot;');

/**
 * A hostile value for every hole: quotes of both kinds, whitespace, "=", "/", angle brackets,
 * character references and markup. Written with the escaping the projector uses for the hole (or
 * stricter), it must leave the tree's shape unchanged: a hole in the wrong context (an attribute
 * name, an unquoted or single-quoted value, a text slot inside an attribute) changes it.
 */
export const PROBE = `"' \`\t\n=/ x onmouseover=alert(1) a=b <b c='d' e="f">&amp;&#x6a;&colon;</b> <!-- <svg/onload=alert(1)> <script>`;

/** One item of a collection with a value per hole (the projector's item(), with fixed values). */
export function assembleItem(parts: readonly ItemPart[], probe: boolean): { html: string; offsets: number[] } {
  let html = '';
  const offsets: number[] = [];
  for (const part of parts) {
    offsets.push(html.length);
    if (typeof part === 'string') {
      html += part;
      continue;
    }
    switch (part.h) {
      case 'key':
        html += probe ? escapeAttr(PROBE) : 'k';
        break;
      case 'text':
        html += probe ? escapeText(PROBE) : 'x';
        break;
      case 'value':
        html += probe ? escapeAttr(PROBE) : 'x';
        break;
      case 'options':
        html += `<option value="k" selected>${probe ? escapeText(PROBE) : 'x'}</option>`;
        break;
      case 'number':
        html += probe ? escapeAttr(PROBE) : '1';
        break;
      case 'enum':
        // The enumerated values are slot-map data (class lists, the protocol's grammar), escaped where
        // written: here only where the hole is matters.
        html += probe ? escapeAttr(PROBE) : 'e';
        break;
      case 'disabled':
        html += ' disabled';
        break;
    }
  }
  return { html, offsets };
}

/** The children of a number list with a value per hole (the projector's numberList()). */
export function assembleNumbers(children: readonly (readonly [string, string])[], probe: boolean): { html: string; offsets: number[] } {
  let html = '';
  const offsets: number[] = [];
  for (const [open, close] of children) {
    offsets.push(html.length);
    html += `${open}${probe ? escapeAttr(PROBE) : '1'}`;
    offsets.push(html.length);
    html += close;
  }
  return { html, offsets };
}

/** The list element a collection's items go into, from the item's root tag (when the template is not at hand). */
function listContext(sample: string): ContextName {
  const root = parseMarkup(sample, 'template').fragment.childNodes[0];
  const tag = root && isElement(root) ? root.tagName : '';
  return tag === 'tr' ? 'tbody' : tag === 'li' ? 'ul' : 'div';
}

export interface HoleProblem {
  /** Index of the part (items) or of the [open, close] pair (number lists) the problem is in, when known. */
  part?: number;
  message: string;
}

/**
 * Checks a hole-bearing markup: with typed sample values it must pass the allowlists (values checked),
 * and with the probe in every hole it must keep exactly the same shape, in each of the contexts.
 */
function checkHoles(sample: { html: string; offsets: number[] }, probe: { html: string; offsets: number[] }, contextsToTry: (ContextName | Element)[]): HoleProblem | null {
  const partAt = (offsets: number[], offset: number | undefined) => {
    if (offset === undefined) return undefined;
    let index = 0;
    for (let i = 0; i < offsets.length; i++) if ((offsets[i] as number) <= offset) index = i;
    return index;
  };
  for (const context of contextsToTry) {
    const where = typeof context === 'string' ? context : context.tagName;
    const checked = inspectMarkup(sample.html, { context, filled: true });
    if (checked.problem) {
      const part = partAt(sample.offsets, checked.offset);
      return { ...(part !== undefined ? { part } : {}), message: `${checked.problem} (in <${where}>)` };
    }
    const hostile = inspectMarkup(probe.html, { context, filled: true, values: false });
    if (hostile.problem || markupShape(hostile.fragment) !== markupShape(checked.fragment)) {
      return { message: `a hole is not in a context its escaping protects (escaped hostile data changes the tree in <${where}>${hostile.problem ? `: ${hostile.problem}` : ''})` };
    }
  }
  return null;
}

/** A collection's item template, in the `<template>` the projector writes and in its list element. */
export function checkItemTemplate(parts: readonly ItemPart[], list?: Element): HoleProblem | null {
  if (!Array.isArray(parts)) return { message: 'item parts are not a list' };
  const sample = assembleItem(parts, false);
  return checkHoles(sample, assembleItem(parts, true), ['template', list ?? listContext(sample.html)]);
}

/** A number list's children, in the `<g>` the projector writes them into. */
export function checkNumberChildren(children: readonly (readonly [string, string])[], group?: Element): HoleProblem | null {
  if (!Array.isArray(children)) return { message: 'children are not a list' };
  const sample = assembleNumbers(children, false);
  const problem = checkHoles(sample, assembleNumbers(children, true), [group ?? 'g']);
  // Report the pair, not the half.
  return problem && problem.part !== undefined ? { ...problem, part: Math.floor(problem.part / 2) } : problem;
}

/** Problems of a slot map's static markup (item parts, number-list children), as grammar errors. */
export function checkSlotMapMarkup(map: Pick<SlotMap, 'slots'>, lists?: ReadonlyMap<number, Element>): { path: string; message: string }[] {
  const errors: { path: string; message: string }[] = [];
  map.slots.forEach((slot, index) => {
    if (slot.kind === 'collection') {
      const problem = checkItemTemplate((slot as CollectionSlot).item?.parts ?? [], lists?.get(index));
      if (problem) errors.push({ path: `$.slots[${index}].item.parts${problem.part !== undefined ? `[${problem.part}]` : ''}`, message: `forbidden markup: ${problem.message}` });
    } else if (slot.kind === 'numbers') {
      const problem = checkNumberChildren((slot as NumbersSlot).children ?? [], lists?.get(index));
      if (problem) errors.push({ path: `$.slots[${index}].children${problem.part !== undefined ? `[${problem.part}]` : ''}`, message: `forbidden markup: ${problem.message}` });
    }
  });
  return errors;
}

/* ── a page template and its slot map ── */

export interface SlotElement {
  slot: number;
  element: Element;
  /** Offset of the `data-s` attribute. */
  markerOffset: number;
  /** Offset of the start tag's ">". */
  tagEnd: number;
  /** Offset where the element's content ends (its end tag), or null for a void element. */
  contentEnd: number | null;
}

/** Slot kinds whose hole is content (after the start tag, up to the end tag). */
const CONTENT_KINDS = new Set(['text', 'status', 'collection', 'numbers', 'select']);

/**
 * The whole structural check of a compiled view: the template (allowlists, literal tree), every slot
 * marker an attribute of exactly one element of the tree, content slots holding at most one text and
 * closed by their own end tag, and the item templates and number-list children checked in the very
 * element they are written into. Returns the slot elements found, for callers that cross-check them.
 */
export function checkProjectionTemplate(template: string, map: Pick<SlotMap, 'slots'>, options: Pick<MarkupOptions, 'routes'> = {}): { problem: string | null; slots: SlotElement[]; fragment: MarkupFragment } {
  const checked = inspectMarkup(template, { context: 'div', ...(options.routes ? { routes: options.routes } : {}) });
  const slots: SlotElement[] = [];
  if (checked.problem) return { problem: `forbidden markup: ${checked.problem}`, slots, fragment: checked.fragment };
  const fail = (problem: string) => ({ problem: problem.startsWith('forbidden markup') ? problem : `forbidden markup: ${problem}`, slots, fragment: checked.fragment });
  const found = new Map<number, SlotElement>();
  const walk = (parent: ParentNode): string | null => {
    for (const node of childrenOf(parent)) {
      if (!isElement(node)) continue;
      const marker = node.attrs.find((a) => a.name === 'data-s' && !a.prefix);
      if (marker) {
        const index = Number(marker.value);
        const loc = node.sourceCodeLocation;
        if (found.has(index)) return `slot ${index}: two elements carry data-s="${index}"`;
        if (!loc?.startTag || !loc.attrs?.['data-s']) return `slot ${index}: no source location`;
        found.set(index, { slot: index, element: node, markerOffset: loc.attrs['data-s'].startOffset, tagEnd: loc.startTag.endOffset - 1, contentEnd: loc.endTag ? loc.endTag.startOffset : null });
      }
      const inner = walk(node);
      if (inner) return inner;
    }
    return null;
  };
  const walked = walk(checked.fragment);
  if (walked) return fail(walked);
  const lists = new Map<number, Element>();
  for (const [index, slot] of map.slots.entries()) {
    const at = found.get(index);
    if (!at) return fail(`slot ${index}: no element of the parsed template carries data-s="${index}"`);
    slots.push(at);
    if (CONTENT_KINDS.has(slot.kind)) {
      const kids = childrenOf(at.element);
      if (at.contentEnd === null || kids.length > 1 || (kids[0] && !isText(kids[0]))) return fail(`slot ${index}: a content slot's element holds at most one text and is closed by its own end tag`);
    }
    if (slot.kind === 'collection' || slot.kind === 'numbers') lists.set(index, at.element);
  }
  if (found.size !== map.slots.length) return fail(`${found.size - map.slots.length} element(s) carry a data-s marker the slot map does not have`);
  const holes = checkSlotMapMarkup(map, lists)[0];
  if (holes) return fail(`${holes.message} at ${holes.path}`);
  return { problem: null, slots, fragment: checked.fragment };
}

/**
 * Sprint 12.1 (ADR-058): the addresses of the links (`<a href>`) in accepted markup, in document order,
 * read from the parsed tree. luxel-host checks at start-up that each names a route it serves.
 */
export function linkTargets(html: string, context: ContextName | Element = 'div'): string[] {
  const out: string[] = [];
  const walk = (node: ParentNode): void => {
    for (const child of childrenOf(node)) {
      if (!isElement(child)) continue;
      if (child.namespaceURI === HTML_NS && child.tagName === 'a') {
        const href = child.attrs.find((a) => a.name === 'href');
        if (href) out.push(href.value);
      }
      walk(child);
    }
  };
  walk(parseMarkup(html, context).fragment);
  return out;
}

/**
 * Sprint 12.3 (C15): the zones of the sign-out forms (`<form action>`, from `<Logout>`) in a compiled
 * template, in document order, read from the parsed tree. A form with an `action` that is not exactly
 * the compiler's sign-out form (logoutFormProblem) throws: such markup is never used. luxel-host reads
 * this at start-up (it must be able to answer the form) and `luxel check` for `allowedComponents`.
 */
export function logoutZones(html: string, context: ContextName | Element = 'div'): string[] {
  const out: string[] = [];
  const walk = (node: ParentNode): void => {
    for (const child of childrenOf(node)) {
      if (!isElement(child)) continue;
      if (child.namespaceURI === HTML_NS && child.tagName === 'form' && child.attrs.some((a) => a.name === 'action')) {
        const problem = logoutFormProblem(child);
        if (problem) throw new Error(problem);
        out.push((childrenOf(child)[0] as Element).attrs.find((a) => a.name === 'data-zone')?.value ?? '');
      }
      walk(child);
    }
  };
  walk(parseMarkup(html, context).fragment);
  return out;
}

/** Sprint 12.3 (C15): whether a compiled template holds a sign-out form (see logoutZones; it throws on one that is not exact). */
export const hasLogoutForm = (html: string, context: ContextName | Element = 'div'): boolean => logoutZones(html, context).length > 0;
