// Sprint 7 fairness control (ADR-023): the run-time half of the control variants' CSS (no
// dependencies, so servers can load it). The build-time half is prune.mjs.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Adds hashes to the style-src directive of a CSP; the rest of the policy is left as it is.
 * @param {string} csp @param {string[]} hashes quoted, e.g. 'sha256-…'
 */
export function withStyleHashes(csp, hashes) {
  if (hashes.length === 0) return csp;
  if (!/(^|;)\s*style-src\s/.test(csp)) throw new Error(`CSP has no style-src: ${csp}`);
  return csp.replace(/(^|;)(\s*style-src\s[^;]*)/, (_m, start, directive) => `${start}${directive.trimEnd()} ${hashes.join(' ')}`);
}

/**
 * @typedef {{ bytes: number, inline: boolean, hash: string, href: string | null, css: string }} PageCss
 * The control build's per-page record (`<example>/dist-css.json`): the pruned CSS, its size, whether
 * it is inlined, its CSP hash (quoted) and, when linked, its URL.
 */

/** @param {string} file @returns {Record<string, PageCss>} */
export const readPageCss = (file) => JSON.parse(readFileSync(file, 'utf8')).pages;

/** The <head> markup of a page's CSS: the inline <style>, or one <link>. @param {PageCss} page */
export const stylesheetTag = (page) => (page.inline ? `<style>${page.css}</style>` : `<link rel="stylesheet" href="${page.href}">`);

/**
 * Sprint 8 (ADR-030): the control variants send the document security headers Luxel pages send
 * and the original baselines do not (Cross-Origin-Opener-Policy). shared/server/server.mjs reads
 * this file from the build's root and adds the headers to documents only.
 * @param {string} distRoot the build's root (the directory server.mjs is given)
 */
export function writeDocumentHeaders(distRoot) {
  writeFileSync(join(distRoot, 'document-headers.json'), `${JSON.stringify({ 'Cross-Origin-Opener-Policy': 'same-origin' }, null, 2)}\n`);
}
