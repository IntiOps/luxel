// Sprint 7 fairness control (ADR-023): per-page CSS for the baselines' control variants
// (02-react-astro-css, 04-vanilla-css, 05-htmx-css). Only the control builds import this; the
// original builds never do.
//
// One rule for every control variant, the same one ADR-015 adopted for Luxel:
//   1. prune the app's stylesheets (in cascade order) to the selectors the page can match, with
//      PurgeCSS: the content is what the page shows (its rendered HTML or its source files) plus
//      the scripts that add classes at runtime, and an explicit safelist for classes added by
//      third-party code the content does not contain;
//   2. minify with esbuild (the same options Luxel's compiler uses);
//   3. inline in a <style> when the result is at most 4 096 bytes (Astro's
//      `build.inlineStylesheets: 'auto'` rule, with Vite's default `assetsInlineLimit`), otherwise
//      keep one <link>. The inline style's sha256 goes into the page's CSP style-src.
// PurgeCSS options: unused @keyframes, @font-face and custom properties are removed too
// (pseudo-classes and pseudo-elements never remove a selector, as in PurgeCSS by default).
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { transform } from 'esbuild';
import { PurgeCSS } from 'purgecss';

export const INLINE_LIMIT = 4096;

/** @param {string} text the exact text between <style> and </style> */
export const styleHash = (text) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;

/**
 * @typedef {{ raw: string, extension: string }} RawContent
 * @typedef {{
 *   stylesheets: string[],            // CSS files, in the order the original page loads them
 *   content: (string | RawContent)[], // file paths or raw strings the page can show / run
 *   safelist?: (string | RegExp)[],   // classes added at runtime by code not in `content`
 * }} PruneInput
 * @typedef {{ css: string, bytes: number, inline: boolean, hash: string, sourceBytes: number }} PrunedCss
 */

/**
 * Sprint 8: the vocabulary of rendered HTML kept apart by kind (element names, classes, ids,
 * attribute names and values): the vocabulary Luxel's compiler prunes with (ADR-015,
 * packages/compiler/src/css.ts addHtml). PurgeCSS's default extractor takes every word of the
 * content, so an element name (<nav>, <form>) or an attribute (content="…") also keeps a class rule
 * of the same name (.nav, .form, .content) that can never match. That default is right for source
 * files (a component names its classes in code); when the content is the page's own rendered HTML
 * in every state it can show, this one is exact. Used with `structured: true`.
 * @param {string} html @returns {import('purgecss').ExtractorResultDetailed}
 */
export function structuredHtml(html) {
  const tags = new Set(['html', 'body']);
  const classes = new Set();
  const ids = new Set();
  const names = new Set();
  const values = new Set();
  for (const tag of html.matchAll(/<([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g)) {
    tags.add(tag[1].toLowerCase());
    for (const attr of tag[2].matchAll(/\s([a-zA-Z_:][a-zA-Z0-9_:.-]*)(?:=(?:"([^"]*)"|'([^']*)'))?/g)) {
      const name = attr[1].toLowerCase();
      const value = attr[2] ?? attr[3];
      names.add(name);
      if (value === undefined) continue;
      values.add(value);
      if (name === 'class') for (const c of value.split(/\s+/)) if (c) classes.add(c);
      if (name === 'id') ids.add(value);
    }
  }
  return { tags: [...tags], classes: [...classes], ids: [...ids], attributes: { names: [...names], values: [...values] }, undetermined: [] };
}

/**
 * @param {PruneInput & { structured?: boolean }} input structured: every content item is rendered
 *   HTML, read with structuredHtml instead of PurgeCSS's word extractor
 * @returns {Promise<PrunedCss>}
 */
export async function prunePageCss({ stylesheets, content, safelist = [], structured = false }) {
  const source = stylesheets.map((file) => readFileSync(file, 'utf8')).join('\n');
  const [purged] = await new PurgeCSS().purge({
    css: [{ raw: source }],
    content: content.map((c) => (typeof c === 'string' ? { raw: readFileSync(c, 'utf8'), extension: c.split('.').pop() ?? 'html' } : c)),
    ...(structured ? { extractors: [{ extractor: structuredHtml, extensions: ['html'] }] } : {}),
    safelist: { standard: safelist },
    keyframes: true,
    fontFace: true,
    variables: true,
  });
  const { code } = await transform(purged.css, { loader: 'css', minify: true, legalComments: 'none', charset: 'utf8', logLevel: 'silent' });
  const css = code.trimEnd();
  const bytes = Buffer.byteLength(css, 'utf8');
  return { css, bytes, inline: bytes <= INLINE_LIMIT, hash: styleHash(css), sourceBytes: Buffer.byteLength(source, 'utf8') };
}

/**
 * Writes a static control build's CSS: a linked page's stylesheet goes to `<dist>/static/<page>.css`,
 * and every page's record to `<example>/dist-css.json` (read by the server, never served).
 * @param {{ example: string, dist: string, pages: Record<string, PrunedCss & { safelist?: string[] }> }} options
 * @returns {Record<string, import('./csp.mjs').PageCss>}
 */
export function writePageCss({ example, dist, pages }) {
  /** @type {Record<string, import('./csp.mjs').PageCss>} */
  const records = {};
  for (const [name, pruned] of Object.entries(pages)) {
    const href = pruned.inline ? null : `/static/${name}.css`;
    if (href) {
      mkdirSync(join(dist, 'static'), { recursive: true });
      writeFileSync(join(dist, 'static', `${name}.css`), pruned.css);
    }
    records[name] = { bytes: pruned.bytes, inline: pruned.inline, hash: pruned.hash, href, css: pruned.css };
  }
  const summary = Object.fromEntries(Object.entries(pages).map(([name, p]) => [name, { bytes: p.bytes, inline: p.inline, sourceBytes: p.sourceBytes, safelist: p.safelist ?? [] }]));
  writeFileSync(join(example, 'dist-css.json'), `${JSON.stringify({ inlineLimit: INLINE_LIMIT, summary, pages: records }, null, 2)}\n`);
  return records;
}
