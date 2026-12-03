// Sprint 7 fairness control (ADR-023): the Vite plugins behind 02-react-astro-css
// (astro.css-control.config.mjs). The original build (astro.config.ts) never loads this file.
//
// Astro already inlines a page's CSS when it is small (`build.inlineStylesheets: 'auto'`) and puts
// the inline style's hash in its CSP (`security.csp`). What it does not do is prune: every page of
// 02 imports the whole shared stylesheet (9 816 B minified), so it always travels as a <link>.
// These plugins give each page its own pruned stylesheet and let Astro do the rest:
//   1. before the build, for every page in src/pages, the page's UI sources are collected by
//      following its imports (the page, its layout and components, and the React views and
//      helpers it renders, including the islands; only files under src/ and the app template's
//      src/, never server modules), and the shared stylesheet is pruned against them with
//      PurgeCSS (examples/shared/css-control/prune.mjs). Source files are the content because the
//      pages render per request; a React component's source names every class it can add at
//      runtime (spinner, notices), and so do the pages' inline scripts;
//   2. the shared stylesheet's import is replaced by an empty module, and each page module
//      imports its own pruned CSS instead. Astro bundles that CSS with the page and, since it is
//      small, inlines it and hashes it into the page's CSP.
// Safelist: classes the app template builds with template strings, which no extractor can read
// from source: `heatmap__cell--${level}` (charts.tsx) and `badge--${status}` (TransactionsTable.tsx).
// Each pattern only applies to pages whose sources include that file.
// Sprint 8: the Scenario B and C pages also import examples/shared/ledger/ledger.css. A page's
// stylesheets (the app template's, then ledger.css when the page imports it: the order the original
// loads them) are pruned together into its one CSS, and both imports are replaced. A page with a
// streaming source (streaming.mjs) is pruned against that source, the one this build compiles.
// /dashboard and /transactions are pruned against what each page renders in every state instead
// (RENDERED_PAGES below), so neither keeps rules only the other page, or no page, can match.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { prunePageCss } from '../shared/css-control/prune.mjs';
import { assertClassesCovered, dashboardStates, transactionsStates } from '../shared/ledger/css-content.mjs';
import { streamingSource } from './streaming.mjs';

const STYLESHEET = '@luxel-examples/app-template/styles.css';
const LEDGER_STYLESHEET = /[\\/]shared[\\/]ledger[\\/]ledger\.css$/;
const EMPTY = '\0luxel-css-control:empty';
const EXTENSIONS = ['', '.ts', '.tsx', '.astro', '.mjs', '.js'];
/** File (relative to the app template's src/) → classes it builds from template strings. */
const TEMPLATE_CLASSES = {
  'components/charts.tsx': [/^heatmap__cell--/],
  'views/TransactionsTable.tsx': [/^badge--/],
};

/**
 * Sprint 8: pages pruned against what they render (examples/shared/ledger/css-content.mjs) instead
 * of their sources, read by kind (prune.mjs structuredHtml), like Luxel's compiler. `views`: the
 * island's view files (under the app template's src/) whose classes must all appear in the states.
 */
const RENDERED_PAGES = {
  'dashboard.astro': { states: () => dashboardStates(), views: ['views/LedgerDashboardView.tsx', 'views/MovementsTable.tsx'] },
  'transactions.astro': { states: () => transactionsStates(), views: ['views/LedgerTransactionsView.tsx', 'views/MovementsTable.tsx'] },
};

/** The template part of an .astro file: no frontmatter, no script bodies. @param {string} file */
const astroMarkup = (file) =>
  readFileSync(file, 'utf8')
    .replace(/^---[\s\S]*?\n---/, '')
    .replace(/<script[\s\S]*?<\/script>/g, '');

/** @param {string} file */
const tryFile = (file) => {
  for (const ext of EXTENSIONS) {
    try {
      readFileSync(file + ext);
      return file + ext;
    } catch {}
  }
  return null;
};

/**
 * The UI sources a page is made of: the page and everything it imports, transitively, as long as
 * it lives under one of `roots`; and the stylesheets they import by relative path.
 * @param {string} page @param {string[]} roots
 */
function pageSources(page, roots) {
  const seen = new Set();
  /** @type {Set<string>} */
  const css = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = readFileSync(streamingSource(file), 'utf8');
    const require = createRequire(file);
    for (const [, spec] of text.matchAll(/(?:import|export)\s*(?:[^'"]*?\sfrom\s*)?['"]([^'"]+)['"]/g)) {
      if (spec.endsWith('.css')) {
        if (spec.startsWith('.')) css.add(resolve(dirname(file), spec));
        continue;
      }
      let target = null;
      if (spec.startsWith('.')) target = tryFile(resolve(dirname(file), spec));
      else {
        try {
          target = require.resolve(spec);
        } catch {}
      }
      if (target && !target.includes(`${sep}node_modules${sep}`) && roots.some((root) => target.startsWith(root + sep))) visit(target);
    }
  };
  visit(page);
  return { sources: [...seen].map(streamingSource), css };
}

/** @param {{ root: string }} options */
export function cssControl({ root }) {
  const srcDir = join(root, 'src');
  const templateSrc = dirname(createRequire(join(root, 'package.json')).resolve('@luxel-examples/app-template/styles.css'));
  const stylesheet = join(templateSrc, 'styles.css');
  const ledgerStylesheet = resolve(root, '..', 'shared', 'ledger', 'ledger.css');
  const outDir = join(root, 'node_modules', '.css-control');
  /** @type {Map<string, string>} page module → its pruned CSS file */
  const pageCss = new Map();

  return [
    {
      name: 'luxel-css-control:prune',
      enforce: /** @type {const} */ ('pre'),
      async buildStart() {
        if (pageCss.size > 0) return; // once per build (Astro runs several environments)
        mkdirSync(outDir, { recursive: true });
        const report = {};
        for (const name of readdirSync(join(srcDir, 'pages')).filter((f) => f.endsWith('.astro')).sort()) {
          const page = join(srcDir, 'pages', name);
          const { sources, css } = pageSources(page, [srcDir, templateSrc]);
          const safelist = sources.flatMap((file) => TEMPLATE_CLASSES[relative(templateSrc, file).split(sep).join('/')] ?? []);
          const stylesheets = css.has(ledgerStylesheet) ? [stylesheet, ledgerStylesheet] : [stylesheet];
          const rendered = RENDERED_PAGES[name];
          let pruned;
          if (rendered) {
            // Sprint 8: what this page renders, not its import graph's source text (ledgerClient,
            // catalog, metrics and both ledger views name classes and words the page never shows).
            // The island's views build the DOM render.mjs writes; the check fails the build if they
            // can set a class that no state shows. The page's own markup (its .astro files, without
            // frontmatter and scripts) is added, read the same way.
            const states = rendered.states();
            assertClassesCovered({ sources: rendered.views.map((view) => join(templateSrc, view)), html: states, label: `02-react-astro-css ${name}` });
            const markup = sources.filter((file) => file.endsWith('.astro')).map(astroMarkup).join('\n');
            pruned = await prunePageCss({ stylesheets, content: [{ raw: `${markup}\n${states}`, extension: 'html' }], structured: true });
          } else {
            pruned = await prunePageCss({ stylesheets, content: sources, safelist });
          }
          const file = join(outDir, name.replace(/\.astro$/, '.css'));
          writeFileSync(file, `${pruned.css}\n`);
          pageCss.set(page, file);
          report[name] = { bytes: pruned.bytes, stylesheets: stylesheets.map((s) => relative(root, s)), sources: sources.map((s) => relative(root, s)), safelist: safelist.map(String) };
        }
        writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2));
      },
      resolveId(source, importer) {
        if (!importer?.startsWith(srcDir + sep)) return null;
        if (source === STYLESHEET) return EMPTY;
        if (source.startsWith('.') && LEDGER_STYLESHEET.test(resolve(dirname(importer.split('?')[0] ?? importer), source))) return EMPTY;
        return null;
      },
      load(id) {
        return id === EMPTY ? 'export {};' : null;
      },
    },
    {
      name: 'luxel-css-control:import',
      enforce: /** @type {const} */ ('post'),
      transform(code, id) {
        const file = pageCss.get(id);
        return file ? { code: `import ${JSON.stringify(file)};\n${code}`, map: null } : null;
      },
    },
  ];
}
