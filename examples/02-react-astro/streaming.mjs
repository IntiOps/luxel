// Sprint 8, Step 2: the control variant 02-react-astro-css streams (Astro's best equivalent of an
// early flush). The original build (astro.config.ts) never loads this file and its pages are left
// as they are: they read their data in the page's frontmatter, so Astro renders nothing until the
// read is done.
//
// Astro streams a page in order and flushes what it has rendered when it reaches a component that
// is still waiting, so a page whose data is awaited INSIDE a child component sends its head (with
// the inline CSS) and everything above that component before the read. For each page in
// src/streaming/ (same directory depth as src/pages/, so relative imports are the same), this Vite
// plugin hands Astro that file's source in place of src/pages/<same name>. The routes, the URLs and
// what the page shows stay the same; only where the await happens changes.
//
// Pages with a streaming source: secure-transfer (Scenario A), dashboard (B), transactions (C).
// The shared server already flushes its compressor whenever a response pauses
// (shared/server/server.mjs), so the streamed head leaves at once.
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** The source file the control build compiles for a page: its streaming version when there is one. */
export function streamingSource(/** @type {string} */ page) {
  if (basename(dirname(page)) !== 'pages') return page;
  const candidate = join(dirname(dirname(page)), 'streaming', basename(page));
  return existsSync(candidate) ? candidate : page;
}

/** @param {{ root: string }} options */
export function streaming({ root }) {
  const pagesDir = join(root, 'src', 'pages');
  return {
    name: 'luxel-css-control:streaming',
    enforce: /** @type {const} */ ('pre'),
    load(/** @type {string} */ id) {
      if (!id.startsWith(pagesDir) || !id.endsWith('.astro')) return null;
      const source = streamingSource(id);
      if (source === id) return null;
      this.addWatchFile(source);
      return readFileSync(source, 'utf8');
    },
  };
}
