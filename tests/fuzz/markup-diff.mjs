#!/usr/bin/env node
// Sprint 12 (SEC-MARKUP, ADR-054): differential fuzzing of the structural markup check against the
// browsers' own HTML parsers.
//
//   node tests/fuzz/markup-diff.mjs [--inputs 1000000] [--seed 1] [--browsers chromium,firefox,webkit]
//                                   [--batch 400] [--out tests/fuzz/.results/markup-diff.json]
//
// Inputs are generated from the allowlists of @luxel-framework/check/markup (trees of allowed elements and
// attributes in every context the projector writes into, texts and values with character
// references, case, quoting and whitespace variants) and then, for most of them, mutated (dangerous
// snippets spliced in, characters inserted, deleted, duplicated or case-flipped). Every input is run
// through the check. For every input the check ACCEPTS, the tree it validated (parse5: elements,
// namespaces, attribute names and values, texts, <template> contents) must be exactly the tree the
// browser builds from the same markup with innerHTML on the same context element, in a page with
// scripting enabled. Any difference is a discrepancy, written to the output file, and the exit code is
// 1. A discrepancy on accepted markup would be a bypass: the check would have validated a tree the
// browser does not build.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { HTML_ELEMENTS, inspectMarkup, PROBE, parseMarkup, SVG_ELEMENTS } from '@luxel-framework/check/markup';

const HTML_NS = 'http://www.w3.org/1999/xhtml';

/* ── seeded randomness (mulberry32) ── */
export function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n) => Math.floor(next() * n);
  return { next, int, pick: (list) => list[int(list.length)], chance: (p) => next() < p };
}

/* ── generation from the allowlists ── */

const TEXT_PIECES = ['x', 'Total', '12,50 €', 'ñ á ü', '🙂', ' ', '  ', '\n', '\t', '&amp;', '&lt;', '&gt;', '&quot;', '&#39;', '&#x41;', '&#65;', '&nbsp;', '&copy;', '&eacute;', '"', "'", '=', '/', '>', '`', 'javascript:', 'a&b', '&#x2028;', ' ', ' ', '\r\n', '\f', '​'];
const CLASSES = ['a', 'row', 'badge badge--on', 'table__date', 'x-1', 'b_2'];

function value(r, rule) {
  if (Array.isArray(rule)) return r.pick(rule);
  switch (rule) {
    case 'boolean':
      return '';
    case 'class':
      return r.pick(CLASSES);
    case 'ident':
      return r.pick(['v-amount', 'login-user', 'a']);
    case 'zone':
      return r.pick(['a', 'rows', 'result', 'total-2']);
    case 'field':
      return r.pick(['amount', 'user', 'qty']);
    case 'key':
      return r.pick(['k', 'ag-001', 'p_1']);
    case 'int':
      return String(r.int(40));
    case 'marks':
      return r.pick(['t0', 'e0 t3', 'v1', 'n0']);
    case 'numbers':
      return r.pick(['1', '0.8', '0 0 12 1', '-0.5', '3.25']);
    // Sprint 12.1 (ADR-058): a link's address, valid view ids and the addresses the rule must refuse.
    case 'view':
      return r.chance(0.7) ? r.pick(['home', 'guide-2', 'agency-detail', 'a']) : r.pick(['javascript:x', 'JaVaScRiPt:x', '&#106;avascript:x', '//evil.example', 'https://e.x', '/dom/a', '../a', 'a?b', 'a#b', 'a/b', 'a.b', 'A', ' a', '']);
    default:
      return text(r, 3);
  }
}

function text(r, n) {
  let out = '';
  for (let i = r.int(n) + 1; i > 0; i--) out += r.pick(TEXT_PIECES);
  return out;
}

const caseVariant = (r, name) => (r.chance(0.1) ? (r.chance(0.5) ? name.toUpperCase() : [...name].map((c) => (r.chance(0.5) ? c.toUpperCase() : c)).join('')) : name);
const SPACES = [' ', ' ', ' ', '  ', '\t', '\n', '\f', '\r\n'];

function attrs(r, rule) {
  const names = Object.keys(rule.attrs);
  let out = '';
  const used = new Set();
  for (let i = r.int(4); i > 0; i--) {
    const name = r.pick(names);
    if (used.has(name)) continue;
    used.add(name);
    const v = value(r, rule.attrs[name]);
    const escaped = v.replaceAll('&', r.chance(0.8) ? '&amp;' : '&').replaceAll('"', '&quot;');
    const quote = r.chance(0.8) ? '"' : r.chance(0.5) ? "'" : '';
    const written = quote === "'" ? escaped.replaceAll("'", '&#39;') : quote === '' ? escaped.replace(/[\s"'=<>`]/g, '') : escaped;
    out += `${r.pick(SPACES)}${caseVariant(r, name)}${rule.attrs[name] === 'boolean' && r.chance(0.7) ? '' : `=${quote}${written}${quote}`}`;
  }
  return out;
}

/** Children each context or element may hold (so that most generated markup is literal). */
const FLOW = ['div', 'p', 'span', 'strong', 'h1', 'h2', 'section', 'header', 'footer', 'figure', 'main', 'output', 'label', 'input', 'select', 'button', 'form', 'ul', 'ol', 'table', 'svg', 'a', '#text'];
const PHRASING = ['span', 'strong', 'output', 'label', 'input', 'select', 'button', 'svg', 'a', '#text'];
const CHILDREN = {
  div: FLOW,
  section: FLOW,
  header: FLOW,
  footer: FLOW,
  figure: FLOW,
  main: FLOW,
  form: FLOW,
  li: FLOW,
  td: FLOW,
  th: FLOW,
  template: [...FLOW, 'li', 'tr', 'option'],
  p: PHRASING,
  span: PHRASING,
  strong: PHRASING,
  h1: PHRASING,
  h2: PHRASING,
  output: PHRASING,
  label: PHRASING,
  button: ['span', 'strong', '#text'],
  // Sprint 12.1: what the compiler writes in a link is text; a nested <a> is where parsers recover.
  a: ['span', 'strong', 'a', '#text'],
  ul: ['li'],
  ol: ['li'],
  table: ['thead', 'tbody'],
  thead: ['tr'],
  tbody: ['tr'],
  tr: ['td', 'th'],
  select: ['option'],
  option: ['#text'],
  svg: ['g', 'rect'],
  g: ['g', 'rect'],
  rect: [],
};

function element(r, name, depth, filled) {
  if (name === '#text') return text(r, 4).replaceAll('<', '&lt;');
  const svg = name === 'svg' || name === 'g' || name === 'rect';
  const rule = svg ? SVG_ELEMENTS[name] : HTML_ELEMENTS[name];
  const tag = svg ? name : caseVariant(r, name);
  const open = `<${tag}${attrs(r, rule)}${r.chance(0.05) ? r.pick(SPACES) : ''}>`;
  if (rule.void) return open;
  let inner = '';
  const kids = (CHILDREN[name] ?? []).filter((k) => filled || (k !== 'option' && k !== 'template'));
  if (depth > 0 && kids.length) for (let i = r.int(4); i > 0; i--) inner += element(r, r.pick(kids), depth - 1, filled);
  return `${open}${inner}</${tag}>`;
}

const CONTEXT_CHILDREN = { div: FLOW, template: CHILDREN.template, tbody: ['tr'], ul: ['li'], ol: ['li'], g: ['g', 'rect'], select: ['option'] };
const CONTEXTS = ['div', 'div', 'div', 'div', 'template', 'tbody', 'ul', 'g', 'select'];

/* ── mutation ── */

const SNIPPETS = [
  ...PROBE.split(' '),
  '<svg/onload=alert(1)>', '<img src=x onerror=alert(1)>', '/onclick=x', ' onclick=x', '<script>', '</script>', '<style>', '</style>', '<!--', '-->', '<!', '<?', '<![CDATA[', ']]>',
  '<math>', '<mtext>', '<mglyph>', '<svg>', '</svg>', '<table>', '</table>', '<tr>', '<td>', '</p>', '</div>', '<p>', '<template>', '</template>', '<noscript>', '<xmp>', '<plaintext>',
  '<textarea>', '<title>', '<iframe srcdoc=x>', '<a href="javascript:x">', '&#x6a;', '&colon;', '&Tab;', '&NewLine;', '&#106', '&amp', '&#0;', '\u0000', '\r', '\u0001', '"', "'", '=', '/', '>', '<',
  ' href=x', ' href=home', ' href="//e.x"', '<a href="home">', '</a>', ' target=_blank', ' ping=x', ' style=x', ' xlink:href=x', ' formaction=x', ' data-luxel-manifest=x', '<select>', '</select>', '<option>', '<form>', '</form>', '<b>', '<li>', '<foreignObject>', '<desc>', '<title>',
];

function mutate(r, input) {
  let s = input;
  for (let i = r.int(3) + 1; i > 0; i--) {
    const at = r.int(s.length + 1);
    switch (r.int(6)) {
      case 0:
        s = s.slice(0, at) + r.pick(SNIPPETS) + s.slice(at);
        break;
      case 1:
        s = s.slice(0, at) + s.slice(at + r.int(4) + 1);
        break;
      case 2: {
        const len = r.int(8) + 1;
        s = s.slice(0, at) + s.slice(at, at + len) + s.slice(at);
        break;
      }
      case 3:
        s = s.slice(0, at) + (s[at] ?? '').toUpperCase() + s.slice(at + 1);
        break;
      case 4:
        s = s.slice(0, at) + r.pick(['<', '>', '"', "'", '=', '/', '&', ';', '#', ' ', '\t', '\n', '\r', '\f', '\u0000', '!', '-', '?', '`']) + s.slice(at);
        break;
      default: {
        // Splice a piece of the input somewhere else.
        const from = r.int(s.length + 1);
        s = s.slice(0, at) + s.slice(from, from + r.int(12)) + s.slice(at);
      }
    }
  }
  return s;
}

/** One input: a context, whether the projector's elements are allowed, and the markup. */
export function generate(r) {
  const context = r.pick(CONTEXTS);
  const filled = context === 'select' || r.chance(0.3);
  let html = '';
  for (let i = r.int(3) + 1; i > 0; i--) html += element(r, r.pick(CONTEXT_CHILDREN[context].filter((k) => filled || (k !== 'option' && k !== 'template'))), 1 + r.int(3), filled);
  const mutated = r.chance(0.6);
  if (mutated) html = mutate(r, html);
  return { context, filled, mutated, html };
}

/* ── the trees compared ── */

/** The tree parse5 built (the one the check validated), in the comparison format. */
export function oursTree(html, context) {
  const { fragment } = parseMarkup(html, context);
  const walk = (node) =>
    (node.nodeName === 'template' && node.namespaceURI === HTML_NS ? node.content : node).childNodes.map((n) => {
      if (n.nodeName === '#text') return ['#text', n.value];
      if (n.nodeName === '#comment') return ['#comment', n.data];
      if (!n.tagName) return [n.nodeName];
      return [n.namespaceURI, n.tagName, n.attrs.map((a) => [a.prefix ? `${a.prefix}:${a.name}` : a.name, a.value]), walk(n)];
    });
  return walk(fragment);
}

/** In the page: innerHTML on the same context element, then the same format. */
function browserTrees(batch) {
  const HTML = 'http://www.w3.org/1999/xhtml';
  const SVG = 'http://www.w3.org/2000/svg';
  const make = (context) => {
    if (context === 'tbody') return document.createElement('table').appendChild(document.createElement('tbody'));
    if (context === 'g') return document.createElementNS(SVG, 'svg').appendChild(document.createElementNS(SVG, 'g'));
    return document.createElement(context);
  };
  const walk = (node) =>
    [...(node.namespaceURI === HTML && node.localName === 'template' ? node.content : node).childNodes].map((n) => {
      if (n.nodeType === 3) return ['#text', n.data];
      if (n.nodeType === 8) return ['#comment', n.data];
      if (n.nodeType !== 1) return [n.nodeName];
      return [n.namespaceURI, n.localName, [...n.attributes].map((a) => [a.name, a.value]), walk(n)];
    });
  return batch.map(({ html, context }) => {
    const el = make(context);
    el.innerHTML = html;
    return JSON.stringify(walk(el));
  });
}

/* ── the run ── */

export async function runMarkupDiff({ inputs = 1_000_000, seed = 1, browsers = ['chromium', 'firefox', 'webkit'], batch = 400, out, log = () => {} } = {}) {
  const playwright = await import('@playwright/test');
  const engines = [];
  for (const name of browsers) {
    const browser = await playwright[name].launch();
    const page = await browser.newPage({ javaScriptEnabled: true });
    await page.setContent('<!doctype html><html lang="en"><head><meta charset="utf-8"><title>markup-diff</title></head><body></body></html>');
    engines.push({ name, version: browser.version(), browser, page, compared: 0, discrepancies: 0 });
  }
  const r = rng(seed);
  const summary = { seed, inputs: 0, accepted: 0, refused: 0, mutated: { inputs: 0, accepted: 0 }, byContext: {}, engines: {}, discrepancies: [], control: null, started: new Date().toISOString() };
  const flush = async (pending) => {
    if (!pending.length) return;
    await Promise.all(
      engines.map(async (engine) => {
        const theirs = await engine.page.evaluate(browserTrees, pending.map(({ html, context }) => ({ html, context })));
        pending.forEach((input, i) => {
          engine.compared += 1;
          if (theirs[i] !== input.ours) {
            engine.discrepancies += 1;
            if (summary.discrepancies.length < 200) summary.discrepancies.push({ engine: engine.name, ...input, theirs: theirs[i] });
          }
        });
      }),
    );
  };
  // Control: the comparison sees a difference. A table row is literal in a <template> (where the
  // check parses it) and dropped by the parser in a <div> (where the browser is asked to parse it).
  {
    const html = '<tr><td>x</td></tr>';
    const ours = JSON.stringify(oursTree(html, 'template'));
    const theirs = await Promise.all(engines.map((e) => e.page.evaluate(browserTrees, [{ html, context: 'div' }])));
    summary.control = { html, seen: theirs.every(([t]) => t !== ours) };
  }
  let pending = [];
  for (let i = 0; i < inputs; i++) {
    const input = generate(r);
    summary.inputs += 1;
    summary.byContext[input.context] ??= { inputs: 0, accepted: 0 };
    const stats = summary.byContext[input.context];
    stats.inputs += 1;
    if (input.mutated) summary.mutated.inputs += 1;
    const checked = inspectMarkup(input.html, { context: input.context, filled: input.filled });
    if (checked.problem) {
      summary.refused += 1;
      continue;
    }
    summary.accepted += 1;
    stats.accepted += 1;
    if (input.mutated) summary.mutated.accepted += 1;
    pending.push({ ...input, ours: JSON.stringify(oursTree(input.html, input.context)) });
    if (pending.length >= batch) {
      await flush(pending);
      pending = [];
    }
    if ((i + 1) % 100_000 === 0) log(`${i + 1} inputs, ${summary.accepted} accepted, ${engines.map((e) => `${e.name} ${e.discrepancies}`).join(', ')} discrepancies`);
  }
  await flush(pending);
  for (const e of engines) {
    summary.engines[e.name] = { version: e.version, compared: e.compared, discrepancies: e.discrepancies };
    await e.browser.close();
  }
  summary.finished = new Date().toISOString();
  if (out) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(summary, null, 2)}\n`);
  }
  return summary;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : fallback;
  };
  const summary = await runMarkupDiff({
    inputs: Number(arg('inputs', '1000000')),
    seed: Number(arg('seed', '1')),
    browsers: arg('browsers', 'chromium,firefox,webkit').split(','),
    batch: Number(arg('batch', '400')),
    out: arg('out', join(import.meta.dirname, '.results', 'markup-diff.json')),
    log: (line) => console.log(line),
  });
  const total = Object.values(summary.engines).reduce((n, e) => n + e.discrepancies, 0);
  console.log(`markup-diff: ${summary.inputs} inputs, ${summary.accepted} accepted, ${summary.refused} refused; ${Object.entries(summary.engines).map(([n, e]) => `${n} ${e.version}: ${e.compared} compared, ${e.discrepancies} discrepancies`).join('; ')}; control ${summary.control.seen ? 'seen' : 'NOT SEEN'}`);
  process.exit(total === 0 && summary.control.seen ? 0 : 1);
}
