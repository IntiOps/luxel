#!/usr/bin/env node
// Sprint 12 (Step 9, H-DOCS-SITE): Luxel's documentation as a site built with Luxel itself.
//
//   node site/scripts/generate.mjs        writes site/luxel.config.ts, site/server/contract.ts,
//                                         site/server/events.ts and site/src/views/*.view.tsx
//
// Every page is a static public view (one page for everyone, no session, no app JavaScript). The
// sources are the repository's Markdown (docs/guide, docs/claims.md, the security guide); this script
// turns each into a view of Luxel components: <Text as="h1|h2|p|li|th|td">, <Stack as="section|ul|ol|
// table|…">. Moving between pages is a <Link to="<view>"> (Sprint 12.1, ADR-058): a plain <a href> fixed
// at build time, followed by the browser without JavaScript; an external URL is shown as text. Code
// blocks are paragraphs styled as code. Deterministic: the same sources give the same files.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const SITE = join(ROOT, 'site');
const GUIDE = join(ROOT, 'docs', 'guide');
// A view's text is a zone label: at most 256 characters, and no "<" before a letter, "/", "!" or "?"
// (the protocol's plain-text grammar refuses it as markup). Longer texts are written as several
// spans of one paragraph; in code samples "<" is shown as "‹" (a visible stand-in, never an invisible
// character a reader would copy).
const PIECE = 240;
const MAX_TEXT = 100_000;
const STAND_IN = '\u2039';
const safe = (text) => text.replace(/<(?=[a-zA-Z!/?])/g, STAND_IN);

/* ── pages ─────────────────────────────────────────────────────────── */

const guideTopics = readdirSync(GUIDE)
  .filter((f) => f.endsWith('.md') && !['README.md', 'getting-started.md', 'getting-started.es.md'].includes(f))
  .sort()
  .map((f) => ({ id: `guide-${basename(f, '.md').replace(/\./g, '-')}`, source: join(GUIDE, f) }));

/** The "What Luxel does NOT do" section of claims.md, as its own page. */
const claimsText = readFileSync(join(ROOT, 'docs', 'claims.md'), 'utf8');
const notIndex = claimsText.indexOf('## What Luxel does NOT do');
const notText = notIndex >= 0 ? `# What Luxel does not do\n\n${claimsText.slice(notIndex).split('\n').slice(1).join('\n')}` : '# What Luxel does not do\n';
const claimsOnly = notIndex >= 0 ? claimsText.slice(0, notIndex) : claimsText;

const NAV = [
  ['home', 'Home'],
  ['getting-started', 'Getting started'],
  ['primeros-pasos', 'Primeros pasos'],
  ['guide', 'Guide'],
  ['reference', 'API reference'],
  ['claims', 'Claims'],
  ['security', 'Security'],
  ['not', 'What Luxel does not do'],
];

const HOME = `# Zero app JavaScript. The server decides.

Compile once. Project information. Not application code.

Luxel is a framework for CWP (Compiled Web Projection), a model for web applications that is a category of its own next to SPA and SSR. The interface is compiled once into a public template; per request the server fills only values; the browser runs one universal runtime and receives no application code (ASEF = 0). SSR with hydration (how React-style frameworks ship it) also renders on the server, then sends the application's code to the browser to hydrate it; CWP sends none and does not hydrate. The name is this project's own, not an industry standard.

Luxel projects compiled information. Views are written in TSX and compiled once; the server fills their holes and is the only authority; the browser runtime only resumes the page, writes values and sends events. The browser computes nothing and decides nothing, and it never receives your app's code.

## Who it is for

Business applications: forms, tables, dashboards and workflows whose rules belong on the server. Teams that want one place where a rule lives, and pages that are fast because there is nothing to hydrate.

## Who it is not for

Apps that must work offline, compute in the browser, animate rich client state, or ship custom client JavaScript. Luxel does not do those things by design.

## This site

Every page here is a static public view built with Luxel: the same bytes for everyone, no session, no app JavaScript. Moving between pages is a plain link, fixed when the site is built: it works without JavaScript. Start with Getting started, or read the Claims page for every number Luxel states and its conditions.

## Status

Beta (0.1.0-beta.2). No external security review yet. Nothing here is "production ready"; read What Luxel does not do.
`;

const pages = [
  { id: 'home', title: 'Luxel', markdown: HOME },
  { id: 'getting-started', title: 'Getting started', source: join(GUIDE, 'getting-started.md') },
  { id: 'primeros-pasos', title: 'Primeros pasos', source: join(GUIDE, 'getting-started.es.md'), lang: 'es' },
  { id: 'guide', title: 'Guide', markdown: '# Guide\n\nThe guide, one topic per page.\n', topics: true },
  ...guideTopics.map((t) => ({ ...t })),
  { id: 'reference', title: 'API reference', source: join(GUIDE, 'reference', 'api.md') },
  { id: 'claims', title: 'Claims', markdown: claimsOnly },
  { id: 'security', title: 'Security', source: join(GUIDE, 'security.md') },
  { id: 'not', title: 'What Luxel does not do', markdown: notText },
];

/* ── Markdown → blocks ─────────────────────────────────────────────── */

/** Inline Markdown to plain text: emphasis and code marks dropped, links as their text (external: "text (url)"). */
function inline(text) {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label, url) => (/^https?:\/\//.test(url) ? `${label} (${url})` : label))
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?=[^*\w]|$)/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Blocks of a Markdown document: heading, paragraph, list, code, table, quote. */
function blocks(markdown) {
  // HTML comments are editors' markers, not content: they are not published.
  const lines = markdown.replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->[ \t]*\n?/g, '').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*$/.test(line)) {
      i += 1;
      continue;
    }
    const fence = /^(\s*)(```|~~~)/.exec(line);
    if (fence) {
      const body = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith(fence[2])) body.push(lines[i++].slice(fence[1].length));
      i += 1;
      out.push({ kind: 'code', text: body.join('\n') });
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      out.push({ kind: 'heading', level: heading[1].length, text: inline(heading[2]) });
      i += 1;
      continue;
    }
    if (/^\s*\|/.test(line)) {
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(lines[i++]);
      const cells = (row) => row.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => inline(c.replace(/\\\|/g, '|')));
      const body = rows.filter((r) => !/^\s*\|?\s*:?-{2,}/.test(r));
      out.push({ kind: 'table', head: cells(body[0] ?? ''), rows: body.slice(1).map(cells) });
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]/.test(line);
      const items = [];
      while (i < lines.length && (/^\s*([-*+]|\d+[.)])\s+/.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
        if (item) items.push({ depth: Math.min(2, Math.floor(item[1].length / 2)), text: item[3] });
        else items[items.length - 1].text += ` ${lines[i].trim()}`;
        i += 1;
      }
      out.push({ kind: 'list', ordered, items: items.map((it) => ({ depth: it.depth, text: inline(it.text) })) });
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push({ kind: 'quote', text: inline(quote.join(' ')) });
      continue;
    }
    const para = [];
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^(#{1,6}\s|\s*```|\s*~~~|\s*\||\s*([-*+]|\d+[.)])\s+|\s*>)/.test(lines[i])) para.push(lines[i++]);
    if (para.length === 0) {
      i += 1;
      continue;
    }
    out.push({ kind: 'paragraph', text: inline(para.join(' ')) });
  }
  return out;
}

/** A text cut into pieces of at most PIECE characters, at a line break, then a space, when it can. */
function pieces(text) {
  const out = [];
  let rest = safe(text);
  while (rest.length > PIECE) {
    let cut = rest.lastIndexOf('\n', PIECE);
    if (cut < PIECE / 2) cut = rest.lastIndexOf(' ', PIECE);
    if (cut < PIECE / 2) cut = PIECE;
    out.push(rest.slice(0, cut + (rest[cut] === '\n' || rest[cut] === ' ' ? 1 : 0)));
    rest = rest.slice(cut + (rest[cut] === '\n' || rest[cut] === ' ' ? 1 : 0));
  }
  if (rest.length || out.length === 0) out.push(rest);
  return out;
}

/* ── blocks → units → parts → TSX ──────────────────────────────────── */

const lit = (s) => `{${JSON.stringify(s)}}`;
const pascal = (id) => id.replace(/(^|[-.])([a-z0-9])/g, (_m, _s, c) => c.toUpperCase());
const camel = (id) => {
  const p = pascal(id);
  return p.charAt(0).toLowerCase() + p.slice(1);
};
// A view holds at most 256 zones (the protocol's limit); every text is one. Room is kept for the
// header (navigation, status), the part links and the footer.
const PART_ZONES = 200;
// A layout element holds at most 64 children (the protocol's limit).
const MAX_CHILDREN = 60;

/** A page's content as units: one heading, paragraph, list item or table row each. */
function unitsOf(list) {
  const units = [];
  let group = 0;
  for (const b of list) {
    group += 1;
    if (b.kind === 'heading') units.push({ type: b.level === 1 ? 'h1' : b.level === 2 ? 'h2' : 'h3', text: b.text, zones: pieces(b.text).length });
    else if (b.kind === 'paragraph' || b.kind === 'quote' || b.kind === 'code') units.push({ type: b.kind, text: b.text, zones: pieces(b.text).length });
    else if (b.kind === 'list')
      for (const [k, it] of b.items.entries()) {
        if (k > 0 && k % MAX_CHILDREN === 0) group += 0.001; // a layout element holds at most 64 children
        units.push({ type: 'li', group, ordered: b.ordered, depth: it.depth, text: it.text, zones: pieces(it.text).length });
      }
    else if (b.kind === 'table') {
      const cells = (row) => b.head.map((_, c) => row[c] ?? '');
      const head = b.head.reduce((n, h) => n + pieces(h || ' ').length, 0);
      for (const [k, row] of b.rows.entries()) {
        if (k > 0 && k % MAX_CHILDREN === 0) group += 0.001;
        units.push({ type: 'tr', group, head: b.head, cells: cells(row), zones: head + cells(row).reduce((n, c) => n + pieces(c || ' ').length, 0) });
      }
    }
  }
  return units;
}

/** Units cut into parts of at most PART_ZONES zones, preferring a cut before a heading. */
function partsOf(units) {
  const parts = [[]];
  let zones = 0;
  for (const u of units) {
    const heading = u.type === 'h2';
    if (zones + u.zones > PART_ZONES || (heading && zones > PART_ZONES * 0.8)) {
      parts.push([]);
      zones = 0;
    }
    parts[parts.length - 1].push(u);
    zones += u.zones;
  }
  return parts.filter((p) => p.length);
}

/** TSX of one part's content; text ids are `t-<n>` within the view. */
function renderUnits(units) {
  const lines = [];
  let n = 0;
  const id = () => `t-${++n}`;
  /** One text element: a single <Text as=tag> when it fits, else a <Stack as=tag> of spans. */
  const text = (indent, tag, value, className) => {
    const cls = className ? ` className="${className}"` : '';
    const parts = pieces(value || ' ');
    if (parts.length === 1) return [`${indent}<Text id="${id()}" as="${tag}"${cls}>${lit(parts[0])}</Text>`];
    return [`${indent}<Stack as="${tag}"${cls}>`, ...parts.map((p) => `${indent}  <Text id="${id()}" as="span">${lit(p)}</Text>`), `${indent}</Stack>`];
  };
  let open = null; // { kind: 'li' | 'tr', group }
  const close = () => {
    if (!open) return;
    lines.push(open.kind === 'li' ? '        </Stack>' : '          </Stack>\n        </Stack>');
    open = null;
  };
  for (const u of units) {
    if (open && (u.type !== open.kind || u.group !== open.group)) close();
    if (u.type === 'h1') lines.push(...text('        ', 'h1', u.text));
    else if (u.type === 'h2' || u.type === 'h3') lines.push(...text('        ', 'h2', u.text, u.type));
    else if (u.type === 'paragraph') lines.push(...text('        ', 'p', u.text));
    else if (u.type === 'quote') lines.push(...text('        ', 'p', u.text, 'note'));
    else if (u.type === 'code') lines.push(...text('        ', 'p', u.text, 'code'));
    else if (u.type === 'li') {
      if (!open) {
        lines.push(`        <Stack as="${u.ordered ? 'ol' : 'ul'}" className="list">`);
        open = { kind: 'li', group: u.group };
      }
      lines.push(...text('          ', 'li', u.text, u.depth ? `depth-${u.depth}` : ''));
    } else if (u.type === 'tr') {
      if (!open) {
        lines.push('        <Stack as="table" className="table">', '          <Stack as="thead">', '            <Stack as="tr">');
        for (const h of u.head) lines.push(...text('              ', 'th', h));
        lines.push('            </Stack>', '          </Stack>', '          <Stack as="tbody">');
        open = { kind: 'tr', group: u.group };
      }
      lines.push('            <Stack as="tr">');
      for (const c of u.cells) lines.push(...text('              ', 'td', c));
      lines.push('            </Stack>');
    }
  }
  close();
  return blocksOf(lines);
}

/** Top-level elements grouped into <Stack as="div"> blocks of at most MAX_CHILDREN children. */
function blocksOf(lines) {
  const items = [];
  let depth = 0;
  for (const line of lines) {
    for (const piece of line.split('\n')) {
      if (depth === 0) items.push([]);
      items[items.length - 1].push(piece);
      depth += (piece.match(/<Stack\b[^>]*[^/]>/g) ?? []).length - (piece.match(/<\/Stack>/g) ?? []).length;
    }
  }
  if (items.length <= MAX_CHILDREN) return items.flat();
  const out = [];
  for (let i = 0; i < items.length; i += MAX_CHILDREN) out.push('        <Stack as="div" className="block">', ...items.slice(i, i + MAX_CHILDREN).flat().map((l) => `  ${l}`), '        </Stack>');
  return out;
}

function viewTsx({ id, title, source, content, links }) {
  const nav = NAV.filter(([target]) => target !== id).map(([target, label]) => `          <Link id="nav-${target}" to="${target}" className="nav-link">${lit(label)}</Link>`);
  const extra = links.map((l) => `          <Link id="${l.id}" to="${l.target}" className="${l.className}">${lit(l.label)}</Link>`);
  return `// Generated by site/scripts/generate.mjs from ${source}. Do not edit by hand.
import { Link, Stack, Text, View } from '@luxel-framework/ui';

export default function ${pascal(id)}() {
  return (
    <View title=${lit(title)} dataClass="public" as="div" className="docs">
      <Stack as="header" className="site-header">
        <Text id="brand" as="p" className="brand">Luxel</Text>
        <Stack as="div" className="nav">
${nav.join('\n')}
        </Stack>
      </Stack>
      <Stack as="main" className="content">
${content.join('\n')}
${extra.length ? `        <Stack as="div" className="part-links">\n${extra.join('\n')}\n        </Stack>` : ''}
      </Stack>
      <Stack as="footer" className="site-footer">
        <Text id="footer" as="p">Built with Luxel: static public views, no app JavaScript. Apache-2.0.</Text>
      </Stack>
    </View>
  );
}
`;
}

/** Every view of a page (one per part), with the targets its actions move to. */
function pageViews(page) {
  const source = page.source ? page.source.slice(ROOT.length + 1) : 'the script';
  const list = blocks(page.markdown ?? readFileSync(page.source, 'utf8'));
  const title = page.title ?? (list.find((b) => b.kind === 'heading' && b.level === 1)?.text || page.id);
  const units = unitsOf(list);
  if (!units.some((u) => u.type === 'h1')) units.unshift({ type: 'h1', text: title, zones: 1 });
  // A page whose text holds "<" before a letter shows it as the stand-in: say so, once, under the title.
  if (list.some((b) => /<[a-zA-Z!/?]/.test(b.text ?? '') || (b.items ?? []).some((i) => /<[a-zA-Z!/?]/.test(i.text)) || (b.rows ?? []).some((r) => r.some((c) => /<[a-zA-Z!/?]/.test(c))))) {
    const at = units.findIndex((u) => u.type === 'h1') + 1;
    units.splice(at, 0, { type: 'quote', text: `On this page ${STAND_IN} stands for the less-than sign: a Luxel view shows text only, and its text grammar refuses that sign before a letter (it would be markup). Replace it when you copy a sample.`, zones: 1 });
  }
  const parts = partsOf(units);
  return parts.map((part, index) => {
    const id = index === 0 ? page.id : `${page.id}-${index + 1}`;
    const links = [];
    if (index > 0) links.push({ id: 'part-previous', target: index === 1 ? page.id : `${page.id}-${index}`, label: `Previous: ${title}${index > 1 ? ` (part ${index})` : ''}`, className: 'nav-link' });
    if (index < parts.length - 1) links.push({ id: 'part-next', target: `${page.id}-${index + 2}`, label: `Next: ${title} (part ${index + 2})`, className: 'nav-link' });
    if (index === 0 && page.topics)
      for (const t of guideTopics) links.push({ id: `topic-${t.id.slice(6)}`, target: t.id, label: blocks(readFileSync(t.source, 'utf8')).find((b) => b.kind === 'heading')?.text ?? t.id, className: 'topic' });
    const content = renderUnits(index === 0 ? part : [{ type: 'h1', text: `${title} (part ${index + 1})`, zones: 1 }, ...part]);
    const targets = [...new Set([...NAV.map(([t]) => t).filter((t) => t !== id), ...links.map((l) => l.target)])];
    return { id, title: index === 0 ? title : `${title} (part ${index + 1})`, lang: page.lang, tsx: viewTsx({ id, title: index === 0 ? title : `${title} (part ${index + 1})`, source, content, links }), targets };
  });
}

/* ── write ─────────────────────────────────────────────────────────── */

const views = join(SITE, 'src', 'views');
rmSync(views, { recursive: true, force: true });
mkdirSync(views, { recursive: true });
mkdirSync(join(SITE, 'server'), { recursive: true });
const contract = [];
let links = 0;
const routes = [];
for (const page of pages) {
  for (const view of pageViews(page)) {
    writeFileSync(join(views, `${view.id}.view.tsx`), view.tsx);
    contract.push(`  ${JSON.stringify(view.id)}: {\n    state: {},\n    load: publicLoad(),\n    events: {},\n  },`);
    links += view.targets.length;
    routes.push(`    ${JSON.stringify(view.id)}: { public: true, static: true${view.lang ? `, lang: ${JSON.stringify(view.lang)}` : ''} },`);
  }
}
writeFileSync(
  join(SITE, 'server', 'contract.ts'),
  `// Generated by site/scripts/generate.mjs. Every page is public: anyone may load it. No events: pages link
// to each other with <Link> (Sprint 12.1).
import { defineContract, publicLoad } from '@luxel-framework/compiler/config';

export default defineContract({
${contract.join('\n')}
});
`,
);
writeFileSync(
  join(SITE, 'server', 'events.ts'),
  `// Generated by site/scripts/generate.mjs. The site has no events: pages link to each other with <Link>
// (Sprint 12.1, ADR-058), and the browser follows the links without the runtime.
export {};
`,
);
writeFileSync(
  join(SITE, 'luxel.config.ts'),
  `// Generated by site/scripts/generate.mjs. The documentation site: every page a static public view.
import { defineConfig } from '@luxel-framework/compiler/config';

export default defineConfig({
  lang: 'en',
  titleSuffix: ' · Luxel',
  outDir: '.',
  server: {
    bindings: 'server/bindings.mjs',
    contract: 'server/contract.ts',
    events: 'server/events.ts',
  },
  styles: ['src/styles.css'],
  messages: {
    network: 'Could not reach the server. Check your connection and try again.',
    unexpected: 'Something went wrong. Reload the page.',
  },
  views: {
${routes.join('\n')}
  },
  variants: {
    dom: { renderer: 'dom', projection: 'slots' },
  },
  home: '/dom/home',
  policies: {
    jsBudgetKiB: 9,
    maxCollectionItems: 50,
    pageSize: 10,
    maxPayloadBytes: 16 * 1024,
    allowedEvents: 'contract',
    allowedComponents: ['Text', 'Link'],
    publicMaxDataClass: 'public',
  },
});
`,
);
console.log(`site: ${pages.length} pages, ${routes.length} views, ${links} links`);
